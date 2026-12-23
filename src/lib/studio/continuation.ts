/**
 * Phase 6 continuation core — ONE edit path for Studio chat and the
 * Pages editor chat (audit docs/audit/pages-ai-builder.md §2).
 *
 * Own engine only, no LLM. Pure + client-safe: both surfaces call
 * applyContinuationEdit, which delegates to the existing
 * applyPagePrompt (multi-clause split + edit intents + improve
 * transforms) with unified options (pageTitle / phone / email /
 * formSlug / pageSlugs / customModules), then wraps the result in a
 * structured before/after change proposal. A prompt that changes
 * nothing is reported as NOT applied — never fake success.
 *
 * Concurrency: every proposal/save carries the draft fingerprint +
 * draft_version it was based on; checkDraftConcurrency refuses to
 * overwrite a draft that moved since (honest conflict, no silent
 * last-write-wins).
 */
import type { PageBlock, PageDesign, PageTheme } from "../urbis/generate.ts";
import type {
  EditChoice, EditIntentOptions, EditSuggestion,
} from "../urbis/edit-intents.ts";
import { applyPagePrompt, SECTION_LABELS } from "../urbis/page-ai.ts";
import type { ContinuationContext } from "./types.ts";

export type { EditChoice, EditSuggestion, EditIntentOptions };

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Stable JSON (sorted keys) so fingerprints ignore key order. */
function stable(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort()
    .map((k) => `${JSON.stringify(k)}:${stable(obj[k])}`).join(",")}}`;
}

/** Content fingerprint of a draft (blocks + title + theme). */
export function draftFingerprint(
  blocks: unknown, title?: string | null, theme?: string | null,
): string {
  const text = stable({ blocks: blocks ?? [], title: title ?? "", theme: theme ?? "" });
  let h1 = 0x811c9dc5; let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    h1 = Math.imul(h1 ^ text.charCodeAt(i), 0x01000193) >>> 0;
    h2 = Math.imul(h2 + text.charCodeAt(i), 0x85ebca6b) >>> 0;
  }
  return `fp${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}-${text.length}`;
}

export interface SectionDigest { id: string; type: string; label: string; heading: string }
export interface SectionChange {
  kind: "added" | "removed" | "modified" | "moved";
  sectionId: string; type: string; label: string;
  before: string; after: string;
}
export interface ChangeProposal {
  prompt: string;
  summary: string[];
  /** Human before/after lines for the confirm card. */
  lines: string[];
  before: { title: string; theme: string; sections: SectionDigest[] };
  after: { title: string; theme: string; sections: SectionDigest[] };
  changes: SectionChange[];
  changedSectionIds: string[];
  /** Sections byte-identical before/after — preservation proof. */
  preservedSectionIds: string[];
  failedClauses: string[];
  baseFingerprint: string;
  baseDraftVersion: number | null;
  resultFingerprint: string;
}

const digest = (b: PageBlock): SectionDigest => ({
  id: String(b.id ?? ""), type: String(b.type ?? ""),
  label: SECTION_LABELS[String(b.type ?? "")] ?? String(b.type ?? "Section"),
  heading: str(b.heading) || str(b.text).slice(0, 60),
});
const snippet = (b: PageBlock | undefined): string => {
  if (!b) return "(none)";
  const d = digest(b);
  return d.heading ? `${d.label}: “${d.heading.slice(0, 80)}”` : d.label;
};

export function buildChangeProposal(input: {
  prompt: string; summary: string[];
  beforeBlocks: PageBlock[]; afterBlocks: PageBlock[];
  titleBefore?: string; titleAfter?: string;
  themeBefore?: string; themeAfter?: string;
  baseDraftVersion?: number | null;
}): ChangeProposal {
  const beforeById = new Map(input.beforeBlocks.map((b, i) => [String(b.id), { b, i }]));
  const afterById = new Map(input.afterBlocks.map((b, i) => [String(b.id), { b, i }]));
  const changes: SectionChange[] = [];
  const preserved: string[] = [];
  for (const [id, { b, i }] of afterById) {
    const prev = beforeById.get(id);
    if (!prev) {
      changes.push({ kind: "added", sectionId: id, type: String(b.type),
        label: digest(b).label, before: "(none)", after: snippet(b) });
    } else if (stable(prev.b) !== stable(b)) {
      changes.push({ kind: "modified", sectionId: id, type: String(b.type),
        label: digest(b).label, before: snippet(prev.b), after: snippet(b) });
    } else if (prev.i !== i) {
      changes.push({ kind: "moved", sectionId: id, type: String(b.type),
        label: digest(b).label, before: `position ${prev.i + 1}`, after: `position ${i + 1}` });
      preserved.push(id);
    } else preserved.push(id);
  }
  for (const [id, { b }] of beforeById) {
    if (!afterById.has(id))
      changes.push({ kind: "removed", sectionId: id, type: String(b.type),
        label: digest(b).label, before: snippet(b), after: "(removed)" });
  }
  const titleBefore = input.titleBefore ?? "";
  const titleAfter = input.titleAfter ?? titleBefore;
  const themeBefore = input.themeBefore ?? "";
  const themeAfter = input.themeAfter ?? themeBefore;
  const failedClauses = input.summary
    .map((s) => s.match(/^I couldn't do “(.+)”/)?.[1]).filter((s): s is string => !!s);
  const lines: string[] = [];
  if (titleAfter !== titleBefore) lines.push(`Title: “${titleBefore}” → “${titleAfter}”`);
  if (themeAfter !== themeBefore) lines.push(`Theme: ${themeBefore || "(default)"} → ${themeAfter}`);
  for (const c of changes)
    lines.push(c.kind === "modified" || c.kind === "moved"
      ? `${c.label}: ${c.before} → ${c.after}`
      : c.kind === "added" ? `Added ${c.after}` : `Removed ${c.before}`);
  if (!lines.length) lines.push(...input.summary);
  lines.push(preserved.length
    ? `${preserved.length} other section${preserved.length === 1 ? "" : "s"} unchanged.`
    : "No other sections to preserve.");
  for (const f of failedClauses) lines.push(`Not done: “${f}” — try that part on its own.`);
  return {
    prompt: input.prompt, summary: input.summary, lines,
    before: { title: titleBefore, theme: themeBefore, sections: input.beforeBlocks.map(digest) },
    after: { title: titleAfter, theme: themeAfter, sections: input.afterBlocks.map(digest) },
    changes,
    changedSectionIds: changes.filter((c) => c.kind !== "moved").map((c) => c.sectionId),
    preservedSectionIds: preserved, failedClauses,
    baseFingerprint: draftFingerprint(input.beforeBlocks, titleBefore, themeBefore),
    baseDraftVersion: input.baseDraftVersion ?? null,
    resultFingerprint: draftFingerprint(input.afterBlocks, titleAfter, themeAfter),
  };
}

/** Fill edit options from the page itself (contact block = real phone). */
export function editOptionsFromBlocks(
  blocks: PageBlock[], base: EditIntentOptions = {},
): EditIntentOptions {
  const contact = blocks.find((b) =>
    ["contact", "location", "whatsapp", "whatsapp-cta"].includes(String(b.type))
    && (str(b.phone) || str(b.email)));
  const form = blocks.find((b) => b.type === "form" && str(b.formSlug));
  const hero = blocks.find((b) => b.type === "hero");
  return {
    ...base,
    phone: base.phone ?? (str(contact?.phone) || undefined),
    whatsappPhone: base.whatsappPhone ?? base.phone ?? (str(contact?.phone) || undefined),
    email: base.email ?? (str(contact?.email) || undefined),
    businessName: base.businessName ?? (str(hero?.heading) || undefined),
    formSlug: base.formSlug ?? (str(form?.formSlug) || undefined),
  };
}

const PHONE_RE = /(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/;
const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.]+/;

/**
 * Multi-turn requirement retention: brief + rolling summary + recent
 * user turns, deduped and bounded. This is what "like we discussed"
 * resolves against; it is shown back honestly when a prompt cannot
 * be turned into a concrete edit.
 */
export function requirementsFromContext(
  context: ContinuationContext | null | undefined, currentPrompt?: string,
): string[] {
  if (!context && !currentPrompt) return [];
  const raw: string[] = [];
  const briefPrompt = str((context?.brief as Record<string, unknown> | undefined)?.prompt)
    || str(context?.project.goal);
  if (briefPrompt) raw.push(briefPrompt);
  for (const line of (context?.summary ?? "").split("\n")) {
    const clean = line.replace(/^(Brief|Follow-up|Applied|Published|Canvas edit|Rolled back):\s*/i, "").trim();
    if (clean) raw.push(clean);
  }
  const sitePlan = (context?.plan as Record<string, unknown> | undefined)?.sitePlan as
    Record<string, unknown> | undefined;
  if (Array.isArray(sitePlan?.assumptions))
    for (const a of sitePlan.assumptions) if (str(a)) raw.push(`Assumption: ${str(a)}`);
  for (const m of context?.recentMessages ?? [])
    if (m.role === "user" && str(m.content)) raw.push(str(m.content));
  if (currentPrompt?.trim()) raw.push(currentPrompt.trim());
  const seen = new Set<string>(); const out: string[] = [];
  for (const item of raw) {
    const key = item.toLowerCase().replace(/\s+/g, " ").slice(0, 160);
    if (seen.has(key)) continue;
    seen.add(key); out.push(item.slice(0, 300));
  }
  return out.slice(-20);
}

/** Unified options from continuation context + surface extras. */
export function editOptionsFromContext(
  context: ContinuationContext | null | undefined,
  extras: EditIntentOptions = {},
): EditIntentOptions {
  const blocks = (context?.pageBlocks ?? []) as PageBlock[];
  const sitePlan = (context?.plan as Record<string, unknown> | undefined)?.sitePlan as
    Record<string, unknown> | undefined;
  const corpus = requirementsFromContext(context).join("\n");
  const fromBlocks = editOptionsFromBlocks(blocks, extras);
  return {
    ...fromBlocks,
    pageTitle: extras.pageTitle ?? context?.pageTitle ?? fromBlocks.pageTitle,
    businessName: extras.businessName ?? str(sitePlan?.businessName)
      ?? fromBlocks.businessName ?? context?.project.name,
    phone: fromBlocks.phone ?? corpus.match(PHONE_RE)?.[0]?.replace(/[\s-]/g, ""),
    whatsappPhone: fromBlocks.whatsappPhone ?? corpus.match(PHONE_RE)?.[0]?.replace(/[\s-]/g, ""),
    email: fromBlocks.email ?? corpus.match(EMAIL_RE)?.[0],
  };
}

export interface ContinuationEditResult {
  /** True only when blocks/title/theme/design really change. */
  applied: boolean;
  /** Honest reason when applied=false (unrecognised / clarification / no-op). */
  reason?: string;
  clarification?: string;
  choices?: EditChoice[];
  suggestions?: EditSuggestion[];
  blocks: PageBlock[];
  summary: string[];
  intent?: string;
  pageTitle?: string;
  theme?: PageTheme;
  design?: PageDesign;
  changedSectionIds: string[];
  proposal?: ChangeProposal;
  requirements: string[];
}

const REFERENCE_RE = /\b(like (we|i) (discussed|said|asked)|as (discussed|before|earlier)|same as (before|earlier)|what (we|i) (discussed|said))\b/i;

/**
 * The one follow-up edit entry point for Studio + editor chat.
 * Multi-clause prompts split (applyPagePrompt), rename carries
 * pageTitle, phone/modules come from unified options, unrelated
 * sections are preserved by the engine and proven in the proposal.
 */
export function applyContinuationEdit(
  blocks: PageBlock[], prompt: string,
  input: {
    selectedId?: string;
    options?: EditIntentOptions;
    context?: ContinuationContext | null;
    requirements?: string[];
    baseDraftVersion?: number | null;
    theme?: string;
  } = {},
): ContinuationEditResult {
  const requirements = input.requirements
    ? (input.requirements[input.requirements.length - 1] === prompt
        ? input.requirements : [...input.requirements, prompt])
    : requirementsFromContext(input.context, prompt);
  const options = editOptionsFromBlocks(blocks,
    editOptionsFromContext(input.context, input.options ?? {}));
  const titleBefore = options.pageTitle ?? "";
  const fail = (reason: string, extra: Partial<ContinuationEditResult> = {}):
  ContinuationEditResult => ({
    applied: false, reason, blocks, summary: [], changedSectionIds: [],
    requirements, ...extra,
  });
  const result = applyPagePrompt(blocks, prompt, input.selectedId, options);
  if (!result) {
    const retained = requirements.length > 1
      ? ` I still have your earlier requirements (${requirements.slice(0, -1).slice(-3).join("; ")}), but I need a concrete change to apply.`
      : "";
    return fail(REFERENCE_RE.test(prompt)
      ? `I could not turn that reference into a concrete change — nothing was changed.${retained}`
      : `I could not turn that into a page change — nothing was changed.${retained}`);
  }
  if (result.clarification)
    return fail(result.clarification, {
      clarification: result.clarification, choices: result.choices,
      suggestions: result.suggestions, intent: result.intent,
    });
  const titleAfter = result.pageTitle ?? titleBefore;
  const changed = stable(result.blocks) !== stable(blocks)
    || titleAfter !== titleBefore || !!result.theme || !!result.design;
  if (!changed && result.intent !== "select-section")
    return fail("It's already like that — no change was applied.",
      { suggestions: result.suggestions, intent: result.intent });
  const proposal = buildChangeProposal({
    prompt, summary: result.summary,
    beforeBlocks: blocks, afterBlocks: result.blocks,
    titleBefore, titleAfter,
    themeBefore: input.theme ?? "", themeAfter: result.theme ?? input.theme ?? "",
    baseDraftVersion: input.baseDraftVersion ?? null,
  });
  return {
    applied: true, blocks: result.blocks, summary: result.summary,
    intent: result.intent, pageTitle: result.pageTitle,
    theme: result.theme, design: result.design,
    choices: result.choices, suggestions: result.suggestions,
    changedSectionIds: result.changedSectionIds ?? proposal.changedSectionIds,
    proposal, requirements,
  };
}

export interface ConcurrencyVerdict {
  ok: boolean; guarded: boolean; conflict?: boolean; message?: string;
}

/**
 * Refuse to overwrite a draft that changed since the proposal/save
 * base. draft_version (DB counter) wins when both sides have it;
 * otherwise the content fingerprint decides. No base = legacy
 * unguarded write, reported as such.
 */
export function checkDraftConcurrency(
  base: { baseFingerprint?: string | null; baseDraftVersion?: number | null },
  current: { fingerprint?: string | null; draftVersion?: number | null },
): ConcurrencyVerdict {
  if (typeof base.baseDraftVersion === "number"
      && typeof current.draftVersion === "number") {
    return base.baseDraftVersion === current.draftVersion
      ? { ok: true, guarded: true }
      : { ok: false, guarded: true, conflict: true,
          message: `This draft changed since you started (version ${base.baseDraftVersion} → ${current.draftVersion}) — nothing was overwritten. Refresh to see the latest draft, then ask again.` };
  }
  if (base.baseFingerprint && current.fingerprint) {
    return base.baseFingerprint === current.fingerprint
      ? { ok: true, guarded: true }
      : { ok: false, guarded: true, conflict: true,
          message: "This draft changed since you started — nothing was overwritten. Refresh to see the latest draft, then ask again." };
  }
  return { ok: true, guarded: false };
}

/** Snapshot shape shared by Studio apply, canvas autosave, rollback. */
export function pageVersionSnapshot(input: {
  pageId: string; title?: string; slug?: string; theme?: string | null;
  design?: Record<string, unknown> | null; blocks: unknown;
  source: "studio-chat" | "editor-chat" | "canvas" | "rollback" | "build" | "publish";
  proposal?: ChangeProposal | null;
}): Record<string, unknown> {
  return {
    source: input.source,
    fingerprint: draftFingerprint(input.blocks, input.title ?? "", input.theme ?? ""),
    ...(input.proposal ? { proposal: input.proposal } : {}),
    pages: [{
      id: input.pageId, title: input.title ?? "", slug: input.slug ?? "",
      theme: input.theme ?? null, design: input.design ?? null,
      blocks: input.blocks,
    }],
  };
}

/** Latest version that differs from the current draft = undo target. */
export function pickUndoVersion<T extends { snapshot: Record<string, unknown> }>(
  versions: T[], currentFingerprint: string,
): T | null {
  return versions.find((v) => {
    const fp = v.snapshot?.fingerprint;
    return typeof fp !== "string" || fp !== currentFingerprint;
  }) ?? null;
}
