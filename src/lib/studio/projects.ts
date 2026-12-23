/**
 * Studio project persistence (Phase 1). Typed CRUD over the builder_*
 * tables through the signed-in user's Supabase client — RLS enforces
 * tenant isolation, and every query is additionally org-scoped here.
 * Role checks reuse the existing org helpers (canManage = owner/admin/
 * manager, matching can_edit_org in RLS). Server-side only.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { canManage, type OrgRole } from "@/lib/org";
import { writeFailure } from "@/lib/write-check";
import {
  inferProjectType,
  projectNameFromBrief,
  rollSummary,
  type BuilderMessage,
  type BuilderProject,
  type BuilderRun,
  type BuilderThread,
  type BuilderVersion,
  type ContinuationContext,
  type MessageRole,
  type ProjectStatus,
  type ProjectType,
  type RunKind,
} from "./types";

export interface StudioDbError {
  message: string;
  code?: string;
}
export type Result<T> =
  | { ok: true; data: T }
  | { ok: false; error: StudioDbError };

const fail = <T>(error: StudioDbError): Result<T> => ({ ok: false, error });
const EDITOR_ONLY: StudioDbError = {
  message: "Only workspace owners, admins and managers can edit Urbis AI build projects.",
  code: "42501",
};

export interface StudioActor {
  orgId: string;
  userId: string;
  role: OrgRole;
}

export async function listProjects(
  supabase: SupabaseClient,
  orgId: string
): Promise<Result<BuilderProject[]>> {
  const { data, error } = await supabase
    .from("builder_projects")
    .select("*")
    .eq("org_id", orgId)
    .order("updated_at", { ascending: false })
    .limit(200);
  if (error) return fail(error);
  return { ok: true, data: (data ?? []) as BuilderProject[] };
}

export async function getProject(
  supabase: SupabaseClient,
  orgId: string,
  projectId: string
): Promise<Result<BuilderProject | null>> {
  const { data, error } = await supabase
    .from("builder_projects")
    .select("*")
    .eq("org_id", orgId)
    .eq("id", projectId)
    .maybeSingle();
  if (error) return fail(error);
  return { ok: true, data: (data as BuilderProject | null) ?? null };
}

/**
 * Create a project from a brief prompt: project (status "planning", plan in
 * an explicit placeholder state — nothing is faked as generated) + thread +
 * the user's first message + a truthful assistant message + a queued plan
 * run record. Generation itself is the Phase 2 slice.
 */
export async function createProjectFromBrief(
  supabase: SupabaseClient,
  actor: StudioActor,
  input: { brief: string; orgName: string; type?: ProjectType }
): Promise<Result<BuilderProject>> {
  if (!canManage(actor.role)) return fail(EDITOR_ONLY);
  const brief = input.brief.trim().slice(0, 4000);
  if (!brief) return fail({ message: "Describe what you want to build first." });

  const { data: project, error } = await supabase
    .from("builder_projects")
    .insert({
      org_id: actor.orgId,
      owner_id: actor.userId,
      name: projectNameFromBrief(brief, input.orgName),
      type: input.type ?? inferProjectType(brief),
      goal: brief,
      status: "planning" satisfies ProjectStatus,
      brief: { prompt: brief, schema_version: "1.0" },
      plan: { state: "placeholder", schema_version: "1.0", steps: [] },
      summary: rollSummary(null, `Brief: ${brief}`),
    })
    .select("*")
    .single();
  if (error) return fail(error);
  const created = project as BuilderProject;

  const { data: thread, error: threadError } = await supabase
    .from("builder_threads")
    .insert({
      org_id: actor.orgId,
      project_id: created.id,
      title: "Build chat",
      created_by: actor.userId,
    })
    .select("*")
    .single();
  if (threadError) return fail(threadError);

  const threadId = (thread as BuilderThread).id;
  const first = await appendMessage(supabase, actor, {
    projectId: created.id,
    threadId,
    role: "user",
    content: brief,
  });
  if (!first.ok) return fail(first.error);
  const reply = await appendMessage(supabase, actor, {
    projectId: created.id,
    threadId,
    role: "assistant",
    content:
      "Project created and your brief is saved. The plan/build step is not generated yet in this phase — keep adding details here and they will be part of this project's history when building starts.",
    payload: { kind: "plan_placeholder", schema_version: "1.0" },
  });
  if (!reply.ok) return fail(reply.error);

  await recordRun(supabase, actor, {
    projectId: created.id,
    kind: "plan",
    status: "queued",
    idempotencyKey: `plan:${created.id}`,
  });
  return { ok: true, data: created };
}

