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
  canModuleAccess, fieldKey, isLiveRecord, recordMatchesQuery,
  FIELD_TYPES,
  type AppField, type EntityPermissions, type FieldType,
} from "./plan.ts";
import {
  evaluateExpression, evaluateFormula, evaluateFormulaValue,
  parseFormula, validateExpression, validateFormula, type Expr,
} from "./expressions.ts";
export {
  buildReport, defaultReports, reportToCsv, verifySampleIsolation,
  type ReportResult, type ReportSpec,
} from "./phase7.ts";

export interface ScreenModule {
  id: string;
  name: string;
  slug: string;
  icon: string;
  status?: string | null;
  app_key?: string | null;
  fields?: ScreenField[] | null;
  draft_fields?: ScreenField[] | null;
  config?: Record<string, unknown> | null;
  draft_config?: Record<string, unknown> | null;
  version?: number | null;
}

export interface ScreenRecord {
  id: string;
  module_id: string;
  owner_id?: string | null;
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

/**
 * Live permissions. Draft permissions govern ONLY a still-draft
 * module (preview); falling back to draft_config for a published
 * module let an unpublished draft widen/narrow live access.
 */
export const permissionsOf = (m: ScreenModule) =>
  ((m.status ?? "published") === "published"
    ? m.config?.permissions
    : m.draft_config?.permissions ?? m.config?.permissions) as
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
  | { kind: "dashboard" }
  | { kind: "design" }
  | { kind: "detail"; recordId: string }
  | { kind: "edit"; recordId: string }
  | { kind: "new" };

export function parseScreen(params: {
  record?: string; edit?: string; new?: string; screen?: string;
}): Screen {
  if (params.edit) return { kind: "edit", recordId: params.edit };
  if (params.record) return { kind: "detail", recordId: params.record };
  if (params.new === "1") return { kind: "new" };
  if (params.screen === "dashboard") return { kind: "dashboard" };
  if (params.screen === "design") return { kind: "design" };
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
  if (screen.kind === "dashboard") q.set("screen", "dashboard");
  if (screen.kind === "design") q.set("screen", "design");
  const qs = q.toString();
  return `/dashboard/modules/${slug}${qs ? `?${qs}` : ""}`;
}

/* ---------------- list search + filters ---------------- */

export interface ListQuery { q?: string; filters?: Record<string, string> }

/** Select fields become filter dropdowns on the list screen. */
export const filterableFields = (fields: ScreenField[]) =>
  fields.filter((f) => ["select", "multi-select", "multiselect"].includes(String(f.type)) &&
    (f.options?.length ?? 0) > 0);

/** Search (title + values) AND every chosen select filter must match.
 *  Unknown filter keys/values are ignored, never error the list. */
export function filterRecords<T extends ScreenRecord>(
  records: T[], fields: ScreenField[], query: ListQuery,
): T[] {
  const allowed = new Map(filterableFields(fields).map((f) => [f.key, f]));
  const active = Object.entries(query.filters ?? {})
    .filter(([key, value]) => value && allowed.get(key)?.options?.includes(value));
  return records.filter((r) =>
    recordMatchesQuery(r, query.q ?? "", fields.map((f) => f.key)) &&
    active.every(([key, value]) => Array.isArray(r.values?.[key])
      ? (r.values[key] as unknown[]).map(String).includes(value)
      : String(r.values?.[key] ?? "") === value));
}

/** Records belonging to the current environment (live vs test). */
export const environmentRecords = <T extends ScreenRecord>(
  records: T[], testMode: boolean,
): T[] => records.filter((r) => testMode ? !isLiveRecord(r) : isLiveRecord(r));

/* ---------------- detail: lookup links + related records ---------------- */

export interface LookupLink {
  field: ScreenField;
  recordId: string;
  targetModule: ScreenModule | null;
  /** Detail-screen href, or null when the target module is unknown /
   *  not visible to the actor (render the title as plain text). */
  href: string | null;
}

export function lookupLinks(
  record: ScreenRecord, fields: ScreenField[], modules: ScreenModule[],
  actor: Actor,
  opts: { testMode?: boolean; visibleFieldKeys?: readonly string[] } = {},
): LookupLink[] {
  const byLogical = new Map(modules.map((m) => [logicalSlugOf(m), m]));
  return fields
    .filter((f) => ["lookup", "many-to-many"].includes(screenFieldType(f)) &&
      f.lookupEntity &&
      (!opts.visibleFieldKeys || opts.visibleFieldKeys.includes(f.key)))
    .flatMap((field) => {
      const raw = record.values?.[field.key];
      const ids = Array.isArray(raw) ? raw.map(String)
        : typeof raw === "string" && raw ? [raw] : [];
      return ids.flatMap((recordId) => {
      const target = byLogical.get(field.lookupEntity!) ?? null;
      const href = target && canOpenModule(target, actor)
        ? screenHref(target.slug, { kind: "detail", recordId }, opts)
        : null;
        return [{ field, recordId, targetModule: target, href }];
      });
    });
}

export interface RelatedGroup {
  module: ScreenModule;
  field: ScreenField;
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
  actor: Actor,
  opts: { testMode?: boolean; userId?: string;
          /** moduleId -> owner ids in scope (null/absent = org-wide) */
          scopeOwnerIdsByModule?: ReadonlyMap<string, readonly string[] | null>;
          /** moduleId -> field keys this actor may see */
          visibleFieldKeysByModule?: ReadonlyMap<string, readonly string[]> } = {},
): RelatedGroup[] {
  const currentLogical = logicalSlugOf(current);
  const groups: RelatedGroup[] = [];
  for (const m of modules) {
    if (m.id === current.id || !canOpenModule(m, actor)) continue;
    const fields = (opts.testMode && m.draft_fields?.length
      ? m.draft_fields : m.fields) ?? [];
    for (const field of fields) {
      if (!["lookup", "many-to-many"].includes(screenFieldType(field)) ||
          field.lookupEntity !== currentLogical)
        continue;
      const visibleKeys = opts.visibleFieldKeysByModule?.get(m.id);
      if (visibleKeys && !visibleKeys.includes(field.key)) continue;
      const ownerIds = opts.scopeOwnerIdsByModule?.get(m.id);
      const records = environmentRecords(
        recordsByModule.get(m.id) ?? [], !!opts.testMode,
      ).filter((r) => (Array.isArray(r.values?.[field.key])
          ? (r.values[field.key] as unknown[]).map(String).includes(record.id)
          : r.values?.[field.key] === record.id) &&
        (!ownerIds || (!!r.owner_id && ownerIds.includes(r.owner_id))));
      if (records.length) groups.push({ module: m, field, records });
    }
  }
  return groups;
}


/* ---------------- extended fields: computed / visibility / defaults ----------------
 * Canonical stored shape (engine, plan.ts/expressions.ts):
 *   { type: "computed", formula: "price * qty" }
 *   { visibleIf: { op: "eq", left: { ref: "$field.status" },
 *                  right: { value: "Paid" } } }
 *   { defaultValue: "…" }
 * Reads are defensive about older/alias shapes (computed/expression
 * formula keys, {field,op,value} visibility, default/default_value,
 * "multiselect") so rows authored anywhere render the same. */

export type VisibilityOp =
  | "eq" | "ne" | "gt" | "gte" | "lt" | "lte"
  | "contains" | "startsWith" | "empty" | "not_empty";

export interface VisibilityRule { field: string; op: VisibilityOp; value: string }

export interface ScreenField extends Omit<AppField, "type" | "visibleIf" | "defaultValue" | "requiredIf"> {
  type: FieldType | "multiselect" | (string & {});
  visibleIf?: unknown;
  visible_if?: unknown;
  showIf?: unknown;
  visibility?: unknown;
  defaultValue?: unknown;
  default?: unknown;
  default_value?: unknown;
  computed?: unknown;
  expression?: string | null;
  computedFormula?: string | null;
  unique?: boolean;
  visibleRoles?: string[];
  visible_roles?: string[];
  public?: boolean;
  is_public?: boolean;
  editableRoles?: string[];
  requiredIf?: unknown;
  fileAccept?: string[];
  fileMaxMb?: number;
}

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v)
    ? v as Record<string, unknown> : null;

