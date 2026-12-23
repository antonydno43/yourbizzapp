"use server";

/**
 * Cross-app embed writes from the Pages editor. Both actions write
 * the SAME web_forms record the Forms builder edits — there is no
 * page-side copy. Quick-edit saves to the form draft and, when the
 * form is already published, publishes through the existing Forms
 * publish path (validation + version snapshot) so the change is live
 * on the page and in Forms at once. Converting a legacy inline form
 * creates that one Forms record and the block then references it.
 */
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { cleanText } from "@/lib/security";
import { planById } from "@/lib/plans";
import { writeFailure } from "@/lib/write-check";
import {
  draftFieldsOf, draftSettingsOf, formStatusOf, insertDraftForm,
  loadForm, publishForm, type WebFormRow,
} from "@/lib/forms/publish";
import { validateFormSchema, formErrors } from "@/lib/forms/validate";
import {
  applyFormQuickEdit, inlineFieldsToFormFields,
  type FormQuickEdit,
} from "@/lib/cross-app-embeds";
import type { FormField } from "@/lib/form-fields";

export interface EmbeddedFormSummary {
  id: string; name: string; slug: string;
  submitLabel: string | null;
  fields: { id: string; label: string; type: string; required: boolean }[];
}

const summaryOf = (form: WebFormRow, fields: FormField[]): EmbeddedFormSummary => ({
  id: form.id, name: form.name, slug: form.slug,
  submitLabel: form.submit_label ?? null,
  fields: fields.map((f) => ({
    id: f.id, label: f.label, type: f.type, required: f.required === true,
  })),
});

type Result<T> = { ok: true; data: T; message: string } |
  { ok: false; error: string };

async function ctx() {
  const org = await getOrgContext();
  if (!org) return null;
  return { org, supabase: await createClient() };
}
const MANAGER_ONLY =
  "Only workspace owners, admins and managers can edit the connected form.";

/**
 * Quick-edit key fields of the form embedded in a page: name, submit
 * label, field labels/required, add/remove a field. Writes the one
 * Forms record; a published form is re-published so the live page
 * and Forms builder agree immediately.
 */
export async function quickEditEmbeddedForm(input: {
  formId: string;
  name?: string;
  submitLabel?: string;
  edit: FormQuickEdit;
}): Promise<Result<EmbeddedFormSummary>> {
  const c = await ctx();
  if (!c) return { ok: false, error: "Sign in again to edit this form." };
  if (!canManage(c.org.role)) return { ok: false, error: MANAGER_ONLY };
  const formId = cleanText(input.formId, 60);
  const loaded = await loadForm(c.supabase, c.org.orgId, formId);
  if (!loaded.ok) return { ok: false, error: loaded.error };
  const form = loaded.data;
  if (!form) return { ok: false, error: "That form is not in this workspace." };
  if (formStatusOf(form) === "archived")
    return { ok: false, error: "That form is archived — unarchive it in Forms first." };

  const applied = applyFormQuickEdit(draftFieldsOf(form), input.edit ?? {});
  if (!applied.ok) return { ok: false, error: applied.error };
  const errors = formErrors(
    validateFormSchema(applied.fields, draftSettingsOf(form)));
  if (errors.length)
    return { ok: false, error: `Not saved: ${errors.map((e) => e.message).join(" ")}` };

  const name = cleanText(input.name, 80) || form.name;
  const submitLabel = input.submitLabel === undefined
    ? form.submit_label ?? null
    : cleanText(input.submitLabel, 60) || null;

  const result = await c.supabase.from("web_forms")
    .update({ name, submit_label: submitLabel, draft_fields: applied.fields })
    .eq("org_id", c.org.orgId).eq("id", formId).select("id");
  if (result.error) {
    // Pre-migration fallback: no draft columns, save live as before.
    if (!/column|schema cache|PGRST204|draft_/i.test(result.error.message))
      return { ok: false, error: result.error.message };
    const retry = await c.supabase.from("web_forms")
      .update({ name, submit_label: submitLabel, fields: applied.fields })
      .eq("org_id", c.org.orgId).eq("id", formId).select("id");
    const retryFailure = writeFailure(retry, "Could not update the form");
    if (retryFailure)
      return { ok: false, error: `${retryFailure} Nothing was changed.` };
    revalidatePath("/dashboard/forms");
    return { ok: true, data: summaryOf({ ...form, name, submit_label: submitLabel }, applied.fields),
      message: `“${name}” updated in Forms — the live page shows the same form.` };
  }

  const failure = writeFailure(result, "Could not update the form");
  if (failure) return { ok: false, error: `${failure} Nothing was changed.` };
  let message = `“${name}” draft updated in Forms — publish it there to go live.`;
  if (formStatusOf(form) === "published") {
    const published = await publishForm(c.supabase,
      { orgId: c.org.orgId, userId: c.org.userId, role: c.org.role },
      formId, "Quick edit from Pages");
    if (!published.ok)
      return { ok: false, error:
        `Draft saved in Forms, but publishing failed: ${published.error}` };
    message = `“${name}” updated and published (v${published.data.versionNumber}) — ` +
      "Forms and every page embedding it now show the same form.";
  }
  revalidatePath("/dashboard/forms");
  revalidatePath(`/dashboard/forms/${formId}/builder`);
  return { ok: true,
    data: summaryOf({ ...form, name, submit_label: submitLabel }, applied.fields),
    message };
}

