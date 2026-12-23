"use server";

/** Batches A-D actions — extensions of existing modules only. */

import crypto from "crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage, canDelete } from "@/lib/org";
import { cleanText, escapeHtml, isValidEmail } from "@/lib/security";
import { isEmailConfigured, sendEmail, emailShell } from "@/lib/email";
import { loadSenderIdentity } from "@/lib/email-identity";
import { inr } from "@/lib/utils";
import { writeFailure } from "@/lib/write-check";
import { computeQuoteTotals } from "@/lib/integration/quote-totals";
import { lockedFields } from "@/lib/crm-depth";
import { isOrgMember, loadFieldAccess } from "@/lib/crm-permissions";

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return org;
}

/* A2: bulk contacts + tasks (extends lead bulk pattern) */
export async function bulkContactAction(formData: FormData) {
  const org = await ctx();
  const action = cleanText(formData.get("bulk_action"), 30);
  const ids = [...new Set(formData.getAll("contact_ids").map(String).filter(Boolean))].slice(0, 200);
  if (ids.length === 0) redirect("/dashboard/contacts?error=" + encodeURIComponent("Select at least one contact. Nothing was changed."));
  const supabase = await createClient();
  if (org.role === "viewer")
    redirect("/dashboard/contacts?error=" + encodeURIComponent("Viewers cannot change contacts. Nothing was changed."));
  const locked = lockedFields(await loadFieldAccess(supabase, org.orgId, "contacts", org.role));
  let result: { error: { message: string } | null; data?: unknown[] | null };
  if (action === "delete") {
    if (!canDelete(org.role))
      redirect("/dashboard/contacts?error=" + encodeURIComponent("Your role cannot delete contacts. Nothing was deleted."));
    result = await supabase.from("contacts").delete().eq("org_id", org.orgId).in("id", ids).select("id");
  } else if (["lead", "mql", "sql", "customer", "churned"].includes(action)) {
    if (locked.has("lifecycle_stage"))
      redirect("/dashboard/contacts?error=" + encodeURIComponent("Lifecycle stage is locked for your role (field permissions). Nothing was changed."));
    result = await supabase.from("contacts").update({ lifecycle_stage: action })
      .eq("org_id", org.orgId).in("id", ids).select("id");
  } else if (action === "assign_me" || action === "assign_to") {
    const assignee = action === "assign_me"
      ? org.userId
      : cleanText(formData.get("assignee_id"), 60);
    if (!(await isOrgMember(supabase, org.orgId, assignee)))
      redirect("/dashboard/contacts?error=" + encodeURIComponent("That teammate is not in this workspace. Nothing was changed."));
    result = await supabase.from("contacts").update({ owner_id: assignee })
      .eq("org_id", org.orgId).in("id", ids).select("id");
  } else if (action === "whatsapp_opt_out") {
    result = await supabase.from("contacts").update({ whatsapp_opt_in: false })
      .eq("org_id", org.orgId).in("id", ids).select("id");
  } else {
    redirect("/dashboard/contacts?error=" + encodeURIComponent("Unknown bulk action. Nothing was changed."));
  }
  const failure = writeFailure(result!, "Bulk action failed", { expected: ids.length, noun: "contacts" });
  if (failure) redirect("/dashboard/contacts?error=" + encodeURIComponent(`${failure} The contacts were NOT all changed.`));
  revalidatePath("/dashboard/contacts");
  redirect("/dashboard/contacts?done=" + encodeURIComponent(
    `${ids.length} contacts ${action === "delete" ? "deleted" : "updated"}.`));
}

