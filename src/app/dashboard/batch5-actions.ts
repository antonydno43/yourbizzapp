"use server";

/** 500-upgrade actions — extensions of existing modules only. */

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { cleanText } from "@/lib/security";
import type { FormField } from "@/lib/form-fields";
import { validateFormSchema, formErrors } from "@/lib/forms/validate";
import { draftSettingsOf, type WebFormRow } from "@/lib/forms/publish";
import { emitSafe } from "@/lib/integration/emit";

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return org;
}

function rupees(formData: FormData, key: string): number {
  const n = Number(formData.get(key));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
}

export async function createAppointment(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("appointments").insert({
    org_id: org.orgId,
    customer_name: cleanText(formData.get("customer_name"), 120),
    phone: cleanText(formData.get("phone"), 20) || null,
    service: cleanText(formData.get("service"), 80) || null,
    starts_at: cleanText(formData.get("starts_at"), 40) || new Date().toISOString(),
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/calendar");
  redirect("/dashboard/calendar?done=" + encodeURIComponent("Appointment booked."));
}

export async function createPosSale(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const itemName = cleanText(formData.get("item_name"), 120) || "Item";
  const qty = Math.max(1, Number(formData.get("qty")) || 1);
  const pricePaise = rupees(formData, "price_rupees");
  const paymentMode = ["cash", "upi", "card", "khata"].includes(
    String(formData.get("payment_mode")))
    ? String(formData.get("payment_mode")) : "cash";
  const { data: sale, error } = await supabase.from("pos_sales").insert({
    org_id: org.orgId,
    customer_name: cleanText(formData.get("customer_name"), 120) || null,
    items_json: [{ name: itemName, qty, price_paise: pricePaise }],
    total_paise: qty * pricePaise,
    payment_mode: paymentMode,
  }).select("id").single()
    .then((r) => r, () => ({ data: null, error: { message: "sale failed" } }));
  if (error || !sale) throw new Error(error?.message ?? "Sale not recorded.");
  await emitSafe(supabase, {
    orgId: org.orgId, eventType: "pos.order_settled",
    aggregateType: "pos_sale", aggregateId: String(sale.id),
    actorId: org.userId, idempotencyKey: `pos-sale:${sale.id}`,
    payload: { total_paise: qty * pricePaise, payment_mode: paymentMode },
  });
  revalidatePath("/dashboard/pos");
  redirect("/dashboard/pos?done=" + encodeURIComponent("Sale recorded."));
}

export async function addVerticalRecord(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const vertical = String(formData.get("vertical"));
  const { error } = await supabase.from("vertical_records").insert({
    org_id: org.orgId,
    vertical: ["education", "real_estate", "manufacturing", "logistics",
      "retail", "services", "general"].includes(vertical) ? vertical : "general",
    kind: cleanText(formData.get("kind"), 60) || "record",
    title: cleanText(formData.get("title"), 200),
    detail: cleanText(formData.get("detail"), 1000) || null,
    amount_paise: rupees(formData, "amount_rupees"),
    due_date: cleanText(formData.get("due_date"), 10) || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/verticals");
  redirect("/dashboard/verticals?done=" + encodeURIComponent("Record saved."));
}

export async function addJournalEntry(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can post journals.");
  const supabase = await createClient();
  const { error } = await supabase.from("journal_entries").insert({
    org_id: org.orgId,
    account: cleanText(formData.get("account"), 80),
    debit_paise: rupees(formData, "debit_rupees"),
    credit_paise: rupees(formData, "credit_rupees"),
    note: cleanText(formData.get("note"), 200) || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books?done=" + encodeURIComponent("Journal entry posted."));
}

export async function addFixedAsset(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can add assets.");
  const supabase = await createClient();
  const dep = Number(formData.get("depreciation_percent"));
  const { error } = await supabase.from("fixed_assets").insert({
    org_id: org.orgId,
    name: cleanText(formData.get("name"), 120),
    cost_paise: rupees(formData, "cost_rupees"),
    depreciation_percent: Number.isFinite(dep) && dep >= 0 ? dep : 10,
    purchased_on: cleanText(formData.get("purchased_on"), 10) || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books?done=" + encodeURIComponent("Fixed asset added."));
}

export async function addLoan(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can add loans.");
  const supabase = await createClient();
  const { error } = await supabase.from("loans").insert({
    org_id: org.orgId,
    lender: cleanText(formData.get("lender"), 120),
    principal_paise: rupees(formData, "principal_rupees"),
    emi_paise: rupees(formData, "emi_rupees"),
    due_day: Math.min(28, Math.max(1, Number(formData.get("due_day")) || 5)),
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books?done=" + encodeURIComponent("Loan tracked."));
}

export async function addOkr(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const progress = Number(formData.get("progress_percent"));
  const { error } = await supabase.from("okrs").insert({
    org_id: org.orgId,
    objective: cleanText(formData.get("objective"), 200),
    key_result: cleanText(formData.get("key_result"), 200) || null,
    progress_percent: Number.isFinite(progress)
      ? Math.min(100, Math.max(0, Math.round(progress))) : 0,
    quarter: cleanText(formData.get("quarter"), 20) || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/reports");
  redirect("/dashboard/reports?done=" + encodeURIComponent("OKR saved."));
}

export async function addWikiPage(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("wiki_pages").insert({
    org_id: org.orgId,
    title: cleanText(formData.get("title"), 160),
    body: cleanText(formData.get("body"), 8000) || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/help-internal");
  redirect("/dashboard/help-internal?done=" + encodeURIComponent("Wiki page saved."));
}

export async function addContract(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can add contracts.");
  const supabase = await createClient();
  const { error } = await supabase.from("contracts").insert({
    org_id: org.orgId,
    title: cleanText(formData.get("title"), 200),
    counterparty: cleanText(formData.get("counterparty"), 120) || null,
    value_paise: rupees(formData, "value_rupees"),
    renewal_date: cleanText(formData.get("renewal_date"), 10) || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/reports");
  redirect("/dashboard/reports?done=" + encodeURIComponent("Contract tracked."));
}

export async function snoozeTask(taskId: string) {
  const org = await ctx();
  const supabase = await createClient();
  await supabase.from("tasks").update({
    snoozed_until: new Date(Date.now() + 86400000).toISOString(),
    due_at: new Date(Date.now() + 86400000).toISOString(),
  }).eq("id", taskId).eq("org_id", org.orgId)
    .then(() => undefined, () => undefined);
  revalidatePath("/dashboard/tasks");
  redirect("/dashboard/tasks?done=" + encodeURIComponent("Task snoozed to tomorrow."));
}

export async function saveFormBuilder(formData: FormData) {
  const org = await ctx();
  const formId = cleanText(formData.get("form_id"), 60);
  let fields: unknown;
  try {
    fields = JSON.parse(String(formData.get("fields_json") ?? "[]"));
  } catch {
    throw new Error("Invalid form definition.");
  }
  if (!Array.isArray(fields) || fields.length > 200) {
    throw new Error("Form is too large (max 200 fields).");
  }
  const mode = formData.get("display_mode") === "card" ? "card" : "classic";
  const supabase = await createClient();
  // Phase 3: builder saves go to the DRAFT (draft_fields); the live
  // form changes only on explicit Publish, which snapshots a version.
  const { data: current } = await supabase.from("web_forms").select("*")
    .eq("id", formId).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!current) throw new Error("Form not found in this workspace.");
  const settings = { ...draftSettingsOf(current as WebFormRow), displayMode: mode as "classic" | "card" };
  const errors = formErrors(validateFormSchema(fields as FormField[], settings));
  if (errors.length && (fields as FormField[]).length > 0)
    redirect(`/dashboard/forms/${formId}/builder?error=` +
      encodeURIComponent(`Not saved: ${errors.map((e) => e.message).join(" ")}`));
  const { error } = await supabase.from("web_forms")
    .update({ draft_fields: fields, draft_settings: settings })
    .eq("id", formId).eq("org_id", org.orgId);
  if (error) {
    // Pre-migration fallback: no draft columns yet, save live as before.
    if (!/column|schema cache|PGRST204|draft_/i.test(error.message))
      throw new Error(error.message);
    const retry = await supabase.from("web_forms")
      .update({ fields, display_mode: mode })
      .eq("id", formId).eq("org_id", org.orgId);
    if (retry.error) throw new Error(retry.error.message);
    revalidatePath("/dashboard/forms");
    redirect(`/dashboard/forms/${formId}/builder?done=` +
      encodeURIComponent(`Form saved — ${fields.length} fields live on the public link. (Apply the forms-versions migration for draft/publish.)`));
  }
  revalidatePath("/dashboard/forms");
  redirect(`/dashboard/forms/${formId}/builder?done=` +
    encodeURIComponent(`Draft saved — ${fields.length} fields. Review the preview, then Publish to update the public link.`));
}