/**
 * Move a legacy inline/built-in page form into Forms: creates the
 * single Forms record (published, so the page keeps working) from the
 * block's inline fields. The caller sets the block's formSlug to the
 * returned slug and drops the inline snapshot.
 */
export async function convertInlineFormToForms(input: {
  name: string;
  inlineFields?: unknown;
}): Promise<Result<EmbeddedFormSummary>> {
  const c = await ctx();
  if (!c) return { ok: false, error: "Sign in again to move this form." };
  if (!canManage(c.org.role)) return { ok: false, error: MANAGER_ONLY };
  const name = cleanText(input.name, 80) || "Enquiry form";

  const { count } = await c.supabase.from("web_forms")
    .select("id", { count: "exact", head: true }).eq("org_id", c.org.orgId);
  const limit = planById(c.org.effectivePlan).forms;
  if ((count ?? 0) >= limit)
    return { ok: false, error:
      `Your ${planById(c.org.effectivePlan).name} plan includes ${limit} web form${limit === 1 ? "" : "s"} — upgrade in Billing, or connect an existing form instead.` };

  const fields = inlineFieldsToFormFields(input.inlineFields);
  const errors = formErrors(validateFormSchema(fields, draftSettingsOf(
    { draft_settings: null } as WebFormRow)));
  if (errors.length)
    return { ok: false, error: `Could not move this form: ${errors.map((e) => e.message).join(" ")}` };

  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "").slice(0, 40) || "form";
  const slug = `${c.org.orgSlug}-${base}-${Math.random().toString(36).slice(2, 6)}`;
  const inserted = await insertDraftForm(c.supabase, c.org.orgId,
    { name, slug, headline: name, fields });
  if (!inserted.ok) return { ok: false, error: inserted.error };

  const published = await publishForm(c.supabase,
    { orgId: c.org.orgId, userId: c.org.userId, role: c.org.role },
    inserted.data.id, "Moved from a Pages section into Forms");
  revalidatePath("/dashboard/forms");
  const form = { id: inserted.data.id, name, slug,
    submit_label: null } as WebFormRow;
  if (!published.ok)
    return { ok: true, data: summaryOf(form, fields), message:
      `“${name}” now lives in Forms as a draft (${published.error}) — publish it there, then publish this page.` };
  return { ok: true, data: summaryOf(form, fields), message:
    `“${name}” now lives in Forms and is published — edit it there or here; both edit the same form. Publish this page to make the link live.` };
}
