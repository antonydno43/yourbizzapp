"use server";

/** Batches G–N actions — extensions of existing modules only. */

import crypto from "crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getOrgContext, canManage, canDelete } from "@/lib/org";
import { cleanText, escapeHtml, isValidEmail } from "@/lib/security";
import { isEmailConfigured, sendEmail, emailShell } from "@/lib/email";
import { loadSenderIdentity } from "@/lib/email-identity";
import { inr } from "@/lib/utils";
import { writeFailure } from "@/lib/write-check";
import { computeQuoteTotals } from "@/lib/integration/quote-totals";
import { createInvoiceFromQuote } from "@/lib/integration/quote-invoice";

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return org;
}

/* G12: stock adjustment with reason + history */
export async function adjustStockWithReason(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can adjust stock.");
  const productId = cleanText(formData.get("product_id"), 60);
  const delta = Number(formData.get("delta"));
  const reason = cleanText(formData.get("reason"), 20);
  if (!Number.isInteger(delta) || delta === 0) throw new Error("Enter a non-zero quantity change, e.g. -2 or +10.");
  const supabase = await createClient();
  const { data: product } = await supabase.from("products")
    .select("stock_quantity").eq("id", productId).eq("org_id", org.orgId).maybeSingle();
  if (!product) throw new Error("Product not found.");
  const next = Math.max(0, product.stock_quantity + delta);
  const result = await supabase.from("products").update({ stock_quantity: next })
    .eq("id", productId).eq("org_id", org.orgId)
    .eq("stock_quantity", product.stock_quantity).select("id");
  const failure = writeFailure(result, "Could not adjust stock");
  if (failure) redirect("/dashboard/inventory?error=" + encodeURIComponent(
    `${failure} Stock was NOT changed — refresh and retry.`));
  const history = await supabase.from("stock_adjustments").insert({
    org_id: org.orgId, product_id: productId, delta,
    reason: ["damage", "audit", "return", "correction"].includes(reason) ? reason : "audit",
  }).select("id");
  revalidatePath("/dashboard/inventory");
  redirect("/dashboard/inventory?done=" + encodeURIComponent(
    writeFailure(history, "history")
      ? "Stock adjusted, but the adjustment history entry could not be recorded."
      : "Stock adjusted."));
}

