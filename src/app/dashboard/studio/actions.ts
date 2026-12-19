"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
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
import type { PageBlock } from "@/lib/urbis/generate";
import {
  classifyStudioError,
  detectContinuationIntent,
  STUDIO_MIGRATION_FILE,
  PROJECT_TYPES,
  type ProjectType,
} from "@/lib/studio/types";

async function ctx(): Promise<{ actor: StudioActor; orgName: string; supabase: Awaited<ReturnType<typeof createClient>> }> {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return {
    actor: { orgId: org.orgId, userId: org.userId, role: org.role },
    orgName: org.orgName,
    supabase: await createClient(),
  };
}

function friendly(error: { message: string; code?: string }): string {
  return classifyStudioError(error) === "migration_missing"
    ? `Studio tables not found yet. Apply migration ${STUDIO_MIGRATION_FILE} in Supabase, wait ~30 seconds, then try again.`
    : error.message;
}

export async function createStudioProject(formData: FormData) {
  const { actor, orgName, supabase } = await ctx();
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
  const { actor, supabase } = await ctx();
  const projectId = String(formData.get("project_id") ?? "");
  const content = String(formData.get("content") ?? "").trim();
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
  if (!proposalMade) {
    await appendMessage(supabase, actor, {
      projectId,
      threadId: threadResult.data.id,
      role: "assistant",
      content: project.page_id
        ? "I could not turn that into a page change. Try e.g. \"add another button that opens WhatsApp\", \"change the heading to …\", \"add a pricing section\", or use the visual editor."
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
