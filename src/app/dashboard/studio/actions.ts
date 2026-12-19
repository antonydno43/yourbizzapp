"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, type OrgContext } from "@/lib/org";
import { rateLimitActor } from "@/lib/rate-limit";
import { RATE_BUDGETS, RATE_LIMIT_MESSAGE } from "@/lib/hardening";
import { checkUrbisQuota } from "@/lib/urbis-quota";

import {
  appendFollowUp,
  appendMessage,
  createProjectFromBrief,
  deleteProject,
  getOrCreateThread,
  getProject,
  recordRun,
  updateProject,
  type StudioActor,
} from "@/lib/studio/projects";
import { applyEditIntent } from "@/lib/urbis/edit-intents";
import { applyFormEditIntent } from "@/lib/forms/edit-intents";
import { draftFieldsOf, formIdFromArtifact, loadForm } from "@/lib/forms/publish";
import { applyAppEditIntent, planFromProject } from "@/lib/custom-apps/plan";
import type { PageBlock } from "@/lib/urbis/generate";
import {
  classifyStudioError,
  detectContinuationIntent,
  STUDIO_MIGRATION_FILE,
  PROJECT_TYPES,
  type ProjectType,
} from "@/lib/studio/types";

async function ctx(): Promise<{ org: OrgContext; actor: StudioActor; orgName: string; supabase: Awaited<ReturnType<typeof createClient>> }> {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return {
    org,
    actor: { orgId: org.orgId, userId: org.userId, role: org.role },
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

function friendly(error: { message: string; code?: string }): string {
  return classifyStudioError(error) === "migration_missing"
    ? `Studio tables not found yet. Apply migration ${STUDIO_MIGRATION_FILE} in Supabase, wait ~30 seconds, then try again.`
    : error.message;
}

export async function createStudioProject(formData: FormData) {
  const { org, actor, orgName, supabase } = await ctx();
  await guard(org, supabase, "studio-generate", RATE_BUDGETS.studioGenerate);
  const brief = String(formData.get("brief") ?? "").trim();
  const typeRaw = String(formData.get("type") ?? "");
  const type = (PROJECT_TYPES as readonly string[]).includes(typeRaw)
    ? (typeRaw as ProjectType)
    : undefined;
  const result = await createProjectFromBrief(supabase, actor, {
    brief,
    orgName,
    type,
  });
  if (!result.ok)
    redirect(`/dashboard/studio?error=${encodeURIComponent(friendly(result.error))}`);
  revalidatePath("/dashboard/studio");
  redirect(`/dashboard/studio/${result.data.id}?done=Project created — brief saved`);
}

export async function sendStudioMessage(formData: FormData) {
  const { org, actor, supabase } = await ctx();
  const projectId = String(formData.get("project_id") ?? "");
  const content = String(formData.get("content") ?? "").trim().slice(0, 4000);
  await guard(org, supabase, "studio-message", RATE_BUDGETS.studioMessage, projectId || undefined);
  if (!projectId || !content)
    redirect(`/dashboard/studio/${projectId}?error=${encodeURIComponent("Type a message first.")}`);

  const projectResult = await getProject(supabase, actor.orgId, projectId);
  if (!projectResult.ok)
    redirect(`/dashboard/studio?error=${encodeURIComponent(friendly(projectResult.error))}`);
  const project = projectResult.data;
  if (!project) redirect("/dashboard/studio?error=Project not found in this workspace.");

  const threadResult = await getOrCreateThread(supabase, actor, projectId);
  if (!threadResult.ok)
    redirect(`/dashboard/studio/${projectId}?error=${encodeURIComponent(friendly(threadResult.error))}`);

  const saved = await appendFollowUp(
    supabase,
    actor,
    project,
    threadResult.data.id,
    content
  );
  if (!saved.ok)
    redirect(`/dashboard/studio/${projectId}?error=${encodeURIComponent(friendly(saved.error))}`);

  const intent = detectContinuationIntent(content);
  // Follow-up edits act on THIS project's linked page draft: parse the edit
  // intent against current blocks and store a preview proposal. Nothing is
  // written to the page until the user taps Apply.
  let proposalMade = false;
  if (project.page_id) {
    const { data: page } = await supabase.from("pages")
      .select("id, draft_blocks, blocks, theme").eq("org_id", actor.orgId)
      .eq("id", project.page_id).maybeSingle();
    const blocks = ((page?.draft_blocks ?? page?.blocks ?? []) as PageBlock[]);
    if (page && blocks.length) {
      const result = applyEditIntent(blocks, content);
      if (result.needsClarification) {
        await appendMessage(supabase, actor, {
          projectId, threadId: threadResult.data.id, role: "assistant",
          content: result.needsClarification,
          payload: { kind: "clarification", prompt: content },
        });
        proposalMade = true;
      } else if (result.summary.length) {
        await appendMessage(supabase, actor, {
          projectId, threadId: threadResult.data.id, role: "assistant",
          content: `Proposed change: ${result.summary.join("; ")}. Apply it to the draft, or discard.`,
          payload: { kind: "edit_proposal", state: "pending", pageId: page.id,
            blocks: result.blocks, summary: result.summary,
            theme: result.theme ?? null, design: result.design ?? null, prompt: content },
        });
        await recordRun(supabase, actor, { projectId, kind: "edit", status: "succeeded", provider: "urbis-local" });
        proposalMade = true;
      }
    }
  }
  // Form projects: follow-up edits act on the linked form DRAFT as a
  // preview proposal (apply writes draft_fields; publish is separate).
  const formId = formIdFromArtifact(project.artifact_ref);
  if (!proposalMade && formId) {
    const loaded = await loadForm(supabase, actor.orgId, formId);
    if (loaded.ok && loaded.data) {
      const result = applyFormEditIntent(draftFieldsOf(loaded.data), content);
      if (result.needsClarification) {
        await appendMessage(supabase, actor, {
          projectId, threadId: threadResult.data.id, role: "assistant",
          content: result.needsClarification,
          payload: { kind: "clarification", prompt: content },
        });
        proposalMade = true;
      } else if (result.summary.length) {
        await appendMessage(supabase, actor, {
          projectId, threadId: threadResult.data.id, role: "assistant",
          content: `Proposed form change: ${result.summary.join("; ")}. Apply it to the draft, or discard. The live form does not change until you Publish.`,
          payload: { kind: "form_edit_proposal", state: "pending", formId,
            fields: result.fields, summary: result.summary, prompt: content },
        });
        await recordRun(supabase, actor, { projectId, kind: "edit", status: "succeeded", provider: "urbis-local" });
        proposalMade = true;
      }
    }
  }
  // Custom-app projects: follow-up edits act on the app PLAN as a
  // preview proposal (apply writes the draft modules; publish is
  // separate and destructive changes need explicit approval there).
  const appPlan = planFromProject(project.plan);
  if (!proposalMade && appPlan) {
    const result = applyAppEditIntent(appPlan, content);
    if ("clarification" in result) {
      await appendMessage(supabase, actor, {
        projectId, threadId: threadResult.data.id, role: "assistant",
        content: result.clarification,
        payload: { kind: "clarification", prompt: content },
      });
    } else {
      await appendMessage(supabase, actor, {
        projectId, threadId: threadResult.data.id, role: "assistant",
        content: `Proposed app change: ${result.summary.join("; ")}. Apply it to the draft, or discard. The live app does not change until you Publish.`,
        payload: { kind: "custom_app_edit_proposal", state: "pending",
          plan: result.plan, summary: result.summary, prompt: content },
      });
      await recordRun(supabase, actor, { projectId, kind: "edit", status: "succeeded", provider: "urbis-local" });
    }
    proposalMade = true;
  }
  if (!proposalMade) {
    await appendMessage(supabase, actor, {
      projectId,
      threadId: threadResult.data.id,
      role: "assistant",
      content: project.page_id
        ? "I could not turn that into a page change. Try e.g. \"add another button that opens WhatsApp\", \"change the heading to …\", \"add a pricing section\", or use the visual editor."
        : formId
          ? "I could not turn that into a form change. Try e.g. \"add a budget field\", \"remove the message field\", \"make phone required\", or use the Forms builder."
          : project.type === "form"
            ? "Saved to this project's history. Generate the form draft above, then follow-up edits will apply to it."
            : "Saved to this project's history. Generate the plan and build the draft above, then follow-up edits will apply to it.",
      payload: { kind: "continuation_ack", intent: intent.kind, artifact: intent.artifact },
    });
  }
  revalidatePath(`/dashboard/studio/${projectId}`);
  redirect(`/dashboard/studio/${projectId}?done=Message saved to project history`);
}

export async function archiveStudioProject(formData: FormData) {
  const { actor, supabase } = await ctx();
  const projectId = String(formData.get("project_id") ?? "");
  const result = await updateProject(supabase, actor, projectId, {
    status: "archived",
  });
  if (!result.ok)
    redirect(`/dashboard/studio/${projectId}?error=${encodeURIComponent(friendly(result.error))}`);
  revalidatePath("/dashboard/studio");
  redirect("/dashboard/studio?done=Project archived");
}

export async function deleteStudioProject(formData: FormData) {
  const { actor, supabase } = await ctx();
  const projectId = String(formData.get("project_id") ?? "");
  const result = await deleteProject(supabase, actor, projectId);
  if (!result.ok)
    redirect(`/dashboard/studio/${projectId}?error=${encodeURIComponent(friendly(result.error))}`);
  revalidatePath("/dashboard/studio");
  redirect("/dashboard/studio?done=Project deleted");
}
