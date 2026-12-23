/**
 * Custom App builder — DB shell (Phase 5, spec §10 + §18.10).
 * Server-only. Works on the EXISTING custom_modules/custom_records
 * tables: draft modules / draft_fields until an explicit Publish,
 * sample records only in environment='test', destructive schema
 * changes gated by publishDecision() in ./plan.ts. Every query is
 * org-scoped; RLS (member read / editor write) stays in force and
 * per-entity permissions narrow it further in the app layer.
 * Pre-migration (20261219170000 not applied) reads degrade to the
 * old columns and writes that need new columns report the migration.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  ALL_ROLES, CUSTOM_APPS_MIGRATION_FILE, DEFAULT_PERMISSIONS,
  canEditField, canModuleAccess, diffSchema, isFieldRequired, planErrors,
  publishDecision, isFieldVisible as expressionFieldVisible,
  sampleRecordsFor, slugify,
  type AppEntity, type AppField, type ApprovalConfig, type CustomAppPlan,
  type EntityConfig, type EntityPermissions, type FieldType,
  type PublishedEntity, type ReportSpec, type SchemaChange,
  type ValidationRule,
} from "./plan.ts";
import {
  evaluateExpression, evaluateFormula, evaluateFormulaValue,
  formulaRelatedEntities, parseFormula, type FormulaContext,
  type FormulaValue,
} from "./expressions.ts";
import {
  approvalNeeded, approvalStatusValue, canDecideApproval,
  fileExtension, isCustomFilePath, linksForRecord, schemaHash,
  validateFileUpload,
} from "./phase7.ts";

export const PHASE7_MIGRATION_FILE =
  "20261223261000_phase7_custom_apps.sql";
// NOTE: domain-event / workflow emitters are lazy-imported inside
// emitCustomRecordEvent (same pattern as modules/actions.ts) so the
// pure helpers below stay importable by node --test without the
// "@/..." alias or server-only modules.

/* ---------------- Phase 2: Power Apps record layer ----------------
 * Extended field JSON (stored in the existing fields/draft_fields
 * jsonb — no migration): plan.ts AppField plus validation /
 * visibility / computed metadata. Aliases are read tolerantly so
 * fields authored by the plan engine, the manual parser below, or
 * older rows all enforce the same way. Enforcement is APP-LAYER on
 * top of workspace RLS (see docs/CUSTOM_APP_BUILDER.md honest
 * limits): every service/action path here checks it, but a member
 * querying Supabase directly is still bound by RLS only — there is
 * no per-entity / per-field RLS policy.
 */
/** Canonical plan.ts field types; stored alias spellings
 *  ("multiselect", "formula", …) are normalised at runtime by
 *  normalizeFieldType, so the static type stays assignable to
 *  AppField/ScreenField everywhere ModuleRow already flows. */
export type ExtendedFieldType = FieldType;

export interface RecordField extends AppField {
  type: ExtendedFieldType;
  /** Roles that may SEE this field; absent/empty = everyone who can
   *  view the entity. Owner/admin always see everything. */
  visibleRoles?: string[];
  visible_roles?: string[];
  unique?: boolean;
  min?: number; max?: number;
  minValue?: number; maxValue?: number;
  /** Regex the (string) value must match. */
  pattern?: string; regex?: string;
  maxLength?: number;
  default?: unknown;
  /** Computed fields: arithmetic formula over sibling numeric
   *  field keys (expressions.ts), e.g. "price * qty". */
  formula?: string; expression?: string; computedFormula?: string;
  [key: string]: unknown;
}

export type RecordScope = "own" | "team" | "org";

/** Access metadata kept in config/draft_config jsonb. */
export interface ModuleAccessConfig {
  permissions?: EntityPermissions;
  /** field key → roles that may see it (mirror of field.visibleRoles). */
  fieldVisibility?: Record<string, string[]>;
  /** own = only records you own; team = yours + teamUserIds the
   *  caller supplies (no team table exists yet — see scopeOwnerIds);
   *  org = every record in the workspace (default). */
  recordScope?: RecordScope;
  ownerScope?: RecordScope;
  record_scope?: RecordScope;
  validationRules?: ValidationRule[];
  approval?: ApprovalConfig;
  reports?: ReportSpec[];
  [key: string]: unknown;
}

export interface ModuleRow {
  id: string;
  org_id: string;
  name: string;
  slug: string;
  icon: string;
  fields: RecordField[];
  status?: string | null;
  app_key?: string | null;
  draft_fields?: RecordField[] | null;
  draft_config?: Record<string, unknown> | null;
  config?: Record<string, unknown> | null;
  version?: number | null;
  published_at?: string | null;
}

export const moduleStatus = (m: Pick<ModuleRow, "status">) => m.status ?? "published";
export const logicalSlug = (m: Pick<ModuleRow, "config" | "draft_config" | "slug">) =>
  String((m.config as { logicalSlug?: string } | null)?.logicalSlug ??
    (m.draft_config as { logicalSlug?: string } | null)?.logicalSlug ?? m.slug);
export const modulePermissions = (m: Pick<ModuleRow, "config">) =>
  (m.config as { permissions?: EntityConfig["permissions"] } | null)?.permissions;

/** Effective access config: live config, or draft merged over it in
 *  test/preview mode (draft permissions never govern live records). */
export function moduleAccessConfig(
  m: Pick<ModuleRow, "config" | "draft_config">, testMode = false
): ModuleAccessConfig {
  const live = (m.config ?? {}) as ModuleAccessConfig;
  if (!testMode) return live;
  return { ...live, ...((m.draft_config ?? {}) as ModuleAccessConfig) };
}

export const moduleRecordScope = (
  m: Pick<ModuleRow, "config" | "draft_config">, testMode = false
): RecordScope => {
  const c = moduleAccessConfig(m, testMode);
  const scope = c.recordScope ?? c.ownerScope ?? c.record_scope;
  return scope === "own" || scope === "team" ? scope : "org";
};

const TYPE_ALIASES: Record<string, string> = {
  multiselect: "multi-select", multi_select: "multi-select",
  multiSelect: "multi-select", "datetime-local": "datetime",
  date_time: "datetime", formula: "computed", calculated: "computed",
  member: "user", assignee: "user",
};
export const normalizeFieldType = (f: Pick<RecordField, "type">): string =>
  TYPE_ALIASES[String(f.type)] ?? String(f.type);

export const fieldFormula = (f: RecordField): string | undefined =>
  f.formula ?? f.expression ?? f.computedFormula;
export const isComputedField = (f: RecordField): boolean =>
  normalizeFieldType(f) === "computed" || !!fieldFormula(f);

/** Roles allowed to see a field, or null = unrestricted. */
export function fieldVisibleRoles(
  f: RecordField, config?: ModuleAccessConfig | null
): string[] | null {
  // A config entry is authoritative even when empty ([] = owner/
  // admin only); an empty field-level list means unrestricted.
  if (config?.fieldVisibility && f.key in config.fieldVisibility)
    return config.fieldVisibility[f.key] ?? [];
  const roles = f.visibleRoles ?? f.visible_roles;
  return roles?.length ? roles : null;
}

export function isFieldVisible(
  f: RecordField, role: string, config?: ModuleAccessConfig | null
): boolean {
  if (role === "owner" || role === "admin") return true;
  const roles = fieldVisibleRoles(f, config);
  return !roles || roles.includes(role);
}

export const visibleFieldsForRole = (
  fields: RecordField[], role: string, config?: ModuleAccessConfig | null
): RecordField[] => fields.filter((f) => isFieldVisible(f, role, config));

/** Copy of record values with fields this role may not see removed.
 *  Unknown stored keys are dropped too (schema is the allow-list). */
export function stripHiddenFieldValues(
  fields: RecordField[], values: Record<string, unknown> | null | undefined,
  role: string, config?: ModuleAccessConfig | null
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const hiddenKeys = new Set(fields
    .filter((f) => !isFieldVisible(f, role, config)).map((f) => f.key));
  // A computed field derived (transitively) from a hidden field
  // leaks that field's value (salary * 1 reveals salary), so it is
  // hidden too unless the role may see every input.
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of fields) {
      if (hiddenKeys.has(f.key) || !isComputedField(f)) continue;
      const formula = fieldFormula(f);
      if (formula && formulaIdentifiers(formula)
          .some((id) => hiddenKeys.has(id))) {
        hiddenKeys.add(f.key); grew = true;
      }
    }
  }
  for (const f of fields)
    if (!hiddenKeys.has(f.key) && values && f.key in values &&
        (!f.visibleIf ||
          expressionFieldVisible(f as AppField, values, { role })))
      out[f.key] = values[f.key];
  return out;
}

/**
 * Owner ids a scoped query may return, or null = whole org.
 * Owner/admin are never scoped out. There is no team/hierarchy
 * table in the schema, so "team" means the actor plus the
 * teamUserIds the caller supplies; with none supplied it safely
 * degrades to "own" for non-managers rather than leaking org-wide.
 */
export function scopeOwnerIds(
  actor: { userId: string; role: string; teamUserIds?: string[] },
  scope: RecordScope
): string[] | null {
  if (scope === "org" || actor.role === "owner" || actor.role === "admin")
    return null;
  if (scope === "team")
    return [...new Set([actor.userId, ...(actor.teamUserIds ?? [])])];
  return [actor.userId];
}

export const scopeAllowsOwner = (
  actor: { userId: string; role: string; teamUserIds?: string[] },
  scope: RecordScope, ownerId: string | null | undefined
): boolean => {
  const ids = scopeOwnerIds(actor, scope);
  return ids === null || (!!ownerId && ids.includes(ownerId));
};

/* ---- permissions editor: normalise + widening (publish) gate ---- */

export interface PermissionsInput {
  permissions?: Partial<EntityPermissions>;
  fieldVisibility?: Record<string, string[]>;
  recordScope?: RecordScope;
}

const cleanRoles = (roles: unknown): string[] =>
  [...new Set((Array.isArray(roles) ? roles : [])
    .map((r) => String(r).trim().toLowerCase())
    .filter((r) => (ALL_ROLES as readonly string[]).includes(r)))];

export interface NormalizedPermissions {
  permissions: EntityPermissions;
  fieldVisibility: Record<string, string[]>;
  recordScope: RecordScope;
}

