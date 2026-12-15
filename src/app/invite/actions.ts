"use server";

import { redirect } from "next/navigation";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { findInviteByToken } from "@/lib/invite-token";
import { ensureProfile } from "@/lib/profile";

/**
 * Accept a team invite. Verified server-side with the service client:
 * token (looked up by its SHA-256 hash; plaintext is never stored)
 * must exist, be
 * unaccepted, unrevoked and unexpired, and the signed-in account's email
 * must match the invited email exactly. Idempotent — accepting twice just
 * lands you in the workspace.
 *
 * Spec Part 4, new-recipient rule: if the accepter owns no workspace yet,
 * a personal default workspace is created for them (best-effort, via the
 * service client) in addition to the invited workspace — never instead of
 * it, and never replacing any workspace they already have. The active
 * workspace cookie stays on the invited workspace.
 */
export async function acceptInvite(token: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=/invite/${token}`);

  const svc = await createServiceClient();
  const invite = await findInviteByToken(
    svc as unknown as Parameters<typeof findInviteByToken>[0],
    token,
  );
  if (!invite) throw new Error("This invite link is invalid.");
  if (invite.accepted_at) {
    // Already accepted — just switch into that workspace.
    const { cookies } = await import("next/headers");
    (await cookies()).set("yourbizz_org_id", invite.org_id, {
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
      sameSite: "lax",
    });
    redirect("/dashboard");
  }
  if (invite.revoked_at) {
    throw new Error("This invite was revoked. Ask the workspace admin for a new one.");
  }
  if (new Date(invite.expires_at).getTime() < Date.now()) {
    throw new Error("This invite has expired. Ask the workspace admin for a new one.");
  }
  if ((user.email ?? "").toLowerCase() !== invite.email.toLowerCase()) {
    throw new Error(
      `This invite is for ${invite.email}, but you're signed in as ${user.email}. Sign out and sign in with the invited email address.`
    );
  }

  // Self-heal the profile row (pre-migration accounts have none, and
  // membership references profiles) before inserting membership.
  await ensureProfile(svc, user);

  // Already a member (e.g. invited twice)? Just switch in.
  const { data: existing } = await svc
    .from("organization_members")
    .select("id")
    .eq("org_id", invite.org_id)
    .eq("profile_id", user.id)
    .maybeSingle();
  if (!existing) {
    const { error } = await svc.from("organization_members").insert({
      org_id: invite.org_id,
      profile_id: user.id,
      role: invite.role,
    });
    if (error) throw new Error(error.message);
  }
  await svc
    .from("organization_invites")
    .update({ accepted_at: new Date().toISOString() })
    .eq("id", invite.id);
  await logAudit(svc, {
    orgId: invite.org_id,
    actorId: user.id,
    action: "member.joined_via_invite",
    targetType: "organization_member",
    targetId: user.id,
    detail: { role: invite.role },
  });

  // Personal default workspace for a brand-new recipient (best-effort:
  // a failure here must never undo the invite acceptance above).
  try {
    const { data: owned } = await svc
      .from("organization_members")
      .select("id")
      .eq("profile_id", user.id)
      .eq("role", "owner")
      .limit(1);
    if (!owned || owned.length === 0) {
      const base = (user.email ?? "user").split("@")[0].replace(/[^a-z0-9]+/gi, "-") || "user";
      const slug = `${base}-${Math.random().toString(36).slice(2, 6)}`.toLowerCase().slice(0, 40);
      const { data: personal } = await svc
        .from("organizations")
        .insert({ name: `${user.email ?? "My"} workspace`, slug })
        .select("id")
        .single();
      if (personal) {
        await svc.from("organization_members").insert({
          org_id: personal.id,
          profile_id: user.id,
          role: "owner",
        });
      }
    }
  } catch {
    /* personal workspace creation is best-effort; invited access stands */
  }

  const { cookies } = await import("next/headers");
  (await cookies()).set("yourbizz_org_id", invite.org_id, {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  });
  redirect("/dashboard");
}
