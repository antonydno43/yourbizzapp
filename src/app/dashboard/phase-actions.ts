"use server";

/**
 * Phases 2/4/5 actions — depth inside existing apps, API access,
 * webhooks, locale. All writes go through the member's client (RLS
 * is the final guard) except API-key creation hashing, which is
 * done here so plaintext keys are shown exactly once.
 */

import crypto from "crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage, canDelete } from "@/lib/org";
import { cleanText, isValidEmail } from "@/lib/security";
import { istToday } from "@/lib/utils";
import { writeFailure } from "@/lib/write-check";
import { cookies } from "next/headers";

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return org;
}

function rupeesToPaise(v: FormDataEntryValue | null): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(Math.min(n, 100_000_000) * 100) : 0;
}

/* ---------- Phase 2: bulk lead actions + duplicate merge ---------- */

export async function bulkLeadAction(formData: FormData) {
  const org = await ctx();
  const action = cleanText(formData.get("bulk_action"), 30);
  const ids = [...new Set(formData.getAll("lead_ids").map(String).filter(Boolean))].slice(0, 200);
  if (ids.length === 0) redirect("/dashboard/leads?error=" + encodeURIComponent("Select at least one lead."));
  const supabase = await createClient();
  if (org.role === "viewer")
    redirect("/dashboard/leads?error=" + encodeURIComponent("Viewers cannot change leads. Nothing was changed."));
  let result: { error: { message: string } | null; data?: unknown[] | null };
  if (action === "delete") {
    if (!canDelete(org.role)) throw new Error("Your role cannot delete leads.");
    result = await supabase.from("leads").delete().eq("org_id", org.orgId).in("id", ids).select("id");
  } else if (["new", "contacted", "qualified", "unqualified"].includes(action)) {
    result = await supabase.from("leads").update({ status: action }).eq("org_id", org.orgId).in("id", ids).select("id");
  } else if (action === "assign_me") {
    result = await supabase.from("leads").update({ owner_id: org.userId }).eq("org_id", org.orgId).in("id", ids).select("id");
  } else if (action === "set_territory") {
    const territory = cleanText(formData.get("bulk_value"), 80);
    if (!territory) redirect("/dashboard/leads?error=" + encodeURIComponent("Type a territory name first."));
    result = await supabase.from("leads").update({ territory })
      .eq("org_id", org.orgId).in("id", ids).select("id");
    if (result.error) redirect("/dashboard/leads?error=" + encodeURIComponent(
      "Run migration 20261216170000_crm_depth.sql first for territories."));
  } else if (action === "set_source") {
    const source = cleanText(formData.get("bulk_value"), 60);
    if (!source) redirect("/dashboard/leads?error=" + encodeURIComponent("Type a source first."));
    result = await supabase.from("leads").update({ source }).eq("org_id", org.orgId).in("id", ids).select("id");
  } else {
    throw new Error("Unknown bulk action.");
  }
  const failure = writeFailure(result!, "Bulk action failed", { expected: ids.length, noun: "leads" });
  if (failure) redirect("/dashboard/leads?error=" + encodeURIComponent(failure));
  revalidatePath("/dashboard/leads");
  redirect("/dashboard/leads?done=" + encodeURIComponent(`${ids.length} leads updated.`));
}

/** Merge duplicate leads (same email): keep earliest, delete the rest. */
export async function mergeDuplicateLeads() {
  const org = await ctx();
  if (!canDelete(org.role)) throw new Error("Your role cannot merge leads.");
  const supabase = await createClient();
  const { data: leads } = await supabase
    .from("leads")
    .select("id, email, created_at")
    .eq("org_id", org.orgId)
    .not("email", "is", null)
    .order("created_at", { ascending: true })
    .limit(5000);
  const seen = new Set<string>();
  const dupes: string[] = [];
  for (const lead of leads ?? []) {
    const email = (lead.email ?? "").trim().toLowerCase();
    if (!email) continue;
    if (seen.has(email)) dupes.push(lead.id);
    else seen.add(email);
  }
  let removed = 0;
  if (dupes.length > 0) {
    const result = await supabase.from("leads").delete()
      .eq("org_id", org.orgId).in("id", dupes).select("id");
    const failure = writeFailure(result, "Could not merge duplicate leads",
      { expected: dupes.length, noun: "duplicate leads" });
    if (failure)
      redirect("/dashboard/leads?error=" + encodeURIComponent(
        `${failure} Duplicates were NOT fully merged.`));
    removed = dupes.length;
  }
  revalidatePath("/dashboard/leads");
  redirect("/dashboard/leads?done=" + encodeURIComponent(
    removed ? `Merged ${removed} duplicate leads (kept the earliest of each).` : "No duplicate leads found."));
}

