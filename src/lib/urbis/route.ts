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

/* ---------------- direct destinations ----------------
 * Ram's rule: "if I write create ticket it directly goes to ticket
 * page; we have 20+ apps, anything I do it directly has to go to
 * that page; create page -> directly into page and its project."
 *
 * One registry for every entity: the app it belongs to, its list
 * route, and — where the app has a detail/editor route — the exact
 * record route. Entities whose app has no detail route (tasks,
 * inventory, people, calendar, books-expenses, sequences…) land on
 * the list with ?highlight=<id> (plus ?q=<name> where the list
 * already filters by it), never on a generic dashboard.
 * Every route below exists under src/app/dashboard/** — the routing
 * test suite checks that against the filesystem.
 */
export interface EntityDestination {
  /** App the user lands in, e.g. "Desk" for a ticket. */
  app: string;
  /** List route for the app. */
  list: string;
  /** Detail/editor route for one record, when the app has one. */
  detail?: (id: string) => string;
  /** True for builds (page/form/module/workflow): land in the
   *  editor/builder and link the Urbis build project. */
  build?: boolean;
}

export const ENTITY_DESTINATIONS: Record<UrbisEntity, EntityDestination> = {
  lead:        { app: "Leads",       list: "/dashboard/leads",      detail: (id) => `/dashboard/leads/${id}` },
  deal:        { app: "Deals",       list: "/dashboard/deals",      detail: (id) => `/dashboard/deals/${id}` },
  contact:     { app: "Contacts",    list: "/dashboard/contacts",   detail: (id) => `/dashboard/contacts/${id}` },
  account:     { app: "Accounts",    list: "/dashboard/accounts",   detail: (id) => `/dashboard/accounts/${id}` },
  task:        { app: "Tasks",       list: "/dashboard/tasks" },
  invoice:     { app: "Books",       list: "/dashboard/books",      detail: (id) => `/dashboard/books/${id}` },
  ticket:      { app: "Desk",        list: "/dashboard/cases",      detail: (id) => `/dashboard/cases/${id}` },
  product:     { app: "Inventory",   list: "/dashboard/inventory" },
  employee:    { app: "People",      list: "/dashboard/people" },
  appointment: { app: "Calendar",    list: "/dashboard/calendar" },
  note:        { app: "CRM",         list: "/dashboard/leads" },
  page:        { app: "Pages",       list: "/dashboard/pages",      detail: (id) => `/dashboard/pages/${id}`, build: true },
  form:        { app: "Forms",       list: "/dashboard/forms",      detail: (id) => `/dashboard/forms/${id}/builder`, build: true },
  module:      { app: "Custom modules", list: "/dashboard/modules", build: true },
  workflow:    { app: "Automation",  list: "/dashboard/automation", detail: (id) => `/dashboard/automation/${id}`, build: true },
  campaign:    { app: "Campaigns",   list: "/dashboard/campaigns",  detail: (id) => `/dashboard/campaigns/${id}` },
  project:     { app: "Projects",    list: "/dashboard/projects",   detail: (id) => `/dashboard/projects/${id}` },
  quote:       { app: "Quotes",      list: "/dashboard/quotes",     detail: (id) => `/dashboard/quotes/${id}` },
  expense:     { app: "Books",       list: "/dashboard/books" },
  order:       { app: "Inventory",   list: "/dashboard/inventory" },
  supplier:    { app: "Inventory",   list: "/dashboard/inventory" },
  sequence:    { app: "Sequences",   list: "/dashboard/sequences" },
  leave:       { app: "People",      list: "/dashboard/people" },
  wiki:        { app: "Team Wiki",   list: "/dashboard/help-internal" },
  attendance:  { app: "People",      list: "/dashboard/people" },
  pos:         { app: "POS",         list: "/dashboard/pos" },
};

/** Module records live under their slug, not their id. */
export function moduleDestination(slug: string): string {
  return `/dashboard/modules/${encodeURIComponent(slug)}`;
}

/**
 * Where the user lands after confirm+execute (or from a search /
 * report link): the created record open in its own app. With no id
 * (delete, list answers) it is the app's list. List-only apps get
 * ?highlight=<id> so the record can be picked out, and inventory
 * also gets ?q=<name> because that list already filters by it.
 */
export function destinationFor(
  entity: UrbisEntity,
  id?: string | null,
  opts?: { name?: string | null; slug?: string | null }
): string {
  const dest = ENTITY_DESTINATIONS[entity];
  if (!id) return dest.list;
  if (entity === "module" && opts?.slug) return moduleDestination(opts.slug);
  if (dest.detail) return dest.detail(id);
  const params = new URLSearchParams({ highlight: id });
  if ((entity === "product" || entity === "supplier") && opts?.name)
    params.set("q", opts.name);
  return `${dest.list}?${params.toString()}`;
}

/** "Opens in Desk" — the confirm card says where Confirm lands. */
export function destinationLabel(entity: UrbisEntity): string {
  return ENTITY_DESTINATIONS[entity].app;
}
