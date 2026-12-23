"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, type OrgContext } from "@/lib/org";
import { rateLimitActor } from "@/lib/rate-limit";
import { RATE_BUDGETS, RATE_LIMIT_MESSAGE } from "@/lib/hardening";
import { checkUrbisQuota } from "@/lib/urbis-quota";
import { titleValidationError } from "@/lib/title-validation";

import {
  appendFollowUp,
  appendMessage,
  createProjectFromBrief,
  deleteProject,
  getOrCreateThread,
  getProject,
  loadContinuationContext,
  recordRun,
  updateProject,
  type StudioActor,
} from "@/lib/studio/projects";
import { applyContinuationEdit, requirementsFromContext } from "@/lib/studio/continuation";
import { applyFormEditIntent } from "@/lib/forms/edit-intents";
import { draftFieldsOf, formIdFromArtifact, loadForm } from "@/lib/forms/publish";
import { applyAppEditIntent, planFromProject } from "@/lib/custom-apps/plan";
import type { PageBlock } from "@/lib/urbis/generate";
import {
  applyProposalAction, buildSiteAction, generatePlanAction,
} from "./build-actions";
import { applyFormProposalAction } from "./form-actions";
import { applyAppProposalAction } from "./app-actions";
import {
  classifyStudioError,
  detectContinuationIntent,
  resolveContinuationAction,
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
    ? `Urbis AI build project tables not found yet. Apply migration ${STUDIO_MIGRATION_FILE} in Supabase, wait ~30 seconds, then try again.`
    : error.message;
}