/** Normalised type: aliases collapse to the plan.ts spelling. */
export const screenFieldType = (f: ScreenField): string =>
  ({ multiselect: "multi-select", multi_select: "multi-select",
     calculated: "computed", formula: "computed",
     member: "user", assignee: "user",
     attachment: "file", m2m: "many-to-many",
     many_to_many: "many-to-many" } as Record<string, string>)[String(f.type)]
  ?? String(f.type);

export function fieldComputedFormula(f: ScreenField): string {
  const c = asRecord(f.computed);
  const raw = f.formula ?? f.expression ?? f.computedFormula ??
    (typeof f.computed === "string" ? f.computed : c?.formula ?? c?.expression);
  return typeof raw === "string" ? raw.trim() : "";
}
export const isComputedField = (f: ScreenField) =>
  screenFieldType(f) === "computed" || !!fieldComputedFormula(f);

export function fieldDefault(
  f: ScreenField,
): string | boolean | string[] | undefined {
  const raw = f.defaultValue ?? f.default ?? f.default_value;
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number" && Number.isFinite(raw)) return String(raw);
  if (typeof raw === "string" && raw !== "") return raw;
  if (Array.isArray(raw)) {
    const list = raw.map((v) => String(v)).filter(Boolean);
    return list.length ? list : undefined;
  }
  return undefined;
}

