/**
 * Form draft/publish service (Phase 3). Server-side only; runs through
 * the signed-in user's client so RLS + org scoping both apply.
 *
 * Publish is the only path that makes a form live: it validates the
 * draft schema, snapshots an immutable form_versions row, copies
 * draft_fields/draft_settings to the live columns and flips
 * status/is_active. Generation and builder saves only touch the draft.
 * Pre-migration (20261219150000 not applied) every function degrades
 * with a truthful migration message instead of crashing.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { canManage, type OrgRole } from "@/lib/org";
import type { FormField } from "@/lib/form-fields";
import {
  normalizeSettings, type FormSettings, type FormStatus,
} from "./schema";
import { validateFormSchema, formErrors } from "./validate";
import { buildVersionSnapshot } from "./submission";
import { writeFailure } from "@/lib/write-check";

export const FORMS_MIGRATION_FILE = "20261219150000_forms_versions.sql";

export interface FormActor { orgId: string; userId: string; role: OrgRole }
export type FormResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

const fail = <T>(error: string): FormResult<T> => ({ ok: false, error });
const EDITOR_ONLY = "Only workspace owners, admins and managers can publish forms.";
export const isMissingFormsMigration = (message: string) =>
  /form_versions|draft_fields|draft_settings|published_version|start_count|status.*web_forms|column .* does not exist|schema cache|PGRST204/i.test(message);
export const migrationHint = (message: string) =>
  isMissingFormsMigration(message)
    ? `Forms versioning tables not found yet. Apply migration ${FORMS_MIGRATION_FILE} in Supabase, wait ~30 seconds, then try again.`
    : message;

export interface WebFormRow {
  id: string;
  org_id: string;
  name: string;
  slug: string;
  headline: string | null;
  is_active: boolean;
  status?: FormStatus;
  fields?: FormField[] | null;
  draft_fields?: FormField[] | null;
  theme?: Record<string, unknown> | null;
  display_mode?: string;
  submit_label?: string | null;
  success_message?: string | null;
  settings?: unknown;
  draft_settings?: unknown;
  published_version_id?: string | null;
  view_count?: number;
  start_count?: number;
  [key: string]: unknown;
}

export const draftFieldsOf = (form: WebFormRow): FormField[] =>
  (Array.isArray(form.draft_fields) ? form.draft_fields
    : Array.isArray(form.fields) ? form.fields : []) as FormField[];
export const liveFieldsOf = (form: WebFormRow): FormField[] =>
  (Array.isArray(form.fields) ? form.fields : []) as FormField[];
export const draftSettingsOf = (form: WebFormRow): FormSettings =>
  normalizeSettings(form.draft_settings ?? form.settings, draftFieldsOf(form));
export const liveSettingsOf = (form: WebFormRow): FormSettings =>
  normalizeSettings(form.settings, liveFieldsOf(form));
export const hasUnpublishedChanges = (form: WebFormRow): boolean =>
  form.draft_fields != null &&
  JSON.stringify(form.draft_fields) !== JSON.stringify(form.fields ?? []);
export const formStatusOf = (form: WebFormRow): FormStatus =>
  form.status ?? "published";

export async function loadForm(
  supabase: SupabaseClient, orgId: string, formId: string
): Promise<FormResult<WebFormRow | null>> {
  const { data, error } = await supabase.from("web_forms").select("*")
    .eq("org_id", orgId).eq("id", formId).maybeSingle();
  if (error) return fail(migrationHint(error.message));
  return { ok: true, data: (data as WebFormRow | null) ?? null };
}

export interface PublishedForm {
  form: WebFormRow;
  versionId: string;
  versionNumber: number;
  warnings: string[];
}

/** Validate → snapshot version → copy draft to live → mark published. */
export async function publishForm(
  supabase: SupabaseClient,
  actor: FormActor,
  formId: string,
  changeSummary = "Published"
): Promise<FormResult<PublishedForm>> {
  if (!canManage(actor.role)) return fail(EDITOR_ONLY);
  const loaded = await loadForm(supabase, actor.orgId, formId);
  if (!loaded.ok) return loaded;
  const form = loaded.data;
  if (!form) return fail("Form not found in this workspace.");
  if (formStatusOf(form) === "archived")
    return fail("This form is archived — unarchive it before publishing.");

  const fields = draftFieldsOf(form);
  const settings = draftSettingsOf(form);
  const issues = validateFormSchema(fields, settings);
  const errors = formErrors(issues);
  if (errors.length)
    return fail(`Publish blocked by validation: ${errors.map((e) => e.message).join(" ")}`);

  const { data: last, error: lastError } = await supabase
    .from("form_versions").select("version_number")
    .eq("org_id", actor.orgId).eq("form_id", formId)
    .order("version_number", { ascending: false }).limit(1).maybeSingle();
  if (lastError) return fail(migrationHint(lastError.message));
  const versionNumber = ((last as { version_number: number } | null)?.version_number ?? 0) + 1;
  const displayMode = settings.displayMode ?? form.display_mode ?? "classic";

  const { data: version, error: versionError } = await supabase
    .from("form_versions").insert({
      org_id: actor.orgId,
      form_id: formId,
      version_number: versionNumber,
      status: "published",
      snapshot: buildVersionSnapshot({
        name: form.name, headline: form.headline, fields,
        theme: form.theme ?? {}, displayMode,
        submitLabel: form.submit_label, successMessage: form.success_message,
        settings,
      }),
      change_summary: changeSummary.slice(0, 300),
      created_by: actor.userId,
      published_at: new Date().toISOString(),
    }).select("id").single();
  if (versionError) return fail(migrationHint(versionError.message));

  const { data: updatedRows, error: updateError } = await supabase
    .from("web_forms").update({
      fields,
      settings,
      display_mode: displayMode,
      status: "published",
      is_active: true,
      published_version_id: (version as { id: string }).id,
    }).eq("org_id", actor.orgId).eq("id", formId).select("*");
  const publishFailure = writeFailure(
    { error: updateError, data: updatedRows }, "Could not publish the form");
  if (publishFailure) {
    // Remove the orphan version snapshot so a retry starts clean.
    await supabase.from("form_versions").delete()
      .eq("org_id", actor.orgId).eq("id", (version as { id: string }).id)
      .select("id");
    return fail(updateError ? migrationHint(updateError.message)
      : `${publishFailure} The form was NOT published.`);
  }
  const updated = (updatedRows as unknown[])[0];

  return {
    ok: true,
    data: {
      form: updated as WebFormRow,
      versionId: (version as { id: string }).id,
      versionNumber,
      warnings: issues.filter((i) => i.severity === "warning").map((i) => i.message),
    },
  };
}