export function normalizePermissionsInput(
  input: PermissionsInput, fields: RecordField[]
): { ok: true; value: NormalizedPermissions } | { ok: false; error: string } {
  const raw = input.permissions ?? {};
  for (const action of ["view", "edit", "delete"] as const)
    for (const role of raw[action] ?? [])
      if (!(ALL_ROLES as readonly string[]).includes(String(role).toLowerCase()))
        return { ok: false, error: `Unknown role “${role}” in ${action} permissions.` };
  const view = cleanRoles(raw.view ?? DEFAULT_PERMISSIONS.view);
  const permissions: EntityPermissions = {
    view,
    // Viewer can never edit/delete, and nobody edits/deletes blind:
    // edit/delete roles must also be able to view (owner/admin are
    // exempt — they bypass). canModuleAccess enforces it too; strip
    // here so the stored config never claims otherwise.
    edit: cleanRoles(raw.edit ?? DEFAULT_PERMISSIONS.edit)
      .filter((r) => r !== "viewer" &&
        (view.includes(r) || r === "owner" || r === "admin")),
    delete: cleanRoles(raw.delete ?? DEFAULT_PERMISSIONS.delete)
      .filter((r) => r !== "viewer" &&
        (view.includes(r) || r === "owner" || r === "admin")),
  };
  const fieldVisibility: Record<string, string[]> = {};
  for (const [key, roles] of Object.entries(input.fieldVisibility ?? {})) {
    if (!fields.some((f) => f.key === key))
      return { ok: false, error: `Field visibility names unknown field “${key}”.` };
    for (const role of roles ?? [])
      if (!(ALL_ROLES as readonly string[]).includes(String(role).toLowerCase()))
        return { ok: false, error: `Unknown role “${role}” in visibility for “${key}”.` };
    const cleaned = cleanRoles(roles);
    // All roles listed = unrestricted; store nothing (absent = open).
    if (cleaned.length && cleaned.length < ALL_ROLES.length)
      fieldVisibility[key] = cleaned;
    else if (!cleaned.length)
      fieldVisibility[key] = []; // explicitly owner/admin-only
  }
  const recordScope = input.recordScope ?? "org";
  if (!["own", "team", "org"].includes(recordScope))
    return { ok: false, error: `Unknown record scope “${recordScope}”.` };
  return { ok: true, value: { permissions, fieldVisibility, recordScope } };
}

/** Human-readable widenings vs the current config. Widening access
 *  is destructive in the publish-gate sense (diffSchema already
 *  treats permission widening that way): it needs explicit approval
 *  at save time AND still only lands in the draft until Publish. */
export function permissionWideningChanges(
  current: ModuleAccessConfig, fields: RecordField[],
  next: NormalizedPermissions
): string[] {
  const changes: string[] = [];
  const curPerms = { ...DEFAULT_PERMISSIONS, ...(current.permissions ?? {}) };
  for (const action of ["view", "edit", "delete"] as const)
    for (const role of next.permissions[action] ?? [])
      if (!(curPerms[action] ?? []).includes(role))
        changes.push(`Widen ${action} permission to role “${role}”`);
  for (const f of fields) {
    const before = fieldVisibleRoles(f, current);
    const after = next.fieldVisibility[f.key]?.length
      ? next.fieldVisibility[f.key]
      : f.key in next.fieldVisibility ? [] : null;
    if (before === null) continue; // already unrestricted
    if (after === null) {
      changes.push(`Make field “${f.label}” visible to every role`);
      continue;
    }
    for (const role of after)
      if (!before.includes(role))
        changes.push(`Make field “${f.label}” visible to role “${role}”`);
  }
  const rank: Record<RecordScope, number> = { own: 0, team: 1, org: 2 };
  const curScope = current.recordScope ?? current.ownerScope ??
    current.record_scope ?? "org";
  if (rank[next.recordScope] > rank[curScope])
    changes.push(`Widen record scope ${curScope} → ${next.recordScope}`);
  return changes;
}

const storedConfig = (plan: CustomAppPlan, e: AppEntity) => ({
  ...e.config, logicalSlug: e.slug, appName: plan.appName, appKey: plan.appKey,
});

export async function loadModulesByIds(
  client: SupabaseClient, orgId: string, ids: string[]
): Promise<ModuleRow[]> {
  if (!ids.length) return [];
  const { data } = await client.from("custom_modules").select("*")
    .eq("org_id", orgId).in("id", ids)
    .then((r) => r, () => ({ data: null }));
  return (data ?? []) as ModuleRow[];
}

export async function loadModuleBySlug(
  client: SupabaseClient, orgId: string, slug: string
): Promise<ModuleRow | null> {
  const { data } = await client.from("custom_modules").select("*")
    .eq("org_id", orgId).eq("slug", slug).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  return (data as ModuleRow | null) ?? null;
}

/**
 * Plan → draft modules. New entities are created status='draft'
 * (invisible to non-managers, no live records). Entities that are
 * already published only get draft_fields/draft_config — the live
 * schema is untouched until Publish. A slug already used by an
 * unrelated module is suffixed with the app key, never overwritten.
 */
export async function buildDraftModules(
  client: SupabaseClient, orgId: string, plan: CustomAppPlan
): Promise<{ ok: true; moduleIds: Record<string, string> } | { ok: false; error: string }> {
  const errors = planErrors(plan);
  if (errors.length) return { ok: false, error: errors[0].message };
  const moduleIds: Record<string, string> = {};
  for (const e of plan.entities) {
    const existing = await loadModuleBySlug(client, orgId, e.slug);
    const mine = existing && (existing.app_key === plan.appKey ||
      logicalSlug(existing) === e.slug && existing.app_key === plan.appKey);
    if (existing && mine) {
      const patch = moduleStatus(existing) === "published"
        ? { draft_fields: e.fields, draft_config: storedConfig(plan, e) }
        : { name: e.name, icon: e.icon, fields: e.fields,
            draft_fields: e.fields, draft_config: storedConfig(plan, e),
            app_key: plan.appKey, status: "draft" };
      const { error } = await client.from("custom_modules").update(patch)
        .eq("org_id", orgId).eq("id", existing.id);
      if (error) return { ok: false, error: migrationHint(error.message) };
      moduleIds[e.slug] = existing.id;
      continue;
    }
    const slug = existing ? slugify(`${plan.appKey}-${e.slug}`).slice(0, 50) : e.slug;
    const clash = existing ? await loadModuleBySlug(client, orgId, slug) : null;
    if (clash && clash.app_key !== plan.appKey)
      return { ok: false, error: `A module already uses slug “${slug}”. Rename the entity in the plan and rebuild.` };
    if (clash) {
      const patch = moduleStatus(clash) === "published"
        ? { draft_fields: e.fields, draft_config: storedConfig(plan, e) }
        : { name: e.name, icon: e.icon, fields: e.fields,
            draft_fields: e.fields, draft_config: storedConfig(plan, e),
            app_key: plan.appKey, status: "draft" };
      const { error } = await client.from("custom_modules").update(patch)
        .eq("org_id", orgId).eq("id", clash.id);
      if (error) return { ok: false, error: migrationHint(error.message) };
      moduleIds[e.slug] = clash.id; continue;
    }
    const { data, error } = await client.from("custom_modules").insert({
      org_id: orgId, name: e.name, slug, icon: e.icon, fields: e.fields,
      draft_fields: e.fields, draft_config: storedConfig(plan, e),
      app_key: plan.appKey, status: "draft",
    }).select("id").single();
    if (error) return { ok: false, error: migrationHint(error.message) };
    moduleIds[e.slug] = (data as { id: string }).id;
  }
  return { ok: true, moduleIds };
}

const migrationHint = (message: string) =>
  /status|app_key|draft_|config|environment|is_sample|related_record|schema cache|column/i.test(message)
    ? `Custom-apps columns not found yet. Apply migration ${CUSTOM_APPS_MIGRATION_FILE} in Supabase, wait ~30 seconds, then try again. (${message})`
    : message;

export interface PublishResult {
  changes: SchemaChange[];
  published: { name: string; slug: string; version: number }[];
  archived: string[];
  workflowsInstalled: string[];
}

/**
 * Explicit Publish: validate → diff vs the live schema → destructive
 * gate → flip draft to live per entity (removed entities are
 * archived, never deleted; removed fields keep their stored values).
 * Suggested workflows are installed INACTIVE for review in Automation.
 */
export async function publishCustomApp(
  client: SupabaseClient, orgId: string, plan: CustomAppPlan,
  moduleIds: Record<string, string>, approvedDestructive: boolean
): Promise<{ ok: true; data: PublishResult } | { ok: false; error: string; changes?: SchemaChange[] }> {
  const errors = planErrors(plan);
  if (errors.length) return { ok: false, error: `Publish blocked by validation: ${errors[0].message}` };
  if (new Set(Object.values(moduleIds)).size !== plan.entities.length)
    return { ok: false, error: "Two entities point at the same draft module — build the draft again before publishing." };
  const rows = await loadModulesByIds(client, orgId, Object.values(moduleIds));
  if (rows.length !== plan.entities.length)
    return { ok: false, error: "Draft modules are missing — build the draft again before publishing." };
  const byLogical = new Map(rows.map((r) => [logicalSlug(r), r]));
  // Other published entities of this app that the plan no longer has.
  const { data: appRows } = await client.from("custom_modules").select("*")
    .eq("org_id", orgId).eq("app_key", plan.appKey)
    .then((r) => r, () => ({ data: null }));
  const allRows = (appRows ?? []) as ModuleRow[];
  const published: PublishedEntity[] = allRows
    .filter((r) => moduleStatus(r) === "published")
    .map((r) => ({
      slug: logicalSlug(r), fields: r.fields ?? [],
      config: (r.config ?? {}) as Partial<EntityConfig>,
    }));
  const changes = diffSchema(published, plan.entities);
  const decision = publishDecision(changes, approvedDestructive);
  if (!decision.ok) return { ok: false, error: decision.reason!, changes };

  const result: PublishResult = { changes, published: [], archived: [], workflowsInstalled: [] };
  for (const e of plan.entities) {
    const row = byLogical.get(e.slug) ?? rows.find((r) => r.id === moduleIds[e.slug])!;
    const wasPublished = moduleStatus(row) === "published";
    const version = wasPublished ? (row.version ?? 1) + 1 : 1;
    const { error } = await client.from("custom_modules").update({
      name: e.name, icon: e.icon, fields: e.fields, config: storedConfig(plan, e),
      draft_fields: null, draft_config: {}, status: "published",
      version, published_at: new Date().toISOString(), app_key: plan.appKey,
    }).eq("org_id", orgId).eq("id", row.id);
    if (error) return { ok: false, error: migrationHint(error.message), changes };
    result.published.push({ name: e.name, slug: row.slug, version });
    // Schema-version snapshot (Phase 7 table; a DB trigger also
    // snapshots direct writes). Best-effort pre-migration.
    await client.from("custom_schema_versions").insert({
      org_id: orgId, module_id: row.id, version,
      fields: e.fields, config: storedConfig(plan, e),
      schema_hash: schemaHash(e.fields, storedConfig(plan, e)),
      note: "Published from custom app builder",
    }).then(() => undefined, () => undefined);
    for (const wf of e.config.workflows) {
      const { data: existingWf } = await client.from("workflows").select("id")
        .eq("org_id", orgId).eq("name", wf.name).maybeSingle()
        .then((r) => r, () => ({ data: null }));
      if (existingWf) continue;
      const { error: wfError } = await client.from("workflows").insert({
        org_id: orgId, name: wf.name, trigger_event: wf.trigger,
        conditions: wf.conditionField
          ? { op: "and", conditions: [
              { field: "module_slug", operator: "eq", value: row.slug },
              { field: wf.conditionField, operator: "eq",
                value: wf.conditionEquals ?? "" },
            ] }
          : { field: "module_slug", equals: row.slug },
        actions: [{
          type: wf.action,
          title: `Follow up new ${e.name.replace(/s$/, "")}`, due_days: 1,
          ...(wf.params ?? {}),
        }],
        is_active: false,
      });
      if (!wfError) result.workflowsInstalled.push(wf.name);
    }
  }
  for (const row of allRows) {
    if (moduleStatus(row) === "published" &&
        !plan.entities.some((e) => e.slug === logicalSlug(row))) {
      await client.from("custom_modules")
        .update({ status: "archived", draft_fields: null, draft_config: {} })
        .eq("org_id", orgId).eq("id", row.id);
      result.archived.push(row.name);
    }
  }
  return { ok: true, data: result };
}

