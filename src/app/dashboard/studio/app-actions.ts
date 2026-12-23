"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { canManage, getOrgContext, type OrgContext } from "@/lib/org";
import { rateLimitActor } from "@/lib/rate-limit";
import { RATE_BUDGETS, RATE_LIMIT_MESSAGE } from "@/lib/hardening";
import { checkUrbisQuota } from "@/lib/urbis-quota";
import { writeFailure } from "@/lib/write-check";

import {
  appendMessage, createVersion, getOrCreateThread, getProject,
  recordRun, updateProject, type StudioActor,
} from "@/lib/studio/projects";
import { classifyStudioError, STUDIO_MIGRATION_FILE } from "@/lib/studio/types";
import {
  planCustomApp, planErrors, planFromProject, type CustomAppPlan,
} from "@/lib/custom-apps/plan";
import {
  appSnapshot, buildDraftModules, clearSampleRecords, loadModulesByIds,
  publishCustomApp, rollbackToSnapshot, seedSampleRecords,
  type AppSnapshotEntity,
} from "@/lib/custom-apps/service";

/**
 * Phase 5 Studio custom-app lifecycle (spec §10 + §18.10):
 * describe → plan (reviewable, nothing created) → build DRAFT modules
 * on the existing custom-modules store → preview/test with sample
 * records in the isolated test environment → explicit Publish
 * (destructive schema changes need the approval tick, never auto) →
 * rollback restores a version snapshot into the draft.
 */

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  // Every custom-app lifecycle action here mutates schema/records
  // (build draft, seed/clear samples, publish, rollback, apply
  // proposal): manager+ only, same gate as the Design tab. RLS
  // blocked most writes for rep/viewer, but sample seeding rides
  // the member-insert record policy and slipped through.
  if (!canManage(org!.role))
    redirect("/dashboard/studio?error=" + encodeURIComponent(
      "Only owners, admins and managers can build or publish custom apps."));
  return {
    org,
    actor: { orgId: org.orgId, userId: org.userId, role: org.role } as StudioActor,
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
const back = (id: string, done?: string, error?: string): never =>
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
const moduleIdsOf = (artifact: Record<string, unknown> | null | undefined) =>
  (artifact?.module_ids ?? {}) as Record<string, string>;

async function savePlan(
  supabase: Awaited<ReturnType<typeof createClient>>, actor: StudioActor,
  id: string, plan: CustomAppPlan, state: string,
  artifact?: Record<string, unknown>
) {
  await updateProject(supabase, actor, id, {
    status: state === "published" ? "published" : "needs_review",
    plan: { state, schema_version: "1.0", customAppPlan: plan },
    ...(artifact ? { artifact_ref: artifact } : {}),
  });
}

/** Brief → reviewable plan. Creates NO modules. */
export async function generateCustomAppPlanAction(formData: FormData) {
  const { org, actor, supabase } = await ctx();
  const id = String(formData.get("project_id") ?? "");
  await guard(org, supabase, "studio-generate", RATE_BUDGETS.studioGenerate, id || undefined);
  const project = await loadProject(supabase, actor, id);
  const brief = String(project.brief?.prompt ?? project.goal ?? "");
  if (!brief) back(id, undefined, "This project has no brief to plan an app from.");
  const plan = planCustomApp(brief);
  const errors = planErrors(plan);
  if (errors.length) back(id, undefined, `Plan failed validation: ${errors[0].message}`);
  await savePlan(supabase, actor, id, plan, "review");
  await recordRun(supabase, actor, { projectId: id, kind: "plan", status: "succeeded", provider: "urbis-local" });
  await say(supabase, actor, id,
    `Plan for “${plan.appName}” ready for review — nothing is created yet. Entities: ${plan.entities.map((e) => `${e.name} (${e.fields.map((f) => f.label).join(", ")})`).join(" · ")}. Assumptions: ${plan.assumptions.join(" ")} Questions: ${plan.questions.join(" ")} Build the draft when the plan looks right, or ask me to add/remove fields here.`,
    { kind: "custom_app_plan", app_key: plan.appKey, entities: plan.entities.map((e) => e.slug) });
  revalidatePath(`/dashboard/studio/${id}`);
  back(id, "App plan generated — review entities, fields, permissions and workflows");
}

/** Approved plan → DRAFT modules (live schema untouched). */
export async function buildCustomAppDraftAction(formData: FormData) {
  const { org, actor, supabase } = await ctx();
  const id = String(formData.get("project_id") ?? "");
  await guard(org, supabase, "studio-generate", RATE_BUDGETS.studioGenerate, id || undefined);
  const project = await loadProject(supabase, actor, id);
  const plan = planFromProject(project.plan) ??
    planCustomApp(String(project.brief?.prompt ?? project.goal ?? ""));
  const built = await buildDraftModules(supabase, actor.orgId, plan);
  if (!built.ok) {
    await recordRun(supabase, actor, { projectId: id, kind: "build", status: "failed", error: built.error.slice(0, 500) });
    back(id, undefined, built.error);
  }
  const moduleIds = built.ok ? built.moduleIds : {};
  const rows = await loadModulesByIds(supabase, actor.orgId, Object.values(moduleIds));
  const version = await createVersion(supabase, actor, {
    projectId: id, snapshot: appSnapshot(plan, rows) as Record<string, unknown>,
    changeSummary: "Built custom-app draft", prompt: plan.purpose,
  });
  await savePlan(supabase, actor, id, plan, "draft", {
    ...project.artifact_ref, kind: "custom_app",
    app_key: plan.appKey, module_ids: moduleIds,
  });
  await recordRun(supabase, actor, { projectId: id, kind: "build", status: "succeeded", provider: "urbis-local" });
  await say(supabase, actor, id,
    `Draft built: ${plan.entities.map((e) => e.name).join(", ")} exist as DRAFT modules — only managers can see them and no live records can be added yet. Seed sample records to preview in test mode, then Publish.`,
    { kind: "custom_app_draft", module_ids: moduleIds, version: version.ok ? version.data.version_number : null });
  revalidatePath(`/dashboard/studio/${id}`);
  revalidatePath("/dashboard/modules");
  back(id, "Custom-app draft built — preview with sample records, then Publish");
}

/** Sample records: isolated test environment, clearly marked. */
export async function seedCustomAppSamplesAction(formData: FormData) {
  const { org, actor, supabase } = await ctx();
  const id = String(formData.get("project_id") ?? "");
  await guard(org, supabase, "studio-generate", RATE_BUDGETS.studioGenerate, id || undefined);
  const project = await loadProject(supabase, actor, id);
  const plan = planFromProject(project.plan);
  const moduleIds = moduleIdsOf(project.artifact_ref);
  if (!plan || !Object.keys(moduleIds).length)
    back(id, undefined, "Build the draft first, then seed sample records.");
  const seeded = await seedSampleRecords(supabase, actor.orgId, actor.userId, plan!, moduleIds);
  if (!seeded.ok) back(id, undefined, seeded.error);
  await say(supabase, actor, id,
    `Seeded ${seeded.ok ? seeded.created : 0} sample records in TEST mode only (marked [Sample]). They never appear in live lists, search or analytics, and never fire workflows. Open a module with “Test mode” to preview; clear them any time.`,
    { kind: "custom_app_samples" });
  revalidatePath(`/dashboard/studio/${id}`);
  back(id, "Sample records seeded in test mode");
}

export async function clearCustomAppSamplesAction(formData: FormData) {
  const { actor, supabase } = await ctx();
  const id = String(formData.get("project_id") ?? "");
  const project = await loadProject(supabase, actor, id);
  const removed = await clearSampleRecords(
    supabase, actor.orgId, Object.values(moduleIdsOf(project.artifact_ref)));
  revalidatePath(`/dashboard/studio/${id}`);
  back(id, `Cleared ${removed} sample record(s)`);
}

/** Explicit Publish. Destructive changes need the approval tick. */
export async function publishCustomAppAction(formData: FormData) {
  const { org, actor, supabase } = await ctx();
  const id = String(formData.get("project_id") ?? "");
  await guard(org, supabase, "studio-publish", RATE_BUDGETS.studioPublish, id || undefined);
  const approvedDestructive = formData.get("approve_destructive") === "on";
  const project = await loadProject(supabase, actor, id);
  const plan = planFromProject(project.plan);
  const moduleIds = moduleIdsOf(project.artifact_ref);
  if (!plan || !Object.keys(moduleIds).length)
    back(id, undefined, "Generate the plan and build the draft before publishing.");
  const result = await publishCustomApp(
    supabase, actor.orgId, plan!, moduleIds, approvedDestructive);
  if (!result.ok) {
    await recordRun(supabase, actor, { projectId: id, kind: "publish", status: "failed", error: result.error.slice(0, 500) });
    await say(supabase, actor, id, result.error, { kind: "custom_app_publish_blocked" });
    back(id, undefined, result.error);
  }
  const data = result.ok ? result.data : null;
  const rows = await loadModulesByIds(supabase, actor.orgId, Object.values(moduleIds));
  const version = await createVersion(supabase, actor, {
    projectId: id, snapshot: appSnapshot(plan!, rows) as Record<string, unknown>,
    changeSummary: `Published ${plan!.appName}`,
  });
  let linkNote = "";
  if (version.ok) {
    const linked = await supabase.from("builder_projects")
      .update({ published_version_id: version.data.id })
      .eq("org_id", actor.orgId).eq("id", id).select("id");
    if (writeFailure(linked, "link"))
      linkNote = " The project’s published-version link could not be saved — the app itself is live; republish to relink.";
  }
  await savePlan(supabase, actor, id, plan!, "published");
  await recordRun(supabase, actor, { projectId: id, kind: "publish", status: "succeeded" });
  await say(supabase, actor, id,
    `Published “${plan!.appName}”: ${data!.published.map((p) => `${p.name} v${p.version}`).join(", ")} are live under Custom modules, global search, Automation triggers (custom_record.created), Reports analytics and Urbis tools — each permission-filtered.${data!.archived.length ? ` Archived (not deleted): ${data!.archived.join(", ")}.` : ""}${data!.workflowsInstalled.length ? ` Suggested workflows installed INACTIVE for your review in Automation: ${data!.workflowsInstalled.join(", ")}.` : ""} Sample records stay in test mode only.`,
    { kind: "custom_app_published", changes: data!.changes });
  revalidatePath(`/dashboard/studio/${id}`);
  revalidatePath("/dashboard/modules");
  back(id, `Custom app published — ${data!.published.map((p) => p.name).join(", ")} live.${linkNote}`);
}

/** Rollback: version snapshot → draft (publish gate still applies). */
export async function rollbackCustomAppAction(formData: FormData) {
  const { actor, supabase } = await ctx();
  const id = String(formData.get("project_id") ?? "");
  const versionId = String(formData.get("version_id") ?? "");
  const project = await loadProject(supabase, actor, id);
  const { data: version } = await supabase.from("builder_versions").select("*")
    .eq("org_id", actor.orgId).eq("project_id", id).eq("id", versionId).maybeSingle();
  const snapshot = (version as {
    snapshot?: { customApp?: { appName: string; appKey: string; purpose?: string; entities: AppSnapshotEntity[] } };
    version_number?: number;
  } | null)?.snapshot?.customApp;
  if (!version || !snapshot?.entities?.length)
    back(id, undefined, "That version has no custom-app snapshot to restore.");
  const rolled = await rollbackToSnapshot(supabase, actor.orgId, snapshot!);
  if (!rolled.ok) back(id, undefined, rolled.error);
  const plan = rolled.ok ? rolled.plan : planFromProject(project.plan)!;
  const moduleIds = rolled.ok ? rolled.moduleIds : {};
  await createVersion(supabase, actor, {
    projectId: id,
    snapshot: (version as { snapshot: Record<string, unknown> }).snapshot,
    changeSummary: `Rolled back draft to v${(version as { version_number: number }).version_number}`,
  });
  await savePlan(supabase, actor, id, plan, "draft", {
    ...project.artifact_ref, kind: "custom_app",
    app_key: plan.appKey, module_ids: moduleIds,
  });
  await say(supabase, actor, id,
    `Draft restored from v${(version as { version_number: number }).version_number}. The live app is unchanged — Publish to make the rollback live (destructive differences still need your explicit approval).`,
    { kind: "custom_app_rollback" });
  revalidatePath(`/dashboard/studio/${id}`);
  back(id, "Draft restored from version snapshot — Publish to apply");
}

/** Apply a pending chat-edit proposal to the plan + draft modules. */
export async function applyAppProposalAction(formData: FormData) {
  const { actor, supabase } = await ctx();
  const id = String(formData.get("project_id") ?? "");
  const messageId = String(formData.get("message_id") ?? "");
  const project = await loadProject(supabase, actor, id);
  const { data: msg } = await supabase.from("builder_messages").select("*")
    .eq("org_id", actor.orgId).eq("project_id", id).eq("id", messageId).maybeSingle();
  const payload = (msg as { payload?: Record<string, unknown> } | null)?.payload;
  if (!msg || payload?.kind !== "custom_app_edit_proposal" || payload.state !== "pending")
    back(id, undefined, "That proposal is no longer pending.");
  const plan = payload!.plan as CustomAppPlan;
  const errors = planErrors(plan);
  if (errors.length) back(id, undefined, `Proposal is invalid: ${errors[0].message}`);
  // Atomic claim first: only the caller that flips pending -> applied
  // may build, so a double-click / retry cannot double-apply.
  const claim = await supabase.from("builder_messages")
    .update({ payload: { ...payload, state: "applied" } })
    .eq("org_id", actor.orgId).eq("project_id", id).eq("id", messageId)
    .eq("payload->>state", "pending")
    .select("id");
  if (writeFailure(claim, "Could not claim the proposal"))
    back(id, undefined, "That proposal is no longer pending — it was already applied or discarded.");
  const releaseClaim = async () => {
    await supabase.from("builder_messages")
      .update({ payload: { ...payload, state: "pending" } })
      .eq("org_id", actor.orgId).eq("id", messageId)
      .eq("payload->>state", "applied").select("id")
      .then((r) => r, () => ({ data: null }));
  };
  const moduleIds = moduleIdsOf(project.artifact_ref);
  let nextModuleIds = moduleIds;
  if (Object.keys(moduleIds).length) {
    const built = await buildDraftModules(supabase, actor.orgId, plan);
    if (!built.ok) { await releaseClaim(); back(id, undefined, built.error); }
    nextModuleIds = built.ok ? built.moduleIds : moduleIds;
  }
  const rows = await loadModulesByIds(supabase, actor.orgId, Object.values(nextModuleIds));
  await createVersion(supabase, actor, {
    projectId: id, snapshot: appSnapshot(plan, rows) as Record<string, unknown>,
    changeSummary: (payload!.summary as string[] | undefined)?.join("; ") ?? "Custom-app chat edit",
    prompt: String(payload!.prompt ?? ""),
  });
  await savePlan(supabase, actor, id, plan, "draft", {
    ...project.artifact_ref, kind: "custom_app",
    app_key: plan.appKey, module_ids: nextModuleIds,
  });
  await say(supabase, actor, id,
    "Applied to the app draft. The live app is unchanged until you Publish.",
    { kind: "custom_app_edit_applied" });
  revalidatePath(`/dashboard/studio/${id}`);
  back(id, "Change applied to custom-app draft");
}

export async function discardAppProposalAction(formData: FormData) {
  const { actor, supabase } = await ctx();
  const id = String(formData.get("project_id") ?? "");
  const messageId = String(formData.get("message_id") ?? "");
  const { data: msg } = await supabase.from("builder_messages").select("payload")
    .eq("org_id", actor.orgId).eq("project_id", id).eq("id", messageId).maybeSingle();
  const payload = (msg as { payload?: Record<string, unknown> } | null)?.payload;
  if (payload?.kind !== "custom_app_edit_proposal" || payload.state !== "pending")
    back(id, undefined, "That proposal is no longer pending — nothing was discarded.");
  const discarded = await supabase.from("builder_messages")
    .update({ payload: { ...payload, state: "discarded" } })
    .eq("org_id", actor.orgId).eq("project_id", id).eq("id", messageId)
    .eq("payload->>state", "pending")
    .select("id");
  const discardFailure = writeFailure(discarded, "Could not discard the proposal");
  if (discardFailure) back(id, undefined, discardFailure);
  revalidatePath(`/dashboard/studio/${id}`);
  back(id, "Proposal discarded — app draft unchanged");
}