/* G13: suppliers */
export async function createSupplier(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can add suppliers.");
  const name = cleanText(formData.get("name"), 120);
  const email = cleanText(formData.get("email"), 254) || null;
  if (!name) throw new Error("Supplier name is required.");
  if (email && !isValidEmail(email)) throw new Error("Supplier email is not valid.");
  const supabase = await createClient();
  const { error } = await supabase.from("suppliers").insert({
    org_id: org.orgId, name, email,
    phone: cleanText(formData.get("phone"), 20) || null,
    gstin: cleanText(formData.get("gstin"), 15).toUpperCase() || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/inventory");
  redirect("/dashboard/inventory?done=" + encodeURIComponent(`Supplier ${name} added.`));
}

/* G14: sales order from accepted quote, then invoice it.
 * P0: the order total is computed from the quote's line items +
 * discount + GST — copying quotes.total_paise made every normal
 * quote (no acceptance link) a ₹0 order. Only accepted quotes
 * become sales orders. */
export async function createSalesOrder(formData: FormData) {
  const org = await ctx();
  const quoteId = cleanText(formData.get("quote_id"), 60);
  const supabase = await createClient();
  const { data: quote } = await supabase.from("quotes")
    .select("id, status, customer_name, customer_email, discount_percent, accounts(name), contacts(first_name, last_name, email), quote_items(qty, unit_price_paise)")
    .eq("id", quoteId).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!quote)
    redirect("/dashboard/quotes?error=" + encodeURIComponent(
      "Quote not found in this workspace — no sales order was created."));
  const q = quote as unknown as {
    id: string; status: string;
    customer_name: string | null; customer_email: string | null;
    discount_percent?: number;
    accounts: { name: string } | null;
    contacts: { first_name: string; last_name: string; email: string | null } | null;
    quote_items: { qty: number; unit_price_paise: number }[] | null;
  };
  if (q.status !== "accepted")
    redirect("/dashboard/quotes?error=" + encodeURIComponent(
      `This quote is "${q.status}" — only an accepted quote becomes a sales order. Nothing was created.`));
  const items = q.quote_items ?? [];
  if (items.length === 0)
    redirect("/dashboard/quotes?error=" + encodeURIComponent(
      "This quote has no line items, so its order total would be ₹0. Add line items first — no sales order was created."));
  const totals = computeQuoteTotals(items, q.discount_percent);
  const { error } = await supabase.from("sales_orders").insert({
    org_id: org.orgId, quote_id: q.id,
    customer_name: q.accounts?.name ??
      (q.contacts ? `${q.contacts.first_name} ${q.contacts.last_name}`.trim() : null) ??
      q.customer_name ?? "Customer",
    customer_email: q.contacts?.email ?? q.customer_email,
    total_paise: totals.totalPaise,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/quotes");
  redirect("/dashboard/quotes?done=" + encodeURIComponent(
    `Sales order created for ${inr(totals.totalPaise)} (incl. GST, from the quote line items).`));
}

export async function invoiceSalesOrder(orderId: string) {
  const org = await ctx();
  const supabase = await createClient();
  const { data: order } = await supabase.from("sales_orders")
    .select("*").eq("id", orderId).eq("org_id", org.orgId).maybeSingle();
  if (!order) redirect("/dashboard/inventory?error=" + encodeURIComponent("Sales order not found — nothing was invoiced."));
  if (order.status === "invoiced")
    redirect("/dashboard/inventory?error=" + encodeURIComponent("That sales order is already invoiced — no duplicate invoice was created."));
  // Claim the order first (conditional flip) so a double-submit or a
  // failed status update can never create a second invoice.
  const claimed = await supabase.from("sales_orders").update({ status: "invoiced" })
    .eq("id", orderId).eq("org_id", org.orgId).neq("status", "invoiced").select("id");
  const claimFailure = writeFailure(claimed, "Could not invoice the sales order");
  if (claimFailure)
    redirect("/dashboard/inventory?error=" + encodeURIComponent(`${claimFailure} No invoice was created.`));
  // Quote-linked order: delegate to THE quote→invoice path (items,
  // discount, GST, links, idempotent per quote — if acceptance already
  // invoiced it, that invoice is reused, never duplicated).
  if (order.quote_id) {
    try {
      const result = await createInvoiceFromQuote(supabase, {
        orgId: org.orgId, userId: org.userId,
        quoteId: order.quote_id, status: "sent",
      });
      revalidatePath("/dashboard/inventory");
      redirect("/dashboard/books?done=" + encodeURIComponent(
        result.alreadyExisted
          ? `Sales order linked to existing invoice ${result.number} — no duplicate was created.`
          : `Sales order invoiced as ${result.number}.`));
    } catch (e) {
      // redirect() above throws NEXT_REDIRECT — never treat as failure.
      if ((e as { digest?: string })?.digest?.startsWith("NEXT_REDIRECT")) throw e;
      const rolledBack = await supabase.from("sales_orders")
        .update({ status: order.status })
        .eq("id", orderId).eq("org_id", org.orgId).select("id");
      throw new Error(writeFailure(rolledBack, "rollback")
        ? `Invoice was NOT created (${e instanceof Error ? e.message : "error"}), and the sales order still shows "invoiced" — fix its status before retrying or the retry will be blocked.`
        : `Invoice was NOT created: ${e instanceof Error ? e.message : "error"} The sales order was restored; you can safely retry.`);
    }
  }
  // Legacy order with no quote: invoice its stored total (GST backed
  // out). New orders always carry quote_id, so this cannot diverge
  // from a quote again.
  const { count } = await supabase.from("invoices")
    .select("id", { count: "exact", head: true }).eq("org_id", org.orgId);
  const tax = Math.round(order.total_paise * 18 / 118);
  const { error } = await supabase.from("invoices").insert({
    org_id: org.orgId, owner_id: org.userId,
    number: `INV-${String((count ?? 0) + 1).padStart(4, "0")}`,
    customer_name: order.customer_name, customer_email: order.customer_email,
    status: "sent", subtotal_paise: order.total_paise - tax,
    tax_percent: 18, tax_paise: tax, total_paise: order.total_paise,
    due_date: new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10),
  });
  if (error) {
    const rolledBack = await supabase.from("sales_orders")
      .update({ status: order.status })
      .eq("id", orderId).eq("org_id", org.orgId).select("id");
    throw new Error(writeFailure(rolledBack, "rollback")
      ? `Invoice was NOT created (${error.message}), and the sales order still shows "invoiced" — fix its status before retrying or the retry will be blocked.`
      : `Invoice was NOT created: ${error.message} The sales order was restored; you can safely retry.`);
  }
  revalidatePath("/dashboard/inventory");
  redirect("/dashboard/books?done=" + encodeURIComponent("Sales order invoiced."));
}

/* G15: reorder email to supplier */
export async function emailSupplierPO(formData: FormData) {
  const org = await ctx();
  const poId = cleanText(formData.get("po_id"), 60);
  const supplierEmail = cleanText(formData.get("supplier_email"), 254);
  if (!isValidEmail(supplierEmail)) {
    redirect("/dashboard/inventory?error=" + encodeURIComponent(
      "Enter a valid supplier email. No purchase order was emailed."));
  }
  if (!isEmailConfigured()) {
    redirect("/dashboard/inventory?error=" + encodeURIComponent(
      "Email is not configured — add RESEND_API_KEY and RESEND_FROM_EMAIL in Vercel to email suppliers. No purchase order was emailed."));
  }
  const supabase = await createClient();
  const { data: po } = await supabase.from("purchase_orders")
    .select("*").eq("id", poId).eq("org_id", org.orgId).maybeSingle();
  if (!po) {
    redirect("/dashboard/inventory?error=" + encodeURIComponent(
      "Purchase order not found. Nothing was emailed."));
  }
  const items = Array.isArray(po.items) ? po.items as { name: string; qty: number }[] : [];
  const sender = await loadSenderIdentity(supabase, org.orgId);
  const business = sender.businessName;
  const subject = `Purchase order from ${business} — ${inr(po.total_paise)}`;
  const body = `
    <p>Hello,</p>
    <p>Please supply the following to <b>${escapeHtml(business)}</b>:</p>
    <ul>${items.map((i) => `<li>${escapeHtml(i.name)} × ${i.qty}</li>`).join("")}</ul>
    <p>Order value: <b>${inr(po.total_paise)}</b>. Please confirm availability and delivery date.</p>`;
  const res = await sendEmail({ to: supplierEmail, subject, sender, html: emailShell(subject, body, sender) });
  if (!res.ok) {
    redirect("/dashboard/inventory?error=" + encodeURIComponent(
      `Purchase order was NOT emailed to ${supplierEmail}: ${res.error ?? "unknown error"}`));
  }
  redirect("/dashboard/inventory?done=" + encodeURIComponent(
    `Purchase order emailed to ${supplierEmail}.`));
}

/* H17/H19: ticket auto-assign + merge */
export async function autoAssignTickets() {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can auto-assign.");
  const supabase = await createClient();
  const [{ data: members }, { data: open }] = await Promise.all([
    supabase.from("organization_members").select("profile_id")
      .eq("org_id", org.orgId).neq("role", "viewer"),
    supabase.from("cases").select("id").eq("org_id", org.orgId)
      .is("owner_id", null).in("status", ["open", "in_progress"]).limit(100),
  ]);
  const pool = (members ?? []).map((m) => m.profile_id);
  if (pool.length === 0 || (open ?? []).length === 0) {
    redirect("/dashboard/cases");
  }
  let i = 0;
  let assigned = 0;
  for (const c of open ?? []) {
    const result = await supabase.from("cases").update({ owner_id: pool[i % pool.length] })
      .eq("id", c.id).eq("org_id", org.orgId).is("owner_id", null).select("id");
    if (!writeFailure(result, "assign")) assigned++;
    i++;
  }
  revalidatePath("/dashboard/cases");
  redirect(assigned === (open ?? []).length
    ? "/dashboard/cases?done=" + encodeURIComponent(`${assigned} ticket(s) auto-assigned.`)
    : "/dashboard/cases?error=" + encodeURIComponent(
        `Only ${assigned} of ${(open ?? []).length} ticket(s) could be auto-assigned — the rest were not changed.`));
}

export async function mergeTickets(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can merge tickets.");
  const keepId = cleanText(formData.get("keep_id"), 60);
  const mergeId = cleanText(formData.get("merge_id"), 60);
  if (!keepId || !mergeId || keepId === mergeId) throw new Error("Pick two different tickets.");
  const supabase = await createClient();
  const { data: tickets } = await supabase.from("cases").select("id")
    .eq("org_id", org.orgId).in("id", [keepId, mergeId]);
  if ((tickets ?? []).length !== 2)
    redirect("/dashboard/cases?error=" + encodeURIComponent(
      "Both tickets must exist in this workspace — nothing was merged."));
  const notes = await supabase.from("notes").update({ related_id: keepId })
    .eq("org_id", org.orgId).eq("related_type", "case").eq("related_id", mergeId)
    .select("id");
  if (notes.error)
    redirect("/dashboard/cases?error=" + encodeURIComponent(
      `Merge stopped: notes could not be moved (${notes.error.message}). Neither ticket was closed.`));
  let closed = await supabase.from("cases")
    .update({ status: "closed", merged_into: keepId })
    .eq("id", mergeId).eq("org_id", org.orgId).select("id");
  if (closed.error && /merged_into|column|schema cache|PGRST204/i.test(closed.error.message))
    closed = await supabase.from("cases").update({ status: "closed" })
      .eq("id", mergeId).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(closed, "Could not merge the tickets");
  if (failure)
    redirect("/dashboard/cases?error=" + encodeURIComponent(
      `${failure} The duplicate ticket was NOT closed (its notes were already moved).`));
  revalidatePath("/dashboard/cases");
  redirect("/dashboard/cases?done=" + encodeURIComponent("Tickets merged — duplicate closed, notes moved."));
}

/* J28/J29: project clone + task dependency */
export async function cloneProject(projectId: string) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can clone projects.");
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects")
    .select("*").eq("id", projectId).eq("org_id", org.orgId).maybeSingle();
  if (!project) throw new Error("Project not found.");
  const { data: copy, error } = await supabase.from("projects").insert({
    org_id: org.orgId, owner_id: org.userId, account_id: project.account_id,
    name: `${project.name} (copy)`, description: project.description,
    status: "planned", budget_paise: project.budget_paise,
  }).select("id").single();
  if (error) throw new Error(error.message);
  const [{ data: tasks }, { data: milestones }] = await Promise.all([
    supabase.from("tasks").select("title, description, priority")
      .eq("org_id", org.orgId).eq("project_id", projectId).limit(100),
    supabase.from("project_milestones").select("name, due_date")
      .eq("org_id", org.orgId).eq("project_id", projectId).limit(50)
      .then((r) => r, () => ({ data: null })),
  ]);
  if ((tasks ?? []).length > 0) {
    await supabase.from("tasks").insert((tasks ?? []).map((t) => ({
      org_id: org.orgId, owner_id: org.userId, project_id: copy.id,
      title: t.title, description: t.description, priority: t.priority, status: "open",
    }))).then(() => undefined, () => undefined);
  }
  if ((milestones ?? []).length > 0) {
    await supabase.from("project_milestones").insert(
      (milestones as { name: string; due_date: string | null }[]).map((m) => ({
        org_id: org.orgId, project_id: copy.id, name: m.name,
        due_date: m.due_date,
      }))).then(() => undefined, () => undefined);
  }
  revalidatePath("/dashboard/projects");
  redirect("/dashboard/projects");
}

export async function setTaskBlocker(formData: FormData) {
  const org = await ctx();
  const taskId = cleanText(formData.get("task_id"), 60);
  const blockedBy = cleanText(formData.get("blocked_by"), 60) || null;
  if (blockedBy === taskId) throw new Error("A task cannot block itself.");
  const supabase = await createClient();
  if (blockedBy) {
    const { data: blocker } = await supabase.from("tasks").select("id")
      .eq("id", blockedBy).eq("org_id", org.orgId).maybeSingle();
    if (!blocker) throw new Error("The blocking task is not in this workspace. Nothing was changed.");
  }
  const result = await supabase.from("tasks")
    .update({ blocked_by: blockedBy })
    .eq("id", taskId).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not set the task blocker");
  if (failure) throw new Error(`${failure} Nothing was changed.`);
  revalidatePath("/dashboard/tasks");
  redirect("/dashboard/tasks");
}

/* M43/M44: session timeout + IP allowlist settings */
export async function updateSecuritySettings(formData: FormData) {
  const org = await ctx();
  if (!["owner", "admin"].includes(org.role)) throw new Error("Only owners and admins can change security settings.");
  const hoursRaw = cleanText(formData.get("session_timeout_hours"), 10);
  const hours = Number(hoursRaw);
  const allowlist = cleanText(formData.get("ip_allowlist"), 500);
  const supabase = await createClient();
  // Blank = keep the saved value (form is preloaded, so clearing is
  // done by typing "none" for the allowlist / 0 for the timeout).
  const { data: current } = await supabase.from("organizations")
    .select("session_timeout_hours, ip_allowlist").eq("id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const result = await supabase.from("organizations").update({
    session_timeout_hours: hoursRaw === ""
      ? (current?.session_timeout_hours ?? null)
      : Number.isFinite(hours) && hours > 0
        ? Math.min(720, Math.max(1, Math.round(hours))) : null,
    ip_allowlist: allowlist === ""
      ? (current?.ip_allowlist ?? null)
      : allowlist.toLowerCase() === "none" ? null : allowlist,
  }).eq("id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not save security settings");
  if (failure) redirect("/dashboard/settings?error=" + encodeURIComponent(
    `${failure} Nothing was saved.`));
  revalidatePath("/dashboard/settings");
  redirect("/dashboard/settings?done=" + encodeURIComponent(
    "Security settings recorded. Note: session timeout and IP allowlist are recorded for owner review only — they are not enforced yet."));
}