/** Snapshot of the app schema for a Studio version (rollback source). */
export function appSnapshot(plan: CustomAppPlan, rows: ModuleRow[]) {
  return {
    customApp: {
      appName: plan.appName, appKey: plan.appKey, purpose: plan.purpose,
      entities: plan.entities.map((e) => {
        const row = rows.find((r) => logicalSlug(r) === e.slug);
        return {
          moduleId: row?.id ?? null, moduleSlug: row?.slug ?? e.slug,
          status: row ? moduleStatus(row) : "draft",
          name: e.name, slug: e.slug, icon: e.icon,
          fields: e.fields, config: e.config,
        };
      }),
    },
  };
}

export interface AppSnapshotEntity {
  moduleId: string | null; moduleSlug: string; status: string;
  name: string; slug: string; icon: string;
  fields: AppEntity["fields"]; config: EntityConfig;
}

/**
 * Rollback: restore a version snapshot into the DRAFT (live schema
 * untouched). Publishing the restored draft goes through the same
 * destructive gate as any other publish.
 */
export async function rollbackToSnapshot(
  client: SupabaseClient, orgId: string,
  snapshot: { appName: string; appKey: string; purpose?: string; entities: AppSnapshotEntity[] }
): Promise<{ ok: true; plan: CustomAppPlan; moduleIds: Record<string, string> } | { ok: false; error: string }> {
  const plan: CustomAppPlan = {
    appName: snapshot.appName, appKey: snapshot.appKey,
    purpose: snapshot.purpose ?? "", assumptions: [], questions: [],
    entities: snapshot.entities.map((e) => ({
      name: e.name, slug: e.slug, icon: e.icon, fields: e.fields, config: e.config,
    })),
  };
  const built = await buildDraftModules(client, orgId, plan);
  if (!built.ok) return built;
  return { ok: true, plan, moduleIds: built.moduleIds };
}

/* ---------------- record validation (pure) ---------------- */

export type CleanValues = Record<string, string | boolean | string[]>;

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Validate + clean record values against the (extended) schema.
 * Superset of plan.validateRecordValues: required, number/currency
 * min/max, regex pattern, email/phone format, select/multi-select
 * options, date/datetime, user/lookup ids, defaults (create only),
 * computed fields calculated here (submitted values for computed
 * and for fields hidden from this role are IGNORED — hidden values
 * are preserved from existingValues on update, never overwritten
 * by a crafted submit). Unique/lookup-target/user-membership need
 * the DB and are checked by the *Checked functions below.
 */
export function validatePowerAppRecord(
  fields: RecordField[], values: Record<string, unknown>,
  opts: {
    role?: string;
    config?: ModuleAccessConfig | null;
    existingValues?: Record<string, unknown> | null;
    applyDefaults?: boolean;
    userId?: string;
    now?: Date;
    /** Record-level rules from config.validationRules. */
    rules?: ValidationRule[];
    /** Workspace id: file-field paths must belong to it. */
    orgId?: string;
    /** LOOKUP / *_RELATED / *_LINKED context for computed fields. */
    formulaContext?: FormulaContext;
  } = {}
): { ok: boolean; errors: string[]; clean: CleanValues } {
  const errors: string[] = [];
  const clean: CleanValues = {};
  const role = opts.role ?? "owner";
  const now = opts.now ?? new Date();

  for (const f of fields) {
    if (isComputedField(f)) continue; // calculated below, never submitted
    const type = normalizeFieldType(f);
    const merged = { ...(opts.existingValues ?? {}), ...values };
    const hidden = !isFieldVisible(f, role, opts.config) ||
      !canEditField(f as AppField, role) ||
      (!!f.visibleIf && !expressionFieldVisible(
        f as AppField, merged, { role, id: opts.userId }));
    const requiredNow = !hidden && isFieldRequired(
      f as AppField, merged, { role, id: opts.userId });
    let raw: unknown = hidden ? opts.existingValues?.[f.key] : values[f.key];
    if ((raw == null || raw === "" ||
        (Array.isArray(raw) && !raw.length)) && opts.applyDefaults) {
      const dflt = f.defaultValue ?? f.default;
      if (dflt !== undefined) {
        raw = dflt === "today" ? now.toISOString().slice(0, 10)
          : dflt === "now" ? now.toISOString()
          : dflt === "current_user" ? opts.userId
          : dflt;
      }
    }
    if (type === "checkbox") {
      const v = raw === true || raw === "on" || raw === "true";
      if (requiredNow && !v)
        errors.push(`“${f.label}” must be ticked.`);
      clean[f.key] = v;
      continue;
    }
    if (type === "multi-select" || type === "many-to-many") {
      const list = [...new Set((Array.isArray(raw) ? raw
        : typeof raw === "string" && raw ? raw.split(",") : [])
        .map((x) => String(x).trim()).filter(Boolean))];
      if (!list.length) {
        if (requiredNow) errors.push(`“${f.label}” is required.`);
        continue;
      }
      if (type === "multi-select") {
        const bad = list.filter((x) => !(f.options ?? []).includes(x));
        if (bad.length)
          errors.push(`“${f.label}” must be chosen from: ${(f.options ?? []).join(", ")}.`);
        clean[f.key] = list.slice(0, 50);
      } else {
        if (list.some((x) => !ID_RE.test(x)))
          errors.push(`“${f.label}” contains an invalid record reference.`);
        clean[f.key] = list.slice(0, 100);
      }
      continue;
    }
    const v = raw == null ? "" : String(raw).trim();
    if (!v) {
      // A required field hidden from this role must not deadlock the
      // save — the schema author restricted it; admins can fill it.
      if (requiredNow) errors.push(`“${f.label}” is required.`);
      continue;
    }
    const maxLength = f.validation?.maxLength ?? f.maxLength;
    let out = v.slice(0, maxLength ?? 1000);
    if (maxLength && v.length > maxLength)
      errors.push(`“${f.label}” must be at most ${maxLength} characters.`);
    if (f.validation?.minLength && v.length < f.validation.minLength)
      errors.push(`“${f.label}” must be at least ${f.validation.minLength} characters.`);
    switch (type) {
      case "select":
        if (!(f.options ?? []).includes(v))
          errors.push(`“${f.label}” must be one of: ${(f.options ?? []).join(", ")}.`);
        break;
      case "number": case "currency": {
        const n = Number(v.replace(/[₹$€£,\s]/g, ""));
        if (!Number.isFinite(n)) {
          errors.push(`“${f.label}” must be a number.`);
          break;
        }
        const min = f.validation?.min ?? f.min ?? f.minValue;
        const max = f.validation?.max ?? f.max ?? f.maxValue;
        if (min != null && n < min)
          errors.push(`“${f.label}” must be at least ${min}.`);
        if (max != null && n > max)
          errors.push(`“${f.label}” must be at most ${max}.`);
        out = String(n);
        break;
      }
      case "email":
        if (!EMAIL_RE.test(v)) errors.push(`“${f.label}” must be a valid email.`);
        out = v.toLowerCase();
        break;
      case "phone": {
        const digits = v.replace(/\D/g, "");
        if (!/^\+?[0-9\s\-()]+$/.test(v) || digits.length < 7 || digits.length > 15)
          errors.push(`“${f.label}” must be a valid phone number.`);
        out = (v.startsWith("+") ? "+" : "") + digits;
        break;
      }
      case "date": {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
        const d = m ? new Date(`${v}T00:00:00Z`) : null;
        if (!d || Number.isNaN(d.getTime()) ||
            d.toISOString().slice(0, 10) !== v)
          errors.push(`“${f.label}” must be a valid date (YYYY-MM-DD).`);
        break;
      }
      case "datetime": {
        const d = new Date(v);
        if (Number.isNaN(d.getTime()))
          errors.push(`“${f.label}” must be a valid date and time.`);
        else out = d.toISOString();
        break;
      }
      case "lookup": case "user":
        if (!ID_RE.test(v))
          errors.push(`“${f.label}” must be a valid ${type === "user" ? "member" : "record"} reference.`);
        break;
      case "file":
        if (!isCustomFilePath(v, opts.orgId))
          errors.push(`“${f.label}” must be a file uploaded to this workspace through the form.`);
        break;
    }
    const pattern = f.validation?.pattern ?? f.pattern ?? f.regex;
    if (pattern) {
      try {
        // Schema-authored regex runs on every save: cap length and
        // reject the classic nested-quantifier ReDoS shape.
        if (pattern.length > 200 ||
            /\([^)]*[+*][^)]*\)\s*[+*{]/.test(pattern))
          throw new Error("unsafe pattern");
        if (!new RegExp(pattern).test(out))
          errors.push(`“${f.label}” does not match the required format.`);
      } catch {
        errors.push(`“${f.label}” has an invalid format rule in its schema — ask a workspace admin to fix the field.`);
      }
    }
    clean[f.key] = out;
  }

  // Computed fields: resolve in dependency order (a computed field
  // may reference another), detect cycles instead of looping.
  const computed = fields.filter(isComputedField);
  const pending = new Map(computed.map((f) => [f.key, f]));
  for (let pass = 0; pass <= computed.length && pending.size; pass++) {
    let progressed = false;
    for (const [key, f] of [...pending]) {
      const formula = fieldFormula(f);
      if (!formula) {
        errors.push(`“${f.label}” is computed but has no formula — ask a workspace admin to fix the field.`);
        pending.delete(key); progressed = true; continue;
      }
      const unknown = formulaIdentifiers(formula)
        .filter((id) => !fields.some((x) => x.key === id));
      if (unknown.length) {
        errors.push(`“${f.label}” formula names unknown field “${unknown[0]}”.`);
        pending.delete(key); progressed = true; continue;
      }
      const refs = formulaIdentifiers(formula)
        .filter((id) => pending.has(id) && id !== key);
      if (refs.length) continue; // wait for dependencies
      try {
        const result = evaluateComputedValue(formula, clean,
          opts.formulaContext);
        if (result !== null) clean[key] = String(result);
        else if (f.required)
          errors.push(`“${f.label}” could not be calculated from the other fields.`);
      } catch (e) {
        errors.push(`“${f.label}” could not be calculated: ${e instanceof Error ? e.message : "bad formula"}.`);
      }
      pending.delete(key); progressed = true;
    }
    if (!progressed) break;
  }
  for (const f of pending.values())
    errors.push(`“${f.label}” has a circular formula — ask a workspace admin to fix the field.`);

  // Record-level validation rules (config.validationRules) see the
  // cleaned record, computed fields included.
  for (const rule of opts.rules ?? [])
    if (!evaluateExpression(rule.mustHold, {
      field: clean, this: clean, user: { role, id: opts.userId },
    })) errors.push(rule.message);

  return { ok: errors.length === 0, errors, clean };
}