export async function createStudioProject(formData: FormData) {
  const { org, actor, orgName, supabase } = await ctx();
  await guard(org, supabase, "studio-generate", RATE_BUDGETS.studioGenerate);
  const brief = String(formData.get("brief") ?? "").trim();
  const invalidBrief = titleValidationError(brief, "brief describing what to build");
  if (invalidBrief)
    redirect(`/dashboard/ai?error=${encodeURIComponent(invalidBrief)}#projects`);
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
    redirect(`/dashboard/ai?error=${encodeURIComponent(friendly(result.error))}#projects`);
  revalidatePath("/dashboard/ai");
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
  // State machine BEFORE edit intents: "ok build it" / "yes" /
  // "continue" resume the project lifecycle — pending proposal ->
  // apply it; plan in review -> build; no plan -> generate the plan.
  // These actions redirect on completion (throwing), so nothing below
  // runs for them.
  if (intent.kind === "build" || intent.kind === "continue") {
    const { data: recent } = await supabase.from("builder_messages")
      .select("id, payload").eq("org_id", actor.orgId)
      .eq("project_id", projectId).eq("role", "assistant")
      .order("sequence", { ascending: false }).limit(20);
    const pending = (recent ?? []).find((m) => {
      const payload = (m as { payload?: Record<string, unknown> }).payload;
      return payload?.state === "pending" &&
        ["edit_proposal", "form_edit_proposal", "custom_app_edit_proposal"]
          .includes(String(payload.kind));
    }) as { id: string; payload: Record<string, unknown> } | undefined;
    const planState = String(project.plan?.state ?? "");
    const hasPlan = Boolean(project.plan?.sitePlan);
    const action = resolveContinuationAction(content, {
      hasPlan,
      planInReview: planState === "review",
      hasPendingProposal: Boolean(pending),
      hasBuiltArtifact: Boolean(project.page_id) ||
        Boolean((project.artifact_ref as Record<string, unknown> | null)?.pages),
    });
    const fd = (extra: Record<string, string> = {}) => {
      const data = new FormData();
      data.set("project_id", projectId);
      for (const [k, v] of Object.entries(extra)) data.set(k, v);
      return data;
    };
    if (action === "apply_proposal" && pending) {
      const kind = String(pending.payload.kind);
      if (kind === "form_edit_proposal")
        await applyFormProposalAction(fd({ message_id: pending.id }));
      else if (kind === "custom_app_edit_proposal")
        await applyAppProposalAction(fd({ message_id: pending.id }));
      else await applyProposalAction(fd({ message_id: pending.id }));
    }
    if ((action === "build" || action === "generate_plan") &&
        (project.type === "website" || project.type === "mixed")) {
      if (action === "generate_plan") await generatePlanAction(fd());
      else await buildSiteAction(fd());
    }
    if (action === "already_built") {
      await appendMessage(supabase, actor, {
        projectId, threadId: threadResult.data.id, role: "assistant",
        content: "Already built — the draft is ready above. Ask for a change (e.g. \"change the heading to …\"), or Publish when you are happy.",
        payload: { kind: "continuation_ack", intent: intent.kind, action },
      });
      revalidatePath(`/dashboard/studio/${projectId}`);
      redirect(`/dashboard/studio/${projectId}?done=${encodeURIComponent("Already built — draft is ready")}`);
    }
  }
  // Phase 6 continuation: load the full context package (brief, plan,
  // rolling summary, recent turns, current draft + draft_version) so
  // follow-ups resolve against retained requirements, and run the ONE
  // unified edit path the editor chat uses — multi-clause split,
  // pageTitle rename, real phone/email, custom modules, page slugs.
  // Nothing is written to the page until the user taps Apply; the
  // proposal carries its base fingerprint/version for the apply-time
  // concurrency guard.
  const contextResult = await loadContinuationContext(supabase, actor.orgId, projectId);
  const context = contextResult.ok ? contextResult.data : null;
  const requirements = requirementsFromContext(context, content);
  let proposalMade = false;
  let pageEditFailure: string | null = null;
  if (project.page_id) {
    const blocks = ((context?.pageBlocks ?? []) as PageBlock[]);
    if (blocks.length) {
      const [{ data: modules }, { data: siblings }, { data: orgRow }] =
        await Promise.all([
          supabase.from("custom_modules").select("name, slug, status")
            .eq("org_id", actor.orgId).order("name").limit(100)
            .then((r) => r, () => ({ data: null })),
          supabase.from("pages").select("slug").eq("org_id", actor.orgId)
            .limit(100).then((r) => r, () => ({ data: null })),
          supabase.from("organizations").select("settings")
            .eq("id", actor.orgId).maybeSingle()
            .then((r) => r, () => ({ data: null })),
        ]);
      const settings = ((orgRow as { settings?: Record<string, unknown> } | null)
        ?.settings ?? {}) as Record<string, unknown>;
      const setting = (k: string) =>
        typeof settings[k] === "string" && settings[k] ? String(settings[k]) : undefined;
      const result = applyContinuationEdit(blocks, content, {
        context, requirements,
        baseDraftVersion: context?.pageDraftVersion ?? null,
        theme: context?.pageTheme ?? undefined,
        options: {
          pageTitle: context?.pageTitle ?? undefined,
          phone: setting("phone") ?? setting("whatsapp") ?? setting("contact_phone"),
          email: setting("email") ?? setting("contact_email"),
          customModules: ((modules ?? []) as Record<string, unknown>[])
            .filter((m) => m.status == null || m.status === "published")
            .map((m) => ({ name: String(m.name), slug: String(m.slug) }))
            .filter((m) => m.name && m.slug),
          pageSlugs: ((siblings ?? []) as { slug: string }[]).map((r) => r.slug),
        },
      });
      if (result.clarification) {
        await appendMessage(supabase, actor, {
          projectId, threadId: threadResult.data.id, role: "assistant",
          content: result.clarification,
          payload: { kind: "clarification", prompt: content,
            choices: result.choices ?? [], requirements },
        });
        proposalMade = true;
      } else if (result.applied && result.proposal) {
        await appendMessage(supabase, actor, {
          projectId, threadId: threadResult.data.id, role: "assistant",
          content: `Proposed change:\n${result.proposal.lines.join("\n")}\nApply it to the draft, or discard.`,
          payload: { kind: "edit_proposal", state: "pending",
            pageId: project.page_id, blocks: result.blocks,
            summary: result.summary, proposal: result.proposal,
            pageTitle: result.pageTitle ?? null,
            baseFingerprint: result.proposal.baseFingerprint,
            baseDraftVersion: result.proposal.baseDraftVersion,
            requirements,
            theme: result.theme ?? null, design: result.design ?? null,
            prompt: content },
        });
        await recordRun(supabase, actor, { projectId, kind: "edit", status: "succeeded", provider: "urbis-local" });
        proposalMade = true;
      } else {
        // Honest failure: fall through to form/app, else say plainly
        // that nothing changed (with retained requirements).
        pageEditFailure = result.reason ?? null;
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
      payload: { kind: "continuation_ack", intent: intent.kind, artifact: intent.artifact, requirements },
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
  revalidatePath("/dashboard/ai");
  redirect("/dashboard/ai?done=Project archived#projects");
}

export async function deleteStudioProject(formData: FormData) {
  const { actor, supabase } = await ctx();
  const projectId = String(formData.get("project_id") ?? "");
  const result = await deleteProject(supabase, actor, projectId);
  if (!result.ok)
    redirect(`/dashboard/studio/${projectId}?error=${encodeURIComponent(friendly(result.error))}`);
  revalidatePath("/dashboard/ai");
  redirect("/dashboard/ai?done=Project deleted#projects");
}
