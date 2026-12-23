"use server";

/**
 * Custom-module record + permissions actions (Power Apps screens).
 * All enforcement lives in src/lib/custom-apps/service.ts: per-entity
 * view/edit/delete roles layered on CRM app access, field-level
 * visibility (hidden fields are preserved, never overwritten by a
 * submit), record-owner scope, extended validation (required,
 * min/max, pattern, email/phone, unique, defaults, computed,
 * multiselect/datetime/user), lookup target-entity integrity, and
 * custom_record.created/updated/deleted events for live records.
 * Test records stay test; live stays live.
 */
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { appAccess } from "@/lib/integration/permissions";
import {
  createCustomRecordChecked, decideCustomApproval,
  deleteCustomRecordChecked, loadModuleBySlug, moduleAccessConfig,
  normalizeFieldType, recordValuesFromFormData, requestSchemaApproval,
  rollbackSchemaVersion, saveModulePermissions,
  updateCustomRecordChecked, uploadCustomRecordFile,
  type ModuleRow, type PermissionsInput, type RecordActor,
  type RecordField, type RecordScope,
} from "@/lib/custom-apps/service";
import { diffSchema } from "@/lib/custom-apps/plan";
import { screenHref } from "@/lib/custom-apps/screens";

const clean = (v: FormDataEntryValue | null, max: number) =>
  typeof v === "string" ? v.trim().slice(0, max) : "";

async function actorAndModule(slug: string) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const mod = await loadModuleBySlug(supabase, org!.orgId, slug);
  if (!mod) redirect("/dashboard/modules");
  const actor: RecordActor = {
    orgId: org!.orgId, userId: org!.userId, role: org!.role,
    crmAccess: appAccess(org!, "crm"),
  };
  return { org: org!, supabase, mod: mod!, actor };
}

/**
 * Form values + real file uploads. File inputs upload to private
 * storage first and the stored path becomes the field value; an
 * untouched file field keeps its existing path. If the checked save
 * then fails, callers remove the just-uploaded files.
 */
async function valuesWithUploads(
  supabase: Awaited<ReturnType<typeof createClient>>,
  actor: RecordActor, mod: ModuleRow,
  fields: RecordField[], formData: FormData,
): Promise<
  | { ok: true; values: Record<string, unknown>; uploaded: string[] }
  | { ok: false; error: string; uploaded: string[] }
> {
  const values = recordValuesFromFormData(fields, formData);
  const uploaded: string[] = [];
  for (const f of fields) {
    if (normalizeFieldType(f) !== "file") continue;
    const entry = formData.get(`f_${f.key}`);
    const existing = clean(formData.get(`f_${f.key}_existing`), 500);
    if (entry && typeof entry === "object" && "arrayBuffer" in entry &&
        (entry as File).size > 0) {
      const up = await uploadCustomRecordFile(
        supabase, actor.orgId, mod.id, f, entry as File);
      if (!up.ok) return { ok: false, error: up.error, uploaded };
      values[f.key] = up.path;
      uploaded.push(up.path);
    } else if (existing) {
      values[f.key] = existing;
    } else {
      delete values[f.key];
    }
  }
  return { ok: true, values, uploaded };
}

async function removeUploaded(
  supabase: Awaited<ReturnType<typeof createClient>>, paths: string[],
) {
  if (paths.length)
    await supabase.storage.from("org-files").remove(paths)
      .then(() => undefined, () => undefined);
}

export async function createCustomRecordFromModule(
  slug: string, formData: FormData,
) {
  const { supabase, mod, actor } = await actorAndModule(slug);
  const testMode = formData.get("environment") === "test";
  const back = (key: string, msg: string) =>
    `${screenHref(slug, { kind: "list" }, { testMode })}${testMode ? "&" : "?"}${key}=${encodeURIComponent(msg)}`;
  const fields = ((testMode && mod.draft_fields?.length
    ? mod.draft_fields : mod.fields) ?? []);
  const prepared = await valuesWithUploads(
    supabase, actor, mod, fields, formData);
  if (!prepared.ok) {
    await removeUploaded(supabase, prepared.uploaded);
    redirect(back("error", prepared.error));
  }
  const svc = await createServiceClient().catch(() => null);
  const created = await createCustomRecordChecked(
    supabase, svc, actor, mod, {
      title: clean(formData.get("title"), 200),
      values: prepared.ok ? prepared.values : {},
      contactId: clean(formData.get("contact_id"), 60) || null,
      accountId: clean(formData.get("account_id"), 60) || null,
      environment: testMode ? "test" : "live",
    });
  if (!created.ok) {
    await removeUploaded(supabase, prepared.ok ? prepared.uploaded : []);
    redirect(back("error", created.error));
  }
  revalidatePath(`/dashboard/modules/${slug}`);
  redirect(back("done", testMode
    ? "Test record added (not live)." : "Record added."));
}