export async function getOrCreateThread(
  supabase: SupabaseClient,
  actor: StudioActor,
  projectId: string
): Promise<Result<BuilderThread>> {
  const { data, error } = await supabase
    .from("builder_threads")
    .select("*")
    .eq("org_id", actor.orgId)
    .eq("project_id", projectId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) return fail(error);
  if (data) return { ok: true, data: data as BuilderThread };
  if (!canManage(actor.role)) return fail(EDITOR_ONLY);
  const inserted = await supabase
    .from("builder_threads")
    .insert({
      org_id: actor.orgId,
      project_id: projectId,
      title: "Build chat",
      created_by: actor.userId,
    })
    .select("*")
    .single();
  if (inserted.error) return fail(inserted.error);
  return { ok: true, data: inserted.data as BuilderThread };
}

export async function listMessages(
  supabase: SupabaseClient,
  orgId: string,
  threadId: string,
  limit = 200
): Promise<Result<BuilderMessage[]>> {
  const { data, error } = await supabase
    .from("builder_messages")
    .select("*")
    .eq("org_id", orgId)
    .eq("thread_id", threadId)
    .order("sequence", { ascending: true })
    .limit(limit);
  if (error) return fail(error);
  return { ok: true, data: (data ?? []) as BuilderMessage[] };
}

/** Append a message with the next sequence number; retries on a race. */
export async function appendMessage(
  supabase: SupabaseClient,
  actor: StudioActor,
  input: {
    projectId: string;
    threadId: string;
    role: MessageRole;
    content: string;
    payload?: Record<string, unknown>;
  }
): Promise<Result<BuilderMessage>> {
  if (!canManage(actor.role)) return fail(EDITOR_ONLY);
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: last, error: lastError } = await supabase
      .from("builder_messages")
      .select("sequence")
      .eq("org_id", actor.orgId)
      .eq("thread_id", input.threadId)
      .order("sequence", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (lastError) return fail(lastError);
    const sequence = ((last as { sequence: number } | null)?.sequence ?? 0) + 1;
    const { data, error } = await supabase
      .from("builder_messages")
      .insert({
        org_id: actor.orgId,
        project_id: input.projectId,
        thread_id: input.threadId,
        role: input.role,
        content: input.content.slice(0, 8000),
        payload: input.payload ?? {},
        sequence,
        created_by: actor.userId,
      })
      .select("*")
      .single();
    if (!error) return { ok: true, data: data as BuilderMessage };
    if (error.code !== "23505") return fail(error); // sequence race → retry
  }
  return fail({ message: "Could not save the message — please try again." });
}

/** Append a user follow-up and fold it into the rolling project summary. */
export async function appendFollowUp(
  supabase: SupabaseClient,
  actor: StudioActor,
  project: BuilderProject,
  threadId: string,
  content: string
): Promise<Result<BuilderMessage>> {
  const saved = await appendMessage(supabase, actor, {
    projectId: project.id,
    threadId,
    role: "user",
    content,
  });
  if (!saved.ok) return saved;
  await supabase
    .from("builder_projects")
    .update({ summary: rollSummary(project.summary, `Follow-up: ${content}`) })
    .eq("org_id", actor.orgId)
    .eq("id", project.id);
  return saved;
}

export async function updateProject(
  supabase: SupabaseClient,
  actor: StudioActor,
  projectId: string,
  patch: Partial<
    Pick<
      BuilderProject,
      "name" | "status" | "goal" | "brief" | "plan" | "summary" | "page_id" | "artifact_ref"
    >
  >
): Promise<Result<BuilderProject>> {
  if (!canManage(actor.role)) return fail(EDITOR_ONLY);
  const { data, error } = await supabase
    .from("builder_projects")
    .update(patch)
    .eq("org_id", actor.orgId)
    .eq("id", projectId)
    .select("*")
    .single();
  if (error) return fail(error);
  return { ok: true, data: data as BuilderProject };
}

export async function deleteProject(
  supabase: SupabaseClient,
  actor: StudioActor,
  projectId: string
): Promise<Result<true>> {
  if (!canManage(actor.role)) return fail(EDITOR_ONLY);
  const result = await supabase
    .from("builder_projects")
    .delete()
    .eq("org_id", actor.orgId)
    .eq("id", projectId)
    .select("id");
  const failure = writeFailure(result, "Could not delete the project");
  if (failure) return fail({ message: `${failure} The project was NOT deleted.` });
  return { ok: true, data: true };
}

