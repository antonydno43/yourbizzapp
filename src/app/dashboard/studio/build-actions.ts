"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, type OrgContext } from "@/lib/org";
import { rateLimitActor } from "@/lib/rate-limit";
import { RATE_BUDGETS, RATE_LIMIT_MESSAGE } from "@/lib/hardening";
import { checkUrbisQuota } from "@/lib/urbis-quota";

import {
  appendMessage, createVersion, getOrCreateThread, getProject, recordRun,
  updateProject, type StudioActor,
} from "@/lib/studio/projects";
import { classifyStudioError, STUDIO_MIGRATION_FILE } from "@/lib/studio/types";
import { buildSitePlan, generateSiteWithLiveImages, type SitePlan } from "@/lib/urbis/site-plan";
import { validateSite } from "@/lib/urbis/validate-site";
import { dbSafePageTheme, isPageThemeConstraintError, pageThemeDesign, pageThemeWriteAttempts, type PageBlock } from "@/lib/urbis/generate";

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return {
    org,
    actor: { orgId: org.orgId, userId: org.userId, role: org.role } as StudioActor,
    orgName: org.orgName,
    supabase: await createClient(),
  };
}

/** Phase 7: per-user rate limit + per-workspace daily quota. */
async function guard(
  org: OrgContext,
  supabase: Awaited<ReturnType<typeof createClient>>,
  action: string,
  budget: { limit: number; windowMs: number },
  projectId?: string
): Promise<void> {
  const fail = (message: string): never =>
    redirect(projectId
      ? `/dashboard/studio/${projectId}?error=${encodeURIComponent(message)}`
      : `/dashboard/studio?error=${encodeURIComponent(message)}`);
  if (!rateLimitActor(action, org.orgId, org.userId, budget)) fail(RATE_LIMIT_MESSAGE);
  const quota = await checkUrbisQuota(supabase, org);
  if (!quota.allowed) fail(quota.message!);
}
const friendly = (e: { message: string; code?: string }) =>
  classifyStudioError(e) === "migration_missing"
    ? `Urbis AI build project tables not found yet. Apply migration ${STUDIO_MIGRATION_FILE} in Supabase, wait ~30 seconds, then try again.`
    : e.message;
const back = (id: string, done?: string, error?: string) =>
  redirect(`/dashboard/studio/${id}?${done ? `done=${encodeURIComponent(done)}` : `error=${encodeURIComponent(error ?? "Something went wrong.")}`}`);

async function loadProject(supabase: Awaited<ReturnType<typeof createClient>>, actor: StudioActor, id: string) {
  const r = await getProject(supabase, actor.orgId, id);
  if (!r.ok) redirect(`/dashboard/studio?error=${encodeURIComponent(friendly(r.error))}`);
  if (!r.data) redirect("/dashboard/studio?error=Project not found in this workspace.");
  return r.data;
}
async function say(supabase: Awaited<ReturnType<typeof createClient>>, actor: StudioActor,
  projectId: string, content: string, payload?: Record<string, unknown>) {
  const thread = await getOrCreateThread(supabase, actor, projectId);
  if (thread.ok) await appendMessage(supabase, actor, {
    projectId, threadId: thread.data.id, role: "assistant", content, payload,
  }).catch(() => null);
}

/** Phase 2 Plan: brief -> structured sitemap/theme plan for review. */
export async function generatePlanAction(formData: FormData) {
  const { org, actor, orgName, supabase } = await ctx();
  const id = String(formData.get("project_id") ?? "");
  await guard(org, supabase, "studio-generate", RATE_BUDGETS.studioGenerate, id || undefined);
  const project = await loadProject(supabase, actor, id);
  const brief = String(project.brief?.prompt ?? project.goal ?? "");
  if (!brief) back(id, undefined, "This project has no brief to plan from.");
  // orgName is fallback only — a name in the brief (or a [Shop Name]
  // slot filled by the workspace) wins; it must not override the brief.
  const plan = buildSitePlan({ prompt: brief, fallbackName: orgName });
  const saved = await updateProject(supabase, actor, id, {
    plan: { state: "review", schema_version: "1.0", sitePlan: plan as unknown as Record<string, unknown> },
    status: "needs_review",
  });
  if (!saved.ok) back(id, undefined, friendly(saved.error));
  await recordRun(supabase, actor, { projectId: id, kind: "plan", status: "succeeded", provider: "urbis-local" });
  await say(supabase, actor, id,
    `Plan ready for ${plan.businessName}: ${plan.pages.map((p) => p.title).join(", ")} — theme ${plan.theme}. Review the sitemap below, then Approve & build. Assumptions: ${plan.assumptions.join("; ") || "none"}.`,
    { kind: "site_plan", pages: plan.pages.map((p) => p.slug) });
  revalidatePath(`/dashboard/studio/${id}`);
  back(id, "Plan generated — review the sitemap, then Approve & build");
}

