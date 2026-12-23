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
import { resolveCustomerLink } from "@/lib/crm-lifecycle";
import {
  appointmentEnd, expandRecurrence, findAppointmentConflicts,
  type Recurrence,
} from "@/lib/service-work";
import { validateJournal, posTax, planPosReturn } from "@/lib/finance-ops";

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
  const email = cleanText(formData.get("email"), 254) || null;
  const phone = cleanText(formData.get("phone"), 20) || null;
  const customerName = cleanText(formData.get("customer_name"), 120);
  if (!customerName)
    redirect("/dashboard/calendar?error=" + encodeURIComponent(
      "Customer name is required. Appointment was NOT booked."));
  const startsRaw = cleanText(formData.get("starts_at"), 40);
  const startsAt = startsRaw ? new Date(startsRaw) : null;
  if (!startsAt || Number.isNaN(startsAt.getTime()))
    redirect("/dashboard/calendar?error=" + encodeURIComponent(
      "Pick a valid appointment date/time. Appointment was NOT booked."));
  const duration = Math.min(1440, Math.max(5,
    Number(formData.get("duration_minutes")) || 30));
  const assigneeId = cleanText(formData.get("assignee_id"), 60) || null;
  if (assigneeId) {
    const { data: member } = await supabase.from("organization_members")
      .select("profile_id").eq("org_id", org.orgId)
      .eq("profile_id", assigneeId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!member)
      redirect("/dashboard/calendar?error=" + encodeURIComponent(
        "That assignee is not in this workspace. Appointment was NOT booked."));
  }
  const recurrenceRaw = cleanText(formData.get("recurrence"), 10);
  const recurrence: Recurrence | null =
    ["daily", "weekly", "monthly"].includes(recurrenceRaw)
      ? recurrenceRaw as Recurrence : null;
  const occurrences = expandRecurrence(
    startsAt!.toISOString(), recurrence,
    Number(formData.get("recurrence_count")) || (recurrence ? 4 : 1));
  // Conflict check (Phase 3-B): same assignee (or the shared
  // unassigned calendar) cannot double-book; explicit override wins.
  if (formData.get("allow_conflict") !== "on") {
    const windowStart = occurrences[0];
    const windowEnd = appointmentEnd(occurrences[occurrences.length - 1], duration);
    const { data: existing } = await supabase.from("appointments")
      .select("id, customer_name, starts_at, ends_at, status, assignee_id")
      .eq("org_id", org.orgId)
      .gte("starts_at", new Date(new Date(windowStart).getTime() - 86400000).toISOString())
      .lte("starts_at", windowEnd).limit(500)
      .then((r) => r, () => ({ data: null }));
    for (const occ of occurrences) {
      const conflicts = findAppointmentConflicts(existing ?? [], {
        startsAt: occ, endsAt: appointmentEnd(occ, duration),
        assigneeId,
      });
      if (conflicts.length)
        redirect("/dashboard/calendar?error=" + encodeURIComponent(
          `Clashes with ${conflicts[0].customer_name ?? "another appointment"} at ${conflicts[0].starts_at}. ` +
          "Pick another time/assignee, or tick 'book anyway'. Appointment was NOT booked."));
    }
  }
  // Canonical customer link (audit T5): appointments land on the
  // contact/account/lead.
  const link = await resolveCustomerLink(supabase, org.orgId, {
    email, phone,
    contactId: cleanText(formData.get("contact_id"), 60) || null,
    accountId: cleanText(formData.get("account_id"), 60) || null,
    leadId: cleanText(formData.get("lead_id"), 60) || null,
  });
  let parentId: string | null = null;
  let booked = 0;
  for (const occ of occurrences) {
    const appointmentRow = {
      org_id: org.orgId, customer_name: customerName, phone, email,
      service: cleanText(formData.get("service"), 80) || null,
      starts_at: occ, ends_at: appointmentEnd(occ, duration),
    };
    let inserted: { data: { id: string } | null; error: { message: string } | null } =
      await supabase.from("appointments").insert({
      ...appointmentRow,
      contact_id: link.contactId, account_id: link.accountId,
      lead_id: link.leadId, duration_minutes: duration,
      assignee_id: assigneeId, recurrence,
      recurrence_parent_id: parentId,
    }).select("id").single()
      .then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
    if (inserted.error) {
      // Pre-migration fallbacks: ends_at+contact (page-flows), then core.
      inserted = await supabase.from("appointments").insert({
        ...appointmentRow, contact_id: link.contactId,
      }).select("id").single()
        .then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
      if (inserted.error) {
        const { email: _email, ends_at: _ends, ...coreRow } = appointmentRow;
        inserted = await supabase.from("appointments").insert(coreRow)
          .select("id").single();
      }
    }
    if (inserted.error || !inserted.data) {
      if (booked === 0) throw new Error(inserted.error?.message ?? "Could not book appointment.");
      break; // partial series: report honestly below
    }
    if (!parentId) parentId = inserted.data.id;
    booked++;
  }
  revalidatePath("/dashboard/calendar");
  redirect("/dashboard/calendar?done=" + encodeURIComponent(
    booked === occurrences.length
      ? recurrence
        ? `Booked ${booked} ${recurrence} appointments (${duration} min each).`
        : `Appointment booked (${duration} min).`
      : `Booked ${booked} of ${occurrences.length} appointments — the rest failed, check the calendar.`));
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
    customerEmail?: string | null; contactId?: string | null;
    accountId?: string | null; leadId?: string | null;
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
  const invoiceRow = {
    org_id: org.orgId, owner_id: org.userId,
    contact_id: input.contactId ?? null,
    account_id: input.accountId ?? null,
    customer_email: input.customerEmail ?? null,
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
  };
  let invoiceResult = await supabase.from("invoices")
    .insert({ ...invoiceRow, lead_id: input.leadId ?? null })
    .select("id, number").single()
    .then((r) => r, () => ({ data: null, error: { message: "x" } }));
  if (invoiceResult.error) {
    invoiceResult = await supabase.from("invoices").insert(invoiceRow)
      .select("id, number").single()
      .then((r) => r, () => ({ data: null, error: { message: "x" } }));
  }
  const { data: invoice, error: invError } = invoiceResult;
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
  const customerEmail = cleanText(formData.get("customer_email"), 254) || null;
  const customerPhone = cleanText(formData.get("customer_phone"), 20) || null;
  const saleLink = await resolveCustomerLink(supabase, org.orgId, {
    email: customerEmail, phone: customerPhone,
    contactId: cleanText(formData.get("contact_id"), 60) || null,
    accountId: cleanText(formData.get("account_id"), 60) || null,
    leadId: cleanText(formData.get("lead_id"), 60) || null,
  });
  // GST from the catalogue product when linked/matched by exact name,
  // else the rate picked on the form — never silently 0% (audit D4).
  let gstRate: number | null = null;
  {
    let q = supabase.from("products").select("id, gst_rate").eq("org_id", org.orgId);
    q = productId ? q.eq("id", productId) : q.eq("name", itemName);
    const { data: matches } = await q.limit(2)
      .then((r) => r, () => ({ data: null }));
    if (matches && matches.length === 1 && matches[0].gst_rate != null)
      gstRate = Number(matches[0].gst_rate);
  }
  if (gstRate === null) {
    const picked = Number(formData.get("gst_percent"));
    gstRate = Number.isFinite(picked) && formData.get("gst_percent") !== null
      ? Math.min(100, Math.max(0, picked)) : null;
  }
  const taxCalc = posTax([{ name: itemName, qty, price_paise: pricePaise, gst_rate: gstRate, product_id: productId }]);
  const saleRow = {
    org_id: org.orgId,
    customer_name: cleanText(formData.get("customer_name"), 120) || null,
    items_json: [{ name: itemName, qty, price_paise: pricePaise, product_id: productId, gst_rate: gstRate }],
    total_paise: taxCalc.totalPaise,
    payment_mode: paymentMode,
  };
  let saleResult = await supabase.from("pos_sales").insert({
    ...saleRow, tax_paise: taxCalc.taxPaise,
    bill_number: `BILL-${Date.now().toString().slice(-6)}`,
    contact_id: saleLink.contactId, account_id: saleLink.accountId,
    lead_id: saleLink.leadId,
    customer_email: customerEmail, customer_phone: customerPhone,
  }).select("id").single()
    .then((r) => r, () => ({ data: null, error: { message: "sale failed" } }));
  if (saleResult.error) {
    // Pre-migration: pos_sales has no customer FK columns yet.
    saleResult = await supabase.from("pos_sales").insert(saleRow)
      .select("id").single()
      .then((r) => r, () => ({ data: null, error: { message: "sale failed" } }));
  }
  const { data: sale, error } = saleResult;
  if (error || !sale) throw new Error(error?.message ?? "Sale not recorded.");
  await emitSafe(supabase, {
    orgId: org.orgId, eventType: "pos.order_settled",
    aggregateType: "pos_sale", aggregateId: String(sale.id),
    actorId: org.userId, idempotencyKey: `pos-sale:${sale.id}`,
    payload: { total_paise: taxCalc.totalPaise, tax_paise: taxCalc.taxPaise, payment_mode: paymentMode },
  });
  const notes = await posStockAndBooks(supabase, org, {
    source: "pos_sale", sourceId: String(sale.id),
    customerName: cleanText(formData.get("customer_name"), 120) || null,
    items: [{ name: itemName, qty, price_paise: pricePaise, product_id: productId }],
    subtotalPaise: taxCalc.subtotalPaise, taxPaise: taxCalc.taxPaise,
    totalPaise: taxCalc.totalPaise, taxPercent: taxCalc.blendedRatePercent, paymentMode,
    customerEmail, contactId: saleLink.contactId,
    accountId: saleLink.accountId, leadId: saleLink.leadId,
  });
  revalidatePath("/dashboard/pos");
  revalidatePath("/dashboard/books");
  revalidatePath("/dashboard/inventory");
  redirect("/dashboard/pos?done=" + encodeURIComponent(
    "Sale recorded." + (notes.length ? ` ${notes.join("; ")}.` : "")));
}

