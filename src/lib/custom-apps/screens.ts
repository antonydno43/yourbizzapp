/**
 * Power Apps-style screens over the EXISTING custom modules/records
 * store — no duplicate system. A generated custom app is a set of
 * custom_modules sharing an app_key (config.appName for the title);
 * this pure core turns those rows into linked screens:
 *
 *   app home (module tiles) -> list (search + select filters)
 *     -> record detail (lookup links + related records)
 *     -> form screen (new / edit)
 *
 * Navigation is plain URLs on the existing module route
 * (/dashboard/modules/<slug>?record=|?edit=|?new=1) so preview
 * (test mode) and live share the same screens; test=1 is carried
 * through every href. Role visibility reuses canModuleAccess from
 * ./plan — tiles/screens a role cannot view never render.
 */
import {
  canModuleAccess, isLiveRecord, recordMatchesQuery,
  type AppField, type EntityPermissions,
} from "./plan.ts";

export interface ScreenModule {
  id: string;
  name: string;
  slug: string;
  icon: string;
  status?: string | null;
  app_key?: string | null;
  fields?: AppField[] | null;
  draft_fields?: AppField[] | null;
  config?: Record<string, unknown> | null;
  draft_config?: Record<string, unknown> | null;
  version?: number | null;
}

export interface ScreenRecord {
  id: string;
  module_id: string;
  title: string;
  values?: Record<string, unknown> | null;
  environment?: string | null;
  is_sample?: boolean | null;
  created_at?: string;
  contact_id?: string | null;
  account_id?: string | null;
}

export const moduleAppKey = (m: ScreenModule): string | null =>
  m.app_key ||
  (typeof m.config?.appKey === "string" ? m.config.appKey : null) ||
  (typeof m.draft_config?.appKey === "string" ? m.draft_config.appKey : null);

export const moduleAppName = (m: ScreenModule): string | null =>
  (typeof m.config?.appName === "string" && m.config.appName) ||
  (typeof m.draft_config?.appName === "string" && m.draft_config.appName) ||
  null;

export const logicalSlugOf = (m: ScreenModule): string =>
  String(m.config?.logicalSlug ?? m.draft_config?.logicalSlug ?? m.slug);

export const permissionsOf = (m: ScreenModule) =>
  (m.config?.permissions ?? m.draft_config?.permissions) as
    Partial<EntityPermissions> | undefined;

export interface Actor { role: string; crmAccess?: "none" | "view" | "edit" }

/** Can this actor open the module's screens at all? Draft/archived
 *  modules stay manager-only, exactly like the module route. */
export function canOpenModule(m: ScreenModule, actor: Actor): boolean {
  const status = m.status ?? "published";
  const manager = ["owner", "admin", "manager"].includes(actor.role);
  if (status !== "published" && !manager) return false;
  return canModuleAccess({
    permissions: permissionsOf(m), role: actor.role,
    action: "view", crmAccess: actor.crmAccess,
  });
}

export interface AppGroup {
  key: string;
  name: string;
  modules: ScreenModule[];
}

/** Group visible modules into apps (home screens) + standalone list.
 *  Modules the actor cannot open are excluded entirely — an app whose
 *  every module is hidden does not appear at all. */
export function groupApps(
  modules: ScreenModule[], actor: Actor,
): { apps: AppGroup[]; standalone: ScreenModule[] } {
  const visible = modules.filter((m) => canOpenModule(m, actor));
  const byKey = new Map<string, AppGroup>();
  const standalone: ScreenModule[] = [];
  for (const m of visible) {
    const key = moduleAppKey(m);
    if (!key) { standalone.push(m); continue; }
    const group = byKey.get(key) ??
      { key, name: moduleAppName(m) ?? key, modules: [] };
    group.modules.push(m);
    byKey.set(key, group);
  }
  return { apps: [...byKey.values()], standalone };
}

/** Sibling modules of the same app (the in-app tab bar), role-filtered. */
export function siblingModules(
  modules: ScreenModule[], current: ScreenModule, actor: Actor,
): ScreenModule[] {
  const key = moduleAppKey(current);
  if (!key) return [];
  return modules.filter((m) =>
    moduleAppKey(m) === key && canOpenModule(m, actor));
}

/* ---------------- screen navigation (URLs) ---------------- */

export type Screen =
  | { kind: "list" }
  | { kind: "detail"; recordId: string }
  | { kind: "edit"; recordId: string }
  | { kind: "new" };

