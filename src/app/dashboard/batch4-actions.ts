"use server";

/** 200-upgrade actions — extensions of existing modules only. */

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { cleanText } from "@/lib/security";
import { writeFailure } from "@/lib/write-check";
import { mirrorApproval } from "@/lib/approvals-core";

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return org;
}

function rupees(formData: FormData, key: string): number {
  const n = Number(formData.get(key));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
}

export async function toggleLeadVip(leadId: string, vip: boolean) {
  const org = await ctx();
  const supabase = await createClient();
  const result = await supabase.from("leads").update({ is_vip: vip })
    .eq("id", leadId).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not update VIP status");
  if (failure)
    redirect(`/dashboard/leads/${leadId}?error=` + encodeURIComponent(`${failure} Nothing was changed.`));
  revalidatePath(`/dashboard/leads/${leadId}`);
  redirect(`/dashboard/leads/${leadId}?done=` + encodeURIComponent(vip ? "Lead marked VIP." : "VIP mark removed."));
}

export async function toggleDoNotContact(leadId: string, dnc: boolean) {
  const org = await ctx();
  const supabase = await createClient();
  const result = await supabase.from("leads").update({ do_not_contact: dnc })
    .eq("id", leadId).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not update Do not contact");
  if (failure) redirect(`/dashboard/leads/${leadId}?error=` + encodeURIComponent(
    `${failure} Nothing was changed.`));
  revalidatePath(`/dashboard/leads/${leadId}`);
  redirect(`/dashboard/leads/${leadId}`);
}