export async function updateCustomRecord(slug: string, formData: FormData) {
  const { supabase, mod, actor } = await actorAndModule(slug);
  const testMode = formData.get("environment") === "test";
  const back = (screen: Parameters<typeof screenHref>[1], key: string, msg: string) =>
    `${screenHref(slug, screen, { testMode })}${screen.kind === "list" && !testMode ? "?" : "&"}${key}=${encodeURIComponent(msg)}`;
  const recordId = clean(formData.get("record_id"), 60);
  const fields = ((testMode && mod.draft_fields?.length
    ? mod.draft_fields : mod.fields) ?? []);
  const prepared = await valuesWithUploads(
    supabase, actor, mod, fields, formData);
  if (!prepared.ok) {
    await removeUploaded(supabase, prepared.uploaded);
    redirect(back({ kind: "edit", recordId }, "error", prepared.error));
  }
  const svc = await createServiceClient().catch(() => null);
  const updated = await updateCustomRecordChecked(
    supabase, svc, actor, mod, recordId, {
      title: clean(formData.get("title"), 200),
      values: prepared.ok ? prepared.values : {},
      contactId: clean(formData.get("contact_id"), 60) || null,
      accountId: clean(formData.get("account_id"), 60) || null,
    });
  if (!updated.ok) {
    await removeUploaded(supabase, prepared.ok ? prepared.uploaded : []);
    redirect(back({ kind: "edit", recordId }, "error", updated.error));
  }
  revalidatePath(`/dashboard/modules/${slug}`);
  redirect(back({ kind: "detail", recordId }, "done", "Record updated."));
}

/** Delete via the checked path (delete permission + scope +
 *  custom_record.deleted event). The list screen should bind this
 *  instead of the older crm-actions delete, which emits nothing. */
export async function deleteCustomRecordFromModule(
  slug: string, formData: FormData
) {
  const { supabase, mod, actor } = await actorAndModule(slug);
  const testMode = formData.get("environment") === "test";
  const list = (key: string, msg: string) =>
    `${screenHref(slug, { kind: "list" }, { testMode })}${testMode ? "&" : "?"}${key}=${encodeURIComponent(msg)}`;
  const svc = await createServiceClient().catch(() => null);
  const deleted = await deleteCustomRecordChecked(
    supabase, svc, actor, mod, clean(formData.get("record_id"), 60));
  if (!deleted.ok) redirect(list("error", deleted.error));
  revalidatePath(`/dashboard/modules/${slug}`);
  redirect(list("done", "Record deleted."));
}

const rolesFromForm = (formData: FormData, name: string): string[] | null => {
  const raw = formData.getAll(name)
    .filter((v): v is string => typeof v === "string");
  if (!raw.length) return null;
  return raw.flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean);
};

/**
 * Permissions editor save. Form contract:
 *   view_roles / edit_roles / delete_roles — repeated or
 *     comma-joined role names (absent group = keep current,
 *     unless permissions_editor=1, then absent = nobody)
 *   record_scope — own | team | org
 *   field_visibility_editor=1 + field_keys (repeated) +
 *     field_visible__<key> (repeated roles; absent = owner/admin
 *     only) — without the marker, visibility is kept as-is
 *   approve_widening=on — required when the save widens access
 * The change lands in the draft and needs Publish to go live
 * (existing publish gate); the redirect says so plainly.
 */