export async function recordRun(
  supabase: SupabaseClient,
  actor: StudioActor,
  input: {
    projectId: string;
    kind: RunKind;
    status?: BuilderRun["status"];
    provider?: string;
    model?: string;
    error?: string;
    idempotencyKey?: string;
  }
): Promise<Result<BuilderRun>> {
  if (!canManage(actor.role)) return fail(EDITOR_ONLY);
  const { data, error } = await supabase
    .from("builder_runs")
    .insert({
      org_id: actor.orgId,
      project_id: input.projectId,
      kind: input.kind,
      status: input.status ?? "queued",
      provider: input.provider ?? null,
      model: input.model ?? null,
      error: input.error ?? null,
      idempotency_key: input.idempotencyKey ?? null,
      created_by: actor.userId,
    })
    .select("*")
    .single();
  if (error) return fail(error);
  return { ok: true, data: data as BuilderRun };
}

export async function listVersions(
  supabase: SupabaseClient,
  orgId: string,
  projectId: string
): Promise<Result<BuilderVersion[]>> {
  const { data, error } = await supabase
    .from("builder_versions")
    .select("*")
    .eq("org_id", orgId)
    .eq("project_id", projectId)
    .order("version_number", { ascending: false })
    .limit(100);
  if (error) return fail(error);
  return { ok: true, data: (data ?? []) as BuilderVersion[] };
}

/** Snapshot a new immutable version and point active_version_id at it. */
export async function createVersion(
  supabase: SupabaseClient,
  actor: StudioActor,
  input: {
    projectId: string;
    snapshot: Record<string, unknown>;
    changeSummary?: string;
    prompt?: string;
  }
): Promise<Result<BuilderVersion>> {
  if (!canManage(actor.role)) return fail(EDITOR_ONLY);
  const { data: last, error: lastError } = await supabase
    .from("builder_versions")
    .select("version_number")
    .eq("org_id", actor.orgId)
    .eq("project_id", input.projectId)
    .order("version_number", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (lastError) return fail(lastError);
  const versionNumber =
    ((last as { version_number: number } | null)?.version_number ?? 0) + 1;
  const { data, error } = await supabase
    .from("builder_versions")
    .insert({
      org_id: actor.orgId,
      project_id: input.projectId,
      version_number: versionNumber,
      snapshot: input.snapshot,
      change_summary: input.changeSummary ?? null,
      prompt: input.prompt ?? null,
      created_by: actor.userId,
    })
    .select("*")
    .single();
  if (error) return fail(error);
  const version = data as BuilderVersion;
  const pointed = await supabase
    .from("builder_projects")
    .update({ active_version_id: version.id })
    .eq("org_id", actor.orgId)
    .eq("id", input.projectId)
    .select("id");
  const failure = writeFailure(pointed, "Could not activate the new version");
  if (failure)
    return fail({ message: `${failure} Version ${version.version_number} was saved but is NOT the active version.` });
  return { ok: true, data: version };
}

/**
 * Continuation context package (spec §30.3): brief + plan + rolling summary
 * + recent messages + current linked-page blocks. Bounded, org-scoped, and
 * grounded in persisted records — never in what a message merely claimed.
 */
export async function loadContinuationContext(
  supabase: SupabaseClient,
  orgId: string,
  projectId: string,
  recentLimit = 20
): Promise<Result<ContinuationContext | null>> {
  const projectResult = await getProject(supabase, orgId, projectId);
  if (!projectResult.ok) return projectResult;
  const project = projectResult.data;
  if (!project) return { ok: true, data: null };

  const { data: thread } = await supabase
    .from("builder_threads")
    .select("id")
    .eq("org_id", orgId)
    .eq("project_id", projectId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  let recentMessages: BuilderMessage[] = [];
  if (thread) {
    const { data } = await supabase
      .from("builder_messages")
      .select("*")
      .eq("org_id", orgId)
      .eq("thread_id", (thread as { id: string }).id)
      .order("sequence", { ascending: false })
      .limit(recentLimit);
    recentMessages = ((data ?? []) as BuilderMessage[]).reverse();
  }

  let pageBlocks: unknown[] | null = null;
  let pageTitle: string | null = null;
  if (project.page_id) {
    let { data: page } = await supabase
      .from("pages")
      .select("title, blocks, draft_blocks")
      .eq("org_id", orgId)
      .eq("id", project.page_id)
      .maybeSingle();
    if (!page) {
      // draft_blocks needs the Pages-canvas migration; degrade to live blocks.
      ({ data: page } = await supabase
        .from("pages")
        .select("title, blocks")
        .eq("org_id", orgId)
        .eq("id", project.page_id)
        .maybeSingle());
    }
    if (page) {
      const row = page as {
        title: string;
        blocks: unknown[] | null;
        draft_blocks?: unknown[] | null;
      };
      pageTitle = row.title;
      pageBlocks = row.draft_blocks ?? row.blocks ?? [];
    }
  }

  return {
    ok: true,
    data: {
      project,
      brief: project.brief ?? {},
      plan: project.plan ?? {},
      summary: project.summary,
      recentMessages,
      pageBlocks,
      pageTitle,
    },
  };
}
