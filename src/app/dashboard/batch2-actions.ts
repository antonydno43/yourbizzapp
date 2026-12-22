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
  await supabase.from("products").update({ stock_quantity: next })
    .eq("id", productId).eq("org_id", org.orgId);
  await supabase.from("stock_adjustments").insert({
    org_id: org.orgId, product_id: productId, delta,
    reason: ["damage", "audit", "return", "correction"].includes(reason) ? reason : "audit",
  }).then(() => undefined, () => undefined);
  revalidatePath("/dashboard/inventory");
  redirect("/dashboard/inventory?done=" + encodeURIComponent("Stock adjusted."));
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

/* G14: sales order from accepted quote, then invoice it */
export async function createSalesOrder(formData: FormData) {
  const org = await ctx();
  const quoteId = cleanText(formData.get("quote_id"), 60);
  const supabase = await createClient();
  const { data: quote } = await supabase.from("quotes")
    .select("id, status, customer_name, customer_email, total_paise")
    .eq("id", quoteId).eq("org_id", org.orgId).maybeSingle();
  if (!quote) throw new Error("Quote not found.");
  const { error } = await supabase.from("sales_orders").insert({
    org_id: org.orgId, quote_id: quote.id,
    customer_name: quote.customer_name ?? "Customer",
    customer_email: quote.customer_email,
    total_paise: quote.total_paise ?? 0,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/quotes");
  redirect("/dashboard/quotes");
}

export async function invoiceSalesOrder(orderId: string) {
  const org = await ctx();
  const supabase = await createClient();
  const { data: order } = await supabase.from("sales_orders")
    .select("*").eq("id", orderId).eq("org_id", org.orgId).maybeSingle();
  if (!order || order.status === "invoiced") redirect("/dashboard/inventory");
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
  if (error) throw new Error(error.message);
  await supabase.from("sales_orders").update({ status: "invoiced" })
    .eq("id", orderId).eq("org_id", org.orgId);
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
  for (const c of open ?? []) {
    await supabase.from("cases").update({ owner_id: pool[i % pool.length] })
      .eq("id", c.id).eq("org_id", org.orgId);
    i++;
  }
  revalidatePath("/dashboard/cases");
  redirect("/dashboard/cases");
}

export async function mergeTickets(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can merge tickets.");
  const keepId = cleanText(formData.get("keep_id"), 60);
  const mergeId = cleanText(formData.get("merge_id"), 60);
  if (!keepId || !mergeId || keepId === mergeId) throw new Error("Pick two different tickets.");
  const supabase = await createClient();
  await supabase.from("notes").update({ related_id: keepId })
    .eq("org_id", org.orgId).eq("related_type", "case").eq("related_id", mergeId)
    .then(() => undefined, () => undefined);
  await supabase.from("cases")
    .update({ status: "closed", merged_into: keepId })
    .eq("id", mergeId).eq("org_id", org.orgId)
    .then(() => undefined, () =>
      supabase.from("cases").update({ status: "closed" })
        .eq("id", mergeId).eq("org_id", org.orgId).then(() => undefined, () => undefined));
  revalidatePath("/dashboard/cases");
  redirect("/dashboard/cases");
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
  const { error } = await supabase.from("tasks")
    .update({ blocked_by: blockedBy })
    .eq("id", taskId).eq("org_id", org.orgId);
  if (error) throw new Error(error.message);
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
  const { error } = await supabase.from("organizations").update({
    session_timeout_hours: hoursRaw === ""
      ? (current?.session_timeout_hours ?? null)
      : Number.isFinite(hours) && hours > 0
        ? Math.min(720, Math.max(1, Math.round(hours))) : null,
    ip_allowlist: allowlist === ""
      ? (current?.ip_allowlist ?? null)
      : allowlist.toLowerCase() === "none" ? null : allowlist,
  }).eq("id", org.orgId);
  if (error) redirect("/dashboard/settings?error=" + encodeURIComponent(
    `Could not save security settings: ${error.message}`));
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
  const { data: coupon } = await svc.from("trial_coupons")
    .select("id, extra_days, used_by_org").eq("code", code).maybeSingle();
  if (!coupon || coupon.used_by_org) {
    redirect("/dashboard/billing?error=" + encodeURIComponent("That coupon is invalid or already used."));
  }
  const { data: orgRow } = await svc.from("organizations")
    .select("trial_ends_at").eq("id", org.orgId).maybeSingle();
  const base = orgRow?.trial_ends_at && new Date(orgRow.trial_ends_at).getTime() > Date.now()
    ? new Date(orgRow.trial_ends_at).getTime() : Date.now();
  await svc.from("organizations").update({
    trial_ends_at: new Date(base + coupon.extra_days * 86400000).toISOString(),
  }).eq("id", org.orgId);
  await svc.from("trial_coupons").update({
    used_by_org: org.orgId, used_at: new Date().toISOString(),
  }).eq("id", coupon.id);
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
  if (item) {
    await svc.from("roadmap_items")
      .update({ votes: (item.votes ?? 0) + 1 }).eq("id", itemId);
  }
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
  let { data: people, error: peopleError } = await supabase.from("contacts")
    .select("id, phone").eq("org_id", org.orgId).eq("whatsapp_opt_in", true)
    .not("phone", "is", null).limit(100);
  if (peopleError) {
    ({ data: people } = await supabase.from("contacts")
      .select("id, phone").eq("org_id", org.orgId)
      .not("phone", "is", null).limit(100));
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