/* ---- computed formulas: delegated to ./expressions.ts (the one
 *      expression engine — arithmetic over sibling numeric fields,
 *      no eval). Missing inputs / division by zero evaluate to
 *      null, never NaN or a silently wrong stored value. ---- */

export function formulaIdentifiers(formula: string): string[] {
  const parsed = parseFormula(formula.replace(/^=/, ""));
  return "error" in parsed ? [] : parsed.refs;
}

export function evaluateComputedFormula(
  formula: string, values: Record<string, unknown>,
  ctx: FormulaContext = {},
): number | null {
  const parsed = parseFormula(formula.replace(/^=/, ""));
  if ("error" in parsed) throw new Error(parsed.error);
  return evaluateFormula(parsed, values, ctx);
}

/** Text/date/boolean computed values (Phase 7 formulas). */
export function evaluateComputedValue(
  formula: string, values: Record<string, unknown>,
  ctx: FormulaContext = {},
): FormulaValue {
  const parsed = parseFormula(formula.replace(/^=/, ""));
  if ("error" in parsed) throw new Error(parsed.error);
  return evaluateFormulaValue(parsed, values, ctx);
}


/* ---- manual module creation parity ----
 * One field per line:  Label | type | extra
 * Types: text textarea number currency date datetime select
 * multi-select checkbox email phone lookup user computed.
 * extra by type:
 *   select/multi-select: comma options, e.g. New, Paid, *required
 *   lookup: target entity slug, e.g. properties
 *   computed: formula, e.g. price * qty
 *   others: ;-directives min=0; max=10; unique; required;
 *           default=5; pattern=^[A-Z]+$; visible=owner,admin
 * A trailing * on the label (or *required in extra) = required,
 * exactly like the existing manual form. Callers (crm-actions
 * createCustomModule) adopt this so manual modules get the same
 * field types Urbis/Pages modules already have. */
export const MANUAL_FIELD_TYPES = [
  "text", "textarea", "number", "currency", "date", "datetime",
  "select", "multi-select", "checkbox", "email", "phone",
  "lookup", "user", "computed", "file", "many-to-many",
] as const;

export function parseManualModuleFields(text: string): {
  fields: RecordField[]; errors: string[];
} {
  const fields: RecordField[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const line of text.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 30)) {
    const [labelRaw, typeRaw, ...rest] = line.split("|").map((s) => s?.trim());
    const extra = rest.join("|").trim();
    let label = (labelRaw ?? "").slice(0, 60);
    const requiredMark = label.endsWith("*") || /(^|[;,\s])\*?required\b/i.test(extra);
    label = label.replace(/\*$/, "").trim();
    const key = label.toLowerCase().replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "").slice(0, 50);
    if (!key || !label) { errors.push(`Field line “${line}” needs a label.`); continue; }
    if (seen.has(key)) { errors.push(`Duplicate field “${label}”.`); continue; }
    seen.add(key);
    const typeIn = (typeRaw ?? "text").toLowerCase();
    const type = TYPE_ALIASES[typeIn] ?? typeIn;
    if (!(MANUAL_FIELD_TYPES as readonly string[]).includes(type)) {
      errors.push(`“${label}”: unknown type “${typeRaw}” (use ${MANUAL_FIELD_TYPES.join(", ")}).`);
      continue;
    }
    const field: RecordField = {
      key, label, type: type as FieldType, required: requiredMark,
    };
    if (type === "select" || type === "multi-select") {
      field.options = extra.split(",").map((s) => s.trim())
        .filter((s) => s && !/^\*?required$/i.test(s)).slice(0, 30);
      if (!field.options.length)
        errors.push(`“${label}”: ${type} needs options after the second |.`);
    } else if (type === "lookup" || type === "many-to-many") {
      const target = extra.replace(/;.*$/, "").trim();
      if (target && !/^\*?required$/i.test(target)) field.lookupEntity = slugify(target);
      else errors.push(`“${label}”: ${type} needs the target entity slug after the second |.`);
    } else if (type === "file") {
      for (const directive of extra.split(";").map((x) => x.trim()).filter(Boolean)) {
        const [name, ...valueParts] = directive.split("=");
        const value = valueParts.join("=").trim();
        if (name.trim().toLowerCase() === "accept")
          field.fileAccept = value.split(",").map((x) =>
            x.trim().toLowerCase().replace(/^\./, "")).filter(Boolean);
        else if (name.trim().toLowerCase() === "maxmb")
          field.fileMaxMb = Number(value);
        else if (!/^\*?required$/i.test(directive))
          errors.push(`“${label}”: unknown file setting “${directive}” (use accept=pdf,png; maxmb=5).`);
      }
      if (field.fileMaxMb !== undefined &&
          (!(field.fileMaxMb > 0) || field.fileMaxMb > 25))
        errors.push(`“${label}”: maxmb must be 1–25.`);
    } else if (type === "computed") {
      if (!extra) errors.push(`“${label}”: computed needs a formula after the second |.`);
      else field.formula = extra.replace(/;\s*\*?required\s*$/i, "").trim();
    } else {
      for (const directive of extra.split(";").map((s) => s.trim()).filter(Boolean)) {
        const [name, ...valueParts] = directive.split("=");
        const value = valueParts.join("=").trim();
        switch (name.trim().toLowerCase()) {
          case "min": (field.validation ??= {}).min = Number(value); break;
          case "max": (field.validation ??= {}).max = Number(value); break;
          case "unique": field.unique = true; break;
          case "required": case "*required": field.required = true; break;
          case "default": field.defaultValue = value; break;
          case "pattern": (field.validation ??= {}).pattern = value; break;
          case "visible": {
            const wanted = value.split(",").map((r) => r.trim().toLowerCase()).filter(Boolean);
            const unknown = wanted.filter(
              (r) => !(ALL_ROLES as readonly string[]).includes(r));
            if (unknown.length)
              errors.push(`“${label}”: unknown role “${unknown[0]}” in visible= (use ${ALL_ROLES.join(", ")}).`);
            field.visibleRoles = cleanRoles(wanted);
            break;
          }
          default:
            if (!/^\*?required$/i.test(directive))
              errors.push(`“${label}”: unknown setting “${directive}”.`);
        }
      }
      if ((field.validation?.min != null && !Number.isFinite(field.validation.min)) ||
          (field.validation?.max != null && !Number.isFinite(field.validation.max)))
        errors.push(`“${label}”: min/max must be numbers.`);
      if (field.validation?.min != null && field.validation?.max != null &&
          field.validation.min > field.validation.max)
        errors.push(`“${label}”: min is greater than max.`);
      if (field.validation?.pattern) {
        if (field.validation.pattern.length > 200 ||
            /\([^)]*[+*][^)]*\)\s*[+*{]/.test(field.validation.pattern))
          errors.push(`“${label}”: pattern is too long or unsafe (nested quantifiers).`);
        else try { new RegExp(field.validation.pattern); }
        catch { errors.push(`“${label}”: pattern is not a valid regular expression.`); }
      }
    }
    fields.push(field);
  }
  if (!fields.length && !errors.length)
    errors.push("Add at least one field, one per line: Label | type.");
  return { fields, errors };
}

/** FormData → raw record values for every field type (multiselect
 *  reads all f_<key> entries; computed fields are never read). */
export function recordValuesFromFormData(
  fields: RecordField[], formData: FormData
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const f of fields) {
    if (isComputedField(f)) continue;
    const type = normalizeFieldType(f);
    if (type === "checkbox") {
      values[f.key] = formData.get(`f_${f.key}`) === "on";
      continue;
    }
    if (type === "multi-select" || type === "many-to-many") {
      const all = formData.getAll(`f_${f.key}`)
        .map((v) => (typeof v === "string" ? v.trim() : ""))
        .filter(Boolean);
      // Single comma-joined fallback (text input rendering).
      values[f.key] = all.length === 1 && all[0].includes(",") &&
        !(f.options ?? []).includes(all[0])
        ? all[0].split(",").map((s) => s.trim()).filter(Boolean)
        : all;
      continue;
    }
    const v = formData.get(`f_${f.key}`);
    if (typeof v === "string" && v.trim()) values[f.key] = v.trim().slice(0, 1000);
  }
  return values;
}

/* ---------------- sample / test records ---------------- */