const OPS: Record<string, VisibilityOp> = {
  eq: "eq", "=": "eq", "==": "eq", equals: "eq", is: "eq",
  ne: "ne", neq: "ne", "!=": "ne", "<>": "ne", not_equals: "ne",
  gt: "gt", ">": "gt", gte: "gte", ">=": "gte",
  lt: "lt", "<": "lt", lte: "lte", "<=": "lte",
  contains: "contains", includes: "contains", startsWith: "startsWith",
  empty: "empty", is_empty: "empty", isBlank: "empty",
  not_empty: "not_empty", is_not_empty: "not_empty", filled: "not_empty",
};

/**
 * The simple rule behind a field's visibility, when it has one the
 * visual builder can edit: a single comparison / isBlank against a
 * sibling field (engine Expr AST), or a legacy {field,op,value}.
 * Complex expressions (and/or/not, $user refs) return null — the
 * editor preserves those untouched instead of flattening them.
 */
export function fieldVisibility(f: ScreenField): VisibilityRule | null {
  const raw = f.visibleIf ?? f.visible_if ?? f.showIf ?? f.visibility;
  const r = asRecord(raw);
  if (!r) return null;
  if (typeof r.op === "string" && ("left" in r || "arg" in r)) {
    // Engine Expr AST.
    if (r.op === "isBlank" || (r.op === "not" && asRecord(r.arg)?.op === "isBlank")) {
      const inner = r.op === "not" ? asRecord(r.arg)! : r;
      const ref = asRecord(inner.arg)?.ref;
      const m = typeof ref === "string" && ref.match(/^\$field\.([a-z][a-z0-9_]*)$/);
      return m ? { field: m[1], op: r.op === "not" ? "not_empty" : "empty", value: "" }
        : null;
    }
    const op = OPS[r.op];
    const ref = asRecord(r.left)?.ref;
    const right = asRecord(r.right);
    const m = typeof ref === "string" && ref.match(/^\$field\.([a-z][a-z0-9_]*)$/);
    if (!op || !m || !right || !("value" in right)) return null;
    return { field: m[1], op, value: right.value == null ? "" : String(right.value) };
  }
  const field = r.field ?? r.key ?? r.fieldKey;
  const op = OPS[String(r.op ?? r.operator ?? "eq")];
  if (typeof field !== "string" || !field || !op) return null;
  const value = r.value ?? r.equals ?? "";
  return { field, op, value: value == null ? "" : String(value) };
}

/** True when a stored visibility expression exists but is more than
 *  the simple builder can represent (editor must preserve it). */
export const hasAdvancedVisibility = (f: ScreenField): boolean =>
  !!(f.visibleIf ?? f.visible_if ?? f.showIf ?? f.visibility) &&
  !fieldVisibility(f);

/** Simple rule → canonical engine Expr AST. */
export function visibilityToExpr(rule: VisibilityRule): Expr {
  const left = { ref: `$field.${rule.field}` };
  if (rule.op === "empty") return { op: "isBlank", arg: left };
  if (rule.op === "not_empty")
    return { op: "not", arg: { op: "isBlank", arg: left } };
  const numeric = rule.value.trim() !== "" && Number.isFinite(Number(rule.value)) &&
    ["gt", "gte", "lt", "lte"].includes(rule.op);
  return {
    op: rule.op === "ne" ? "neq" : rule.op,
    left, right: { value: numeric ? Number(rule.value) : rule.value },
  } as Expr;
}