export async function bulkTaskAction(formData: FormData) {
  const org = await ctx();
  const action = cleanText(formData.get("bulk_action"), 30);
  const ids = [...new Set(formData.getAll("task_ids").map(String).filter(Boolean))].slice(0, 200);
  if (ids.length === 0) redirect("/dashboard/tasks?error=" + encodeURIComponent("Select at least one task."));
  const supabase = await createClient();
  if (org.role === "viewer")
    redirect("/dashboard/tasks?error=" + encodeURIComponent("Viewers cannot change tasks. Nothing was changed."));
  let result: { error: { message: string } | null; data?: unknown[] | null };
  if (action === "complete") {
    result = await supabase.from("tasks")
      .update({ status: "done", completed_at: new Date().toISOString() })
      .eq("org_id", org.orgId).in("id", ids).select("id");
  } else if (action === "delete") {
    if (!canDelete(org.role)) throw new Error("Your role cannot delete tasks.");
    result = await supabase.from("tasks").delete().eq("org_id", org.orgId).in("id", ids).select("id");
  } else if (action === "assign_me") {
    result = await supabase.from("tasks").update({ owner_id: org.userId })
      .eq("org_id", org.orgId).in("id", ids).select("id");
  } else {
    redirect("/dashboard/tasks?error=" + encodeURIComponent("Unknown bulk action."));
  }
  const failure = writeFailure(result!, "Bulk action failed", { expected: ids.length, noun: "tasks" });
  if (failure) redirect("/dashboard/tasks?error=" + encodeURIComponent(failure));
  revalidatePath("/dashboard/tasks");
  redirect("/dashboard/tasks?done=" + encodeURIComponent(`${ids.length} tasks updated.`));
}

/* B6: quote acceptance link. The total is COMPUTED from the quote's
 * line items + discount + GST (quote-totals.ts) — never hand-typed,
 * so the customer accepts exactly what the quote record says (P0). */
export async function createQuoteAcceptLink(formData: FormData) {
  const org = await ctx();
  const quoteId = cleanText(formData.get("quote_id"), 60);
  const customerName = cleanText(formData.get("customer_name"), 120);
  const customerEmail = cleanText(formData.get("customer_email"), 254) || null;
  if (customerEmail && !isValidEmail(customerEmail)) throw new Error("Customer email is not valid.");
  const supabase = await createClient();
  const { data: quote } = await supabase.from("quotes")
    .select("id, discount_percent, quote_items(qty, unit_price_paise)")
    .eq("id", quoteId).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!quote) throw new Error("Quote not found in this workspace. No acceptance link was created.");
  const items = (quote as unknown as {
    quote_items: { qty: number; unit_price_paise: number }[] | null;
  }).quote_items ?? [];
  if (items.length === 0)
    throw new Error("This quote has no line items, so there is no total to accept. Add line items first — no acceptance link was created.");
  const totals = computeQuoteTotals(
    items,
    (quote as { discount_percent?: number }).discount_percent
  );
  const plain = crypto.randomBytes(24).toString("hex");
  const hash = crypto.createHash("sha256").update(plain).digest("hex");
  const result = await supabase.from("quotes").update({
    accept_token_hash: hash,
    status: "sent",
    customer_name: customerName || null,
    customer_email: customerEmail,
    total_paise: totals.totalPaise,
  }).eq("id", quoteId).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not create the quote acceptance link");
  if (failure) throw new Error(`${failure} No acceptance link was created.`);
  revalidatePath("/dashboard/quotes");
  redirect(`/dashboard/quotes?accept_token=${encodeURIComponent(plain)}`);
}

