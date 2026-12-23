/**
 * Shared workspace search (Phase 8 dedupe) — the ONE search
 * implementation behind every surface:
 *
 *   - command palette   GET /api/search
 *   - search page       /dashboard/search
 *   - Urbis read tools  crm.search_customers + custom.search_records
 *                       (src/lib/integration/tool-service.ts)
 *
 * Before this module the three surfaces each hand-rolled ilike
 * fan-out queries with different entity coverage and — worse —
 * different permission filtering: the search page checked only RLS,
 * so a custom role with books=none still saw invoices there while
 * the palette hid them. Now entity coverage, columns, labels,
 * hrefs and permission filtering are declared once in
 * SEARCH_ENTITIES and every surface renders the same results.
 *
 * Permission rule (identical on every surface): an entity is only
 * searched when canAccess(ctx, entity.app, "view") — workspace role
 * plus custom-role narrowing (owner/admin unrestricted, viewer
 * read-only, custom "none" hides the app). Custom-module records
 * additionally require the module to be published, the record live
 * (not draft/test/sample) and canModuleAccess(view).
 *
 * Relative ".ts" imports so node --test can import this module
 * directly (same pattern as integration/permissions.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  appAccess, canAccess, type PermissionContext,
} from "./integration/permissions.ts";
import {
  canModuleAccess, isLiveRecord, recordMatchesQuery,
} from "./custom-apps/plan.ts";
import {
  modulePermissions, moduleStatus, type ModuleRow,
} from "./custom-apps/service.ts";

export interface SearchContext extends PermissionContext {
  orgId: string;
}

export interface SearchResult {
  /** Entity key, e.g. "lead" | "invoice" | "custom_record". */
  entity: string;
  /** Display kind, e.g. "Lead" (module name for custom records). */
  kind: string;
  id: string;
  label: string;
  sub?: string;
  href: string;
}

export interface SearchGroup {
  entity: string;
  title: string;
  items: SearchResult[];
}

type Row = Record<string, unknown>;
const str = (v: unknown): string => (v == null ? "" : String(v));
const personName = (r: Row): string =>
  [str(r.first_name), r.last_name && r.last_name !== "-" ? str(r.last_name) : ""]
    .filter(Boolean).join(" ");

export interface SearchEntityDef {
  entity: string;
  kind: string;
  groupTitle: string;
  /** App id for canAccess (aliases resolved in permissions.ts). */
  app: string;
  table: string;
  select: string;
  /** Columns matched with ilike '%q%' (OR). */
  searchColumns: string[];
  label: (row: Row) => string;
  sub?: (row: Row) => string | undefined;
  href: (row: Row) => string;
}

/**
 * Canonical searchable entities — the union of what the palette,
 * the search page and the Urbis customer search used to cover
 * separately. Adding an entity here adds it to every surface.
 */