export async function seedSampleRecords(
  client: SupabaseClient, orgId: string, userId: string,
  plan: CustomAppPlan, moduleIds: Record<string, string>
): Promise<{ ok: true; created: number } | { ok: false; error: string }> {
  if (plan.entities.some((e) => !moduleIds[e.slug]))
    return { ok: false, error: "Build the draft first — sample records need their modules." };
  await clearSampleRecords(client, orgId, Object.values(moduleIds));
  const sampleIdByEntity = new Map<string, string>();
  let created = 0;
  for (const e of plan.entities) {
    for (const sample of sampleRecordsFor(e)) {
      const lookupField = e.fields.find((f) => f.type === "lookup" && f.lookupEntity);
      const related = lookupField ? sampleIdByEntity.get(lookupField.lookupEntity!) : undefined;
      const values = { ...sample.values };
      if (lookupField && related) values[lookupField.key] = related;
      // Many-to-many samples link to the target entity's sample only
      // (test→test), so isolation holds by construction.
      for (const f of e.fields)
        if (f.type === "many-to-many" && f.lookupEntity) {
          const target = sampleIdByEntity.get(f.lookupEntity);
          if (target) values[f.key] = [target];
        }
      const { data, error } = await client.from("custom_records").insert({
        org_id: orgId, module_id: moduleIds[e.slug], owner_id: userId,
        title: sample.title, values, environment: "test", is_sample: true,
        related_record_id: related ?? null,
      }).select("id").single();
      if (error) return { ok: false, error: migrationHint(error.message) };
      const sampleId = (data as { id: string }).id;
      const sampleLinks = linksForRecord(e.fields, values).map((l) => ({
        ...l, target_module_id: moduleIds[
          e.fields.find((f) => f.key === l.field_key)?.lookupEntity ?? ""] ?? null,
      }));
      if (sampleLinks.length) {
        const modRow = { id: moduleIds[e.slug] } as ModuleRow;
        const synced = await syncRecordLinks(client,
          { orgId, userId, role: "manager" }, modRow, sampleId,
          sampleLinks, "test");
        if (!synced.ok) return synced;
      }
      if (!sampleIdByEntity.has(e.slug)) sampleIdByEntity.set(e.slug, sampleId);
      created++;
    }
  }
  return { ok: true, created };
}

export async function clearSampleRecords(
  client: SupabaseClient, orgId: string, moduleIds: string[]
): Promise<number> {
  if (!moduleIds.length) return 0;
  const { data } = await client.from("custom_records").delete()
    .eq("org_id", orgId).in("module_id", moduleIds).eq("is_sample", true)
    .select("id").then((r) => r, () => ({ data: null }));
  return data?.length ?? 0;
}

/* ---------------- permissions editor backend ---------------- */

/**
 * Save per-entity view/edit/delete roles, field-level visible
 * roles and the record-owner scope. Manager+ only. The change
 * lands in draft_fields/draft_config and goes live ONLY through
 * the existing publish gate (publishCustomApp / publish module) —
 * a published module's live config is never mutated here. For a
 * still-draft module the draft IS the working schema, so fields
 * are updated alongside. Widening access additionally needs
 * approvedWidening (same destructive-change rule as publish).
 */
export async function saveModulePermissions(
  client: SupabaseClient, actor: RecordActor, mod: ModuleRow,
  input: PermissionsInput, opts: { approvedWidening?: boolean } = {}
): Promise<
  | { ok: true; changes: string[]; publishRequired: boolean }
  | { ok: false; error: string; changes?: string[]; needsApproval?: boolean }
> {
  if (!["owner", "admin", "manager"].includes(actor.role))
    return { ok: false, error: "Only owners, admins and managers can change module permissions." };
  if (moduleStatus(mod) === "archived")
    return { ok: false, error: `“${mod.name}” is archived — restore it before changing permissions.` };
  const baseFields = (mod.draft_fields?.length ? mod.draft_fields : mod.fields) ?? [];
  const normalized = normalizePermissionsInput(input, baseFields);
  if (!normalized.ok) return normalized;
  const next = normalized.value;
  const current = moduleAccessConfig(mod, moduleStatus(mod) !== "published");
  const changes = permissionWideningChanges(current, baseFields, next);
  if (changes.length && !opts.approvedWidening)
    return {
      ok: false, changes, needsApproval: true,
      error: `This widens access — ${changes.join("; ")}. Tick “I approve widening access” and save again. Nothing was changed.`,
    };
  const baseConfig = {
    ...((mod.config ?? {}) as ModuleAccessConfig),
    ...((mod.draft_config ?? {}) as ModuleAccessConfig),
  };
  const draftConfig: ModuleAccessConfig = {
    ...baseConfig,
    permissions: next.permissions,
    fieldVisibility: next.fieldVisibility,
    recordScope: next.recordScope,
  };
  delete draftConfig.ownerScope;
  delete draftConfig.record_scope;
  const draftFields = baseFields.map((f) => {
    const copy: RecordField = { ...f };
    if (f.key in next.fieldVisibility)
      copy.visibleRoles = next.fieldVisibility[f.key];
    else delete copy.visibleRoles;
    delete copy.visible_roles;
    return copy;
  });
  const published = moduleStatus(mod) === "published";
  const patch: Record<string, unknown> = published
    ? { draft_fields: draftFields, draft_config: draftConfig }
    : { fields: draftFields, draft_fields: draftFields, draft_config: draftConfig };
  const { error } = await client.from("custom_modules").update(patch)
    .eq("org_id", actor.orgId).eq("id", mod.id);
  if (error) return { ok: false, error: migrationHint(error.message) };
  return { ok: true, changes, publishRequired: published };
}

/* ---------------- record CRUD (shared: UI + Urbis tool) ---------------- */

export interface RecordActor {
  orgId: string; userId: string; role: string;
  crmAccess?: "none" | "view" | "edit";
  /** For recordScope="team": other member ids whose records the
   *  actor may see (no team table yet — caller supplies them). */
  teamUserIds?: string[];
}

export interface CustomRecordRow {
  id: string; module_id: string; owner_id: string | null;
  title: string; values: Record<string, unknown>;
  contact_id?: string | null; account_id?: string | null;
  environment?: string | null; is_sample?: boolean | null;
  created_at?: string; updated_at?: string;
}

const fieldsFor = (mod: ModuleRow, environment: "live" | "test") =>
  (environment === "test" && mod.draft_fields?.length
    ? mod.draft_fields : mod.fields) ?? [];

/**
 * One event shape for create/update/delete: domain event → outbox
 * → Automation, inline workflow fire only as the pre-migration
 * fallback. Live records only; test/sample never fire.
 * custom_record.deleted is registered in EVENT_DEFS/workflow
 * triggers (migration 20261222110000 widens the DB check).
 */
export async function emitCustomRecordEvent(
  svc: SupabaseClient, actor: RecordActor, mod: ModuleRow,
  eventType: "custom_record.created" | "custom_record.updated" | "custom_record.deleted",
  recordId: string, title: string, visibleValues: Record<string, unknown>
): Promise<void> {
  try {
    const { emitAndProcess } = await import("@/lib/integration/events");
    const emitted = await emitAndProcess(svc, {
      orgId: actor.orgId, eventType,
      aggregateType: "custom_record", aggregateId: recordId,
      actorId: actor.userId,
      ...(eventType === "custom_record.created"
        ? { idempotencyKey: `custom-record-created:${recordId}` }
        : eventType === "custom_record.deleted"
          ? { idempotencyKey: `custom-record-deleted:${recordId}` }
          : {}), // updates: every edit is a distinct event
      payload: { module_slug: mod.slug, module_name: mod.name, title },
    }).catch(() => null);
    if (!emitted) {
      const { fireWorkflows } = await import("@/lib/workflows");
      await fireWorkflows(svc, actor.orgId,
        eventType as Parameters<typeof fireWorkflows>[2], {
          id: recordId, title, module_slug: mod.slug,
          module_name: mod.name, owner_id: actor.userId,
          ...visibleValues,
        }).catch(() => undefined);
    }
  } catch { /* automation never blocks the record change that saved */ }
}

/** Lookup integrity: target exists in THIS org, belongs to the
 *  entity the field points at (logical slug), and a live record
 *  never links to a test/sample record. Returns first related id. */
export interface CheckedLink {
  field_key: string; target_record_id: string;
  target_module_id: string | null;
}

/** Lookup + many-to-many integrity: every target exists in THIS org,
 *  belongs to the entity the field points at (logical slug), and a
 *  live record never links to a test/sample record. Returns the
 *  first lookup id (related_record_id) plus junction rows to sync. */
export async function checkLookupTargets(
  client: SupabaseClient, orgId: string, fields: RecordField[],
  clean: CleanValues, environment: "live" | "test"
): Promise<
  | { ok: true; relatedRecordId: string | null; links: CheckedLink[] }
  | { ok: false; error: string }
> {
  let relatedRecordId: string | null = null;
  const links: CheckedLink[] = [];
  type Target = {
    id: string; module_id?: string;
    environment?: string | null; is_sample?: boolean | null;
    custom_modules?: { slug: string; config?: { logicalSlug?: string } | null } | null;
  };
  const loadTarget = async (targetId: string): Promise<Target | null> => {
    const full = await client.from("custom_records")
      .select("id, module_id, environment, is_sample, custom_modules!inner(slug, config)")
      .eq("org_id", orgId).eq("id", targetId).maybeSingle()
      .then((r) => r, () => ({ data: null, error: { message: "unavailable" } }));
    if (full.data) return full.data as unknown as Target;
    if ((full as { error?: unknown }).error) {
      const basic = await client.from("custom_records")
        .select("id, module_id, custom_modules!inner(slug)")
        .eq("org_id", orgId).eq("id", targetId).maybeSingle()
        .then((r) => r, () => ({ data: null }));
      return (basic.data as unknown as Target | null) ?? null;
    }
    return null;
  };
  for (const f of fields.filter((x) =>
      ["lookup", "many-to-many"].includes(normalizeFieldType(x)))) {
    const raw = clean[f.key];
    const ids = Array.isArray(raw) ? raw
      : typeof raw === "string" && raw ? [raw] : [];
    for (const targetId of ids) {
      const target = await loadTarget(targetId);
      if (!target)
        return { ok: false, error: `“${f.label}” record not found in this workspace.` };
      if (f.lookupEntity) {
        const targetSlug = target.custom_modules?.config?.logicalSlug ??
          target.custom_modules?.slug;
        if (targetSlug !== f.lookupEntity &&
            target.custom_modules?.slug !== f.lookupEntity)
          return { ok: false, error: `“${f.label}” must point to a ${f.lookupEntity} record — that record belongs to a different module.` };
      }
      if (environment === "live" &&
          (target.environment === "test" || target.is_sample))
        return { ok: false, error: `“${f.label}” points to a test/sample record — live records can only link to live records.` };
      if (normalizeFieldType(f) === "lookup") relatedRecordId = targetId;
      else links.push({
        field_key: f.key, target_record_id: targetId,
        target_module_id: target.module_id ?? null,
      });
    }
  }
  return { ok: true, relatedRecordId, links };
}