export function parseScreen(params: {
  record?: string; edit?: string; new?: string;
}): Screen {
  if (params.edit) return { kind: "edit", recordId: params.edit };
  if (params.record) return { kind: "detail", recordId: params.record };
  if (params.new === "1") return { kind: "new" };
  return { kind: "list" };
}

export function screenHref(
  slug: string, screen: Screen, opts: { testMode?: boolean } = {},
): string {
  const q = new URLSearchParams();
  if (opts.testMode) q.set("test", "1");
  if (screen.kind === "detail") q.set("record", screen.recordId);
  if (screen.kind === "edit") q.set("edit", screen.recordId);
  if (screen.kind === "new") q.set("new", "1");
  const qs = q.toString();
  return `/dashboard/modules/${slug}${qs ? `?${qs}` : ""}`;
}

/* ---------------- list search + filters ---------------- */

export interface ListQuery { q?: string; filters?: Record<string, string> }

/** Select fields become filter dropdowns on the list screen. */
export const filterableFields = (fields: AppField[]) =>
  fields.filter((f) => f.type === "select" && (f.options?.length ?? 0) > 0);

/** Search (title + values) AND every chosen select filter must match.
 *  Unknown filter keys/values are ignored, never error the list. */
export function filterRecords<T extends ScreenRecord>(
  records: T[], fields: AppField[], query: ListQuery,
): T[] {
  const allowed = new Map(filterableFields(fields).map((f) => [f.key, f]));
  const active = Object.entries(query.filters ?? {})
    .filter(([key, value]) => value && allowed.get(key)?.options?.includes(value));
  return records.filter((r) =>
    recordMatchesQuery(r, query.q ?? "") &&
    active.every(([key, value]) => String(r.values?.[key] ?? "") === value));
}

/** Records belonging to the current environment (live vs test). */
export const environmentRecords = <T extends ScreenRecord>(
  records: T[], testMode: boolean,
): T[] => records.filter((r) => testMode ? !isLiveRecord(r) : isLiveRecord(r));

/* ---------------- detail: lookup links + related records ---------------- */

export interface LookupLink {
  field: AppField;
  recordId: string;
  targetModule: ScreenModule | null;
  /** Detail-screen href, or null when the target module is unknown /
   *  not visible to the actor (render the title as plain text). */
  href: string | null;
}

export function lookupLinks(
  record: ScreenRecord, fields: AppField[], modules: ScreenModule[],
  actor: Actor, opts: { testMode?: boolean } = {},
): LookupLink[] {
  const byLogical = new Map(modules.map((m) => [logicalSlugOf(m), m]));
  return fields
    .filter((f) => f.type === "lookup" && f.lookupEntity)
    .flatMap((field) => {
      const recordId = record.values?.[field.key];
      if (typeof recordId !== "string" || !recordId) return [];
      const target = byLogical.get(field.lookupEntity!) ?? null;
      const href = target && canOpenModule(target, actor)
        ? screenHref(target.slug, { kind: "detail", recordId }, opts)
        : null;
      return [{ field, recordId, targetModule: target, href }];
    });
}

export interface RelatedGroup {
  module: ScreenModule;
  field: AppField;
  records: ScreenRecord[];
}

/**
 * Reverse lookups: records in sibling modules pointing AT this record
 * (e.g. a Property's Tenants + Maintenance Requests). Only modules
 * the actor can open, same environment only.
 */
export function relatedRecords(
  record: ScreenRecord, current: ScreenModule,
  modules: ScreenModule[], recordsByModule: Map<string, ScreenRecord[]>,
  actor: Actor, opts: { testMode?: boolean } = {},
): RelatedGroup[] {
  const currentLogical = logicalSlugOf(current);
  const groups: RelatedGroup[] = [];
  for (const m of modules) {
    if (m.id === current.id || !canOpenModule(m, actor)) continue;
    const fields = (opts.testMode && m.draft_fields?.length
      ? m.draft_fields : m.fields) ?? [];
    for (const field of fields) {
      if (field.type !== "lookup" || field.lookupEntity !== currentLogical)
        continue;
      const records = environmentRecords(
        recordsByModule.get(m.id) ?? [], !!opts.testMode,
      ).filter((r) => r.values?.[field.key] === record.id);
      if (records.length) groups.push({ module: m, field, records });
    }
  }
  return groups;
}