export function isFieldVisible(
  f: ScreenField, values: Record<string, unknown>,
  user?: { role?: string; id?: string; email?: string },
): boolean {
  const raw = f.visibleIf ?? f.visible_if ?? f.showIf ?? f.visibility;
  if (!raw) return true;
  const rule = fieldVisibility(f);
  if (rule) {
    if (rule.field === f.key) return true;
    // Evaluate through the engine so form/detail/server agree exactly.
    return evaluateExpression(visibilityToExpr(rule),
      { field: values, this: values, user });
  }
  // Advanced/malformed expression: engine semantics (fail closed).
  return evaluateExpression(raw as Expr, { field: values, this: values, user });
}

/** Computed value via the engine formula parser (null = blank). */
export const evaluateComputed = (
  formula: string, values: Record<string, unknown>,
): number | null => evaluateFormula(formula, values);

export const formulaReferences = (formula: string): string[] => {
  const parsed = parseFormula(formula);
  return "error" in parsed ? [] : parsed.refs;
};
export const formulaError = (formula: string): string | null => {
  const parsed = parseFormula(formula);
  return "error" in parsed ? parsed.error : null;
};

/** Stored values + defaults (when asked) + live computed values. */
export function resolveRecordValues(
  fields: ScreenField[], values: Record<string, unknown> | null | undefined,
  opts: { applyDefaults?: boolean } = {},
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(values ?? {}) };
  if (opts.applyDefaults)
    for (const f of fields) {
      const blank = out[f.key] === undefined || out[f.key] === "" ||
        (Array.isArray(out[f.key]) && !(out[f.key] as unknown[]).length);
      if (blank && !isComputedField(f)) {
        const d = fieldDefault(f);
        if (d !== undefined) out[f.key] = d;
      }
    }
  const computed = fields.filter(isComputedField);
  for (let pass = 0; pass <= computed.length; pass++)
    for (const f of computed) {
      const v = evaluateFormulaValue(fieldComputedFormula(f), out);
      if (v !== null) out[f.key] = String(v);
      else delete out[f.key];
    }
  return out;
}

/* ---------------- screen config: views / form / dashboard ---------------- */

export interface DashboardWidget {
  kind: "count" | "group_by" | "sum" | "avg" | "min" | "max" | "monthly";
  field?: string;
  label: string;
}
export interface ScreenConfig {
  views?: { listColumns?: string[]; detailFields?: string[]; searchable?: string[] };
  form?: { fields?: string[] };
  dashboard?: { widgets?: DashboardWidget[] };
  screens?: unknown;
  [key: string]: unknown;
}

/** Fields in the order the config lists them; unknown keys dropped,
 *  empty/absent config = every field (existing behaviour). */
function orderedFields(
  fields: ScreenField[], keys: string[] | undefined,
): ScreenField[] {
  if (!keys?.length) return fields;
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const picked = keys.flatMap((k) => byKey.get(k) ? [byKey.get(k)!] : []);
  return picked.length ? picked : fields;
}
export const listColumnFields = (fields: ScreenField[], cfg?: ScreenConfig | null) =>
  orderedFields(fields, cfg?.views?.listColumns);
export const detailScreenFields = (fields: ScreenField[], cfg?: ScreenConfig | null) =>
  orderedFields(fields, cfg?.views?.detailFields);
/** Form screen fields: config order, computed shown read-only (the
 *  generated config excludes them; the editor may include them). */
export const formScreenFields = (fields: ScreenField[], cfg?: ScreenConfig | null) =>
  orderedFields(fields, cfg?.form?.fields);

export function dashboardWidgets(
  fields: ScreenField[], cfg: ScreenConfig | null | undefined, moduleName: string,
): DashboardWidget[] {
  const configured = (cfg?.dashboard?.widgets ?? []).filter((w) =>
    w && typeof w.label === "string" &&
    ["count", "group_by", "sum", "avg", "min", "max", "monthly"]
      .includes(w.kind) &&
    (["count", "monthly"].includes(w.kind) ||
      fields.some((f) => f.key === w.field)));
  if (configured.length) return configured.slice(0, 8);
  const firstSelect = fields.find((f) => screenFieldType(f) === "select");
  const firstMoney = fields.find((f) =>
    ["currency", "number", "computed"].includes(screenFieldType(f)));
  return [
    { kind: "count", label: `Total ${moduleName}` },
    ...(firstSelect ? [{ kind: "group_by" as const, field: firstSelect.key,
      label: `${moduleName} by ${firstSelect.label}` }] : []),
    ...(firstMoney ? [{ kind: "sum" as const, field: firstMoney.key,
      label: `Total ${firstMoney.label}` }] : []),
  ];
}