/* B8: low-stock purchase suggestion -> PO in one click */
export async function createLowStockPO() {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can create purchase orders.");
  const supabase = await createClient();
  const { data: products } = await supabase.from("products")
    .select("name, stock_quantity, reorder_level, price_paise")
    .eq("org_id", org.orgId).limit(500);
  const low = (products ?? []).filter(
    (p) => (p.stock_quantity ?? 0) <= (p.reorder_level ?? 5)
  );
  if (low.length === 0) {
    redirect("/dashboard/inventory?done=" + encodeURIComponent("No low-stock items — nothing to order."));
  }
  const items = low.map((p) => ({
    name: p.name,
    qty: Math.max(10, (p.reorder_level ?? 5) * 2),
    unit_price_paise: p.price_paise,
  }));
  const total = items.reduce((s, i) => s + i.qty * i.unit_price_paise, 0);
  const { error } = await supabase.from("purchase_orders").insert({
    org_id: org.orgId,
    supplier_name: "Low-stock reorder (edit supplier)",
    total_paise: total,
    items,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/inventory");
  redirect("/dashboard/inventory?done=" + encodeURIComponent(`Purchase order created for ${low.length} low-stock item(s).`));
}

/* C12/C15: form success options + multi-step */
export async function updateFormOptions(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can edit forms.");
  const formId = cleanText(formData.get("form_id"), 60);
  const redirectUrl = cleanText(formData.get("redirect_url"), 500);
  const leadMagnet = cleanText(formData.get("lead_magnet_url"), 500);
  if ((redirectUrl && !redirectUrl.startsWith("https://")) ||
      (leadMagnet && !leadMagnet.startsWith("https://"))) {
    redirect("/dashboard/forms?error=" + encodeURIComponent(
      "Redirect and lead-magnet URLs must start with https:// — nothing was saved."));
  }
  const supabase = await createClient();
  // Blank = keep: this generic form is not prefilled per form, so an
  // empty field must never wipe the saved success options.
  const { data: current } = await supabase.from("web_forms")
    .select("success_message, redirect_url, multi_step, lead_magnet_url, landing_headline, landing_benefits")
    .eq("id", formId).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!current) redirect("/dashboard/forms?error=" + encodeURIComponent("Form not found — nothing was saved."));
  const result = await supabase.from("web_forms").update({
    success_message: cleanText(formData.get("success_message"), 300) || current.success_message,
    redirect_url: redirectUrl || current.redirect_url,
    multi_step: formData.get("multi_step") === "on" ? true : current.multi_step,
    lead_magnet_url: leadMagnet || current.lead_magnet_url,
    landing_headline: cleanText(formData.get("landing_headline"), 160) || current.landing_headline,
    landing_benefits: cleanText(formData.get("landing_benefits"), 500) || current.landing_benefits,
  }).eq("id", formId).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not save form options");
  if (failure) redirect("/dashboard/forms?error=" + encodeURIComponent(
    `${failure} Nothing was saved.`));
  revalidatePath("/dashboard/forms");
  redirect("/dashboard/forms?done=" + encodeURIComponent("Form success options saved (blank fields kept their saved values)."));
}

/* C13: WhatsApp opt-in toggle */
export async function toggleWhatsappOptIn(id: string, current: boolean) {
  const org = await ctx();
  const supabase = await createClient();
  const result = await supabase.from("contacts")
    .update({ whatsapp_opt_in: !current })
    .eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not update WhatsApp opt-in");
  if (failure) redirect("/dashboard/contacts?error=" + encodeURIComponent(
    `${failure} Nothing was changed.`));
  revalidatePath("/dashboard/contacts");
}

/* D18: custom domain */
export async function updateCustomDomain(formData: FormData) {
  const org = await ctx();
  if (!["owner", "admin"].includes(org.role)) throw new Error("Only owners and admins can set a custom domain.");
  const domain = cleanText(formData.get("custom_domain"), 120).toLowerCase()
    .replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (domain && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
    throw new Error("Enter a valid domain like app.yourcompany.com");
  }
  const supabase = await createClient();
  const result = await supabase.from("organizations")
    .update({ custom_domain: domain || null }).eq("id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not save the custom domain");
  if (failure) throw new Error(`${failure} Nothing was saved.`);
  revalidatePath("/dashboard/settings");
  redirect("/dashboard/settings?done=" + encodeURIComponent(
    domain
      ? `Custom domain saved. Add a CNAME for ${domain} pointing to cname.vercel-dns.com, then add the domain in Vercel project settings.`
      : "Custom domain cleared."));
}

/* B10: project hourly rate for budget-vs-actual */
export async function updateProjectRate(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can set project rates.");
  const projectId = cleanText(formData.get("project_id"), 60);
  const rateRupees = Number(formData.get("rate_rupees"));
  const supabase = await createClient();
  const result = await supabase.from("projects").update({
    hourly_rate_paise: Number.isFinite(rateRupees) && rateRupees > 0
      ? Math.round(Math.min(rateRupees, 10_000_000) * 100) : 0,
  }).eq("id", projectId).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not save the project rate");
  if (failure) throw new Error(`${failure} Nothing was saved.`);
  revalidatePath("/dashboard/projects");
  redirect("/dashboard/projects");
}

/* B7: one click — create payment link (if Razorpay set) + email invoice */
export async function emailInvoiceWithPaymentLink(invoiceId: string) {
  const org = await ctx();
  const supabase = await createClient();
  const { data: invoice } = await supabase.from("invoices")
    .select("*").eq("id", invoiceId).eq("org_id", org.orgId).maybeSingle();
  if (!invoice) throw new Error("Invoice not found.");
  if (!invoice.customer_email || !isValidEmail(invoice.customer_email)) {
    redirect("/dashboard/books?error=" + encodeURIComponent("This invoice has no valid customer email."));
  }
  if (!isEmailConfigured()) {
    redirect("/dashboard/books?error=" + encodeURIComponent(
      "Add RESEND_API_KEY and RESEND_FROM_EMAIL in Vercel to email invoices."));
  }
  const due = invoice.total_paise - (invoice.amount_paid_paise ?? 0);
  let paymentUrl: string | null = invoice.payment_link_url ?? null;
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!paymentUrl && due > 0 && keyId && keySecret) {
    try {
      const res = await fetch("https://api.razorpay.com/v1/payment_links", {
        method: "POST",
        headers: {
          Authorization: "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64"),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          amount: due, currency: "INR",
          description: `Invoice ${invoice.number} from ${org.orgName}`,
          customer: { name: invoice.customer_name, email: invoice.customer_email },
          notify: { sms: false, email: false }, reminder_enable: true,
          notes: { org_id: org.orgId, invoice_id: invoice.id, invoice_number: invoice.number },
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { id?: string; short_url?: string };
      if (res.ok && json.short_url) {
        const saved = await supabase.from("invoices").update({
          payment_link_id: json.id ?? null, payment_link_url: json.short_url,
        }).eq("id", invoice.id).eq("org_id", org.orgId).select("id");
        // Only claim a payment link in the email if it was stored;
        // an unstored link cannot be reconciled with this invoice.
        if (!writeFailure(saved, "save payment link")) paymentUrl = json.short_url;
      }
    } catch { /* email still goes without the link */ }
  }
  const sender = await loadSenderIdentity(supabase, org.orgId);
  const business = sender.businessName;
  const subject = `Invoice ${invoice.number} from ${business} — ${inr(invoice.total_paise)}`;
  const body = `
    <p>Hello ${escapeHtml(invoice.customer_name)},</p>
    <p>Here is invoice <b>${escapeHtml(invoice.number)}</b> from <b>${escapeHtml(business)}</b>:
    total <b>${inr(invoice.total_paise)}</b> (incl. ${invoice.tax_percent}% GST)${invoice.due_date ? `, due by ${escapeHtml(invoice.due_date)}` : ""}.</p>
    ${paymentUrl ? `<p><a href="${escapeHtml(paymentUrl)}" style="display:inline-block;background:#176b3a;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:600">Pay ${inr(due)} securely</a></p>` : ""}
    <p>Thank you for your business.</p>`;
  const res = await sendEmail({ to: invoice.customer_email, subject, sender, html: emailShell(subject, body, sender) });
  await supabase.from("email_logs").insert({
    org_id: org.orgId, to_email: invoice.customer_email, subject,
    status: res.ok ? "sent" : "failed", provider_id: res.providerId ?? null,
    related_type: "invoice", related_id: invoice.id,
  }).then(() => undefined, () => undefined);
  revalidatePath("/dashboard/books");
  redirect(res.ok
    ? "/dashboard/books?done=" + encodeURIComponent(
        `Invoice ${invoice.number} emailed${paymentUrl ? " with payment link" : ""} to ${invoice.customer_email}.`)
    : "/dashboard/books?error=" + encodeURIComponent(`Email failed: ${res.error}`));
}