/** User fields must name a member of THIS workspace. */
export async function checkUserFields(
  client: SupabaseClient, orgId: string, fields: RecordField[],
  clean: CleanValues
): Promise<{ ok: true } | { ok: false; error: string }> {
  for (const f of fields.filter((x) => normalizeFieldType(x) === "user")) {
    const userId = clean[f.key];
    if (typeof userId !== "string" || !userId) continue;
    const { data } = await client.from("organization_members")
      .select("profile_id").eq("org_id", orgId).eq("profile_id", userId)
      .maybeSingle().then((r) => r, () => ({ data: null }));
    if (!data)
      return { ok: false, error: `“${f.label}” must be a member of this workspace.` };
  }
  return { ok: true };
}

/** Unique fields: no other record in the same module + org +
 *  environment holds the same value. App-layer check (no DB unique
 *  index on jsonb values), so a simultaneous double-submit can
 *  still race — same honest limit as the rest of this layer.
 *  Email/phone are normalised before this runs, so those compare
 *  case/format-insensitively; other text compares exactly. */
export async function checkUniqueFields(
  client: SupabaseClient, orgId: string, moduleId: string,
  fields: RecordField[], clean: CleanValues,
  environment: "live" | "test", excludeRecordId?: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  for (const f of fields.filter((x) => x.unique && !isComputedField(x))) {
    const value = clean[f.key];
    if (value == null || value === "" || Array.isArray(value)) continue;
    const query = (withEnv: boolean) => {
      let q = client.from("custom_records").select("id")
        .eq("org_id", orgId).eq("module_id", moduleId)
        .eq(`values->>${f.key}`, String(value));
      if (withEnv) q = q.eq("environment", environment);
      if (excludeRecordId) q = q.neq("id", excludeRecordId);
      return q.limit(1).then((r) => r, () => ({ data: null, error: { message: "unavailable" } }));
    };
    let result = await query(true);
    if ((result as { error?: unknown }).error) result = await query(false);
    if ((result as { error?: unknown }).error)
      return { ok: false, error: `Could not verify “${f.label}” is unique — try again.` };
    if (result.data?.length)
      return { ok: false, error: `“${f.label}” must be unique — another ${environment === "test" ? "test " : ""}record already has “${String(value)}”.` };
  }
  return { ok: true };
}

async function validateAndCheckIntegrity(
  client: SupabaseClient, actor: RecordActor, mod: ModuleRow,
  fields: RecordField[], values: Record<string, unknown>,
  environment: "live" | "test",
  opts: { existingValues?: Record<string, unknown> | null; excludeRecordId?: string;
          contactId?: string | null; accountId?: string | null }
): Promise<
  | { ok: true; clean: CleanValues; relatedRecordId: string | null;
      links: CheckedLink[] }
  | { ok: false; error: string }
> {
  const config = moduleAccessConfig(mod, environment === "test");
  const formulaContext = await loadFormulaContext(
    client, actor, mod, fields,
    { ...(opts.existingValues ?? {}), ...values },
    environment, opts.excludeRecordId);
  const checked = validatePowerAppRecord(fields, values, {
    role: actor.role, config,
    existingValues: opts.existingValues,
    applyDefaults: !opts.existingValues,
    userId: actor.userId,
    rules: config.validationRules,
    orgId: actor.orgId,
    formulaContext,
  });
  if (!checked.ok) return { ok: false, error: checked.errors.join(" ") };
  const lookups = await checkLookupTargets(
    client, actor.orgId, fields, checked.clean, environment);
  if (!lookups.ok) return lookups;
  const users = await checkUserFields(client, actor.orgId, fields, checked.clean);
  if (!users.ok) return users;
  const unique = await checkUniqueFields(
    client, actor.orgId, mod.id, fields, checked.clean,
    environment, opts.excludeRecordId);
  if (!unique.ok) return unique;
  // Linked CRM contact/account must belong to THIS workspace — the
  // FK alone happily stores another tenant's id (existence oracle +
  // cross-workspace linkage in joins/exports).
  for (const [table, id, label] of [
    ["contacts", opts.contactId, "Contact"],
    ["accounts", opts.accountId, "Account"],
  ] as const) {
    if (!id) continue;
    const { data } = await client.from(table).select("id")
      .eq("org_id", actor.orgId).eq("id", id).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!data)
      return { ok: false, error: `${label} not found in this workspace.` };
  }
  return {
    ok: true, clean: checked.clean,
    relatedRecordId: lookups.relatedRecordId, links: lookups.links,
  };
}

export async function createCustomRecordChecked(
  client: SupabaseClient, svc: SupabaseClient | null,
  actor: RecordActor, mod: ModuleRow,
  input: {
    title: string; values: Record<string, unknown>;
    contactId?: string | null; accountId?: string | null;
    environment?: "live" | "test";
  }
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const environment = input.environment ?? "live";
  const status = moduleStatus(mod);
  if (status === "archived")
    return { ok: false, error: `“${mod.name}” is archived — restore it before adding records.` };
  if (environment === "live" && status !== "published")
    return { ok: false, error: `“${mod.name}” is still a draft — publish the app before adding live records. Test records can be added in test mode.` };
  if (environment === "test" && !["owner", "admin", "manager"].includes(actor.role))
    return { ok: false, error: "Only owners, admins and managers can add test records." };
  const config = moduleAccessConfig(mod, environment === "test");
  if (!canModuleAccess({ permissions: config.permissions, role: actor.role, action: "edit", crmAccess: actor.crmAccess }))
    return { ok: false, error: `Your role cannot add ${mod.name} records.` };
  const title = input.title.trim().slice(0, 200);
  if (!title) return { ok: false, error: "Title is required." };
  const fields = fieldsFor(mod, environment);
  const checked = await validateAndCheckIntegrity(
    client, actor, mod, fields, input.values, environment,
    { contactId: input.contactId, accountId: input.accountId });
  if (!checked.ok) return checked;

  const row: Record<string, unknown> = {
    org_id: actor.orgId, module_id: mod.id, owner_id: actor.userId,
    title, values: checked.clean,
    contact_id: input.contactId || null, account_id: input.accountId || null,
    environment, is_sample: false, related_record_id: checked.relatedRecordId,
  };
  let { data, error } = await client.from("custom_records").insert(row)
    .select("id").single();
  if (error && /environment|is_sample|related_record|schema cache|column/i.test(error.message)) {
    // Pre-migration: live records keep working exactly as before.
    if (environment === "test")
      return { ok: false, error: migrationHint(error.message) };
    delete row.environment; delete row.is_sample; delete row.related_record_id;
    ({ data, error } = await client.from("custom_records").insert(row)
      .select("id").single());
  }
  if (error || !data) return { ok: false, error: error?.message ?? "Could not add record." };
  const id = (data as { id: string }).id;
  const synced = await syncRecordLinks(
    client, actor, mod, id, checked.links, environment);
  if (!synced.ok) {
    await client.from("custom_records").delete()
      .eq("org_id", actor.orgId).eq("id", id)
      .then(() => undefined, () => undefined);
    return synced;
  }
  if (approvalNeeded(config.approval, "create", environment, checked.clean)) {
    const asked = await requestRecordApproval(
      client, actor, mod, id, title, config.approval!);
    if (!asked.ok) {
      await client.from("custom_records").delete()
        .eq("org_id", actor.orgId).eq("id", id)
        .then(() => undefined, () => undefined);
      return asked;
    }
  }
  if (environment === "live" && svc)
    await emitCustomRecordEvent(svc, actor, mod,
      "custom_record.created", id, title,
      stripHiddenFieldValues(fields, checked.clean, actor.role, config));
  return { ok: true, id };
}

export async function updateCustomRecordChecked(
  client: SupabaseClient, svc: SupabaseClient | null,
  actor: RecordActor, mod: ModuleRow, recordId: string,
  input: {
    title: string; values: Record<string, unknown>;
    contactId?: string | null; accountId?: string | null;
  }
): Promise<{ ok: true; environment: "live" | "test" } | { ok: false; error: string }> {
  const { data: existing } = await client.from("custom_records")
    .select("*").eq("id", recordId).eq("org_id", actor.orgId)
    .eq("module_id", mod.id).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!existing) return { ok: false, error: "Record not found." };
  const row0 = existing as CustomRecordRow;
  const environment: "live" | "test" =
    row0.environment === "test" || row0.is_sample ? "test" : "live";
  if (moduleStatus(mod) === "archived")
    return { ok: false, error: `“${mod.name}” is archived — restore it before editing records.` };
  if (environment === "test" && !["owner", "admin", "manager"].includes(actor.role))
    return { ok: false, error: "Only owners, admins and managers can edit test records." };
  const config = moduleAccessConfig(mod, environment === "test");
  if (!canModuleAccess({ permissions: config.permissions, role: actor.role, action: "edit", crmAccess: actor.crmAccess }))
    return { ok: false, error: "Your role cannot edit these records." };
  if (!scopeAllowsOwner(actor, moduleRecordScope(mod, environment === "test"), row0.owner_id))
    return { ok: false, error: "This record is outside your record scope — you can only edit records in your scope." };
  const title = input.title.trim().slice(0, 200);
  if (!title) return { ok: false, error: "Title is required." };
  const fields = fieldsFor(mod, environment);
  const checked = await validateAndCheckIntegrity(
    client, actor, mod, fields, input.values, environment,
    { existingValues: row0.values ?? {}, excludeRecordId: recordId,
      contactId: input.contactId, accountId: input.accountId });
  if (!checked.ok) return checked;

  const row: Record<string, unknown> = {
    title, values: checked.clean,
    contact_id: input.contactId || null,
    account_id: input.accountId || null,
    related_record_id: checked.relatedRecordId,
  };
  let { error } = await client.from("custom_records").update(row)
    .eq("id", recordId).eq("org_id", actor.orgId).eq("module_id", mod.id);
  if (error && /related_record|schema cache|column/i.test(error.message)) {
    delete row.related_record_id; // pre-migration column
    ({ error } = await client.from("custom_records").update(row)
      .eq("id", recordId).eq("org_id", actor.orgId).eq("module_id", mod.id));
  }
  if (error) return { ok: false, error: error.message };
  const synced = await syncRecordLinks(
    client, actor, mod, recordId, checked.links, environment);
  if (!synced.ok) return synced;
  if (approvalNeeded(config.approval, "update", environment, checked.clean)) {
    const asked = await requestRecordApproval(
      client, actor, mod, recordId, title, config.approval!);
    if (!asked.ok) return asked;
  }
  const replacedFiles = filePathsIn(fields, row0.values)
    .filter((path) => !filePathsIn(fields, checked.clean).includes(path));
  await removeCustomFiles(svc ?? client, actor.orgId, replacedFiles);
  if (environment === "live" && svc)
    await emitCustomRecordEvent(svc, actor, mod,
      "custom_record.updated", recordId, title,
      stripHiddenFieldValues(fields, checked.clean, actor.role, config));
  return { ok: true, environment };
}