export interface ComputedWidget extends DashboardWidget {
  value: number;
  groups?: { key: string; count: number }[];
}

/** Widgets over exactly the records handed in (caller scopes env). */
export function computeWidgets(
  widgets: DashboardWidget[], fields: ScreenField[], records: ScreenRecord[],
): ComputedWidget[] {
  const resolved = records.map((r) => resolveRecordValues(fields, r.values));
  return widgets.map((w) => {
    if (w.kind === "count") return { ...w, value: records.length };
    if (w.kind === "monthly") {
      const counts = new Map<string, number>();
      for (const r of records) {
        const month = typeof r.created_at === "string"
          ? r.created_at.slice(0, 7) : "";
        if (/^\d{4}-\d{2}$/.test(month))
          counts.set(month, (counts.get(month) ?? 0) + 1);
      }
      return {
        ...w, value: records.length,
        groups: [...counts.entries()].sort(([a], [b]) => a.localeCompare(b))
          .map(([key, count]) => ({ key, count })),
      };
    }
    if (w.kind === "group_by") {
      const counts = new Map<string, number>();
      for (const v of resolved) {
        const key = String(v[w.field!] ?? "").trim() || "—";
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      const groups = [...counts.entries()]
        .map(([key, count]) => ({ key, count }))
        .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
      return { ...w, value: records.length, groups };
    }
    const nums = resolved.map((v) => Number(v[w.field!]))
      .filter((n) => Number.isFinite(n));
    const value = !nums.length ? 0
      : w.kind === "avg" ? nums.reduce((a, b) => a + b, 0) / nums.length
      : w.kind === "min" ? Math.min(...nums)
      : w.kind === "max" ? Math.max(...nums)
      : nums.reduce((a, b) => a + b, 0);
    return { ...w, value: Math.round(value * 100) / 100 };
  });
}

/* ---------------- list sort + pagination (over fetched rows) ---------------- */

export type SortDir = "asc" | "desc";
export const PAGE_SIZES = [10, 25, 50] as const;

export function sortRecords<T extends ScreenRecord>(
  records: T[], fields: ScreenField[], sortKey: string, dir: SortDir,
): T[] {
  const field = fields.find((f) => f.key === sortKey);
  const valueOf = (r: T): string | number => {
    if (sortKey === "created_at") return r.created_at ?? "";
    if (sortKey === "title" || !field) return r.title.toLowerCase();
    const v = resolveRecordValues(fields, r.values)[field.key];
    if (["number", "currency", "computed"].includes(screenFieldType(field))) {
      const n = Number(v);
      return Number.isFinite(n) ? n : Number.NEGATIVE_INFINITY;
    }
    if (screenFieldType(field) === "checkbox") return v === true ? 1 : 0;
    return (Array.isArray(v) ? v.join(", ") : String(v ?? "")).toLowerCase();
  };
  const sign = dir === "desc" ? -1 : 1;
  return [...records].sort((a, b) => {
    const va = valueOf(a), vb = valueOf(b);
    const cmp = typeof va === "number" && typeof vb === "number"
      ? va - vb : String(va).localeCompare(String(vb));
    return cmp * sign || a.title.localeCompare(b.title);
  });
}

export function paginate<T>(items: T[], pageRaw: string | undefined,
  perRaw: string | undefined) {
  const per = (PAGE_SIZES as readonly number[]).includes(Number(perRaw))
    ? Number(perRaw) : 25;
  const pages = Math.max(1, Math.ceil(items.length / per));
  const page = Math.min(pages, Math.max(1, Math.floor(Number(pageRaw)) || 1));
  return {
    page, per, pages, total: items.length,
    from: items.length ? (page - 1) * per + 1 : 0,
    to: Math.min(items.length, page * per),
    rows: items.slice((page - 1) * per, page * per),
  };
}

/* ---------------- visual-editor payload (shared client + server) ---------------- */

export interface EditorPayload {
  fields: ScreenField[];
  views: { listColumns: string[]; detailFields: string[] };
  form: { fields: string[] };
  dashboard: { widgets: DashboardWidget[] };
}

const cleanStr = (v: unknown, max: number) =>
  typeof v === "string" ? v.trim().slice(0, max) : "";

/**
 * Validate + normalise what the visual editor submits. Used by the
 * editor (instant feedback) and again by the save action (the client
 * is never trusted). Existing field keys are preserved as submitted
 * (renaming a label must not orphan stored values); new fields get a
 * key derived from the label, de-duplicated. Output is the canonical
 * engine shape, so plan validation / record validation accept it.
 */
export function sanitizeEditorPayload(raw: unknown):
  { ok: true; payload: EditorPayload } | { ok: false; errors: string[] } {
  const root = asRecord(raw);
  if (!root || !Array.isArray(root.fields))
    return { ok: false, errors: ["Editor payload is missing its fields."] };
  const errors: string[] = [];
  if (root.fields.length > 30) errors.push("Too many fields (max 30).");
  const usedKeys = new Set<string>();
  const fields: ScreenField[] = [];
  for (const item of root.fields.slice(0, 30)) {
    const f = asRecord(item);
    if (!f) { errors.push("A field row is malformed."); continue; }
    const label = cleanStr(f.label, 60);
    if (!label) { errors.push("Every field needs a label."); continue; }
    let key = cleanStr(f.key, 50).toLowerCase().replace(/[^a-z0-9_]+/g, "_")
      .replace(/^_|_$/g, "") || fieldKey(label) || "field";
    if (usedKeys.has(key)) {
      let n = 2;
      while (usedKeys.has(`${key}_${n}`)) n++;
      key = `${key}_${n}`;
    }
    usedKeys.add(key);
    const formula = fieldComputedFormula(f as unknown as ScreenField).slice(0, 500);
    let type = screenFieldType(f as unknown as ScreenField);
    if (!(FIELD_TYPES as readonly string[]).includes(type)) type = "text";
    if (formula) type = "computed"; // only computed fields may carry one
    if (type === "computed" && !formula)
      errors.push(`“${label}” is computed — give it a formula like price * qty.`);
    const options = ["select", "multi-select"].includes(type) && Array.isArray(f.options)
      ? [...new Set(f.options.map((o) => cleanStr(o, 60)).filter(Boolean))].slice(0, 30)
      : undefined;
    if (["select", "multi-select"].includes(type) && !options?.length)
      errors.push(`“${label}” is a dropdown — give it at least one option.`);
    const lookupEntity = ["lookup", "many-to-many"].includes(type)
      ? cleanStr(f.lookupEntity, 60) : "";
    if (["lookup", "many-to-many"].includes(type) && !lookupEntity)
      errors.push(`“${label}” is a ${type} — choose which entity it points at.`);
    if (lookupEntity && !/^[a-z0-9][a-z0-9-]{0,49}$/.test(lookupEntity))
      errors.push(`“${label}” lookup target “${lookupEntity}” is not a valid entity slug.`);
    const fileAccept = type === "file" && Array.isArray(f.fileAccept)
      ? [...new Set(f.fileAccept.map((x) =>
          cleanStr(x, 10).toLowerCase().replace(/^\./, "")).filter(Boolean))]
          .slice(0, 20)
      : undefined;
    const fileMaxMb = type === "file" && typeof f.fileMaxMb === "number" &&
        f.fileMaxMb > 0 && f.fileMaxMb <= 25 ? f.fileMaxMb : undefined;
    if (type === "file" && typeof f.fileMaxMb === "number" && !fileMaxMb)
      errors.push(`“${label}”: file size limit must be 1–25 MB.`);
    const editableRoles = Array.isArray(f.editableRoles)
      ? [...new Set(f.editableRoles.map((r) =>
          cleanStr(r, 30).toLowerCase()).filter((r) =>
          ["owner", "admin", "manager", "rep", "viewer"].includes(r)))]
      : undefined;
    const requiredIf = f.requiredIf && typeof f.requiredIf === "object"
      ? f.requiredIf : undefined;
    // Visibility: simple rule from the builder, or an advanced engine
    // expression passed through untouched (validated, never flattened).
    const rule = fieldVisibility(f as unknown as ScreenField);
    const advanced = !rule && hasAdvancedVisibility(f as unknown as ScreenField)
      ? (f.visibleIf ?? f.visible_if ?? f.showIf ?? f.visibility) : null;
    if (rule && rule.field === key)
      errors.push(`“${label}” cannot be shown/hidden based on itself.`);
    let def = fieldDefault(f as unknown as ScreenField);
    if (type === "multi-select" && typeof def === "string")
      def = def.split(",").map((s) => s.trim()).filter(Boolean);
    if (type === "checkbox" && typeof def === "string")
      def = /^(true|yes|on|1)$/i.test(def);
    // Validation is allowlisted + bounded, never passed through raw
    // (an unbounded pattern is a ReDoS on every record save).
    const rawValidation = asRecord(f.validation);
    let validation: Record<string, unknown> | undefined;
    if (rawValidation) {
      validation = {};
      for (const k of ["min", "max", "minLength", "maxLength"] as const) {
        const v = rawValidation[k];
        if (typeof v === "number" && Number.isFinite(v)) validation[k] = v;
      }
      if (typeof rawValidation.pattern === "string" && rawValidation.pattern) {
        if (rawValidation.pattern.length > 200 ||
            /\([^)]*[+*][^)]*\)\s*[+*{]/.test(rawValidation.pattern))
          errors.push(`“${label}” pattern is too long or unsafe (nested quantifiers).`);
        else {
          try { new RegExp(rawValidation.pattern); validation.pattern = rawValidation.pattern; }
          catch { errors.push(`“${label}” pattern is not a valid regular expression.`); }
        }
      }
      if (typeof rawValidation.message === "string" && rawValidation.message.trim())
        validation.message = rawValidation.message.trim().slice(0, 200);
      if (!Object.keys(validation).length) validation = undefined;
    }
    const rawRoles = Array.isArray(f.visibleRoles) ? f.visibleRoles
      : Array.isArray(f.visible_roles) ? f.visible_roles : null;
    const ALL = ["owner", "admin", "manager", "rep", "viewer"];
    let visibleRoles: string[] | undefined;
    if (rawRoles) {
      const cleaned = [...new Set(rawRoles
        .map((r) => cleanStr(r, 30).toLowerCase()).filter(Boolean))];
      const unknown = cleaned.filter((r) => !ALL.includes(r));
      if (unknown.length)
        errors.push(`“${label}” field visibility names unknown role “${unknown[0]}”.`);
      // Preserve an explicit [] (owner/admin-only) and any subset;
      // all-roles = unrestricted, stored as absent.
      visibleRoles = cleaned.length < ALL.length
        ? cleaned.filter((r) => ALL.includes(r)) : undefined;
      if (rawRoles.length === 0) visibleRoles = [];
    }
    if (type === "select" && typeof def === "string" && def &&
        options && !options.includes(def))
      errors.push(`“${label}” default “${def}” is not one of its options.`);
    if (type === "multi-select" && Array.isArray(def) && options &&
        def.some((v) => !options.includes(String(v))))
      errors.push(`“${label}” default is not one of its options.`);
    fields.push({
      key, label, type: type as FieldType,
      ...(options ? { options } : {}),
      ...(f.required === true && type !== "computed" ? { required: true } : {}),
      ...(lookupEntity ? { lookupEntity } : {}),
      ...(type === "computed" && formula ? { formula } : {}),
      ...(rule && rule.field !== key
        ? { visibleIf: visibilityToExpr({ ...rule, value: rule.value.slice(0, 200) }) }
        : advanced ? { visibleIf: advanced } : {}),
      ...(def !== undefined && type !== "computed" ? { defaultValue: def } : {}),
      ...(f.unique === true ? { unique: true } : {}),
      ...(visibleRoles ? { visibleRoles } : {}),
      ...(editableRoles ? { editableRoles } : {}),
      ...(requiredIf ? { requiredIf } : {}),
      ...(fileAccept?.length ? { fileAccept } : {}),
      ...(fileMaxMb ? { fileMaxMb } : {}),
      ...(f.public === true || f.is_public === true ||
          f.visibility === "public" ? { public: true } : {}),
      ...(validation ? { validation } : {}),
    } as ScreenField);
  }
  const keys = fields.map((f) => f.key);
  for (const f of fields) {
    if (isComputedField(f)) {
      const err = formulaError(fieldComputedFormula(f));
      if (err) errors.push(`“${f.label}”: ${err}`);
      else
        for (const e of validateFormula(fieldComputedFormula(f),
            fields.map((x) => ({ key: x.key, type: screenFieldType(x) }))))
          errors.push(`“${f.label}”: ${e}`);
      if (formulaReferences(fieldComputedFormula(f)).includes(f.key))
        errors.push(`“${f.label}” formula cannot reference itself.`);
    }
    const rule = fieldVisibility(f);
    if (rule && !usedKeys.has(rule.field))
      errors.push(`“${f.label}” show/hide rule uses a field that no longer exists.`);
    if (hasAdvancedVisibility(f))
      for (const err of validateExpression(f.visibleIf, { fieldKeys: keys }))
        errors.push(`“${f.label}” visibility: ${err}`);
    if (f.requiredIf)
      for (const err of validateExpression(f.requiredIf, { fieldKeys: keys }))
        errors.push(`“${f.label}” requiredIf: ${err}`);
  }
  if (errors.length) return { ok: false, errors: [...new Set(errors)] };

  const keyList = (v: unknown): string[] => Array.isArray(v)
    ? [...new Set(v.map((k) => cleanStr(k, 50)).filter((k) => usedKeys.has(k)))]
    : [];
  const viewsRaw = asRecord(root.views) ?? {};
  const formRaw = asRecord(root.form) ?? {};
  const dashRaw = asRecord(root.dashboard) ?? {};
  const widgets: DashboardWidget[] = (Array.isArray(dashRaw.widgets)
    ? dashRaw.widgets : []).slice(0, 8).flatMap((w) => {
      const r = asRecord(w);
      if (!r) return [];
      const kind = ["count", "group_by", "sum", "avg", "min", "max",
        "monthly"].includes(String(r.kind))
        ? r.kind as DashboardWidget["kind"] : null;
      const label = cleanStr(r.label, 80);
      const field = cleanStr(r.field, 50);
      if (!kind || !label) return [];
      if (!["count", "monthly"].includes(kind) && !usedKeys.has(field))
        return [];
      return [{ kind, label,
        ...(["count", "monthly"].includes(kind) ? {} : { field }) }];
    });
  return {
    ok: true,
    payload: {
      fields,
      views: {
        listColumns: keyList(viewsRaw.listColumns),
        detailFields: keyList(viewsRaw.detailFields),
      },
      form: { fields: keyList(formRaw.fields) },
      dashboard: { widgets },
    },
  };
}