/** Phase 2 Build: approved plan -> multi-page draft in existing Pages. */
export async function buildSiteAction(formData: FormData) {
  const { org, actor, orgName, supabase } = await ctx();
  const id = String(formData.get("project_id") ?? "");
  await guard(org, supabase, "studio-generate", RATE_BUDGETS.studioGenerate, id || undefined);
  const project = await loadProject(supabase, actor, id);
  const plan = (project.plan?.sitePlan ?? null) as SitePlan | null;
  if (!plan) back(id, undefined, "Generate and review the plan first.");
  await updateProject(supabase, actor, id, { status: "building" });
  const site = await generateSiteWithLiveImages(plan!, { orgName });
  const issues = validateSite(site.pages.map((p) => ({ slug: p.slug, title: p.title, blocks: p.blocks, seoTitle: p.seoTitle, seoDescription: p.seoDescription })));
  const errors = issues.filter((i) => i.severity === "error");
  if (errors.length) {
    await updateProject(supabase, actor, id, { status: "needs_review" });
    await recordRun(supabase, actor, { projectId: id, kind: "validate", status: "failed", error: errors.map((e) => e.message).join("; ").slice(0, 500) });
    back(id, undefined, `Validation blocked the build: ${errors[0].message}`);
  }
  // Unique slugs per org; rewrite nav to final slugs.
  const base = site.businessName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "site";
  const finalSlug = new Map<string, string>();
  // One query for every candidate slug (no per-page N+1).
  const candidates = site.pages.map((p) =>
    p.slug === "home" ? base : `${base}-${p.slug}`.slice(0, 80));
  const { data: taken } = await supabase.from("pages").select("slug")
    .eq("org_id", actor.orgId).in("slug", candidates);
  const takenSlugs = new Set((taken ?? []).map((r) => String(r.slug)));
  site.pages.forEach((p, i) => {
    let slug = candidates[i];
    while (takenSlugs.has(slug))
      slug = `${slug.slice(0, 74)}-${Math.random().toString(36).slice(2, 6)}`;
    takenSlugs.add(slug);
    finalSlug.set(p.slug, slug);
  });
  const rewriteNav = (blocks: PageBlock[]) => blocks.map((b) => {
    const nav = (b as Record<string, unknown>).navLinks;
    if (!Array.isArray(nav)) return b;
    return { ...b, navLinks: nav.map((n) => {
      const link = n as { label: string; slug: string };
      const slug = finalSlug.get(link.slug) ?? link.slug;
      return { label: link.label, slug, href: `/${slug}` };
    }) };
  });
  const created: { id: string; slug: string; title: string }[] = [];
  for (const p of site.pages) {
    const insertRow: Record<string, unknown> = {
      org_id: actor.orgId, title: `${site.businessName} — ${p.title}`.slice(0, 160),
      slug: finalSlug.get(p.slug), theme: site.theme, blocks: [],
      draft_blocks: rewriteNav(p.blocks),
      draft_design: pageThemeDesign(site.theme, p.design as Record<string, unknown>),
      design: pageThemeDesign(site.theme, p.design as Record<string, unknown>),
      seo_title: p.seoTitle, seo_description: p.seoDescription, is_published: false,
    };
    let data: unknown = null; let error: { message: string } | null = null;
    for (const attempt of pageThemeWriteAttempts(insertRow)) {
      const r = await supabase.from("pages").insert(attempt)
        .select("id, slug, title").single();
      if (!r.error && r.data) { data = r.data; error = null; break; }
      error = r.error;
      if (!isPageThemeConstraintError(error?.message ?? "")) break;
    }
    if (error) {
      await updateProject(supabase, actor, id, { status: "failed" });
      await recordRun(supabase, actor, { projectId: id, kind: "build", status: "failed", error: error.message.slice(0, 500) });
      back(id, undefined, `Build failed creating ${p.title}: ${error.message}. ${created.length} page(s) were created as drafts.`);
    }
    created.push(data as { id: string; slug: string; title: string });
  }
  const snapshot = { pages: site.pages.map((p, i) => ({
    id: created[i].id, slug: created[i].slug, title: created[i].title,
    theme: site.theme, blocks: rewriteNav(p.blocks), design: p.design })) };
  const version = await createVersion(supabase, actor, {
    projectId: id, snapshot, changeSummary: `Built ${created.length}-page draft site`, prompt: plan!.prompt,
  });
  await updateProject(supabase, actor, id, {
    status: "needs_review", page_id: created[0]?.id ?? null,
    artifact_ref: { kind: "website", pages: created },
  });
  await recordRun(supabase, actor, { projectId: id, kind: "build", status: "succeeded", provider: "urbis-local" });
  await say(supabase, actor, id,
    `Draft site built: ${created.map((c) => c.title).join(", ")}. Validation passed (${issues.length} warning(s)). Open the page editor to edit visually, ask me for changes here, then Publish.`,
    { kind: "site_built", pages: created, version: version.ok ? version.data.version_number : null });
  revalidatePath(`/dashboard/studio/${id}`);
  back(id, `Draft site built (${created.length} pages) — review, edit, then Publish`);
}