/* ---------- Phase 2: Books recurring invoices + credit notes ---------- */

export async function createRecurringInvoice(formData: FormData) {
  const org = await ctx();
  const customerName = cleanText(formData.get("customer_name"), 120);
  const customerEmail = cleanText(formData.get("customer_email"), 254) || null;
  const subtotal = rupeesToPaise(formData.get("amount_rupees"));
  const frequency = cleanText(formData.get("frequency"), 20) || "monthly";
  if (!customerName || subtotal <= 0) throw new Error("Customer and amount are required.");
  if (customerEmail && !isValidEmail(customerEmail)) throw new Error("Customer email is not valid.");
  if (!["monthly", "quarterly", "yearly"].includes(frequency)) throw new Error("Invalid frequency.");
  const taxRaw = formData.get("gst_percent") ?? formData.get("tax_percent");
  const tax = taxRaw === null ? NaN : Math.trunc(Number(taxRaw));
  const supabase = await createClient();
  const { error } = await supabase.from("recurring_invoices").insert({
    org_id: org.orgId,
    customer_name: customerName,
    customer_email: customerEmail,
    description: cleanText(formData.get("description"), 200) || "Services",
    subtotal_paise: subtotal,
    tax_percent: Number.isFinite(tax) ? Math.min(100, Math.max(0, tax)) : 18,
    frequency,
    next_run: cleanText(formData.get("next_run"), 10) || istToday(),
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books?done=" + encodeURIComponent("Recurring invoice scheduled."));
}

export async function toggleRecurringInvoice(id: string, active: boolean) {
  const org = await ctx();
  const supabase = await createClient();
  const result = await supabase.from("recurring_invoices")
    .update({ active: !active }).eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not change the recurring invoice");
  if (failure)
    redirect("/dashboard/books?error=" + encodeURIComponent(`${failure} Nothing was changed.`));
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books?done=" + encodeURIComponent(active ? "Recurring invoice paused." : "Recurring invoice resumed."));
}

export async function createCreditNote(formData: FormData) {
  const org = await ctx();
  const invoiceId = cleanText(formData.get("invoice_id"), 60) || null;
  const amount = rupeesToPaise(formData.get("amount_rupees"));
  if (amount <= 0) throw new Error("Credit amount must be more than ₹0.");
  const supabase = await createClient();
  if (invoiceId) {
    const { data: target } = await supabase.from("invoices").select("id, status")
      .eq("id", invoiceId).eq("org_id", org.orgId).maybeSingle();
    if (!target) throw new Error("Invoice not found in this workspace. No credit note was issued.");
    if (target.status === "cancelled")
      throw new Error("That invoice is cancelled. No credit note was issued.");
  }
  const { count } = await supabase.from("credit_notes")
    .select("id", { count: "exact", head: true }).eq("org_id", org.orgId);
  const { error } = await supabase.from("credit_notes").insert({
    org_id: org.orgId,
    invoice_id: invoiceId,
    number: `CN-${String((count ?? 0) + 1).padStart(4, "0")}`,
    amount_paise: amount,
    reason: cleanText(formData.get("reason"), 200) || null,
  });
  if (error) throw new Error(error.message);
  // A credit note reduces what the customer owes: apply it against the
  // invoice balance (capped at the total) and close the invoice when the
  // credit covers the remainder.
  if (invoiceId) {
    const { data: invoice } = await supabase.from("invoices")
      .select("total_paise, amount_paid_paise, status")
      .eq("id", invoiceId).eq("org_id", org.orgId).maybeSingle();
    if (invoice && invoice.status !== "cancelled") {
      const paid = Math.min(invoice.total_paise,
        (invoice.amount_paid_paise ?? 0) + amount);
      const applied = await supabase.from("invoices").update({
        amount_paid_paise: paid,
        ...(paid >= invoice.total_paise
          ? { status: "paid", paid_at: new Date().toISOString() } : {}),
      }).eq("id", invoiceId).eq("org_id", org.orgId)
        .eq("amount_paid_paise", invoice.amount_paid_paise ?? 0).select("id");
      if (writeFailure(applied, "apply"))
        redirect("/dashboard/books?error=" + encodeURIComponent(
          "Credit note issued, but the invoice balance could NOT be reduced — adjust the invoice manually. Do not issue another credit note for this."));
    } else {
      redirect("/dashboard/books?error=" + encodeURIComponent(
        "Credit note issued, but its invoice could not be found to reduce the balance — check Books manually."));
    }
  }
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books?done=" + encodeURIComponent(
    invoiceId ? "Credit note issued — invoice balance reduced." : "Credit note issued."));
}

