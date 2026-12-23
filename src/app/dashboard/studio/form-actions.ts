"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, type OrgContext } from "@/lib/org";
import { rateLimitActor } from "@/lib/rate-limit";
import { RATE_BUDGETS, RATE_LIMIT_MESSAGE } from "@/lib/hardening";
import { checkUrbisQuota } from "@/lib/urbis-quota";
import { writeFailure } from "@/lib/write-check";

import {
  appendMessage, createVersion, getOrCreateThread, getProject,
  recordRun, updateProject, type StudioActor,
} from "@/lib/studio/projects";
import { classifyStudioError, STUDIO_MIGRATION_FILE } from "@/lib/studio/types";
import { buildAiFormDraft } from "@/lib/forms/generate-draft";
import { mappingSummary } from "@/lib/forms/schema";
import { formErrors } from "@/lib/forms/validate";
import {
  formIdFromArtifact as formIdOf, insertDraftForm, loadForm, publishForm,
} from "@/lib/forms/publish";
import type { FormField } from "@/lib/form-fields";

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
const back = (id: string, done?: string, error?: string): never =>
  redirect(`/dashboard/studio/${id}?${done ? `done=${encodeURIComponent(done)}` : `error=${encodeURIComponent(error ?? "Something went wrong.")}`}`);
const slugify = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "form";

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
/**
 * Phase 3: brief → AI form DRAFT in the existing Forms module, owned by
 * this Studio project/thread. Generation never publishes: the form is
 * created status=draft/is_active=false (or, on regenerate, only its
 * draft_fields change) and a human reviews → Publish.
 */
export async function generateFormDraftAction(formData: FormData) {
  const { org, actor, supabase } = await ctx();
  const id = String(formData.get("project_id") ?? "");
  await guard(org, supabase, "studio-generate", RATE_BUDGETS.studioGenerate, id || undefined);
  const project = await loadProject(supabase, actor, id);
  const brief = String(project.brief?.prompt ?? project.goal ?? "");
  if (!brief) back(id, undefined, "This project has no brief to generate a form from.");
  const draft = buildAiFormDraft(brief);
  const errors = formErrors(draft.issues);
  if (errors.length) {
    await recordRun(supabase, actor, { projectId: id, kind: "validate", status: "failed", error: errors.map((e) => e.message).join("; ").slice(0, 500) });
    back(id, undefined, `Generated draft failed validation: ${errors[0].message}`);
  }

  const existingFormId = formIdOf(project.artifact_ref);
  let formId = existingFormId;
  let slug = typeof project.artifact_ref?.slug === "string" ? project.artifact_ref.slug : "";
  if (existingFormId) {
    const loaded = await loadForm(supabase, actor.orgId, existingFormId);
    if (!loaded.ok) back(id, undefined, loaded.error);
    const existingForm = loaded.ok ? loaded.data : null;
    if (existingForm) {
      const updated = await supabase.from("web_forms").update({
        draft_fields: draft.fields,
        draft_settings: draft.settings,
        headline: draft.headline,
        success_message: draft.successMessage,
        theme: draft.theme,
      }).eq("org_id", actor.orgId).eq("id", existingFormId).select("id");
      const updateFailure = writeFailure(updated, "Could not update the form draft");
      if (updateFailure) back(id, undefined, updateFailure);
      slug = existingForm.slug;
    } else {
      formId = null;
    }
  }
  if (!formId) {
    slug = `${slugify(draft.name)}-${Math.random().toString(36).slice(2, 6)}`;
    const inserted = await insertDraftForm(supabase, actor.orgId, {
      name: draft.name, slug, headline: draft.headline,
      fields: draft.fields, theme: draft.theme,
      successMessage: draft.successMessage, description: draft.description,
      settings: draft.settings,
    });
    if (!inserted.ok) back(id, undefined, `Could not create the form draft: ${inserted.error}`);
    formId = inserted.ok ? inserted.data.id : null;
  }

  const version = await createVersion(supabase, actor, {
    projectId: id,
    snapshot: { form: { id: formId, slug, name: draft.name, fields: draft.fields, settings: draft.settings } },
    changeSummary: existingFormId ? "Regenerated form draft" : "Generated form draft",
    prompt: brief,
  });
  await updateProject(supabase, actor, id, {
    status: "needs_review",
    plan: {
      state: "review", schema_version: "1.0",
      formPlan: {
        name: draft.name, purpose: draft.purpose,
        fields: draft.fields.map((f) => f.label),
        mapping: mappingSummary(draft.fields, draft.settings.crmMapping),
        assumptions: draft.assumptions,
      },
    },
    artifact_ref: { ...project.artifact_ref, kind: "form", form_id: formId, slug },
  });
  await recordRun(supabase, actor, { projectId: id, kind: "build", status: "succeeded", provider: "urbis-local" });
  await say(supabase, actor, id,
    `Form draft "${draft.name}" ready for review — it is NOT published. Fields: ${draft.fields.map((f) => f.label).join(", ")}. ${draft.assumptions.join(". ")}. Preview below, edit in the Forms builder or ask me to add/remove fields here, then Publish.`,
    { kind: "form_draft", form_id: formId, slug, version: version.ok ? version.data.version_number : null });
  revalidatePath(`/dashboard/studio/${id}`);
  back(id, "Form draft generated — review the preview, then Publish");
}

