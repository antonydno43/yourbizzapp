/**
 * YourBizz Studio — shared types + pure helpers (Phase 1 foundation).
 * No server/client imports here so tests can load this file directly.
 * Persistence lives in ./projects.ts, provider state in ./provider.ts,
 * structured-output validation in ./validate-output.ts.
 */

export const PROJECT_TYPES = [
  "website",
  "form",
  "custom_app",
  "workflow",
  "dashboard",
  "mixed",
] as const;
export type ProjectType = (typeof PROJECT_TYPES)[number];

export const PROJECT_STATUSES = [
  "idea",
  "planning",
  "building",
  "needs_review",
  "testing",
  "published",
  "paused",
  "failed",
  "archived",
] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export type MessageRole = "user" | "assistant" | "tool" | "system_event";
export type RunKind = "plan" | "build" | "edit" | "validate" | "publish";
export type RunStatus =
  | "queued"
  | "running"
  | "needs_review"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface BuilderProject {
  id: string;
  org_id: string;
  owner_id: string | null;
  name: string;
  type: ProjectType;
  goal: string | null;
  status: ProjectStatus;
  brief: Record<string, unknown>;
  plan: Record<string, unknown>;
  summary: string | null;
  /** Existing Pages row this project builds (no duplicate page store). */
  page_id: string | null;
  /** Refs to other artifacts, e.g. { form_slug, workflow_id }. */
  artifact_ref: Record<string, unknown>;
  active_version_id: string | null;
  published_version_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface BuilderThread {
  id: string;
  org_id: string;
  project_id: string;
  title: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface BuilderMessage {
  id: string;
  org_id: string;
  project_id: string;
  thread_id: string;
  role: MessageRole;
  content: string;
  payload: Record<string, unknown>;
  sequence: number;
  created_by: string | null;
  created_at: string;
}

export interface BuilderRun {
  id: string;
  org_id: string;
  project_id: string;
  kind: RunKind;
  status: RunStatus;
  provider: string | null;
  model: string | null;
  error: string | null;
  idempotency_key: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface BuilderVersion {
  id: string;
  org_id: string;
  project_id: string;
  version_number: number;
  snapshot: Record<string, unknown>;
  change_summary: string | null;
  prompt: string | null;
  created_by: string | null;
  created_at: string;
}

/** Controlled continuation context package (spec §30.3) — never unbounded history. */
export interface ContinuationContext {
  project: BuilderProject;
  brief: Record<string, unknown>;
  plan: Record<string, unknown>;
  summary: string | null;
  recentMessages: BuilderMessage[];
  /** Current blocks of the linked page, when page_id is set. */
  pageBlocks: unknown[] | null;
  pageTitle: string | null;
}

// ---------------------------------------------------------------------------
// Continuation intent: "continue" / "change the header" / "add a form" must
// modify the active project, not start from scratch (spec §6, §30.3).
// ---------------------------------------------------------------------------

export type ContinuationKind =
  | "continue"
  | "edit"
  | "add_artifact"
  | "connect"
  | "new_project"
  | "unknown";

export interface ContinuationIntent {
  kind: ContinuationKind;
  /** True when the prompt should act on the existing project state. */
  isContinuation: boolean;
  /** Artifact the prompt asks to add/connect, when detected. */
  artifact: "form" | "page" | "workflow" | "crm" | "whatsapp" | null;
}

const ARTIFACT_WORDS: [RegExp, ContinuationIntent["artifact"]][] = [
  [/\b(form|enquiry form|lead form|signup form)\b/i, "form"],
  [/\b(page|landing page|section)\b/i, "page"],
  [/\b(workflow|automation)\b/i, "workflow"],
  [/\bcrm\b/i, "crm"],
  [/\bwhatsapp\b/i, "whatsapp"],
];

export function detectContinuationIntent(prompt: string): ContinuationIntent {
  const text = ` ${prompt.trim().toLowerCase()} `;
  const artifact =
    ARTIFACT_WORDS.find(([re]) => re.test(text))?.[1] ?? null;

  if (
    /\b(start (over|fresh|again)|from scratch|new (project|website|site|app)|another (website|site|project))\b/.test(
      text
    )
  ) {
    return { kind: "new_project", isContinuation: false, artifact };
  }
  if (/^\s*(continue|carry on|keep going|resume|go ahead|proceed)\b/.test(text)) {
    return { kind: "continue", isContinuation: true, artifact };
  }
  if (/\b(connect|link|integrate|wire|sync)\b/.test(text) && artifact) {
    return { kind: "connect", isContinuation: true, artifact };
  }
  if (/\b(add|include|insert|attach)\b/.test(text) && artifact) {
    return { kind: "add_artifact", isContinuation: true, artifact };
  }
  if (
    /\b(change|update|edit|modify|replace|remove|delete|rename|make|move|fix|improve|redo|adjust|set)\b/.test(
      text
    )
  ) {
    return { kind: "edit", isContinuation: true, artifact };
  }
  return { kind: "unknown", isContinuation: false, artifact };
}

/** Guess the project type from the opening brief (user can change it later). */
export function inferProjectType(brief: string): ProjectType {
  const t = brief.toLowerCase();
  if (/\b(form|survey|quiz|registration)\b/.test(t) && !/\b(website|site|page)\b/.test(t))
    return "form";
  if (/\b(workflow|automation|follow[- ]?up sequence)\b/.test(t)) return "workflow";
  if (/\b(dashboard|report|analytics view)\b/.test(t)) return "dashboard";
  if (/\b(app|tracker|inventory system|crm for|manage my)\b/.test(t) && !/\b(website|site)\b/.test(t))
    return "custom_app";
  return "website";
}

/** Short human name from a brief prompt; falls back to the workspace name. */
export function projectNameFromBrief(brief: string, fallback: string): string {
  const cleaned = brief
    .replace(/^(please\s+)?(create|build|make|design|generate|set up)\s+(me\s+)?(a|an|the)?\s*/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!?]+$/, "");
  if (!cleaned) return fallback.slice(0, 160) || "Untitled project";
  const name = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  return (name.length > 80 ? `${name.slice(0, 77).trimEnd()}…` : name).slice(0, 160);
}

/**
 * Rolling summary: one line per meaningful turn, capped, so continuation
 * context stays bounded instead of replaying the whole history.
 */
export function rollSummary(
  previous: string | null,
  entry: string,
  maxLines = 12
): string {
  const line = entry.replace(/\s+/g, " ").trim().slice(0, 240);
  if (!line) return previous ?? "";
  const lines = (previous ?? "").split("\n").filter(Boolean);
  lines.push(line);
  return lines.slice(-maxLines).join("\n");
}

// ---------------------------------------------------------------------------
// Error classification for graceful pre-migration degradation.
// ---------------------------------------------------------------------------

export type StudioErrorKind = "migration_missing" | "permission" | "other";

export function classifyStudioError(error: {
  message?: string;
  code?: string;
} | null | undefined): StudioErrorKind {
  if (!error) return "other";
  const text = `${error.code ?? ""} ${error.message ?? ""}`;
  if (/PGRST205|42P01|schema cache|does not exist|relation .* does not exist|could not find the table/i.test(text))
    return "migration_missing";
  if (/42501|permission denied|row-level security/i.test(text)) return "permission";
  return "other";
}

export const STUDIO_MIGRATION_FILE = "20261219140000_builder_projects.sql";