export async function archiveForm(
  supabase: SupabaseClient, actor: FormActor, formId: string, archived: boolean
): Promise<FormResult<true>> {
  if (!canManage(actor.role)) return fail(EDITOR_ONLY);
  const loaded = await loadForm(supabase, actor.orgId, formId);
  if (!loaded.ok) return loaded;
  if (!loaded.data) return fail("Form not found in this workspace.");
  const patch = archived
    ? { status: "archived", is_active: false }
    : { status: loaded.data.published_version_id ? "published" : "draft", is_active: false };
  const result = await supabase.from("web_forms").update(patch)
    .eq("org_id", actor.orgId).eq("id", formId).select("id");
  const failure = writeFailure(result,
    archived ? "Could not archive the form" : "Could not unarchive the form");
  if (failure) return fail(result.error
    ? migrationHint(result.error.message)
    : `${failure} Nothing was changed.`);
  return { ok: true, data: true };
}

export interface FormVersionRow {
  id: string;
  version_number: number;
  status: string;
  snapshot: Record<string, unknown>;
  change_summary: string | null;
  published_at: string | null;
  created_at: string;
}

export async function listFormVersions(
  supabase: SupabaseClient, orgId: string, formId: string
): Promise<FormResult<FormVersionRow[]>> {
  const { data, error } = await supabase.from("form_versions")
    .select("id, version_number, status, snapshot, change_summary, published_at, created_at")
    .eq("org_id", orgId).eq("form_id", formId)
    .order("version_number", { ascending: false }).limit(50);
  if (error) return fail(migrationHint(error.message));
  return { ok: true, data: (data ?? []) as FormVersionRow[] };
}