/** POS return/refund (Phase 3-A): validate against the original bill
 *  minus prior returns, record pos_returns, restock catalogue items. */
export async function createPosReturn(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role))
    redirect("/dashboard/pos?error=" + encodeURIComponent(
      "Only owners, admins and managers can process POS returns."));
  const saleId = cleanText(formData.get("pos_sale_id"), 60);
  const itemName = cleanText(formData.get("item_name"), 120);
  const qty = Math.max(0, Math.trunc(Number(formData.get("qty")) || 0));
  const mode = ["cash", "upi", "card", "khata"].includes(String(formData.get("payment_mode")))
    ? String(formData.get("payment_mode")) : "cash";
  const supabase = await createClient();
  const { data: sale } = await supabase.from("pos_sales")
    .select("id, customer_name, items_json, total_paise, payment_mode")
    .eq("id", saleId).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!sale)
    redirect("/dashboard/pos?error=" + encodeURIComponent("Original bill not found — nothing was returned."));
  const soldLines = (Array.isArray(sale.items_json) ? sale.items_json : []) as
    { name: string; qty: number; price_paise: number; product_id?: string | null; gst_rate?: number | null }[];
  const { data: prior } = await supabase.from("pos_returns")
    .select("items_json").eq("org_id", org.orgId).eq("pos_sale_id", saleId)
    .then((r) => r, () => ({ data: null }));
  const alreadyReturned = (prior ?? []).flatMap((r) =>
    (Array.isArray(r.items_json) ? r.items_json : []) as { name: string; qty: number; product_id?: string | null }[]);
  const target = soldLines.find((l) => l.name.toLowerCase() === itemName.toLowerCase());
  const plan = planPosReturn({
    soldLines, alreadyReturned,
    returnLines: [{ name: target?.name ?? itemName, qty, product_id: target?.product_id ?? null }],
  });
  if (!plan.ok)
    redirect("/dashboard/pos?error=" + encodeURIComponent(
      `Return not processed: ${plan.errors.join(" ")}`));
  const { error } = await supabase.from("pos_returns").insert({
    org_id: org.orgId, pos_sale_id: saleId,
    customer_name: sale.customer_name, items_json: plan.lines,
    refund_paise: plan.refundPaise, tax_paise: plan.taxPaise,
    payment_mode: mode,
    reason: cleanText(formData.get("reason"), 300) || null,
  });
  if (error)
    redirect("/dashboard/pos?error=" + encodeURIComponent(
      "Return not recorded — run migration 20261223235000_phase3_finance_ops.sql in Supabase first."));
  // Restock catalogue items (exact product link, else unique name).
  const notes: string[] = [];
  for (const line of plan.lines) {
    let q = supabase.from("products").select("id, stock_quantity").eq("org_id", org.orgId);
    q = line.product_id ? q.eq("id", line.product_id) : q.eq("name", line.name);
    const { data: matches } = await q.limit(2).then((r) => r, () => ({ data: null }));
    if (matches && matches.length === 1) {
      const prod = matches[0];
      const res = await supabase.from("products")
        .update({ stock_quantity: (prod.stock_quantity ?? 0) + line.qty })
        .eq("id", prod.id).eq("org_id", org.orgId)
        .eq("stock_quantity", prod.stock_quantity).select("id");
      notes.push(writeFailure(res, "restock")
        ? `stock for ${line.name} could not be restored — adjust in Inventory`
        : `${line.qty} × ${line.name} back in stock`);
    } else {
      notes.push(`${line.name} not matched to catalogue — stock unchanged`);
    }
  }
  revalidatePath("/dashboard/pos");
  revalidatePath("/dashboard/inventory");
  redirect("/dashboard/pos?done=" + encodeURIComponent(
    `Return recorded: refund ₹${(plan.refundPaise / 100).toLocaleString("en-IN")} via ${mode} (incl. GST ₹${(plan.taxPaise / 100).toLocaleString("en-IN")}). ${notes.join("; ")}.`));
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
  // GL-lite (Phase 3-A): a journal is 2-4 lines that must balance.
  // Legacy single-line fields are line 1; account_2..4 complete it.
  const lines = [1, 2, 3, 4].map((n) => ({
    account: cleanText(formData.get(n === 1 ? "account" : `account_${n}`), 80),
    debitPaise: rupees(formData, n === 1 ? "debit_rupees" : `debit_rupees_${n}`),
    creditPaise: rupees(formData, n === 1 ? "credit_rupees" : `credit_rupees_${n}`),
  })).filter((l) => l.account || l.debitPaise || l.creditPaise);
  const check = validateJournal(lines);
  if (!check.ok)
    redirect("/dashboard/books?error=" + encodeURIComponent(
      `Journal not posted: ${check.errors.join(" ")}`));
  const supabase = await createClient();
  const note = cleanText(formData.get("note"), 200) || null;
  const journalId = crypto.randomUUID();
  const rows = lines.map((l) => ({
    org_id: org.orgId, account: l.account,
    debit_paise: l.debitPaise, credit_paise: l.creditPaise, note,
  }));
  let { error } = await supabase.from("journal_entries")
    .insert(rows.map((r) => ({ ...r, journal_id: journalId })));
  if (error) {
    // Pre-Phase-3 migration: journal_id column absent; lines still post.
    ({ error } = await supabase.from("journal_entries").insert(rows));
  }
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books?done=" + encodeURIComponent(
    `Balanced journal posted (${lines.length} lines, Dr = Cr ₹${(check.debitPaise / 100).toLocaleString("en-IN")}).`));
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
  const title = cleanText(formData.get("title"), 160);
  if (!title)
    redirect("/dashboard/help-internal?error=" + encodeURIComponent(
      "Wiki page title is required. Nothing was saved."));
  const supabase = await createClient();
  const parentId = cleanText(formData.get("parent_id"), 60) || null;
  if (parentId) {
    const { data: parent } = await supabase.from("wiki_pages").select("id")
      .eq("id", parentId).eq("org_id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!parent)
      redirect("/dashboard/help-internal?error=" + encodeURIComponent(
        "Parent page not found in this workspace. Nothing was saved."));
  }
  const { data: me } = await supabase.from("profiles")
    .select("full_name, email").eq("id", org.userId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const basePage = {
    org_id: org.orgId, title,
    body: cleanText(formData.get("body"), 20000) || null,
  };
  let inserted = await supabase.from("wiki_pages").insert({
    ...basePage, parent_id: parentId,
    tags: cleanText(formData.get("tags"), 200) || null,
    author_id: org.userId,
    author_name: (me as { full_name?: string } | null)?.full_name
      ?? (me as { email?: string } | null)?.email ?? null,
    updated_at: new Date().toISOString(),
  }).select("id").single()
    .then((r) => r, () => ({ data: null, error: { message: "pre-migration" } }));
  if (inserted.error)
    inserted = await supabase.from("wiki_pages").insert(basePage)
      .select("id").single();
  if (inserted.error || !inserted.data)
    throw new Error(inserted.error?.message ?? "Could not save wiki page.");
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