/** Publish: validate drafts, copy draft -> live for every project page. */
export async function publishSiteAction(formData: FormData) {
  const { org, actor, supabase } = await ctx();
  const id = String(formData.get("project_id") ?? "");
  await guard(org, supabase, "studio-publish", RATE_BUDGETS.studioPublish, id || undefined);
  const project = await loadProject(supabase, actor, id);
  const pages = ((project.artifact_ref?.pages ?? []) as { id: string; slug: string; title: string }[]);
  if (!pages.length) back(id, undefined, "Build the draft site first.");
  // One query for all project pages (no per-page N+1), artifact order kept.
  const { data: pageRows } = await supabase.from("pages").select("*")
    .eq("org_id", actor.orgId).in("id", pages.map((p) => p.id));
  const byId = new Map((pageRows ?? []).map((r) => [String((r as Record<string, unknown>).id), r as Record<string, unknown>]));
  const rows = pages.map((p) => byId.get(p.id)).filter(Boolean) as Record<string, unknown>[];
  const issues = validateSite(rows.map((r) => ({
    slug: String(r.slug), title: String(r.title),
    blocks: (r.draft_blocks ?? r.blocks ?? []) as PageBlock[],
    seoTitle: String(r.seo_title ?? ""), seoDescription: String(r.seo_description ?? ""),
  })));
  const errors = issues.filter((i) => i.severity === "error");
  if (errors.length) back(id, undefined, `Publish blocked by validation: ${errors[0].message}`);
  for (const r of rows) {
    const { error } = await supabase.from("pages").update({
      blocks: r.draft_blocks ?? r.blocks, design: r.draft_design ?? r.design ?? {},
      is_published: true, published_at: new Date().toISOString(),
    }).eq("org_id", actor.orgId).eq("id", r.id as string);
    if (error) back(id, undefined, `Publish failed for ${String(r.title)}: ${error.message}`);
  }
  const version = await createVersion(supabase, actor, {
    projectId: id,
    snapshot: { pages: rows.map((r) => ({ id: r.id, slug: r.slug, title: r.title, theme: r.theme, blocks: r.draft_blocks ?? r.blocks, design: r.draft_design ?? r.design })) },
    changeSummary: "Published site",
  });
  if (version.ok) await supabase.from("builder_projects")
    .update({ published_version_id: version.data.id, status: "published" })
    .eq("org_id", actor.orgId).eq("id", id);
  await recordRun(supabase, actor, { projectId: id, kind: "publish", status: "succeeded" });
  await say(supabase, actor, id, `Published ${rows.length} page(s). They are live under your workspace Pages URLs.`,
    { kind: "site_published", pages: pages.map((p) => p.slug) });
  revalidatePath(`/dashboard/studio/${id}`);
  back(id, "Site published");
}

