"use server";

import { redirect } from "next/navigation";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { ensureProfile } from "@/lib/profile";

const DEFAULT_STAGES = [
  { name: "Qualification", position: 0, probability_default: 10 },
  { name: "Needs Analysis", position: 1, probability_default: 25 },
  { name: "Proposal", position: 2, probability_default: 50 },
  { name: "Negotiation", position: 3, probability_default: 75 },
  { name: "Closed Won", position: 4, probability_default: 100, is_closed_won: true },
  { name: "Closed Lost", position: 5, probability_default: 0, is_closed_lost: true },
];

/**
 * Map a raw database error to a message the user can act on.
 * The two classic first-deploy failures are a missing migration and a
 * missing service key — both must read as instructions, not stack traces.
 */
function friendlyError(raw: string): string {
  const lower = raw.toLowerCase();
  if (
    lower.includes("does not exist") ||
    lower.includes("could not find the function") ||
    lower.includes("relation") ||
    lower.includes("schema cache")
  ) {
    return "Database tables are missing — paste the single migration file supabase/migrations/20261215000000_yourbizz_core.sql into the Supabase SQL editor, run it, then try again. It is safe to run more than once.";
  }
  if (lower.includes("supabasekey is required") || lower.includes("secret_key")) {
    return "SUPABASE_SECRET_KEY is missing in the Vercel environment variables. Add it (Project → Settings → Environment Variables), redeploy, and try again.";
  }
  if (lower.includes("foreign key")) {
    return "Your account profile is incomplete — sign out, sign back in, and try again. If it persists, re-run the latest migration in the Supabase SQL editor.";
  }
  if (lower.includes("jwt") || lower.includes("not authenticated")) {
    return "Your session expired — please sign in again.";
  }
  return raw.slice(0, 300);
}

export async function createWorkspace(formData: FormData) {
  const name = String(formData.get("name") ?? "").trim().slice(0, 120);
  if (!name) redirect("/onboarding?error=" + encodeURIComponent("Workspace name is required."));
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || `ws-${Date.now().toString(36)}`;
  const finalSlug = `${slug}-${Math.random().toString(36).slice(2, 6)}`;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // 0a) Duplicate-submit guard. Double-clicks, Enter-spam and browser
  // retries must create ONE workspace: if this user already owns a
  // workspace with the same name created in the last 10 minutes, this
  // submission is a repeat — switch into that workspace instead of
  // creating another. (The DB function also serializes with an
  // advisory lock; see migration 20261215140000.)
  const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data: recentOwned } = await supabase
    .from("organization_members")
    .select("org_id, organizations!inner(name, created_at)")
    .eq("profile_id", user.id)
    .eq("role", "owner")
    .gte("organizations.created_at", tenMinutesAgo);
  const duplicate = (recentOwned ?? []).find(
    (m) =>
      ((m.organizations as unknown as { name: string } | null)?.name ?? "")
        .trim()
        .toLowerCase() === name.toLowerCase()
  );
  if (duplicate) {
    const { cookies } = await import("next/headers");
    (await cookies()).set("yourbizz_org_id", duplicate.org_id, {
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
      sameSite: "lax",
    });
    redirect("/dashboard");
  }

  // 0b) Self-heal the profile row. Accounts created before the core
  // migration was applied have none, and membership references it —
  // without this, workspace creation fails on a foreign key.
  await ensureProfile(supabase, user);

  // 1) Create the workspace. Preferred path is the atomic RPC; if the RPC
  // is unavailable (e.g. an older migration set), fall back to two plain
  // inserts that RLS already permits: any signed-in user may create an
  // org, and may add themselves as a member of it.
  let orgId: string | null = null;
  const { data: rpcId, error: rpcError } = await supabase.rpc("create_org_with_owner", {
    p_name: name,
    p_slug: finalSlug,
  });
  if (!rpcError && rpcId) {
    orgId = rpcId as string;
  } else {
    const { data: org, error: orgError } = await supabase
      .from("organizations")
      .insert({ name, slug: finalSlug })
      .select("id")
      .single();
    if (orgError || !org) {
      redirect("/onboarding?error=" + encodeURIComponent(friendlyError(rpcError?.message ?? orgError?.message ?? "Could not create workspace.")));
    }
    const { error: memberError } = await supabase.from("organization_members").insert({
      org_id: org.id,
      profile_id: user.id,
      role: "owner",
    });
    if (memberError) {
      // The org row now exists but membership failed — report it plainly
      // instead of leaving the user on a crash page.
      redirect("/onboarding?error=" + encodeURIComponent(friendlyError(memberError.message)));
    }
    orgId = org.id;
  }

  // 2) Seed defaults. Best-effort on purpose: a missing service key or a
  // failed seed must never strand a created workspace behind a crash page.
  // The dashboard works without these rows (pipeline falls back gracefully),
  // and they can be re-seeded later.
  try {
    const { count: stageCount } = await supabase
      .from("deal_stages")
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId as string);
    if (!stageCount) {
      let pipelineId: string | null = null;
      try {
        const { data: pipeline } = await supabase.from("pipelines")
          .insert({ org_id: orgId as string, name: "Sales pipeline", is_default: true, position: 0 })
          .select("id").single();
        pipelineId = pipeline?.id ?? null;
      } catch { /* CRM-depth migration not applied yet */ }
      await supabase.from("deal_stages").insert(
        DEFAULT_STAGES.map((s) => ({
          org_id: orgId as string, ...s,
          ...(pipelineId ? { pipeline_id: pipelineId } : {}),
        }))
      ).then((r) => r, async () => {
        await supabase.from("deal_stages").insert(
          DEFAULT_STAGES.map((s) => ({ org_id: orgId as string, ...s })));
      });
      await supabase.from("workflows").insert({
        org_id: orgId as string,
        name: "Welcome new leads",
        trigger_event: "lead.created",
        actions: [
          { type: "create_task", title: "Follow up with new lead", due_days: 1, priority: "high" },
        ],
      });
    }
    const svc = await createServiceClient();
    await svc.from("subscriptions").insert({ org_id: orgId as string, plan: "free", status: "trialing" });
  } catch {
    // Seeding is optional — the workspace itself is already created.
  }

  // 3) Make the new workspace active (also used when adding a second workspace).
  const { cookies } = await import("next/headers");
  (await cookies()).set("yourbizz_org_id", orgId as string, {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  });

  redirect("/dashboard");
}