export async function saveModulePermissionsAction(
  slug: string, formData: FormData
) {
  const { supabase, mod, actor } = await actorAndModule(slug);
  const list = (key: string, msg: string) =>
    `/dashboard/modules/${slug}?${key}=${encodeURIComponent(msg)}`;
  const current = moduleAccessConfig(mod, true);
  const editor = formData.get("permissions_editor") === "1";
  const group = (name: "view_roles" | "edit_roles" | "delete_roles",
    action: "view" | "edit" | "delete") =>
    rolesFromForm(formData, name) ??
      (editor ? [] : current.permissions?.[action]);
  const input: PermissionsInput = {
    permissions: {
      view: group("view_roles", "view"),
      edit: group("edit_roles", "edit"),
      delete: group("delete_roles", "delete"),
    },
    recordScope: (clean(formData.get("record_scope"), 10) ||
      current.recordScope || "org") as RecordScope,
  };
  if (formData.get("field_visibility_editor") === "1") {
    input.fieldVisibility = {};
    for (const key of formData.getAll("field_keys")) {
      if (typeof key !== "string" || !key) continue;
      input.fieldVisibility[key] =
        rolesFromForm(formData, `field_visible__${key}`) ?? [];
    }
  } else if (current.fieldVisibility) {
    input.fieldVisibility = current.fieldVisibility;
  }
  const saved = await saveModulePermissions(supabase, actor, mod, input, {
    approvedWidening: formData.get("approve_widening") === "on",
  });
  if (!saved.ok) redirect(list("error", saved.error));
  revalidatePath(`/dashboard/modules/${slug}`);
  redirect(list("done", saved.publishRequired
    ? "Permissions saved to the draft — publish the module/app to make them live. Live permissions are unchanged until then."
    : "Permissions saved — they apply when this draft is published."));
}

/** Decide a record/schema approval from the module screens. */
export async function decideCustomApprovalAction(
  slug: string, formData: FormData,
) {
  const { supabase, mod, actor } = await actorAndModule(slug);
  const recordId = clean(formData.get("record_id"), 60);
  const back = (key: string, msg: string) => recordId
    ? `${screenHref(slug, { kind: "detail", recordId })}&${key}=${encodeURIComponent(msg)}`
    : `/dashboard/modules/${slug}?screen=design&${key}=${encodeURIComponent(msg)}`;
  const decision = formData.get("decision") === "rejected"
    ? "rejected" as const : "approved" as const;
  const svc = await createServiceClient().catch(() => null);
  const decided = await decideCustomApproval(
    supabase, svc, actor, mod,
    clean(formData.get("approval_id"), 60), decision,
    clean(formData.get("decision_note"), 500) || undefined);
  if (!decided.ok) redirect(back("error", decided.error));
  revalidatePath(`/dashboard/modules/${slug}`);
  redirect(back("done", decision === "approved"
    ? "Approved." : "Rejected."));
}

/** Ask owner/admin to approve the current draft schema change. */
export async function requestSchemaApprovalAction(
  slug: string, _formData: FormData,
) {
  const { supabase, mod, actor } = await actorAndModule(slug);
  const back = (key: string, msg: string) =>
    `/dashboard/modules/${slug}?screen=design&${key}=${encodeURIComponent(msg)}`;
  const changes = diffSchema(
    [{ slug: mod.slug, fields: mod.fields ?? [],
       config: (mod.config ?? {}) as never }],
    [{
      name: mod.name, slug: mod.slug, icon: mod.icon,
      fields: (mod.draft_fields?.length ? mod.draft_fields : mod.fields) ?? [],
      config: {
        ...((mod.config ?? {}) as Record<string, unknown>),
        ...((mod.draft_config ?? {}) as Record<string, unknown>),
      } as never,
    }]);
  const asked = await requestSchemaApproval(supabase, actor, mod, changes);
  if (!asked.ok) redirect(back("error", asked.error));
  revalidatePath(`/dashboard/modules/${slug}`);
  redirect(back("done",
    "Schema approval requested — an owner/admin can decide below. Publishing still needs the explicit Publish step."));
}

/** Restore a schema version into the draft. */
export async function rollbackSchemaVersionAction(
  slug: string, formData: FormData,
) {
  const { supabase, mod, actor } = await actorAndModule(slug);
  const back = (key: string, msg: string) =>
    `/dashboard/modules/${slug}?screen=design&${key}=${encodeURIComponent(msg)}`;
  const rolled = await rollbackSchemaVersion(
    supabase, actor, mod, clean(formData.get("version_id"), 60));
  if (!rolled.ok) redirect(back("error", rolled.error));
  revalidatePath(`/dashboard/modules/${slug}`);
  redirect(back("done",
    `Schema v${rolled.ok ? rolled.version : ""} restored into the draft — preview in test mode, then Publish.`));
}