export async function deleteCustomRecordChecked(
  client: SupabaseClient, svc: SupabaseClient | null,
  actor: RecordActor, mod: ModuleRow, recordId: string
): Promise<{ ok: true; environment: "live" | "test" } | { ok: false; error: string }> {
  const { data: existing } = await client.from("custom_records")
    .select("*").eq("id", recordId).eq("org_id", actor.orgId)
    .eq("module_id", mod.id).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!existing) return { ok: false, error: "Record not found." };
  const row0 = existing as CustomRecordRow;
  const environment: "live" | "test" =
    row0.environment === "test" || row0.is_sample ? "test" : "live";
  if (environment === "test" && !["owner", "admin", "manager"].includes(actor.role))
    return { ok: false, error: "Only owners, admins and managers can delete test records." };
  const config = moduleAccessConfig(mod, environment === "test");
  if (!canModuleAccess({ permissions: config.permissions, role: actor.role, action: "delete", crmAccess: actor.crmAccess }))
    return { ok: false, error: "Your role cannot delete these records." };
  if (!scopeAllowsOwner(actor, moduleRecordScope(mod, environment === "test"), row0.owner_id))
    return { ok: false, error: "This record is outside your record scope — you can only delete records in your scope." };
  const { error } = await client.from("custom_records").delete()
    .eq("id", recordId).eq("org_id", actor.orgId).eq("module_id", mod.id);
  if (error) return { ok: false, error: error.message };
  await removeCustomFiles(svc ?? client, actor.orgId,
    filePathsIn(fieldsFor(mod, environment), row0.values));
  if (environment === "live" && svc) {
    const fields = fieldsFor(mod, environment);
    await emitCustomRecordEvent(svc, actor, mod,
      "custom_record.deleted", recordId, row0.title,
      stripHiddenFieldValues(fields, row0.values, actor.role, config));
  }
  return { ok: true, environment };
}

/** Permission-, scope- and field-visibility-filtered record read.
 *  Screens/search should use this (or stripHiddenFieldValues on
 *  rows they already fetched) instead of raw custom_records rows. */
export async function listCustomRecordsChecked(
  client: SupabaseClient, actor: RecordActor, mod: ModuleRow,
  opts: { environment?: "live" | "test"; limit?: number } = {}
): Promise<{ ok: true; records: CustomRecordRow[] } | { ok: false; error: string }> {
  const environment = opts.environment ?? "live";
  if (environment === "test" && !["owner", "admin", "manager"].includes(actor.role))
    return { ok: false, error: "Only owners, admins and managers can view test records." };
  if (environment === "live" && moduleStatus(mod) !== "published" &&
      !["owner", "admin", "manager"].includes(actor.role))
    return { ok: false, error: `“${mod.name}” is still a draft.` };
  const config = moduleAccessConfig(mod, environment === "test");
  if (!canModuleAccess({ permissions: config.permissions, role: actor.role, action: "view", crmAccess: actor.crmAccess }))
    return { ok: false, error: `Your role cannot view ${mod.name} records.` };
  let query = client.from("custom_records").select("*")
    .eq("org_id", actor.orgId).eq("module_id", mod.id);
  const ownerIds = scopeOwnerIds(actor, moduleRecordScope(mod, environment === "test"));
  if (ownerIds) query = query.in("owner_id", ownerIds);
  let { data, error } = await query
    .eq("environment", environment)
    .order("created_at", { ascending: false })
    .limit(Math.min(opts.limit ?? 200, 500))
    .then((r) => r, () => ({ data: null, error: { message: "unavailable" } }));
  if (error && environment === "live") {
    // Pre-migration: no environment column, every row is live.
    let retry = client.from("custom_records").select("*")
      .eq("org_id", actor.orgId).eq("module_id", mod.id);
    if (ownerIds) retry = retry.in("owner_id", ownerIds);
    ({ data, error } = await retry
      .order("created_at", { ascending: false })
      .limit(Math.min(opts.limit ?? 200, 500))
      .then((r) => r, () => ({ data: null, error: { message: "unavailable" } })));
  }
  if (error) return { ok: false, error: migrationHint(error.message) };
  const fields = fieldsFor(mod, environment);
  const records = ((data ?? []) as CustomRecordRow[])
    .filter((r) => environment === "test"
      ? r.environment === "test" || r.is_sample
      : r.environment !== "test" && !r.is_sample)
    .map((r) => ({
      ...r,
      values: stripHiddenFieldValues(fields, r.values, actor.role, config),
    }));
  return { ok: true, records };
}

/* ---------------- Phase 7: files, links, approvals, versions ---------------- */

const phase7Hint = (message: string) =>
  /custom_record_links|custom_app_approvals|custom_schema_versions|schema cache|does not exist|relation/i
    .test(message)
    ? `Phase 7 custom-app tables not found yet. Apply migration ${PHASE7_MIGRATION_FILE} in Supabase, wait ~30 seconds, then try again. (${message})`
    : message;

/**
 * Upload a file-field file to the EXISTING private org-files bucket
 * under "<org>/custom/<module>/<uuid>-<name>". Validation (extension
 * allowlist, field accept list, size) happens before any byte moves;
 * a storage failure is reported, never faked as stored.
 */
export async function uploadCustomRecordFile(
  client: SupabaseClient, orgId: string, moduleId: string,
  field: RecordField, file: { name: string; size: number; type?: string;
    arrayBuffer(): Promise<ArrayBuffer> },
): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const invalid = validateFileUpload(field, file);
  if (invalid) return { ok: false, error: invalid };
  const safeName = file.name.replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "").slice(0, 120) ||
    `file.${fileExtension(file.name)}`;
  const path = `${orgId}/custom/${moduleId}/` +
    `${globalThis.crypto.randomUUID()}-${safeName}`;
  const bytes = await file.arrayBuffer().catch(() => null);
  if (!bytes) return { ok: false, error: `“${field.label}”: could not read the file.` };
  const { error } = await client.storage.from("org-files")
    .upload(path, bytes, {
      contentType: file.type || "application/octet-stream",
      upsert: false,
    })
    .then((r) => r, () => ({ error: { message: "upload failed" } }));
  if (error)
    return { ok: false, error: `“${field.label}” upload failed: ${error.message}. The record was not saved with a missing file.` };
  return { ok: true, path };
}

/** Short-lived signed URL for a stored file field (caller has
 *  already checked the actor may see the field). */
export async function signedCustomFileUrl(
  client: SupabaseClient, orgId: string, path: string,
): Promise<string | null> {
  if (!isCustomFilePath(path, orgId)) return null;
  const { data } = await client.storage.from("org-files")
    .createSignedUrl(path, 600)
    .then((r) => r, () => ({ data: null }));
  return data?.signedUrl ?? null;
}

async function removeCustomFiles(
  client: SupabaseClient | null, orgId: string, paths: string[],
): Promise<void> {
  const mine = paths.filter((x) => isCustomFilePath(x, orgId));
  if (!client || !mine.length) return;
  await client.storage.from("org-files").remove(mine)
    .then(() => undefined, () => undefined);
}

const filePathsIn = (
  fields: RecordField[], values: Record<string, unknown> | null | undefined,
): string[] => fields
  .filter((f) => normalizeFieldType(f) === "file")
  .map((f) => values?.[f.key])
  .filter((v): v is string => typeof v === "string" && !!v);

/** Junction-table sync for many-to-many values. Pre-migration with
 *  links to store is an honest error, not a silently dropped link. */
export async function syncRecordLinks(
  client: SupabaseClient, actor: RecordActor, mod: ModuleRow,
  recordId: string, links: CheckedLink[],
  environment: "live" | "test",
): Promise<{ ok: true } | { ok: false; error: string }> {
  const probe = await client.from("custom_record_links").select("id")
    .eq("org_id", actor.orgId).limit(1)
    .then((r) => r, () => ({ data: null, error: { message: "unavailable" } }));
  if ((probe as { error?: unknown }).error)
    return links.length
      ? { ok: false, error: phase7Hint(
          (probe as { error: { message: string } }).error.message) }
      : { ok: true };
  const del = await client.from("custom_record_links").delete()
    .eq("org_id", actor.orgId).eq("record_id", recordId);
  if (del.error) return { ok: false, error: phase7Hint(del.error.message) };
  if (!links.length) return { ok: true };
  const { error } = await client.from("custom_record_links").insert(
    links.map((l) => ({
      org_id: actor.orgId, module_id: mod.id, record_id: recordId,
      field_key: l.field_key, target_module_id: l.target_module_id,
      target_record_id: l.target_record_id, environment,
    })));
  if (error) return { ok: false, error: phase7Hint(error.message) };
  return { ok: true };
}

/**
 * Load LOOKUP / *_LINKED / *_RELATED context for computed fields,
 * org- and environment-scoped. Related rollups read child records
 * whose lookup/many-to-many field points at this record (create:
 * none yet, so counts are honestly zero).
 */