export const SEARCH_ENTITIES: SearchEntityDef[] = [
  {
    entity: "lead", kind: "Lead", groupTitle: "Leads", app: "crm",
    table: "leads",
    select: "id, first_name, last_name, company, email, phone",
    searchColumns: ["first_name", "last_name", "company", "email", "phone"],
    label: (r) => personName(r),
    sub: (r) => str(r.company) || str(r.email) || undefined,
    href: (r) => `/dashboard/leads/${r.id}`,
  },
  {
    entity: "contact", kind: "Contact", groupTitle: "Contacts", app: "crm",
    table: "contacts",
    select: "id, first_name, last_name, email, phone",
    searchColumns: ["first_name", "last_name", "email", "phone"],
    label: (r) => personName(r),
    sub: (r) => str(r.email) || undefined,
    href: (r) => `/dashboard/contacts/${r.id}`,
  },
  {
    entity: "account", kind: "Account", groupTitle: "Accounts", app: "crm",
    table: "accounts",
    select: "id, name, industry",
    searchColumns: ["name"],
    label: (r) => str(r.name),
    sub: (r) => str(r.industry) || undefined,
    href: (r) => `/dashboard/accounts/${r.id}`,
  },
  {
    entity: "deal", kind: "Deal", groupTitle: "Deals", app: "crm",
    table: "deals",
    select: "id, title, stage",
    searchColumns: ["title"],
    label: (r) => str(r.title),
    sub: (r) => str(r.stage) || undefined,
    href: (r) => `/dashboard/deals/${r.id}`,
  },
  {
    entity: "invoice", kind: "Invoice", groupTitle: "Invoices (Books)",
    app: "books",
    table: "invoices",
    select: "id, number, customer_name, customer_email, status",
    searchColumns: ["number", "customer_name", "customer_email"],
    label: (r) => `${str(r.number)} · ${str(r.customer_name)}`,
    sub: (r) => str(r.status) || undefined,
    href: (r) => `/dashboard/books/${r.id}`,
  },
  {
    entity: "quote", kind: "Quote", groupTitle: "Quotes", app: "quotes",
    table: "quotes",
    select: "id, status, notes",
    searchColumns: ["notes"],
    label: () => "Quote",
    sub: (r) => str(r.status) || undefined,
    href: (r) => `/dashboard/quotes/${r.id}`,
  },
  {
    entity: "case", kind: "Ticket", groupTitle: "Desk tickets", app: "desk",
    table: "cases",
    select: "id, subject, status, priority",
    searchColumns: ["subject"],
    label: (r) => str(r.subject),
    sub: (r) => [str(r.status), str(r.priority)].filter(Boolean).join(" · ")
      || undefined,
    href: (r) => `/dashboard/cases/${r.id}`,
  },
  {
    entity: "task", kind: "Task", groupTitle: "Tasks", app: "crm",
    table: "tasks",
    select: "id, title, status",
    searchColumns: ["title"],
    label: (r) => str(r.title),
    sub: (r) => str(r.status) || undefined,
    href: () => "/dashboard/tasks",
  },
  {
    entity: "product", kind: "Product", groupTitle: "Products",
    app: "inventory",
    table: "products",
    select: "id, name, sku",
    searchColumns: ["name", "sku"],
    label: (r) => str(r.name),
    sub: (r) => (r.sku ? `SKU ${str(r.sku)}` : undefined),
    href: () => "/dashboard/inventory",
  },
  {
    entity: "form", kind: "Form", groupTitle: "Forms", app: "forms",
    table: "web_forms",
    select: "id, name",
    searchColumns: ["name"],
    label: (r) => str(r.name),
    href: (r) => `/dashboard/forms/${r.id}/builder`,
  },
  {
    entity: "project", kind: "Project", groupTitle: "Projects",
    app: "projects",
    table: "projects",
    select: "id, name, status",
    searchColumns: ["name"],
    label: (r) => str(r.name),
    sub: (r) => str(r.status) || undefined,
    href: (r) => `/dashboard/projects/${r.id}`,
  },
  {
    entity: "employee", kind: "Person", groupTitle: "People", app: "people",
    table: "employees",
    select: "id, full_name, department, job_title",
    searchColumns: ["full_name"],
    label: (r) => str(r.full_name),
    sub: (r) => str(r.job_title) || str(r.department) || undefined,
    href: () => "/dashboard/people",
  },
];

export const CUSTOMER_SEARCH_ENTITIES = ["lead", "contact", "account"];

/** Strip PostgREST filter syntax from a user query. */
export function sanitizeSearchQuery(raw: string | null | undefined): string {
  return String(raw ?? "").replace(/[%_,()]/g, " ").replace(/\s+/g, " ").trim();
}

/** Entities this context may search (permission-consistent). */
export function searchableEntities(
  ctx: PermissionContext,
  only?: string[],
): SearchEntityDef[] {
  return SEARCH_ENTITIES.filter((def) =>
    (!only || only.includes(def.entity)) &&
    canAccess(ctx, def.app, "view"));
}

export interface SearchOptions {
  /** Restrict to these entity keys (default: all searchable). */
  entities?: string[];
  /** Max rows per entity (palette 5, page 8). */
  perEntityLimit?: number;
  /** Include published custom-module records (default true). */
  includeCustomRecords?: boolean;
  /** Restrict custom records to one module slug (Urbis tool). */
  moduleSlug?: string;
  /** Max custom-record results (default 10). */
  customLimit?: number;
}

async function searchEntity(
  client: SupabaseClient, orgId: string, def: SearchEntityDef,
  like: string, limit: number,
): Promise<SearchResult[]> {
  const orFilter = def.searchColumns
    .map((col) => `${col}.ilike.${like}`).join(",");
  const { data } = await client.from(def.table).select(def.select)
    .eq("org_id", orgId).or(orFilter).limit(limit)
    .then((r) => r, () => ({ data: null }));
  return ((data ?? []) as unknown as Row[]).map((row) => ({
    entity: def.entity,
    kind: def.kind,
    id: str(row.id),
    label: def.label(row),
    sub: def.sub?.(row),
    href: def.href(row),
  }));
}

