"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { cleanText } from "@/lib/security";
import {
  archiveForm, draftFieldsOf, draftSettingsOf, loadForm, migrationHint,
  publishForm, restoreFormVersion, type FormActor,
} from "@/lib/forms/publish";
import { normalizeSettings, type FormEnding } from "@/lib/forms/schema";
import { validateFormSchema, formErrors } from "@/lib/forms/validate";
import { writeFailure } from "@/lib/write-check";

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return {
    actor: { orgId: org.orgId, userId: org.userId, role: org.role } as FormActor,
    supabase: await createClient(),
  };
}
const back = (path: string, done?: string, error?: string): never =>
  redirect(`${path}?${done ? `done=${encodeURIComponent(done)}` : `error=${encodeURIComponent(error ?? "Something went wrong.")}`}`);

/** Approve → publish: the only path that makes a draft form live. */
export async function publishFormAction(formData: FormData) {
  const { actor, supabase } = await ctx();
  const formId = cleanText(formData.get("form_id"), 60);
  const returnTo = cleanText(formData.get("return_to"), 200);
  const path = returnTo.startsWith("/dashboard/") ? returnTo : `/dashboard/forms/${formId}/builder`;
  const result = await publishForm(supabase, actor, formId, "Published from Forms");
  if (!result.ok) back(path, undefined, result.error);
  const published = result.ok ? result.data : null;
  revalidatePath("/dashboard/forms");
  revalidatePath(`/dashboard/forms/${formId}/builder`);
  back(path,
    `Published v${published?.versionNumber} — the public link is live.` +
    (published?.warnings.length ? ` Warnings: ${published.warnings.join(" ")}` : ""));
}

export async function archiveFormAction(formData: FormData) {
  const { actor, supabase } = await ctx();
  const formId = cleanText(formData.get("form_id"), 60);
  const archived = formData.get("archived") === "1";
  const result = await archiveForm(supabase, actor, formId, archived);
  if (!result.ok) back("/dashboard/forms", undefined, result.error);
  revalidatePath("/dashboard/forms");
  back("/dashboard/forms", archived
    ? "Form archived — its public link is closed."
    : "Form unarchived as a draft — publish to go live again.");
}

export async function restoreFormVersionAction(formData: FormData) {
  const { actor, supabase } = await ctx();
  const formId = cleanText(formData.get("form_id"), 60);
  const versionId = cleanText(formData.get("version_id"), 60);
  const result = await restoreFormVersion(supabase, actor, formId, versionId);
  if (!result.ok) back(`/dashboard/forms/${formId}/builder`, undefined, result.error);
  revalidatePath(`/dashboard/forms/${formId}/builder`);
  back(`/dashboard/forms/${formId}/builder`,
    `v${result.ok ? result.data.versionNumber : "?"} restored into the draft — review, then Publish to make it live.`);
}

/**
 * Save CRM mapping + endings into draft_settings. They take effect at
 * the next publish (snapshotted into the version), like field edits.
 */
export async function saveFormSettingsAction(formData: FormData) {
  const { actor, supabase } = await ctx();
  if (!canManage(actor.role))
    back("/dashboard/forms", undefined, "Only owners, admins and managers can edit form settings.");
  const formId = cleanText(formData.get("form_id"), 60);
  const path = `/dashboard/forms/${formId}/builder`;
  const loaded = await loadForm(supabase, actor.orgId, formId);
  if (!loaded.ok) back(path, undefined, loaded.error);
  const form = loaded.ok ? loaded.data : null;
  if (!form) back("/dashboard/forms", undefined, "Form not found in this workspace.");
  const fields = draftFieldsOf(form!);
  const current = draftSettingsOf(form!);

  const dedupeBy = (["email", "phone"] as const)
    .filter((d) => formData.get(`dedupe_${d}`) === "on");
  const endings: FormEnding[] = [];
  const defaultMessage = cleanText(formData.get("ending_default_message"), 500);
  if (defaultMessage)
    endings.push({ id: "default", title: cleanText(formData.get("ending_default_title"), 120) || "Thank you!", message: defaultMessage });
  const condField = cleanText(formData.get("ending_when_field"), 80);
  const condMessage = cleanText(formData.get("ending_cond_message"), 500);
  const condRedirect = cleanText(formData.get("ending_cond_redirect"), 500);
  if (condField && (condMessage || condRedirect)) {
    if (condRedirect && !condRedirect.startsWith("https://"))
      back(path, undefined, "Ending redirect must start with https:// — nothing was saved.");
    endings.push({
      id: "conditional",
      title: cleanText(formData.get("ending_cond_title"), 120) || "Thank you!",
      message: condMessage,
      whenField: condField,
      whenEquals: cleanText(formData.get("ending_when_equals"), 200) || undefined,
      redirectUrl: condRedirect || undefined,
    });
  }

  const settings = normalizeSettings({
    endings: endings.length ? endings : current.endings,
    displayMode: current.displayMode,
    crmMapping: {
      target: cleanText(formData.get("mapping_target"), 20) || "lead",
      dedupeBy: dedupeBy.length ? dedupeBy : ["email"],
      onDuplicate: cleanText(formData.get("on_duplicate"), 20),
      requireConsent: formData.get("require_consent") === "on",
      consentFieldId: cleanText(formData.get("consent_field_id"), 80) || null,
    },
  }, fields);

  const errors = formErrors(validateFormSchema(fields, settings));
  if (errors.length)
    back(path, undefined, `Not saved: ${errors.map((e) => e.message).join(" ")}`);

  const result = await supabase.from("web_forms")
    .update({ draft_settings: settings })
    .eq("org_id", actor.orgId).eq("id", formId).select("id");
  const failure = writeFailure(result, "Could not save form settings");
  if (failure) back(path, undefined,
    result.error ? migrationHint(result.error.message)
      : `${failure} Nothing was saved.`);
  revalidatePath(path);
  back(path, "CRM mapping & endings saved to the draft — Publish to apply them live.");
}
