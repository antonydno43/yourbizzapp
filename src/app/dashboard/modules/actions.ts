"use server";

/**
 * Custom-app record edit (form screen). Mirrors createCustomRecord's
 * checks: workspace scope, per-entity edit permission layered on CRM
 * app access, field validation, lookup targets must be records of
 * this workspace. Test records stay test; live stays live — an edit
 * never moves a record between environments.
 */
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { appAccess } from "@/lib/integration/permissions";
import {
  canModuleAccess, validateRecordValues, type AppField,
} from "@/lib/custom-apps/plan";
import {
  loadModuleBySlug, modulePermissions,
} from "@/lib/custom-apps/service";
import { screenHref } from "@/lib/custom-apps/screens";

const clean = (v: FormDataEntryValue | null, max: number) =>
  typeof v === "string" ? v.trim().slice(0, max) : "";

export async function updateCustomRecord(slug: string, formData: FormData) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const mod = await loadModuleBySlug(supabase, org.orgId, slug);
  if (!mod) redirect("/dashboard/modules");
  const testMode = formData.get("environment") === "test";
  const back = (screen: Parameters<typeof screenHref>[1], key: string, msg: string) =>
    `${screenHref(slug, screen, { testMode })}${screen.kind === "list" && !testMode ? "?" : "&"}${key}=${encodeURIComponent(msg)}`;
  const recordId = clean(formData.get("record_id"), 60);
  if (!canModuleAccess({
    permissions: modulePermissions(mod!), role: org.role, action: "edit",
    crmAccess: appAccess(org, "crm"),
  })) redirect(back({ kind: "detail", recordId }, "error",
    "Your role cannot edit these records."));

  const { data: existing } = await supabase.from("custom_records")
    .select("id, environment, is_sample")
    .eq("id", recordId).eq("org_id", org.orgId).eq("module_id", mod!.id)
    .maybeSingle().then((r) => r, () => ({ data: null }));
  if (!existing) redirect(back({ kind: "list" }, "error", "Record not found."));
  const isTest = existing!.environment === "test" || !!existing!.is_sample;
  if (isTest && !["owner", "admin", "manager"].includes(org.role))
    redirect(back({ kind: "list" }, "error",
      "Only owners, admins and managers can edit test records."));

  const fields = ((isTest && mod!.draft_fields?.length
    ? mod!.draft_fields : mod!.fields) ?? []) as AppField[];
  const values: Record<string, unknown> = {};
  for (const f of fields) {
    if (f.type === "checkbox") { values[f.key] = formData.get(`f_${f.key}`) === "on"; continue; }
    const v = clean(formData.get(`f_${f.key}`), 1000);
    if (v) values[f.key] = v;
  }
  const title = clean(formData.get("title"), 200);
  if (!title) redirect(back({ kind: "edit", recordId }, "error", "Title is required."));
  const checked = validateRecordValues(fields, values);
  if (!checked.ok)
    redirect(back({ kind: "edit", recordId }, "error", checked.errors.join(" ")));

  let relatedRecordId: string | null = null;
  for (const f of fields.filter((x) => x.type === "lookup" && x.lookupEntity)) {
    const targetId = checked.clean[f.key];
    if (typeof targetId !== "string" || !targetId) continue;
    const { data: target } = await supabase.from("custom_records")
      .select("id").eq("org_id", org.orgId).eq("id", targetId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!target)
      redirect(back({ kind: "edit", recordId }, "error",
        `“${f.label}” record not found in this workspace.`));
    relatedRecordId = targetId;
  }

  const row: Record<string, unknown> = {
    title, values: checked.clean,
    contact_id: clean(formData.get("contact_id"), 60) || null,
    account_id: clean(formData.get("account_id"), 60) || null,
    related_record_id: relatedRecordId,
  };
  let { error } = await supabase.from("custom_records").update(row)
    .eq("id", recordId).eq("org_id", org.orgId).eq("module_id", mod!.id);
  if (error && /related_record|schema cache|column/i.test(error.message)) {
    delete row.related_record_id; // pre-migration column
    ({ error } = await supabase.from("custom_records").update(row)
      .eq("id", recordId).eq("org_id", org.orgId).eq("module_id", mod!.id));
  }
  if (error)
    redirect(back({ kind: "edit", recordId }, "error", error.message));
  revalidatePath(`/dashboard/modules/${slug}`);
  redirect(back({ kind: "detail", recordId }, "done", "Record updated."));
}