/* N47: redeem trial coupon */
export async function redeemTrialCoupon(formData: FormData) {
  const org = await ctx();
  if (org.role !== "owner") throw new Error("Only the workspace owner can redeem a coupon.");
  const code = cleanText(formData.get("code"), 40).toUpperCase();
  if (!code) throw new Error("Enter a coupon code.");
  const svc = await createServiceClient().catch(() => null);
  if (!svc) throw new Error("Coupons are not available right now.");
  // Paid workspaces cannot bank trial days: a future trial_ends_at
  // would resurrect Growth limits after the paid plan expires.
  if (org.plan !== "free") {
    redirect("/dashboard/billing?error=" + encodeURIComponent(
      "Trial coupons only apply to Free workspaces — your paid plan already includes everything."));
  }
  const { data: coupon } = await svc.from("trial_coupons")
    .select("id, extra_days, used_by_org").eq("code", code).maybeSingle();
  if (!coupon || coupon.used_by_org) {
    redirect("/dashboard/billing?error=" + encodeURIComponent("That coupon is invalid or already used."));
  }
  // Claim first, atomically: the conditional update is the lock, so
  // two workspaces (or a double-submit) can never both redeem one
  // coupon. The old order extended the trial, then marked used with
  // errors ignored — concurrent redeems all succeeded.
  const { data: claimed, error: claimError } = await svc.from("trial_coupons")
    .update({ used_by_org: org.orgId, used_at: new Date().toISOString() })
    .eq("id", coupon.id)
    .is("used_by_org", null)
    .select("id");
  if (claimError) throw new Error(`Coupon could not be redeemed: ${claimError.message}`);
  if (!claimed?.length) {
    redirect("/dashboard/billing?error=" + encodeURIComponent("That coupon is invalid or already used."));
  }
  const { data: orgRow, error: orgReadError } = await svc.from("organizations")
    .select("trial_ends_at").eq("id", org.orgId).maybeSingle();
  const base = orgRow?.trial_ends_at && new Date(orgRow.trial_ends_at).getTime() > Date.now()
    ? new Date(orgRow.trial_ends_at).getTime() : Date.now();
  const { error: extendError } = orgReadError
    ? { error: orgReadError }
    : await svc.from("organizations").update({
        trial_ends_at: new Date(base + coupon.extra_days * 86400000).toISOString(),
      }).eq("id", org.orgId);
  if (extendError) {
    // Release the claim so the coupon is not burned by our failure.
    await svc.from("trial_coupons")
      .update({ used_by_org: null, used_at: null })
      .eq("id", coupon.id).eq("used_by_org", org.orgId)
      .then(() => undefined, () => undefined);
    throw new Error(`Coupon could not be applied: ${extendError.message} It was not used up — please retry.`);
  }
  revalidatePath("/dashboard/billing");
  redirect("/dashboard/billing?done=" + encodeURIComponent(
    `Coupon applied — trial extended by ${coupon.extra_days} days.`));
}