/** Destructive edits vs the live schema (publish-gate warning list). */
export function destructiveFieldChanges(
  live: ScreenField[], draft: ScreenField[],
): string[] {
  const out: string[] = [];
  const draftByKey = new Map(draft.map((f) => [f.key, f]));
  for (const old of live) {
    const next = draftByKey.get(old.key);
    if (!next) { out.push(`Remove field “${old.label}” (stored values stay but are hidden)`); continue; }
    if (screenFieldType(next) !== screenFieldType(old))
      out.push(`Change “${old.label}” type ${screenFieldType(old)} → ${screenFieldType(next)}`);
    if (!old.required && next.required)
      out.push(`Make “${old.label}” required (existing records may not have it)`);
    for (const opt of old.options ?? [])
      if (!(next.options ?? []).includes(opt))
        out.push(`Remove option “${opt}” from “${old.label}”`);
    if ((old.lookupEntity ?? "") !== (next.lookupEntity ?? ""))
      out.push(`Repoint “${old.label}” lookup ${old.lookupEntity ?? "—"} → ${next.lookupEntity ?? "—"}`);
    const vis = (f: ScreenField) =>
      (f.visibleRoles ?? f.visible_roles)?.length
        ? (f.visibleRoles ?? f.visible_roles)!
        : (f.visibleRoles ?? f.visible_roles) ? [] : null;
    const beforeVis = vis(old), afterVis = vis(next);
    if (beforeVis !== null && afterVis === null)
      out.push(`Make “${old.label}” visible to every role`);
    else if (beforeVis !== null && afterVis !== null)
      for (const role of afterVis)
        if (!beforeVis.includes(role))
          out.push(`Make “${old.label}” visible to role “${role}”`);
    if (old.visibleIf && !next.visibleIf)
      out.push(`Remove the show/hide rule from “${old.label}”`);
    if (old.editableRoles && !next.editableRoles)
      out.push(`Make “${old.label}” editable by every editor role`);
    else if (old.editableRoles && next.editableRoles)
      for (const role of next.editableRoles)
        if (!old.editableRoles.includes(role))
          out.push(`Make “${old.label}” editable by role “${role}”`);
    if (old.unique && !next.unique)
      out.push(`Drop uniqueness from “${old.label}”`);
    if (isComputedField(old) && isComputedField(next) &&
        fieldComputedFormula(old) !== fieldComputedFormula(next))
      out.push(`Change “${old.label}” formula`);
  }
  return out;
}