/* ---------- Phase 2: Desk canned replies ---------- */

export async function createCannedReply(formData: FormData) {
  const org = await ctx();
  const title = cleanText(formData.get("title"), 80);
  const body = cleanText(formData.get("body"), 2000);
  if (!title || !body) throw new Error("Title and reply text are required.");
  const supabase = await createClient();
  const { error } = await supabase.from("canned_replies").insert({
    org_id: org.orgId, title, body,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/cases");
  redirect("/dashboard/cases");
}

export async function deleteCannedReply(id: string) {
  const org = await ctx();
  if (!canDelete(org.role)) throw new Error("Your role cannot delete canned replies.");
  const supabase = await createClient();
  const result = await supabase.from("canned_replies").delete()
    .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not delete the canned reply");
  if (failure)
    redirect("/dashboard/cases?error=" + encodeURIComponent(`${failure} The canned reply was NOT deleted.`));
  revalidatePath("/dashboard/cases");
  redirect("/dashboard/cases?done=" + encodeURIComponent("Canned reply deleted."));
}

/* ---------- Phase 2: Inventory purchase orders ---------- */

export async function createPurchaseOrder(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can create purchase orders.");
  const supplier = cleanText(formData.get("supplier_name"), 120);
  const itemName = cleanText(formData.get("item_name"), 120);
  const qty = Math.max(1, Math.trunc(Number(formData.get("qty"))) || 1);
  const unitPrice = rupeesToPaise(formData.get("unit_price_rupees"));
  if (!supplier || !itemName) throw new Error("Supplier and item are required.");
  const supabase = await createClient();
  const { error } = await supabase.from("purchase_orders").insert({
    org_id: org.orgId,
    supplier_name: supplier,
    total_paise: qty * unitPrice,
    expected_date: cleanText(formData.get("expected_date"), 10) || null,
    items: [{ name: itemName, qty, unit_price_paise: unitPrice }],
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/inventory");
  redirect("/dashboard/inventory");
}

/** Receive a PO: adds its items into inventory stock. */
export async function receivePurchaseOrder(id: string) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can receive stock.");
  const supabase = await createClient();
  const { data: po } = await supabase.from("purchase_orders")
    .select("*").eq("id", id).eq("org_id", org.orgId).maybeSingle();
  if (!po)
    redirect("/dashboard/inventory?error=" + encodeURIComponent("Purchase order not found — nothing was received."));
  if (po.status !== "ordered")
    redirect("/dashboard/inventory?error=" + encodeURIComponent(
      `That purchase order is "${po.status}", not "ordered" — stock was NOT received again.`));
  // Claim first so a double-submit cannot add stock twice.
  const claimed = await supabase.from("purchase_orders")
    .update({ status: "received" }).eq("id", id).eq("org_id", org.orgId)
    .eq("status", "ordered").select("id");
  const claimFailure = writeFailure(claimed, "Could not receive the purchase order");
  if (claimFailure)
    redirect("/dashboard/inventory?error=" + encodeURIComponent(`${claimFailure} No stock was added.`));
  const items = (po.items ?? []) as { name: string; qty: number; unit_price_paise: number }[];
  let failedItems = 0;
  for (const item of items) {
    const { data: product } = await supabase.from("products")
      .select("id, stock_quantity").eq("org_id", org.orgId)
      .ilike("name", item.name).maybeSingle();
    if (product) {
      const result = await supabase.from("products")
        .update({ stock_quantity: product.stock_quantity + item.qty })
        .eq("id", product.id).eq("org_id", org.orgId)
        .eq("stock_quantity", product.stock_quantity).select("id");
      if (writeFailure(result, "stock")) failedItems++;
    } else {
      const inserted = await supabase.from("products").insert({
        org_id: org.orgId, name: item.name,
        price_paise: item.unit_price_paise, stock_quantity: item.qty,
      }).select("id");
      if (writeFailure(inserted, "insert")) failedItems++;
    }
  }
  revalidatePath("/dashboard/inventory");
  redirect(failedItems
    ? "/dashboard/inventory?error=" + encodeURIComponent(
        `Purchase order marked received, but stock for ${failedItems} item(s) could NOT be updated — adjust those items manually. Do not receive this order again.`)
    : "/dashboard/inventory?done=" + encodeURIComponent("Purchase order received — stock updated."));
}

/* ---------- Phase 2: People attendance ---------- */

export async function markAttendance(formData: FormData) {
  const org = await ctx();
  const employeeId = cleanText(formData.get("employee_id"), 60);
  const status = cleanText(formData.get("status"), 20) || "present";
  const workDate = cleanText(formData.get("work_date"), 10) || istToday();
  if (!["present", "absent", "half_day", "leave"].includes(status)) throw new Error("Invalid status.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate)) throw new Error("Work date must be a valid date. Nothing was saved.");
  const supabase = await createClient();
  const { data: employee } = await supabase.from("employees").select("id")
    .eq("id", employeeId).eq("org_id", org.orgId).maybeSingle();
  if (!employee) throw new Error("Employee not found in this workspace. Nothing was saved.");
  const result = await supabase.from("attendance").upsert(
    { org_id: org.orgId, employee_id: employeeId, work_date: workDate, status },
    { onConflict: "employee_id,work_date" }
  ).select("id");
  const failure = writeFailure(result, "Could not mark attendance");
  if (failure) throw new Error(`${failure} Nothing was saved.`);
  revalidatePath("/dashboard/people");
  redirect("/dashboard/people");
}

/* ---------- Phase 2: Projects milestones + time ---------- */

export async function addMilestone(formData: FormData) {
  const org = await ctx();
  const projectId = cleanText(formData.get("project_id"), 60);
  const name = cleanText(formData.get("name"), 120);
  if (!name) throw new Error("Milestone name is required.");
  const supabase = await createClient();
  const { error } = await supabase.from("project_milestones").insert({
    org_id: org.orgId, project_id: projectId, name,
    due_date: cleanText(formData.get("due_date"), 10) || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/projects");
  redirect("/dashboard/projects");
}

export async function toggleMilestone(id: string, done: boolean) {
  const org = await ctx();
  const supabase = await createClient();
  const result = await supabase.from("project_milestones")
    .update({ done_at: done ? null : new Date().toISOString() })
    .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not update the milestone");
  if (failure)
    redirect("/dashboard/projects?error=" + encodeURIComponent(`${failure} Nothing was changed.`));
  revalidatePath("/dashboard/projects");
}

export async function logTime(formData: FormData) {
  const org = await ctx();
  const projectId = cleanText(formData.get("project_id"), 60);
  const hours = Number(formData.get("hours"));
  const minutes = Math.round((Number.isFinite(hours) ? hours : 0) * 60);
  if (minutes < 1 || minutes > 1440) throw new Error("Enter hours between 0.1 and 24.");
  const supabase = await createClient();
  const { error } = await supabase.from("time_entries").insert({
    org_id: org.orgId, project_id: projectId, profile_id: org.userId,
    minutes, note: cleanText(formData.get("note"), 200) || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/projects");
  redirect("/dashboard/projects");
}

/* ---------- Phase 4: API keys + outbound webhooks ---------- */

export async function createApiKey(formData: FormData) {
  const org = await ctx();
  if (!["owner", "admin"].includes(org.role)) throw new Error("Only owners and admins can create API keys.");
  const name = cleanText(formData.get("name"), 60) || "API key";
  const plain = `yb_${crypto.randomBytes(24).toString("hex")}`;
  const hash = crypto.createHash("sha256").update(plain).digest("hex");
  const supabase = await createClient();
  const { error } = await supabase.from("api_keys").insert({
    org_id: org.orgId, name, key_hash: hash, prefix: plain.slice(0, 10),
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/settings");
  redirect(`/dashboard/settings?api_key=${encodeURIComponent(plain)}`);
}

export async function revokeApiKey(id: string) {
  const org = await ctx();
  if (!["owner", "admin"].includes(org.role)) throw new Error("Only owners and admins can revoke API keys.");
  const supabase = await createClient();
  const result = await supabase.from("api_keys")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", id).eq("org_id", org.orgId).is("revoked_at", null).select("id");
  const failure = writeFailure(result, "Could not revoke the API key");
  if (failure)
    redirect("/dashboard/settings?error=" + encodeURIComponent(
      `${failure} The key may still be active — check the list below.`));
  revalidatePath("/dashboard/settings");
  redirect("/dashboard/settings?done=" + encodeURIComponent("API key revoked."));
}

export async function createOutboundWebhook(formData: FormData) {
  const org = await ctx();
  if (!["owner", "admin"].includes(org.role)) throw new Error("Only owners and admins can add webhooks.");
  const url = cleanText(formData.get("url"), 500);
  const event = cleanText(formData.get("event"), 40) || "lead.created";
  if (!url.startsWith("https://")) throw new Error("Webhook URL must start with https://");
  if (!["lead.created", "deal.won", "invoice.paid", "form.submitted"].includes(event)) {
    throw new Error("Invalid event.");
  }
  const supabase = await createClient();
  const { error } = await supabase.from("outbound_webhooks").insert({
    org_id: org.orgId, url, event,
    secret: crypto.randomBytes(16).toString("hex"),
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/settings");
  redirect("/dashboard/settings");
}

export async function deleteOutboundWebhook(id: string) {
  const org = await ctx();
  if (!["owner", "admin"].includes(org.role)) throw new Error("Only owners and admins can delete webhooks.");
  const supabase = await createClient();
  const result = await supabase.from("outbound_webhooks").delete()
    .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not delete the webhook");
  if (failure)
    redirect("/dashboard/settings?error=" + encodeURIComponent(`${failure} The webhook was NOT deleted.`));
  revalidatePath("/dashboard/settings");
  redirect("/dashboard/settings?done=" + encodeURIComponent("Webhook deleted."));
}

/* ---------- Phase 5: locale ---------- */

export async function setLocale(formData: FormData) {
  const org = await ctx();
  const rawLocale = cleanText(formData.get("locale"), 10);
  const locale = ["hi", "ta", "te", "mr"].includes(rawLocale) ? rawLocale : "en";
  const supabase = await createClient();
  const result = await supabase.from("profiles").update({ locale })
    .eq("id", org.userId).select("id");
  const failure = writeFailure(result, "Could not save language");
  if (failure) redirect("/dashboard/settings?error=" + encodeURIComponent(
    `${failure} Your language was NOT saved.`));
  (await cookies()).set("yourbizz_locale", locale, {
    path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax",
  });
  revalidatePath("/dashboard", "layout");
  redirect("/dashboard/settings?done=" + encodeURIComponent("Language saved."));
}