export async function createEmailTemplate(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("email_templates").insert({
    org_id: org.orgId,
    name: cleanText(formData.get("name"), 80),
    subject: cleanText(formData.get("subject"), 160) || null,
    body: cleanText(formData.get("body"), 4000) || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/campaigns");
  redirect("/dashboard/campaigns");
}

export async function scheduleMessage(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("scheduled_messages").insert({
    org_id: org.orgId,
    channel: ["email", "whatsapp", "sms"].includes(String(formData.get("channel")))
      ? String(formData.get("channel")) : "email",
    recipient: cleanText(formData.get("recipient"), 160),
    body: cleanText(formData.get("body"), 2000),
    send_at: cleanText(formData.get("send_at"), 40) || new Date().toISOString(),
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/campaigns");
  redirect("/dashboard/campaigns");
}

export async function saveSignature(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const result = await supabase.from("profiles")
    .update({ signature: cleanText(formData.get("signature"), 500) || null })
    .eq("id", org.userId).select("id");
  const failure = writeFailure(result, "Could not save signature");
  if (failure) redirect("/dashboard/settings?error=" + encodeURIComponent(
    `${failure} Your signature was NOT saved.`));
  revalidatePath("/dashboard/settings");
  redirect("/dashboard/settings?done=" + encodeURIComponent(
    "Signature saved — it is appended to emails you send from lead/contact records."));
}

export async function addInstalment(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("instalments").insert({
    org_id: org.orgId,
    invoice_id: cleanText(formData.get("invoice_id"), 60) || null,
    amount_paise: rupees(formData, "amount_rupees"),
    due_date: cleanText(formData.get("due_date"), 10),
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books");
}

export async function updateInvoiceCollection(formData: FormData) {
  const org = await ctx();
  const invoiceId = cleanText(formData.get("invoice_id"), 60);
  const supabase = await createClient();
  // Blank fields keep their saved values — a half-filled form must
  // never wipe promise-to-pay / vehicle / transporter / doc type.
  const { data: current } = await supabase.from("invoices")
    .select("promise_to_pay, disputed, late_fee_percent, doc_type, vehicle_no, transporter, reverse_charge")
    .eq("id", invoiceId).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!current) {
    redirect("/dashboard/books?error=" + encodeURIComponent("Invoice not found — nothing was saved."));
  }
  const lateFeeRaw = cleanText(formData.get("late_fee_percent"), 10);
  const lateFee = Number(lateFeeRaw);
  const docTypeRaw = String(formData.get("doc_type") ?? "");
  const result = await supabase.from("invoices").update({
    promise_to_pay: cleanText(formData.get("promise_to_pay"), 10) || current.promise_to_pay,
    disputed: formData.has("disputed") || formData.has("collection_form")
      ? formData.get("disputed") === "on" : current.disputed,
    late_fee_percent: lateFeeRaw === ""
      ? current.late_fee_percent
      : Number.isFinite(lateFee) && lateFee >= 0 ? lateFee : current.late_fee_percent,
    // The generic form defaults doc_type to "invoice"; treat that as
    // "keep" when the invoice is a proforma/challan/debit note so a
    // blank submit cannot silently retype it.
    doc_type: ["proforma", "challan", "debit_note"].includes(docTypeRaw)
      ? docTypeRaw : current.doc_type,
    vehicle_no: cleanText(formData.get("vehicle_no"), 30) || current.vehicle_no,
    transporter: cleanText(formData.get("transporter"), 80) || current.transporter,
    reverse_charge: formData.has("reverse_charge") || formData.has("collection_form")
      ? formData.get("reverse_charge") === "on" : current.reverse_charge,
  }).eq("id", invoiceId).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not save invoice collection details");
  if (failure) redirect("/dashboard/books?error=" + encodeURIComponent(
    `${failure} Nothing was saved.`));
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books?done=" + encodeURIComponent("Invoice collection details saved."));
}

export async function addSerialUnit(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("serial_units").insert({
    org_id: org.orgId,
    product_id: cleanText(formData.get("product_id"), 60) || null,
    serial_no: cleanText(formData.get("serial_no"), 80),
    warranty_until: cleanText(formData.get("warranty_until"), 10) || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/inventory");
  redirect("/dashboard/inventory");
}


export async function updateOrderDelivery(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const deliveryStatus = String(formData.get("delivery_status") ?? "");
  if (!["pending", "packed", "shipped", "delivered", "returned"].includes(deliveryStatus))
    redirect("/dashboard/quotes?error=" + encodeURIComponent(
      `Unknown delivery status "${deliveryStatus}". Nothing was changed.`));
  const result = await supabase.from("sales_orders").update({
    tracking_no: cleanText(formData.get("tracking_no"), 80) || null,
    courier: cleanText(formData.get("courier"), 60) || null,
    delivery_status: deliveryStatus,
  }).eq("id", cleanText(formData.get("order_id"), 60)).eq("org_id", org.orgId)
    .select("id");
  const failure = writeFailure(result, "Could not update delivery");
  if (failure)
    redirect("/dashboard/quotes?error=" + encodeURIComponent(`${failure} Delivery was NOT updated.`));
  revalidatePath("/dashboard/quotes");
  redirect("/dashboard/quotes?done=" + encodeURIComponent("Delivery updated."));
}

export async function addKbArticle(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can publish articles.");
  const supabase = await createClient();
  const title = cleanText(formData.get("title"), 160);
  const article = {
    org_id: org.orgId,
    category: cleanText(formData.get("category"), 40) || "general",
    title,
    body: cleanText(formData.get("body"), 4000) || null,
  };
  const { error } = await supabase.from("kb_articles").insert({
    ...article,
    slug: title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80),
  }).then((r) => r, () => ({ error: { message: "pre-migration" } }));
  if (error) {
    const retry = await supabase.from("kb_articles").insert(article);
    if (retry.error) throw new Error(retry.error.message);
  }
  revalidatePath("/dashboard/cases");
  redirect("/dashboard/cases");
}

export async function addSegment(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("audience_segments").insert({
    org_id: org.orgId,
    name: cleanText(formData.get("name"), 80),
    filter_json: {
      lifecycle: cleanText(formData.get("lifecycle"), 30) || null,
      city: cleanText(formData.get("city"), 60) || null,
    },
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/campaigns");
  redirect("/dashboard/campaigns");
}

export async function addSocialDraft(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("social_drafts").insert({
    org_id: org.orgId,
    platform: cleanText(formData.get("platform"), 30) || "instagram",
    body: cleanText(formData.get("body"), 2000),
    scheduled_for: cleanText(formData.get("scheduled_for"), 40) || null,
    status: formData.get("scheduled_for") ? "scheduled" : "draft",
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/campaigns");
  redirect("/dashboard/campaigns");
}

export async function addChangeRequest(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const title = cleanText(formData.get("title"), 200);
  const costPaise = rupees(formData, "cost_rupees");
  const { data, error } = await supabase.from("change_requests").insert({
    org_id: org.orgId,
    project_id: cleanText(formData.get("project_id"), 60) || null,
    title, cost_paise: costPaise,
  }).select("id").single();
  if (error || !data) throw new Error(error?.message ?? "Could not log change request.");
  await mirrorApproval(supabase, {
    orgId: org.orgId, sourceType: "change_request", sourceId: data.id,
    title: `Change request: ${title}`, amountPaise: costPaise,
    requestedBy: org.userId,
  });
  revalidatePath("/dashboard/projects");
  revalidatePath("/dashboard/approvals");
  redirect("/dashboard/projects?done=" + encodeURIComponent(
    "Change request logged — pending in Approvals."));
}

export async function setProjectHealth(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const health = String(formData.get("health") ?? "");
  if (!["green", "amber", "red"].includes(health))
    redirect("/dashboard/projects?error=" + encodeURIComponent(
      `Unknown project health "${health}". Nothing was changed.`));
  const result = await supabase.from("projects").update({ health })
    .eq("id", cleanText(formData.get("project_id"), 60)).eq("org_id", org.orgId)
    .select("id");
  const failure = writeFailure(result, "Could not save project health");
  if (failure)
    redirect("/dashboard/projects?error=" + encodeURIComponent(`${failure} Nothing was changed.`));
  revalidatePath("/dashboard/projects");
  redirect("/dashboard/projects?done=" + encodeURIComponent("Project health saved."));
}

export async function addVisitLog(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("visit_logs").insert({
    org_id: org.orgId, profile_id: org.userId,
    customer_name: cleanText(formData.get("customer_name"), 120) || null,
    note: cleanText(formData.get("note"), 1000) || null,
    location_note: cleanText(formData.get("location_note"), 200) || null,
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/tasks");
  redirect("/dashboard/tasks?done=" + encodeURIComponent("Visit logged."));
}

export async function addIncident(formData: FormData) {
  const org = await ctx();
  if (!["owner", "admin"].includes(org.role)) throw new Error("Only owners and admins can post incidents.");
  const supabase = await createClient();
  const { error } = await supabase.from("incidents").insert({
    org_id: org.orgId,
    title: cleanText(formData.get("title"), 160),
    detail: cleanText(formData.get("detail"), 1000) || null,
    status: "open",
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/settings");
  redirect("/dashboard/settings?done=" + encodeURIComponent("Incident posted to status page."));
}