/**
 * Published custom-module records, live only, per-module
 * permission filtered — the copy that used to exist in both
 * /api/search and tool-service.ts.
 */
export async function searchCustomRecords(
  client: SupabaseClient, ctx: SearchContext, query: string,
  opts: { moduleSlug?: string; limit?: number } = {},
): Promise<SearchResult[]> {
  if (!canAccess(ctx, "crm", "view")) return [];
  const { data: modules } = await client.from("custom_modules").select("*")
    .eq("org_id", ctx.orgId)
    .then((r) => r, () => ({ data: null }));
  const visible = ((modules ?? []) as unknown as ModuleRow[]).filter((m) =>
    moduleStatus(m) === "published" &&
    (!opts.moduleSlug || m.slug === opts.moduleSlug) &&
    canModuleAccess({
      permissions: modulePermissions(m), role: ctx.role, action: "view",
      crmAccess: appAccess(ctx, "crm"),
    }));
  if (!visible.length) return [];
  const { data: records } = await client.from("custom_records")
    .select("id, module_id, title, values, environment, is_sample")
    .eq("org_id", ctx.orgId)
    .in("module_id", visible.map((m) => m.id))
    .order("created_at", { ascending: false }).limit(300)
    .then((r) => r, () => ({ data: null }));
  const byId = new Map(visible.map((m) => [m.id, m]));
  const results: SearchResult[] = [];
  for (const r of (records ?? []) as unknown as Row[]) {
    if (!isLiveRecord(r as never) || !recordMatchesQuery(r as never, query))
      continue;
    const mod = byId.get(str(r.module_id))!;
    results.push({
      entity: "custom_record",
      kind: mod.name,
      id: str(r.id),
      label: str(r.title),
      sub: mod.name,
      href: `/dashboard/modules/${mod.slug}`,
    });
    if (results.length >= (opts.limit ?? 10)) break;
  }
  return results;
}

/**
 * One workspace search for every surface. Queries under 2
 * characters return nothing (same floor the palette/page had).
 * Every query is org-scoped; RLS stays in force underneath.
 */
export async function searchWorkspace(
  client: SupabaseClient, ctx: SearchContext, rawQuery: string,
  opts: SearchOptions = {},
): Promise<SearchResult[]> {
  const q = sanitizeSearchQuery(rawQuery);
  if (q.length < 2) return [];
  const like = `%${q}%`;
  const defs = searchableEntities(ctx, opts.entities);
  const perEntity = opts.perEntityLimit ?? 5;
  const [entityResults, customResults] = await Promise.all([
    Promise.all(defs.map((def) =>
      searchEntity(client, ctx.orgId, def, like, perEntity))),
    opts.includeCustomRecords === false || opts.entities
      ? Promise.resolve([] as SearchResult[])
      : searchCustomRecords(client, ctx, q, {
          moduleSlug: opts.moduleSlug, limit: opts.customLimit,
        }),
  ]);
  return [...entityResults.flat(), ...customResults];
}

/** Group flat results for the search page, registry order kept. */
export function groupSearchResults(results: SearchResult[]): SearchGroup[] {
  const groups: SearchGroup[] = [];
  for (const def of SEARCH_ENTITIES) {
    const items = results.filter((r) => r.entity === def.entity);
    if (items.length)
      groups.push({ entity: def.entity, title: def.groupTitle, items });
  }
  const custom = results.filter((r) => r.entity === "custom_record");
  if (custom.length)
    groups.push({ entity: "custom_record", title: "Custom apps", items: custom });
  return groups;
}

/** Palette label: "Name · sub" in one line, as before. */
export function paletteLabel(result: SearchResult): string {
  if (result.entity === "custom_record")
    return `${result.label} · ${result.sub ?? result.kind}`;
  if (result.entity === "quote")
    return `Quote · ${result.sub ?? ""}`.trim();
  if (result.entity === "product" && result.sub)
    return `${result.label} · ${result.sub.replace(/^SKU /, "")}`;
  return result.sub && !result.label.includes(result.sub)
    ? `${result.label} · ${result.sub.split(" · ")[0]}`
    : result.label;
}
