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
  CUSTOM_APPS_MIGRATION_FILE, canModuleAccess, diffSchema, planErrors,
  publishDecision, sampleRecordsFor, slugify, validateRecordValues,
  type AppEntity, type CustomAppPlan, type EntityConfig, type PublishedEntity,
  type SchemaChange,
} from "./plan";
import { emitAndProcess } from "@/lib/integration/events";
import { fireWorkflows } from "@/lib/workflows";

export interface ModuleRow {
  id: string;
  org_id: string;
  name: string;
  slug: string;
  icon: string;
  fields: AppEntity["fields"];
  status?: string | null;
  app_key?: string | null;
  draft_fields?: AppEntity["fields"] | null;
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
    if (clash) { moduleIds[e.slug] = clash.id; continue; }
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
    for (const wf of e.config.workflows) {
      const { data: existingWf } = await client.from("workflows").select("id")
        .eq("org_id", orgId).eq("name", wf.name).maybeSingle()
        .then((r) => r, () => ({ data: null }));
      if (existingWf) continue;
      const { error: wfError } = await client.from("workflows").insert({
        org_id: orgId, name: wf.name, trigger_event: wf.trigger,
        conditions: { field: "module_slug", equals: row.slug },
        actions: [{ type: wf.action, title: `Follow up new ${e.name.replace(/s$/, "")}`, due_days: 1 }],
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

/* ---------------- sample / test records ---------------- */

export async function seedSampleRecords(
  client: SupabaseClient, orgId: string, userId: string,
  plan: CustomAppPlan, moduleIds: Record<string, string>
): Promise<{ ok: true; created: number } | { ok: false; error: string }> {
  await clearSampleRecords(client, orgId, Object.values(moduleIds));
  const sampleIdByEntity = new Map<string, string>();
  let created = 0;
  for (const e of plan.entities) {
    for (const sample of sampleRecordsFor(e)) {
      const lookupField = e.fields.find((f) => f.type === "lookup" && f.lookupEntity);
      const related = lookupField ? sampleIdByEntity.get(lookupField.lookupEntity!) : undefined;
      const values = { ...sample.values };
      if (lookupField && related) values[lookupField.key] = related;
      const { data, error } = await client.from("custom_records").insert({
        org_id: orgId, module_id: moduleIds[e.slug], owner_id: userId,
        title: sample.title, values, environment: "test", is_sample: true,
        related_record_id: related ?? null,
      }).select("id").single();
      if (error) return { ok: false, error: migrationHint(error.message) };
      if (!sampleIdByEntity.has(e.slug)) sampleIdByEntity.set(e.slug, (data as { id: string }).id);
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

/* ---------------- record creation (shared: UI + Urbis tool) ---------------- */

export interface RecordActor {
  orgId: string; userId: string; role: string;
  crmAccess?: "none" | "view" | "edit";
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
  if (environment === "live" && status !== "published")
    return { ok: false, error: `“${mod.name}” is still a draft — publish the app before adding live records. Test records can be added in test mode.` };
  if (environment === "test" && !["owner", "admin", "manager"].includes(actor.role))
    return { ok: false, error: "Only owners, admins and managers can add test records." };
  if (!canModuleAccess({ permissions: modulePermissions(mod), role: actor.role, action: "edit", crmAccess: actor.crmAccess }))
    return { ok: false, error: `Your role cannot add ${mod.name} records.` };
  const title = input.title.trim().slice(0, 200);
  if (!title) return { ok: false, error: "Title is required." };
  const fields = (environment === "test" && mod.draft_fields?.length
    ? mod.draft_fields : mod.fields) ?? [];
  const checked = validateRecordValues(fields, input.values);
  if (!checked.ok) return { ok: false, error: checked.errors.join(" ") };

  // Lookup values must point at a record of the target entity in THIS org.
  let relatedRecordId: string | null = null;
  for (const f of fields.filter((x) => x.type === "lookup" && x.lookupEntity)) {
    const targetId = checked.clean[f.key];
    if (typeof targetId !== "string" || !targetId) continue;
    const { data: target } = await client.from("custom_records")
      .select("id, module_id, custom_modules!inner(slug, app_key, config)")
      .eq("org_id", actor.orgId).eq("id", targetId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!target) return { ok: false, error: `“${f.label}” record not found in this workspace.` };
    relatedRecordId = targetId;
  }

  const row: Record<string, unknown> = {
    org_id: actor.orgId, module_id: mod.id, owner_id: actor.userId,
    title, values: checked.clean,
    contact_id: input.contactId || null, account_id: input.accountId || null,
    environment, is_sample: false, related_record_id: relatedRecordId,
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

  // Live records only: domain event → Automation workflows (existing
  // engine). Test/sample records never fire anything.
  if (environment === "live" && svc) {
    const emitted = await emitAndProcess(svc, {
      orgId: actor.orgId, eventType: "custom_record.created",
      aggregateType: "custom_record", aggregateId: id, actorId: actor.userId,
      idempotencyKey: `custom-record-created:${id}`,
      payload: { module_slug: mod.slug, module_name: mod.name, title },
    }).catch(() => null);
    if (!emitted) {
      // Cross-app migration not applied yet: fire Automation inline.
      await fireWorkflows(svc, actor.orgId, "custom_record.created", {
        id, title, module_slug: mod.slug, module_name: mod.name,
        owner_id: actor.userId, ...checked.clean,
      }).catch(() => undefined);
    }
  }
  return { ok: true, id };
}
