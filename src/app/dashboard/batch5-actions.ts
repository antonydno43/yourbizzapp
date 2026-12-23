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
import { writeFailure } from "@/lib/write-check";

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


/* ---- Phase 4: POS -> Inventory + Books ----
 * After a bill settles (or a quick sale records), deduct stock for
 * items linked to a catalogue product and post a Books invoice.
 * Idempotent: settle is guarded by the atomic status flip, and the
 * invoice is keyed by a deterministic number + source marker in
 * notes, so a retry never double-posts. Partial failures are
 * returned as plain notes for the redirect — never fake success.
 * (Mirrored in the other POS action file: "use server" modules
 * cannot share non-action exports.) */
interface PosLine {
  name: string; qty: number; price_paise: number; product_id?: string | null;
}
async function posStockAndBooks(
  supabase: Awaited<ReturnType<typeof createClient>>,
  org: { orgId: string; userId: string },
  input: {
    source: string; sourceId: string; customerName: string | null;
    items: PosLine[]; subtotalPaise: number; taxPaise: number;
    totalPaise: number; taxPercent: number; paymentMode: string;
    discountPaise?: number;
  }
): Promise<string[]> {
  const notes: string[] = [];
  // Aggregate quantities per product (id when known, else exact name).
  const wanted = new Map<string, { line: PosLine; qty: number }>();
  for (const line of input.items) {
    if (!line || !(Number(line.qty) > 0)) continue;
    const key = line.product_id ? `id:${line.product_id}` : `name:${line.name}`;
    const prev = wanted.get(key);
    if (prev) prev.qty += Number(line.qty);
    else wanted.set(key, { line, qty: Number(line.qty) });
  }
  const productIdByKey = new Map<string, string>();
  for (const [key, { line, qty }] of wanted) {
    let query = supabase.from("products")
      .select("id, name, stock_quantity, reorder_level")
      .eq("org_id", org.orgId);
    query = line.product_id
      ? query.eq("id", line.product_id)
      : query.eq("name", line.name);
    const { data: matches } = await query.limit(2)
      .then((r) => r, () => ({ data: null }));
    if (!matches?.length) {
      notes.push(`stock not changed for “${line.name}” (no matching inventory item)`);
      continue;
    }
    if (matches.length > 1) {
      notes.push(`stock not changed for “${line.name}” (more than one inventory item has that name)`);
      continue;
    }
    const product = matches[0];
    productIdByKey.set(key, product.id);
    const before = product.stock_quantity ?? 0;
    const after = Math.max(0, before - qty);
    // Optimistic guard: only deduct from the level we read.
    const { data: updated, error } = await supabase.from("products")
      .update({ stock_quantity: after })
      .eq("id", product.id).eq("org_id", org.orgId)
      .eq("stock_quantity", before)
      .select("id").maybeSingle()
      .then((r) => r, () => ({ data: null, error: { message: "x" } }));
    if (error || !updated) {
      notes.push(`stock for “${line.name}” could not be updated — adjust it in Inventory`);
      continue;
    }
    if (before < qty)
      notes.push(`“${line.name}” stock was ${before}, now 0 (sold ${qty} — check inventory)`);
    const reorder = product.reorder_level ?? 5;
    if (before > reorder && after <= reorder) {
      await emitSafe(supabase, {
        orgId: org.orgId, eventType: "inventory.low_stock",
        aggregateType: "product", aggregateId: product.id,
        actorId: org.userId,
        idempotencyKey: `low-stock:${input.source}:${input.sourceId}:${product.id}`,
        payload: { name: product.name, stock_quantity: after, reorder_level: reorder },
      });
    }
  }
  // Books invoice, once per POS source record.
  const marker = `pos_source:${input.source}:${input.sourceId}`;
  const { data: existing } = await supabase.from("invoices").select("id, number")
    .eq("org_id", org.orgId).eq("notes", marker).limit(1).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (existing) {
    notes.push(`Books invoice ${existing.number} already posted`);
    return notes;
  }
  const paid = input.paymentMode !== "khata";
  const { data: invoice, error: invError } = await supabase.from("invoices").insert({
    org_id: org.orgId, owner_id: org.userId,
    number: `POS-${input.sourceId.replace(/-/g, "").slice(0, 12).toUpperCase()}`,
    customer_name: input.customerName || "Walk-in",
    status: paid ? "paid" : "sent",
    subtotal_paise: input.subtotalPaise, tax_percent: input.taxPercent,
    tax_paise: input.taxPaise, total_paise: input.totalPaise,
    amount_paid_paise: paid ? input.totalPaise : 0,
    paid_at: paid ? new Date().toISOString() : null,
    due_date: paid ? null
      : new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
    notes: marker,
  }).select("id, number").single()
    .then((r) => r, () => ({ data: null, error: { message: "x" } }));
  if (invError || !invoice) {
    notes.push("Books invoice could not be posted — add it in Books");
    return notes;
  }
  const lines = input.items
    .filter((l) => l && Number(l.qty) > 0)
    .map((l) => ({
      invoice_id: invoice.id,
      product_id: productIdByKey.get(
        l.product_id ? `id:${l.product_id}` : `name:${l.name}`) ?? l.product_id ?? null,
      description: String(l.name).slice(0, 200),
      qty: Math.round(Number(l.qty)),
      unit_price_paise: Math.max(0, Math.round(Number(l.price_paise) || 0)),
    }));
  if (lines.length) {
    const { error: linesError } = await supabase.from("invoice_items")
      .insert(lines).then((r) => r, () => ({ error: { message: "x" } }));
    if (linesError)
      notes.push(`Books invoice ${invoice.number} posted without line items`);
    else notes.push(`Books invoice ${invoice.number} posted${paid ? " (paid)" : " (khata, due in 7 days)"}`);
  }
  if ((input.discountPaise ?? 0) > 0)
    notes.push(`discount ₹${((input.discountPaise ?? 0) / 100).toLocaleString("en-IN")} applied on the invoice total`);
  return notes;
}

