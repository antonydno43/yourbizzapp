"use server";

/** Batches A-D actions — extensions of existing modules only. */

import crypto from "crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage, canDelete } from "@/lib/org";
import { cleanText, isValidEmail } from "@/lib/security";

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return org;
}

/* A2: bulk contacts + tasks (extends lead bulk pattern) */
export async function bulkContactAction(formData: FormData) {
  const org = await ctx();
  const action = cleanText(formData.get("bulk_action"), 30);
  const ids = formData.getAll("contact_ids").map(String).filter(Boolean).slice(0, 200);
  if (ids.length === 0) redirect("/dashboard/contacts");
  const supabase = await createClient();
  if (action === "delete") {
    if (!canDelete(org.role)) throw new Error("Your role cannot delete contacts.");
    await supabase.from("contacts").delete().eq("org_id", org.orgId).in("id", ids);
  } else if (["lead", "customer", "churned"].includes(action)) {
    await supabase.from("contacts").update({ lifecycle_stage: action })
      .eq("org_id", org.orgId).in("id", ids);
  } else if (action === "whatsapp_opt_out") {
    await supabase.from("contacts").update({ whatsapp_opt_in: false })
      .eq("org_id", org.orgId).in("id", ids);
  }
  revalidatePath("/dashboard/contacts");
  redirect("/dashboard/contacts");
}

export async function bulkTaskAction(formData: FormData) {
  const org = await ctx();
  const action = cleanText(formData.get("bulk_action"), 30);
  const ids = formData.getAll("task_ids").map(String).filter(Boolean).slice(0, 200);
  if (ids.length === 0) redirect("/dashboard/tasks");
  const supabase = await createClient();
  if (action === "complete") {
    await supabase.from("tasks")
      .update({ status: "done", completed_at: new Date().toISOString() })
      .eq("org_id", org.orgId).in("id", ids);
  } else if (action === "delete") {
    if (!canDelete(org.role)) throw new Error("Your role cannot delete tasks.");
    await supabase.from("tasks").delete().eq("org_id", org.orgId).in("id", ids);
  } else if (action === "assign_me") {
    await supabase.from("tasks").update({ owner_id: org.userId })
      .eq("org_id", org.orgId).in("id", ids);
  }
  revalidatePath("/dashboard/tasks");
  redirect("/dashboard/tasks");
}

/* B6: quote acceptance link */
export async function createQuoteAcceptLink(formData: FormData) {
  const org = await ctx();
  const quoteId = cleanText(formData.get("quote_id"), 60);
  const customerName = cleanText(formData.get("customer_name"), 120);
  const customerEmail = cleanText(formData.get("customer_email"), 254) || null;
  const totalRupees = Number(formData.get("total_rupees"));
  if (customerEmail && !isValidEmail(customerEmail)) throw new Error("Customer email is not valid.");
  const plain = crypto.randomBytes(24).toString("hex");
  const hash = crypto.createHash("sha256").update(plain).digest("hex");
  const supabase = await createClient();
  const { error } = await supabase.from("quotes").update({
    accept_token_hash: hash,
    status: "sent",
    customer_name: customerName || null,
    customer_email: customerEmail,
    total_paise: Number.isFinite(totalRupees) && totalRupees > 0
      ? Math.round(totalRupees * 100) : 0,
  }).eq("id", quoteId).eq("org_id", org.orgId);
  if (error) throw new Error(error.message);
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
  const supabase = await createClient();
  const { error } = await supabase.from("web_forms").update({
    success_message: cleanText(formData.get("success_message"), 300) || null,
    redirect_url: redirectUrl.startsWith("https://") ? redirectUrl : null,
    multi_step: formData.get("multi_step") === "on",
  }).eq("id", formId).eq("org_id", org.orgId);
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/forms");
  redirect("/dashboard/forms");
}

/* C13: WhatsApp opt-in toggle */
export async function toggleWhatsappOptIn(id: string, current: boolean) {
  const org = await ctx();
  const supabase = await createClient();
  await supabase.from("contacts")
    .update({ whatsapp_opt_in: !current })
    .eq("id", id).eq("org_id", org.orgId);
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
  const { error } = await supabase.from("organizations")
    .update({ custom_domain: domain || null }).eq("id", org.orgId);
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/settings");
  redirect("/dashboard/settings?done=" + encodeURIComponent(
    domain
      ? `Custom domain saved. Add a CNAME for ${domain} pointing to cname.vercel-dns.com, then add the domain in Vercel project settings.`
      : "Custom domain cleared."));
}
