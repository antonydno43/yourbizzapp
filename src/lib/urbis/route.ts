/**
 * Universal Urbis routing — intent comes from the prompt ONLY.
 *
 * Wherever the user types (Pages, Forms, Desk, floating panel, AI page),
 * the same prompt must route to the same entity. The surface/context is
 * accepted so callers can pass it, and deliberately ignored: typing
 * "create a ticket…" on the Pages page creates a ticket, never a page.
 *
 * This wraps parsePrompt() and corrects one parser bias: the parser
 * forces entity="page" whenever a page/website/site word appears with a
 * create verb, even when the direct object is something else
 * ("create a form for my salon website" -> page). Here the earliest
 * entity noun (the head noun of a compound: "booking page" = page,
 * "ticket form" = form) wins, which is the parser's own stated rule.
 * If the parser is later fixed, this correction simply never triggers.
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

/** Entity nouns, mirroring the parser's vocabulary (page included). */
const ENTITY_NOUNS: [UrbisEntity, RegExp][] = [
  ["lead", /\b(leads?|enquir(?:y|ies)|prospects?)\b/gi],
  ["deal", /\b(deals?|opportunit(?:y|ies))\b/gi],
  ["contact", /\bcontacts?\b/gi],
  ["account", /\b(accounts?|compan(?:y|ies)|clients?|customers?)\b/gi],
  ["task", /\b(tasks?|to-?dos?|reminders?)\b/gi],
  ["invoice", /\b(invoices?|bills?)\b/gi],
  ["ticket", /\b(tickets?|cases?|complaints?)\b/gi],
  ["product", /\b(products?|items?)\b/gi],
  ["employee", /\b(employees?|staff|team members?)\b/gi],
  ["appointment", /\b(appointments?|bookings?|meetings?)\b/gi],
  ["note", /\bnotes?\b/gi],
  ["page", /\b(pages?|websites?|landing page|site)\b/gi],
  ["form", /\bforms?\b/gi],
  ["module", /\b(modules?|apps?|trackers?)\b/gi],
  ["workflow", /\b(workflows?|automations?|rules?)\b/gi],
];

interface NounHit { entity: UrbisEntity; start: number; end: number }

/**
 * Earliest entity head noun. Adjacent entity nouns form a compound whose
 * LAST noun is the head ("booking page", "enquiry form", "ticket form"),
 * so a hit immediately followed by another entity noun is not the head.
 */
function earliestHeadNoun(prompt: string): UrbisEntity | null {
  const hits: NounHit[] = [];
  for (const [entity, re] of ENTITY_NOUNS) {
    for (const m of prompt.matchAll(re)) {
      if (m.index !== undefined) hits.push({ entity, start: m.index, end: m.index + m[0].length });
    }
  }
  hits.sort((a, b) => a.start - b.start);
  for (let i = 0; i < hits.length; i++) {
    const next = hits[i + 1];
    // Compound: next noun starts right after this one (single space).
    if (next && prompt.slice(hits[i].end, next.start).trim() === "") continue;
    return hits[i].entity;
  }
  return null;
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

  // Correct the parser's page override: a non-page head noun earlier in
  // the sentence is the real direct object.
  if (parsed.entity === "page" && (parsed.kind === "generate" || parsed.kind === "clarify")) {
    const head = earliestHeadNoun(prompt);
    if (head && head !== "page") {
      const kind: UrbisKind = GENERATE_ENTITIES.includes(head) ? "generate" : "create";
      const name = cleanCorrectedName(String(parsed.fields.name ?? ""));
      const fields = { ...parsed.fields };
      if (name) fields.name = name; else delete fields.name;
      if (!name && head !== "task" && head !== "workflow") {
        // Truly missing name — clarify for the RIGHT entity, not a page.
        return {
          entity: head, kind: "clarify", needsGuided: false,
          parsed: {
            ...parsed, kind: "clarify", entity: head, fields,
            summary: `What name should the ${head} have?`,
            clarify: {
              question: `What name should the ${head} have? Reply like: create ${head} <name>`,
              options: [],
            },
          },
        };
      }
      const verb = kind === "generate" ? "Generate" : "Create";
      const corrected: ParsedAction = {
        ...parsed, kind, entity: head, fields, clarify: undefined,
        summary: `${verb} ${head}${name ? `: ${name}` : ""}`,
      };
      return { entity: head, kind, needsGuided: false, parsed: corrected };
    }
  }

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