export async function createPosSale(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const itemName = cleanText(formData.get("item_name"), 120) || "Item";
  // Optional catalogue link (when the form offers a product picker);
  // without it we match inventory by exact name, else say so plainly.
  const productId = cleanText(formData.get("product_id"), 60) || null;
  const qty = Math.max(1, Number(formData.get("qty")) || 1);
  const pricePaise = rupees(formData, "price_rupees");
  const paymentMode = ["cash", "upi", "card", "khata"].includes(
    String(formData.get("payment_mode")))
    ? String(formData.get("payment_mode")) : "cash";
  const { data: sale, error } = await supabase.from("pos_sales").insert({
    org_id: org.orgId,
    customer_name: cleanText(formData.get("customer_name"), 120) || null,
    items_json: [{ name: itemName, qty, price_paise: pricePaise, product_id: productId }],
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
  const notes = await posStockAndBooks(supabase, org, {
    source: "pos_sale", sourceId: String(sale.id),
    customerName: cleanText(formData.get("customer_name"), 120) || null,
    items: [{ name: itemName, qty, price_paise: pricePaise, product_id: productId }],
    subtotalPaise: qty * pricePaise, taxPaise: 0,
    totalPaise: qty * pricePaise, taxPercent: 0, paymentMode,
  });
  revalidatePath("/dashboard/pos");
  revalidatePath("/dashboard/books");
  revalidatePath("/dashboard/inventory");
  redirect("/dashboard/pos?done=" + encodeURIComponent(
    "Sale recorded." + (notes.length ? ` ${notes.join("; ")}.` : "")));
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
  const result = await supabase.from("tasks").update({
    snoozed_until: new Date(Date.now() + 86400000).toISOString(),
    due_at: new Date(Date.now() + 86400000).toISOString(),
  }).eq("id", taskId).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not snooze the task");
  if (failure)
    redirect("/dashboard/tasks?error=" + encodeURIComponent(`${failure} The task was NOT snoozed.`));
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
  const result = await supabase.from("web_forms")
    .update({ draft_fields: fields, draft_settings: settings })
    .eq("id", formId).eq("org_id", org.orgId).select("id");
  if (result.error) {
    // Pre-migration fallback: no draft columns yet, save live as before.
    if (!/column|schema cache|PGRST204|draft_/i.test(result.error.message))
      throw new Error(result.error.message);
    const retry = await supabase.from("web_forms")
      .update({ fields, display_mode: mode })
      .eq("id", formId).eq("org_id", org.orgId).select("id");
    const retryFailure = writeFailure(retry, "Could not save the form");
    if (retryFailure) throw new Error(`${retryFailure} The form was NOT saved.`);
    revalidatePath("/dashboard/forms");
    redirect(`/dashboard/forms/${formId}/builder?done=` +
      encodeURIComponent(`Form saved — ${fields.length} fields live on the public link. (Apply the forms-versions migration for draft/publish.)`));
  }
  const failure = writeFailure(result, "Could not save the form draft");
  if (failure) throw new Error(`${failure} The draft was NOT saved.`);
  revalidatePath("/dashboard/forms");
  redirect(`/dashboard/forms/${formId}/builder?done=` +
    encodeURIComponent(`Draft saved — ${fields.length} fields. Review the preview, then Publish to update the public link.`));
}