export async function loadFormulaContext(
  client: SupabaseClient, actor: RecordActor, mod: ModuleRow,
  fields: RecordField[], values: Record<string, unknown>,
  environment: "live" | "test", recordId?: string,
): Promise<FormulaContext> {
  const formulas = fields.filter(isComputedField)
    .map((f) => fieldFormula(f) ?? "").filter(Boolean);
  if (!formulas.length) return {};
  const ctx: FormulaContext = { related: {}, lookupValues: {}, linkedValues: {} };
  const wantedRelated = [...new Set(formulas.flatMap((f) =>
    formulaRelatedEntities(f)))];
  const usesLookup = formulas.some((f) => /\bLOOKUP\s*\(/i.test(f));
  const usesLinked = formulas.some((f) => /_LINKED\s*\(/i.test(f));

  const fetchValues = async (ids: string[]) => {
    if (!ids.length) return new Map<string, Record<string, unknown>>();
    const { data } = await client.from("custom_records")
      .select("id, values, environment, is_sample")
      .eq("org_id", actor.orgId).in("id", ids.slice(0, 200))
      .then((r) => r, () => ({ data: null }));
    const map = new Map<string, Record<string, unknown>>();
    for (const row of (data ?? []) as Record<string, unknown>[]) {
      const live = row.environment !== "test" && !row.is_sample;
      if (environment === "live" && !live) continue;
      map.set(String(row.id),
        (row.values ?? {}) as Record<string, unknown>);
    }
    return map;
  };

  if (usesLookup)
    for (const f of fields.filter((x) =>
        normalizeFieldType(x) === "lookup")) {
      const id = values[f.key];
      if (typeof id !== "string" || !id) continue;
      const map = await fetchValues([id]);
      ctx.lookupValues![f.key] = map.get(id) ?? null;
    }
  if (usesLinked)
    for (const f of fields.filter((x) =>
        normalizeFieldType(x) === "many-to-many")) {
      const ids = Array.isArray(values[f.key])
        ? (values[f.key] as unknown[]).map(String) : [];
      const map = await fetchValues(ids);
      ctx.linkedValues![f.key] = ids
        .flatMap((id) => map.get(id) ? [map.get(id)!] : []);
    }
  if (wantedRelated.length) {
    const { data: modules } = await client.from("custom_modules")
      .select("*").eq("org_id", actor.orgId)
      .then((r) => r, () => ({ data: null }));
    const rows = (modules ?? []) as ModuleRow[];
    const mine = logicalSlug(mod);
    for (const slug of wantedRelated) {
      ctx.related![slug] = [];
      if (!recordId) continue; // creating: no children can point here yet
      const child = rows.find((m) => logicalSlug(m) === slug);
      if (!child) continue;
      const childFields = ((environment === "test" &&
        child.draft_fields?.length ? child.draft_fields : child.fields)
        ?? []) as RecordField[];
      const pointing = childFields.filter((f) =>
        ["lookup", "many-to-many"].includes(normalizeFieldType(f)) &&
        f.lookupEntity === mine);
      if (!pointing.length) continue;
      const { data } = await client.from("custom_records")
        .select("id, values, environment, is_sample")
        .eq("org_id", actor.orgId).eq("module_id", child.id)
        .order("created_at", { ascending: false }).limit(500)
        .then((r) => r, () => ({ data: null }));
      ctx.related![slug] = ((data ?? []) as Record<string, unknown>[])
        .filter((row) => {
          const live = row.environment !== "test" && !row.is_sample;
          if (environment === "live" && !live) return false;
          if (environment === "test" && live) return false;
          const vals = (row.values ?? {}) as Record<string, unknown>;
          return pointing.some((f) => Array.isArray(vals[f.key])
            ? (vals[f.key] as unknown[]).map(String).includes(recordId)
            : String(vals[f.key] ?? "") === recordId);
        })
        .map((row) => (row.values ?? {}) as Record<string, unknown>);
    }
  }
  return ctx;
}

export interface CustomApprovalRow {
  id: string; kind: "record" | "schema"; module_id: string;
  record_id: string | null; title: string; detail: string | null;
  status: "pending" | "approved" | "rejected";
  approver_roles: string[]; requested_by: string | null;
  decided_by: string | null; decided_at: string | null;
  decision_note: string | null; created_at: string;
  payload?: Record<string, unknown> | null;
}

/** Open (or reuse the pending) approval for a record save. */
export async function requestRecordApproval(
  client: SupabaseClient, actor: RecordActor, mod: ModuleRow,
  recordId: string, title: string, cfg: ApprovalConfig,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const { data: pending } = await client.from("custom_app_approvals")
    .select("id").eq("org_id", actor.orgId).eq("kind", "record")
    .eq("record_id", recordId).eq("status", "pending").maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (pending) return { ok: true, id: (pending as { id: string }).id };
  const { data, error } = await client.from("custom_app_approvals")
    .insert({
      org_id: actor.orgId, kind: "record", module_id: mod.id,
      record_id: recordId, title: `Approve ${mod.name}: ${title}`.slice(0, 200),
      approver_roles: cfg.approverRoles?.length
        ? cfg.approverRoles : ["owner", "admin", "manager"],
      requested_by: actor.userId, payload: { approval: cfg },
    }).select("id").single();
  if (error || !data)
    return { ok: false, error: phase7Hint(error?.message ?? "Could not request approval.") };
  return { ok: true, id: (data as { id: string }).id };
}

export async function listCustomApprovals(
  client: SupabaseClient, orgId: string, moduleId: string,
  recordId?: string,
): Promise<CustomApprovalRow[]> {
  let query = client.from("custom_app_approvals").select("*")
    .eq("org_id", orgId).eq("module_id", moduleId);
  if (recordId) query = query.eq("record_id", recordId);
  const { data } = await query.order("created_at", { ascending: false })
    .limit(50).then((r) => r, () => ({ data: null }));
  return (data ?? []) as CustomApprovalRow[];
}

/**
 * Decide a pending approval. Record approvals write the configured
 * status value back onto the record and fire custom_record.updated;
 * schema approvals record the decision (publishing still goes
 * through the explicit publish gate — approval never auto-publishes).
 * Conditional on still-pending, so double decisions cannot apply twice.
 */
export async function decideCustomApproval(
  client: SupabaseClient, svc: SupabaseClient | null,
  actor: RecordActor, mod: ModuleRow, approvalId: string,
  decision: "approved" | "rejected", note?: string,
): Promise<{ ok: true; kind: string } | { ok: false; error: string }> {
  const { data: row } = await client.from("custom_app_approvals")
    .select("*").eq("org_id", actor.orgId).eq("id", approvalId)
    .eq("module_id", mod.id).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!row) return { ok: false, error: "Approval not found (apply the Phase 7 migration if approvals were just enabled)." };
  const approval = row as CustomApprovalRow;
  if (approval.status !== "pending")
    return { ok: false, error: `This approval was already ${approval.status}.` };
  const cfg = ((approval.payload?.approval ?? {}) as ApprovalConfig);
  const effectiveCfg: ApprovalConfig = {
    ...cfg, enabled: true,
    approverRoles: approval.approver_roles?.length
      ? approval.approver_roles : cfg.approverRoles,
  };
  if (!canDecideApproval(effectiveCfg, actor.role,
      approval.requested_by, actor.userId))
    return { ok: false, error: "Your role cannot decide this approval (and nobody approves their own request)." };
  const { data: updated, error } = await client
    .from("custom_app_approvals")
    .update({
      status: decision, decided_by: actor.userId,
      decided_at: new Date().toISOString(),
      decision_note: note?.slice(0, 500) || null,
    })
    .eq("org_id", actor.orgId).eq("id", approvalId)
    .eq("status", "pending").select("id");
  if (error) return { ok: false, error: phase7Hint(error.message) };
  if (!updated?.length)
    return { ok: false, error: "This approval was already decided." };

  if (approval.kind === "record" && approval.record_id) {
    const writeBack = approvalStatusValue(effectiveCfg, decision);
    if (writeBack) {
      const { data: rec } = await client.from("custom_records")
        .select("title, values, environment, is_sample")
        .eq("org_id", actor.orgId).eq("id", approval.record_id)
        .maybeSingle().then((r) => r, () => ({ data: null }));
      if (rec) {
        const values = {
          ...((rec as { values?: Record<string, unknown> }).values ?? {}),
          [writeBack.field]: writeBack.value,
        };
        await client.from("custom_records").update({ values })
          .eq("org_id", actor.orgId).eq("id", approval.record_id)
          .then(() => undefined, () => undefined);
        const live = (rec as { environment?: string }).environment !== "test" &&
          !(rec as { is_sample?: boolean }).is_sample;
        if (live && svc)
          await emitCustomRecordEvent(svc, actor, mod,
            "custom_record.updated", approval.record_id,
            String((rec as { title?: string }).title ?? approval.title),
            values);
      }
    }
  }
  return { ok: true, kind: approval.kind };
}

/** Request approval for a draft schema change (diff as payload). */
export async function requestSchemaApproval(
  client: SupabaseClient, actor: RecordActor, mod: ModuleRow,
  changes: SchemaChange[],
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  if (!["owner", "admin", "manager"].includes(actor.role))
    return { ok: false, error: "Only owners, admins and managers can request schema approval." };
  const { data, error } = await client.from("custom_app_approvals")
    .insert({
      org_id: actor.orgId, kind: "schema", module_id: mod.id,
      title: `Schema change: ${mod.name}`.slice(0, 200),
      detail: changes.map((c) => `${c.kind}: ${c.detail}`).join("\n")
        .slice(0, 2000) || "No schema changes detected.",
      approver_roles: ["owner", "admin"],
      requested_by: actor.userId,
      payload: {
        changes,
        draftHash: schemaHash(mod.draft_fields ?? mod.fields ?? [],
          (mod.draft_config ?? mod.config ?? {}) as Record<string, unknown>),
      },
    }).select("id").single();
  if (error || !data)
    return { ok: false, error: phase7Hint(error?.message ?? "Could not request schema approval.") };
  return { ok: true, id: (data as { id: string }).id };
}

export interface SchemaVersionRow {
  id: string; version: number; schema_hash: string;
  note: string | null; created_at: string;
  fields?: RecordField[]; config?: Record<string, unknown>;
}

export async function listSchemaVersions(
  client: SupabaseClient, orgId: string, moduleId: string,
): Promise<SchemaVersionRow[]> {
  const { data } = await client.from("custom_schema_versions")
    .select("id, version, schema_hash, note, created_at, fields, config")
    .eq("org_id", orgId).eq("module_id", moduleId)
    .order("created_at", { ascending: false }).limit(50)
    .then((r) => r, () => ({ data: null }));
  return (data ?? []) as SchemaVersionRow[];
}

/** Restore a schema version into the DRAFT (publish gate reapplies). */
export async function rollbackSchemaVersion(
  client: SupabaseClient, actor: RecordActor, mod: ModuleRow,
  versionId: string,
): Promise<{ ok: true; version: number } | { ok: false; error: string }> {
  if (!["owner", "admin", "manager"].includes(actor.role))
    return { ok: false, error: "Only owners, admins and managers can roll back a schema." };
  const versions = await listSchemaVersions(client, actor.orgId, mod.id);
  const target = versions.find((v) => v.id === versionId);
  if (!target?.fields)
    return { ok: false, error: "Schema version not found (apply the Phase 7 migration first)." };
  const { error } = await client.from("custom_modules")
    .update({
      draft_fields: target.fields,
      draft_config: target.config ?? {},
    })
    .eq("org_id", actor.orgId).eq("id", mod.id);
  if (error) return { ok: false, error: migrationHint(error.message) };
  return { ok: true, version: target.version };
}