/* N48: affiliate payout record */
export async function recordAffiliatePayout(formData: FormData) {
  const org = await ctx();
  if (!["owner", "admin"].includes(org.role)) throw new Error("Only owners and admins can record payouts.");
  const amount = Number(formData.get("amount_rupees"));
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("Enter a payout amount.");
  const supabase = await createClient();
  const { error } = await supabase.from("affiliate_payouts").insert({
    org_id: org.orgId, amount_paise: Math.round(amount * 100),
    status: formData.get("status") === "paid" ? "paid" : "pending",
    note: cleanText(formData.get("note"), 200) || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/billing");
  redirect("/dashboard/billing");
}

/* N50: roadmap vote (public, rate-limited by caller page) */
export async function voteRoadmap(itemId: string) {
  const svc = await createServiceClient().catch(() => null);
  if (!svc) redirect("/roadmap");
  const { data: item } = await svc.from("roadmap_items")
    .select("votes").eq("id", itemId).maybeSingle();
  if (!item) redirect("/roadmap?error=" + encodeURIComponent("That roadmap item no longer exists — no vote was recorded."));
  const result = await svc.from("roadmap_items")
    .update({ votes: (item.votes ?? 0) + 1 }).eq("id", itemId)
    .eq("votes", item.votes ?? 0).select("id");
  if (writeFailure(result, "vote"))
    redirect("/roadmap?error=" + encodeURIComponent("Your vote could not be recorded — please try again."));
  revalidatePath("/roadmap");
  redirect("/roadmap?voted=1");
}

export async function suggestRoadmap(formData: FormData) {
  const title = cleanText(formData.get("title"), 160);
  if (title.length < 3) redirect("/roadmap");
  const svc = await createServiceClient().catch(() => null);
  if (svc) {
    await svc.from("roadmap_items").insert({ title, votes: 1 })
      .then(() => undefined, () => undefined);
  }
  revalidatePath("/roadmap");
  redirect("/roadmap?voted=1");
}

/* K33: churn save playbook — task + note for at-risk contact */
export async function startChurnPlaybook(contactId: string) {
  const org = await ctx();
  const supabase = await createClient();
  const { data: contact } = await supabase.from("contacts")
    .select("first_name, last_name").eq("id", contactId)
    .eq("org_id", org.orgId).maybeSingle();
  if (!contact) throw new Error("Contact not found.");
  await supabase.from("tasks").insert({
    org_id: org.orgId, owner_id: org.userId,
    title: `Save playbook: call ${contact.first_name} ${contact.last_name}`,
    description: "At-risk customer — check in, understand issues, offer help before they churn.",
    priority: "high", status: "open",
    due_at: new Date(Date.now() + 86400000).toISOString(),
    related_type: "contact", related_id: contactId,
  }).then(() => undefined, () => undefined);
  revalidatePath(`/dashboard/contacts/${contactId}`);
  redirect(`/dashboard/contacts/${contactId}`);
}

void crypto;
void canDelete;

/* I24: WhatsApp catalogue — product list with prices to opted-in contacts */
export async function sendWhatsAppCatalogue() {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can send the catalogue.");
  const supabase = await createClient();
  const { data: products } = await supabase.from("products")
    .select("name, price_paise, stock_quantity").eq("org_id", org.orgId)
    .eq("active", true).gt("stock_quantity", 0).order("name").limit(20);
  if ((products ?? []).length === 0) {
    redirect("/dashboard/whatsapp?done=" + encodeURIComponent("No in-stock products to send. Add items in Inventory first."));
  }
  const body = `Hello from ${org.orgName}! Our latest catalogue:\n\n` +
    (products ?? []).map((p) => `• ${p.name} — ${inr(p.price_paise)}`).join("\n") +
    `\n\nReply to order.`;
  // Fail closed: unverifiable opt-in means send to nobody.
  const { data: people, error: peopleError } = await supabase.from("contacts")
    .select("id, phone").eq("org_id", org.orgId).eq("whatsapp_opt_in", true)
    .not("phone", "is", null).limit(100);
  if (peopleError) {
    redirect("/dashboard/whatsapp?error=" + encodeURIComponent(
      "Catalogue not sent: WhatsApp opt-in could not be verified, so nobody was messaged."));
  }
  const { sendWhatsApp, normalizePhone } = await import("@/lib/whatsapp");
  const { data: dncRows } = await supabase.from("contacts")
    .select("id").eq("org_id", org.orgId).eq("do_not_contact", true).limit(2000)
    .then((r) => r, () => ({ data: null }));
  const dncIds = new Set((dncRows ?? []).map((r) => r.id));
  let sent = 0;
  let queued = 0;
  for (const person of people ?? []) {
    if (dncIds.has(person.id)) continue;
    const to = normalizePhone(person.phone ?? "");
    if (to.length < 10) continue;
    const res = await sendWhatsApp({ to, body });
    await supabase.from("whatsapp_messages").insert({
      org_id: org.orgId, direction: "outbound", to_phone: to, body,
      status: res.ok ? "sent" : "queued",
      provider_message_id: res.providerId ?? null,
      related_type: "contact", related_id: person.id,
    }).then(() => undefined, () => undefined);
    if (res.ok) sent++; else queued++;
  }
  revalidatePath("/dashboard/whatsapp");
  redirect("/dashboard/whatsapp?done=" + encodeURIComponent(
    `Catalogue: ${sent} sent${queued ? `, ${queued} queued (WhatsApp not connected)` : ""}.`));
}