/** Approve → publish the project's form (validation + version snapshot). */
export async function publishStudioFormAction(formData: FormData) {
  const { org, actor, supabase } = await ctx();
  const id = String(formData.get("project_id") ?? "");
  await guard(org, supabase, "studio-publish", RATE_BUDGETS.studioPublish, id || undefined);
  const project = await loadProject(supabase, actor, id);
  const formId = formIdOf(project.artifact_ref);
  if (!formId) back(id, undefined, "Generate the form draft first.");
  const result = await publishForm(supabase, actor, formId!, "Published from Urbis AI build project");
  if (!result.ok) {
    await recordRun(supabase, actor, { projectId: id, kind: "publish", status: "failed", error: result.error.slice(0, 500) });
    back(id, undefined, result.error);
  }
  const published = result.ok ? result.data : back(id, undefined, "Publish failed.");
  await createVersion(supabase, actor, {
    projectId: id,
    snapshot: { form: { id: formId, slug: published.form.slug, version: published.versionNumber } },
    changeSummary: `Published form v${published.versionNumber}`,
  });
  await updateProject(supabase, actor, id, { status: "published" });
  await recordRun(supabase, actor, { projectId: id, kind: "publish", status: "succeeded" });
  await say(supabase, actor, id,
    `Published form v${published.versionNumber}. It is live at /f/${published.form.slug} — submissions create/update CRM leads via the reviewed mapping, stored against v${published.versionNumber}.`,
    { kind: "form_published", form_id: formId, slug: published.form.slug, version: published.versionNumber });
  revalidatePath(`/dashboard/studio/${id}`);
  back(id, `Form published (v${published.versionNumber}) — public link is live`);
}

/** Apply a pending form chat-edit proposal to the draft (not live). */
export async function applyFormProposalAction(formData: FormData) {
  const { actor, supabase } = await ctx();
  const id = String(formData.get("project_id") ?? "");
  const messageId = String(formData.get("message_id") ?? "");
  await loadProject(supabase, actor, id);
  const { data: msg } = await supabase.from("builder_messages").select("*")
    .eq("org_id", actor.orgId).eq("project_id", id).eq("id", messageId).maybeSingle();
  const payload = (msg as { payload?: Record<string, unknown> } | null)?.payload;
  if (!msg || payload?.kind !== "form_edit_proposal" || payload.state !== "pending")
    back(id, undefined, "That proposal is no longer pending.");
  const formId = String(payload!.formId ?? "");
  const fields = payload!.fields as FormField[];
  // Atomic claim first: only the caller that flips pending -> applied
  // (matching the exact prior state) may apply, so a double-click /
  // retry cannot apply twice or create duplicate versions.
  const claim = await supabase.from("builder_messages")
    .update({ payload: { ...payload, state: "applied" } })
    .eq("org_id", actor.orgId).eq("project_id", id).eq("id", messageId)
    .eq("payload->>state", "pending")
    .select("id");
  if (writeFailure(claim, "Could not claim the proposal"))
    back(id, undefined, "That proposal is no longer pending — it was already applied or discarded.");
  const updated = await supabase.from("web_forms")
    .update({ draft_fields: fields })
    .eq("org_id", actor.orgId).eq("id", formId).select("id");
  const applyFailure = writeFailure(updated, "Could not apply");
  if (applyFailure) {
    // Release the claim (guarded) so the proposal can be retried.
    await supabase.from("builder_messages")
      .update({ payload: { ...payload, state: "pending" } })
      .eq("org_id", actor.orgId).eq("id", messageId)
      .eq("payload->>state", "applied").select("id")
      .then((r) => r, () => ({ data: null }));
    back(id, undefined, `${applyFailure}. If the forms-versions migration is not applied yet, edit in the Forms builder instead.`);
  }
  await createVersion(supabase, actor, {
    projectId: id,
    snapshot: { form: { id: formId, fields } },
    changeSummary: (payload!.summary as string[] | undefined)?.join("; ") ?? "Form chat edit",
    prompt: String(payload!.prompt ?? ""),
  });
  await say(supabase, actor, id, "Applied to the form draft. Publish when ready, or keep editing.",
    { kind: "form_edit_applied" });
  revalidatePath(`/dashboard/studio/${id}`);
  back(id, "Change applied to form draft");
}

export async function discardFormProposalAction(formData: FormData) {
  const { actor, supabase } = await ctx();
  const id = String(formData.get("project_id") ?? "");
  const messageId = String(formData.get("message_id") ?? "");
  const { data: msg } = await supabase.from("builder_messages").select("payload")
    .eq("org_id", actor.orgId).eq("project_id", id).eq("id", messageId).maybeSingle();
  const payload = (msg as { payload?: Record<string, unknown> } | null)?.payload;
  if (payload?.kind !== "form_edit_proposal" || payload.state !== "pending")
    back(id, undefined, "That proposal is no longer pending — nothing was discarded.");
  const discarded = await supabase.from("builder_messages")
    .update({ payload: { ...payload, state: "discarded" } })
    .eq("org_id", actor.orgId).eq("project_id", id).eq("id", messageId)
    .eq("payload->>state", "pending")
    .select("id");
  const discardFailure = writeFailure(discarded, "Could not discard the proposal");
  if (discardFailure) back(id, undefined, discardFailure);
  revalidatePath(`/dashboard/studio/${id}`);
  back(id, "Proposal discarded — form draft unchanged");
}