/** Apply a pending chat edit proposal (preview -> apply, versioned). */
export async function applyProposalAction(formData: FormData) {
  const { actor, supabase } = await ctx();
  const id = String(formData.get("project_id") ?? "");
  const messageId = String(formData.get("message_id") ?? "");
  await loadProject(supabase, actor, id);
  const { data: msg } = await supabase.from("builder_messages").select("*")
    .eq("org_id", actor.orgId).eq("project_id", id).eq("id", messageId).maybeSingle();
  const payload = (msg as { payload?: Record<string, unknown> } | null)?.payload;
  if (!msg || payload?.kind !== "edit_proposal" || payload.state !== "pending")
    back(id, undefined, "That proposal is no longer pending.");
  const pageId = String(payload!.pageId ?? "");
  const proposalPatch: Record<string, unknown> = {
    draft_blocks: payload!.blocks,
    ...(payload!.theme ? { theme: payload!.theme } : {}),
    ...(payload!.design ? { draft_design: payload!.theme
      ? pageThemeDesign(payload!.theme, payload!.design as Record<string, unknown>)
      : payload!.design } : {}),
  };
  let { error } = await supabase.from("pages").update(proposalPatch)
    .eq("org_id", actor.orgId).eq("id", pageId);
  if (error && isPageThemeConstraintError(error.message))
    ({ error } = await supabase.from("pages")
      .update({ ...proposalPatch, theme: dbSafePageTheme(payload!.theme) })
      .eq("org_id", actor.orgId).eq("id", pageId));
  if (error) back(id, undefined, `Could not apply: ${error.message}`);
  await supabase.from("builder_messages").update({ payload: { ...payload, state: "applied" } })
    .eq("org_id", actor.orgId).eq("id", messageId);
  await createVersion(supabase, actor, {
    projectId: id,
    snapshot: { pages: [{ id: pageId, blocks: payload!.blocks, theme: payload!.theme ?? null }] },
    changeSummary: (payload!.summary as string[] | undefined)?.join("; ") ?? "Chat edit",
    prompt: String(payload!.prompt ?? ""),
  });
  await say(supabase, actor, id, "Applied to the draft. Publish when ready, or keep editing.",
    { kind: "edit_applied" });
  revalidatePath(`/dashboard/studio/${id}`);
  back(id, "Change applied to draft");
}

export async function discardProposalAction(formData: FormData) {
  const { actor, supabase } = await ctx();
  const id = String(formData.get("project_id") ?? "");
  const messageId = String(formData.get("message_id") ?? "");
  const { data: msg } = await supabase.from("builder_messages").select("payload")
    .eq("org_id", actor.orgId).eq("project_id", id).eq("id", messageId).maybeSingle();
  const payload = (msg as { payload?: Record<string, unknown> } | null)?.payload;
  if (payload?.kind === "edit_proposal")
    await supabase.from("builder_messages").update({ payload: { ...payload, state: "discarded" } })
      .eq("org_id", actor.orgId).eq("id", messageId);
  revalidatePath(`/dashboard/studio/${id}`);
  back(id, "Proposal discarded — draft unchanged");
}

/** Rollback: restore a version snapshot into page drafts (new version). */
export async function rollbackVersionAction(formData: FormData) {
  const { actor, supabase } = await ctx();
  const id = String(formData.get("project_id") ?? "");
  const versionId = String(formData.get("version_id") ?? "");
  await loadProject(supabase, actor, id);
  const { data: version } = await supabase.from("builder_versions").select("*")
    .eq("org_id", actor.orgId).eq("project_id", id).eq("id", versionId).maybeSingle();
  const snapPages = ((version as { snapshot?: { pages?: Record<string, unknown>[] } } | null)
    ?.snapshot?.pages ?? []);
  if (!version || !snapPages.length) back(id, undefined, "That version has no page snapshot to restore.");
  for (const p of snapPages) {
    if (!p.id || !p.blocks) continue;
    const restorePatch: Record<string, unknown> = {
      draft_blocks: p.blocks, ...(p.theme ? { theme: p.theme } : {}),
      ...(p.design ? { draft_design: p.theme
        ? pageThemeDesign(p.theme, p.design as Record<string, unknown>)
        : p.design } : {}),
    };
    const restored = await supabase.from("pages").update(restorePatch)
      .eq("org_id", actor.orgId).eq("id", p.id as string);
    if (restored.error && isPageThemeConstraintError(restored.error.message))
      await supabase.from("pages")
        .update({ ...restorePatch, theme: dbSafePageTheme(p.theme) })
        .eq("org_id", actor.orgId).eq("id", p.id as string);
  }
  await createVersion(supabase, actor, {
    projectId: id, snapshot: (version as { snapshot: Record<string, unknown> }).snapshot,
    changeSummary: `Rolled back to v${(version as { version_number: number }).version_number}`,
  });
  await say(supabase, actor, id,
    `Draft restored from v${(version as { version_number: number }).version_number}. Publish to make it live.`,
    { kind: "rollback" });
  revalidatePath(`/dashboard/studio/${id}`);
  back(id, "Draft restored from version snapshot");
}
