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
  /** Linked page draft identity for concurrency-guarded edits. */
  pageSlug?: string | null;
  pageTheme?: string | null;
  pageUpdatedAt?: string | null;
  /** pages.draft_version (Phase 6 migration); null pre-migration. */
  pageDraftVersion?: number | null;
}

// ---------------------------------------------------------------------------
// Continuation intent: "continue" / "change the header" / "add a form" must
// modify the active project, not start from scratch (spec §6, §30.3).
// ---------------------------------------------------------------------------

export type ContinuationKind =
  | "continue"
  | "build"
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
  // Affirmation / build-it: "ok build it", "yes", "looks good, go
  // ahead" — the state machine (resolveContinuationAction) decides
  // what this resumes; it must never fall through to edit intents,
  // where "build" matched nothing and the reply was a dead ack.
  if (
    /^\s*(ok|okay|yes|yeah|yep|sure|great|perfect|approved?|confirm(ed)?|done|go ahead|proceed|build it|build this|build now|make it|create it|do it|apply it|apply|looks good|sounds good|that works|lets do it|let's do it)\b/.test(text) &&
    !/\b(change|update|edit|remove|delete|add|replace|rename|move|fix)\b/.test(text)
  ) {
    return { kind: "build", isContinuation: true, artifact };
  }
  if (/^\s*(continue|carry on|keep going|resume)\b/.test(text)) {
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

export interface ContinuationState {
  /** A site plan exists (project.plan.sitePlan). */
  hasPlan: boolean;
  /** Plan is awaiting review/approval (plan.state === "review"). */
  planInReview: boolean;
  /** A chat edit proposal is pending Apply. */
  hasPendingProposal: boolean;
  /** The site/form/app has already been built. */
  hasBuiltArtifact?: boolean;
}
export type ContinuationAction =
  | "build"
  | "generate_plan"
  | "apply_proposal"
  | "already_built"
  | "none";

/**
 * Follow-up state machine, checked BEFORE edit intents:
 * affirmation/build + plan in review -> build it; no plan yet ->
 * generate the plan; a pending proposal -> apply it; "continue"
 * resumes whichever of those is next. Anything else is an edit/ack
 * for the normal follow-up handling.
 */
export function resolveContinuationAction(
  prompt: string,
  state: ContinuationState
): ContinuationAction {
  const intent = detectContinuationIntent(prompt);
  if (intent.kind !== "build" && intent.kind !== "continue") return "none";
  if (state.hasPendingProposal) return "apply_proposal";
  if (state.hasPlan && state.planInReview && !state.hasBuiltArtifact) return "build";
  if (!state.hasPlan) return "generate_plan";
  if (state.hasBuiltArtifact) return "already_built";
  return "build";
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
const BRIEF_INDUSTRY_LABELS: [RegExp, string][] = [
  [/coffee shop|caf[eé]|bakery/i, "Coffee shop"],
  [/restaurant|dhaba|biryani|cloud kitchen/i, "Restaurant"],
  [/salon|spa|beauty parlou?r/i, "Salon"],
  [/dental|dentist/i, "Dental clinic"],
  [/clinic|hospital/i, "Clinic"],
  [/gym|fitness|yoga/i, "Gym"],
  [/photograph/i, "Photography studio"],
  [/school|kindergarten|playschool/i, "School"],
  [/coaching|tuition|academy/i, "Coaching"],
  [/hotel|resort|homestay/i, "Hotel"],
  [/jewellery|jewelry/i, "Jewellery shop"],
  [/boutique|fashion/i, "Boutique"],
  [/real ?estate|property/i, "Real estate"],
  [/grocery|kirana|supermarket/i, "Grocery store"],
  [/agency|marketing/i, "Agency"],
  [/software|saas/i, "Software company"],
  [/wedding/i, "Wedding planner"],
  [/repair|plumber|electrician/i, "Repair service"],
  [/construction|interior/i, "Construction"],
];
function capAtWordBoundary(text: string, max = 48): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const at = cut.lastIndexOf(" ");
  return (at > 12 ? cut.slice(0, at) : cut).trimEnd();
}
export function projectNameFromBrief(brief: string, fallback: string): string {
  const raw = brief.replace(/\s+/g, " ").trim();
  // Prefer an explicit real name: called/named X or a quoted name.
  // Bracket placeholders ([Shop Name]) are slots, never literal names.
  const called = raw.match(
    /\b(?:called|named)\s+["']?([A-Z][\w&'.]*(?:\s+(?:[A-Z][\w&'.]*|&)){0,3})/
  );
  if (called && !/^(shop|business|company|city|name)$/i.test(called[1].trim()))
    return capAtWordBoundary(called[1].replace(/[.!?,;:]+$/, ""));
  const quoted = raw.match(/["“]([^"”]{2,60})["”]/);
  if (quoted && !/\b(view menu|visit us|book now|order now|tagline)\b/i.test(quoted[1]))
    return capAtWordBoundary(quoted[1].trim());
  // Strip verb chains + articles, each with a word boundary — the old
  // regex ate the "a" of "and" ("Create and build…" -> "Nd build…").
  let cleaned = raw.replace(/\[[^\]]*\]/g, " ");
  for (let i = 0; i < 6; i++) {
    const next = cleaned
      .replace(/^please\b\s*/i, "")
      .replace(
        /^(create|build|make|design|generate|develop|launch|set up|setup|prepare|draft|start)\b\s*/i,
        ""
      )
      .replace(/^(and|then)\b\s*/i, "")
      .replace(/^(me|us)\b\s*/i, "")
      .replace(/^(a|an|the)\b\s*/i, "")
      .trim();
    if (next === cleaned.trim()) { cleaned = next; break; }
    cleaned = next;
  }
  cleaned = cleaned.replace(/[.!?]+$/, "").trim();
  if (!cleaned) return capAtWordBoundary(fallback, 160) || "Untitled project";
  // A long brief is not a title: "<Industry> website" beats a mangled
  // 80-char slice of the opening sentence.
  if (cleaned.length > 48 || cleaned.split(" ").length > 7) {
    const industry = BRIEF_INDUSTRY_LABELS.find(([re]) => re.test(raw))?.[1];
    if (industry) return `${industry} website`;
    return capAtWordBoundary(
      cleaned.charAt(0).toUpperCase() + cleaned.slice(1)
    );
  }
  const name = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  return capAtWordBoundary(name);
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
