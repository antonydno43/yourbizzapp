/**
 * Universal Urbis routing — intent comes from the prompt ONLY.
 *
 * Wherever the user types (Pages, Forms, Desk, floating panel, AI page),
 * the same prompt must route to the same entity. The surface/context is
 * accepted so callers can pass it, and deliberately ignored: typing
 * "create a ticket…" on the Pages page creates a ticket, never a page.
 *
 * The parser's semantic layer (semantics.ts) scores every entity by
 * synonym graph, stemming, fuzzy matching and object-of-verb
 * proximity, so "create a form for my salon website" = form and
 * "raise a grievance about the portal" = ticket with no surface
 * correction needed here.
 */
import { parsePrompt, type ParsedAction, type UrbisEntity, type UrbisKind } from "./parser.ts";

export interface UrbisRoute {
  entity: UrbisEntity | null;
  kind: UrbisKind;
  /** True only for page generation — the one flow with guided questions. */
  needsGuided: boolean;
  /** Corrected parse, safe to preview/execute. */
  parsed: ParsedAction;
}


/** Strip page words the parser folded into the name ("My Salon Website"). */
function cleanCorrectedName(raw: string): string {
  return raw
    .replace(/\b(websites?|landing page|pages?|site)\b/gi, " ")
    .replace(/^(my|the|a|an)\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

const GENERATE_ENTITIES: UrbisEntity[] = ["page", "form", "module", "workflow"];

/**
 * Route a prompt to its entity/kind. `context` (the page/surface the
 * user typed on, e.g. "pages" | "forms" | "desk") is ignored by design.
 */
export function routePrompt(prompt: string, context?: string): UrbisRoute {
  void context; // intent from the prompt only — never from the surface
  const parsed = parsePrompt(prompt);
  return {
    entity: parsed.entity,
    kind: parsed.kind,
    // Guided questions are only for building a page. A page clarify here
    // is the missing-name case, which the guided flow fills from the
    // business-name input / workspace name instead of asking again.
    needsGuided: parsed.entity === "page" && (parsed.kind === "generate" || parsed.kind === "clarify"),
    parsed,
  };
}