/** Restore a version into the draft (never straight to live). */
export async function restoreFormVersion(
  supabase: SupabaseClient, actor: FormActor, formId: string, versionId: string
): Promise<FormResult<{ versionNumber: number }>> {
  if (!canManage(actor.role)) return fail(EDITOR_ONLY);
  const { data: version, error } = await supabase.from("form_versions")
    .select("version_number, snapshot")
    .eq("org_id", actor.orgId).eq("form_id", formId).eq("id", versionId)
    .maybeSingle();
  if (error) return fail(migrationHint(error.message));
  if (!version) return fail("That version does not exist for this form.");
  const snapshot = (version as { snapshot: Record<string, unknown> }).snapshot ?? {};
  const result = await supabase.from("web_forms").update({
    draft_fields: snapshot.fields ?? [],
    draft_settings: snapshot.settings ?? {},
  }).eq("org_id", actor.orgId).eq("id", formId).select("id");
  const failure = writeFailure(result, "Could not restore that version");
  if (failure) return fail(result.error
    ? migrationHint(result.error.message)
    : `${failure} The draft was NOT changed.`);
  return { ok: true, data: { versionNumber: (version as { version_number: number }).version_number } };
}

/**
 * Insert an AI-generated form as a DRAFT (never live). Degrades
 * column-by-column pre-migration, but is_active=false in every attempt
 * so generation can never auto-publish on any schema version.
 */
export async function insertDraftForm(
  supabase: SupabaseClient,
  orgId: string,
  draft: {
    name: string; slug: string; headline?: string | null;
    fields: FormField[]; theme?: Record<string, unknown>;
    successMessage?: string | null; description?: string | null;
    settings?: FormSettings;
  }
): Promise<FormResult<{ id: string; slug: string }>> {
  const attempts: Record<string, unknown>[] = [
    { org_id: orgId, name: draft.name, slug: draft.slug,
      headline: draft.headline || draft.name, is_active: false,
      status: "draft", fields: [], draft_fields: draft.fields,
      theme: draft.theme ?? {}, settings: {}, draft_settings: draft.settings ?? {},
      success_message: draft.successMessage || null,
      landing_benefits: draft.description || null },
    { org_id: orgId, name: draft.name, slug: draft.slug,
      headline: draft.headline || draft.name, is_active: false,
      fields: draft.fields, theme: draft.theme ?? {},
      success_message: draft.successMessage || null,
      landing_benefits: draft.description || null },
    { org_id: orgId, name: draft.name, slug: draft.slug,
      headline: draft.headline || draft.name, is_active: false,
      fields: draft.fields },
    { org_id: orgId, name: draft.name, slug: draft.slug,
      headline: draft.headline || draft.name, is_active: false },
  ];
  let lastError = "Could not create the form draft.";
  for (const row of attempts) {
    const { data, error } = await supabase.from("web_forms").insert(row)
      .select("id").single()
      .then((r) => r, () => ({ data: null, error: { message: "column" } }));
    if (!error && data)
      return { ok: true, data: { id: (data as { id: string }).id, slug: draft.slug } };
    lastError = error?.message ?? lastError;
    if (!/column|schema cache|PGRST204|status|draft_|settings|fields|theme|success_message|landing_benefits|is_active/i.test(lastError))
      break;
  }
  return fail(lastError);
}

/** Studio artifact_ref -> linked form id, when the project builds a form. */
export const formIdFromArtifact = (
  artifactRef: Record<string, unknown> | null | undefined
): string | null =>
  typeof artifactRef?.form_id === "string" ? artifactRef.form_id : null;
