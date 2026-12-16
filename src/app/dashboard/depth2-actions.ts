"use server";

/** Depth batch 2 actions — Books, Inventory, Campaigns, WhatsApp,
 *  Projects. Additive extensions only; schema-gated. */

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage, canDelete } from "@/lib/org";
import { cleanText, escapeHtml, isValidEmail } from "@/lib/security";
import { sendEmail, emailShell, isEmailConfigured } from "@/lib/email";
import { sendWhatsApp, normalizePhone } from "@/lib/whatsapp";
import { blocksToHtml, type CampaignBlock } from "@/lib/campaign-blocks";

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return org;
}
const HINT = "Run migration 20261216210000_depth_batch2.sql in Supabase first.";
function rupees(formData: FormData, key: string): number {
  const n = Number(formData.get(key));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
}

/* ================= BOOKS: vendor bills ================= */

export async function createVendorBill(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const amount = rupees(formData, "amount_rupees");
  const taxRate = Number(formData.get("tax_percent")) || 0;
  const { error } = await supabase.from("vendor_bills").insert({
    org_id: org.orgId,
    vendor_name: cleanText(formData.get("vendor_name"), 120),
    bill_number: cleanText(formData.get("bill_number"), 60) || null,
    category: cleanText(formData.get("category"), 40) || "other",
    amount_paise: amount,
    tax_paise: Math.round(amount * taxRate / (100 + taxRate)),
    tds_percent: Math.min(30, Math.max(0, Number(formData.get("tds_percent")) || 0)),
    bill_date: cleanText(formData.get("bill_date"), 20) || new Date().toISOString().slice(0, 10),
    due_date: cleanText(formData.get("due_date"), 20) || null,
    notes: cleanText(formData.get("notes"), 500) || null,
  });
  if (error) redirect("/dashboard/books?error=" + encodeURIComponent(HINT));
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books?done=" + encodeURIComponent("Vendor bill recorded."));
}

export async function payVendorBill(formData: FormData) {
  const org = await ctx();
  const id = cleanText(formData.get("bill_id"), 60);
  const supabase = await createClient();
  const { data: bill } = await supabase.from("vendor_bills")
    .select("amount_paise, amount_paid_paise, tds_percent, vendor_name")
    .eq("id", id).eq("org_id", org.orgId).maybeSingle();
  if (!bill) redirect("/dashboard/books");
  const payable = bill.amount_paise -
    Math.round(bill.amount_paise * Number(bill.tds_percent) / 100);
  const pay = rupees(formData, "pay_rupees") || Math.max(0, payable - bill.amount_paid_paise);
  await supabase.from("vendor_bills")
    .update({ amount_paid_paise: Math.min(payable, bill.amount_paid_paise + pay) })
    .eq("id", id).eq("org_id", org.orgId);
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books?done=" + encodeURIComponent(`Payment recorded for ${bill.vendor_name}.`));
}

export async function deleteVendorBill(formData: FormData) {
  const org = await ctx();
  if (!canDelete(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  await supabase.from("vendor_bills").delete()
    .eq("id", cleanText(formData.get("bill_id"), 60)).eq("org_id", org.orgId);
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books?done=" + encodeURIComponent("Bill deleted."));
}

/* ================= INVENTORY: warehouses & receives ================= */

export async function createWarehouse(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const name = cleanText(formData.get("name"), 80);
  if (!name) redirect("/dashboard/inventory?error=" + encodeURIComponent("Warehouse needs a name."));
  const supabase = await createClient();
  const { error } = await supabase.from("warehouses").insert({
    org_id: org.orgId, name,
    city: cleanText(formData.get("city"), 80) || null,
  });
  if (error) redirect("/dashboard/inventory?error=" + encodeURIComponent(
    error.message.includes("duplicate") ? "Warehouse already exists." : HINT));
  revalidatePath("/dashboard/inventory");
  redirect("/dashboard/inventory?done=" + encodeURIComponent(`Warehouse “${name}” added.`));
}

export async function setWarehouseStock(formData: FormData) {
  const org = await ctx();
  const warehouseId = cleanText(formData.get("warehouse_id"), 60);
  const productId = cleanText(formData.get("product_id"), 60);
  const quantity = Math.trunc(Number(formData.get("quantity")) || 0);
  const supabase = await createClient();
  const { error } = await supabase.from("warehouse_stock").upsert({
    org_id: org.orgId, warehouse_id: warehouseId, product_id: productId, quantity,
  }, { onConflict: "warehouse_id,product_id" });
  if (error) redirect("/dashboard/inventory?error=" + encodeURIComponent(HINT));
  // Keep product total = sum across warehouses.
  const { data: rows } = await supabase.from("warehouse_stock")
    .select("quantity").eq("org_id", org.orgId).eq("product_id", productId);
  const total = (rows ?? []).reduce((s, r) => s + r.quantity, 0);
  await supabase.from("products").update({ stock_quantity: total })
    .eq("id", productId).eq("org_id", org.orgId)
    .then(() => undefined, () => undefined);
  revalidatePath("/dashboard/inventory");
  redirect("/dashboard/inventory?done=" + encodeURIComponent("Warehouse stock updated."));
}

export async function receivePurchase(formData: FormData) {
  const org = await ctx();
  const productId = cleanText(formData.get("product_id"), 60) || null;
  const quantity = Math.max(1, Math.trunc(Number(formData.get("quantity")) || 0));
  const warehouseId = cleanText(formData.get("warehouse_id"), 60) || null;
  const supabase = await createClient();
  let productName = cleanText(formData.get("product_name"), 120);
  if (productId && !productName) {
    const { data: product } = await supabase.from("products")
      .select("name, stock_quantity").eq("id", productId).eq("org_id", org.orgId).maybeSingle();
    productName = product?.name ?? "Item";
    if (product) {
      await supabase.from("products")
        .update({ stock_quantity: product.stock_quantity + quantity })
        .eq("id", productId).eq("org_id", org.orgId);
    }
  }
  if (warehouseId && productId) {
    const { data: row } = await supabase.from("warehouse_stock")
      .select("quantity").eq("warehouse_id", warehouseId).eq("product_id", productId)
      .maybeSingle().then((r) => r, () => ({ data: null }));
    await supabase.from("warehouse_stock").upsert({
      org_id: org.orgId, warehouse_id: warehouseId, product_id: productId,
      quantity: (row?.quantity ?? 0) + quantity,
    }, { onConflict: "warehouse_id,product_id" })
      .then(() => undefined, () => undefined);
  }
  const { error } = await supabase.from("purchase_receives").insert({
    org_id: org.orgId,
    purchase_order_id: cleanText(formData.get("purchase_order_id"), 60) || null,
    warehouse_id: warehouseId, product_id: productId,
    product_name: productName || "Item", quantity,
    notes: cleanText(formData.get("notes"), 300) || null,
  });
  if (error) redirect("/dashboard/inventory?error=" + encodeURIComponent(HINT));
  const poId = cleanText(formData.get("purchase_order_id"), 60);
  if (poId) {
    await supabase.from("purchase_orders").update({ status: "received" })
      .eq("id", poId).eq("org_id", org.orgId)
      .then(() => undefined, () => undefined);
  }
  revalidatePath("/dashboard/inventory");
  redirect("/dashboard/inventory?done=" +
    encodeURIComponent(`Received ${quantity} × ${productName} — stock updated.`));
}

/** One-click reorder: draft POs for everything at/below reorder level. */
export async function autoReorder() {
  const org = await ctx();
  const supabase = await createClient();
  const { data: products } = await supabase.from("products")
    .select("name, stock_quantity, reorder_level, price_paise")
    .eq("org_id", org.orgId).eq("active", true).limit(500);
  const low = (products ?? []).filter((p) => p.stock_quantity <= p.reorder_level);
  if (low.length === 0) {
    redirect("/dashboard/inventory?done=" + encodeURIComponent("Nothing below reorder level 🎉"));
  }
  const { error } = await supabase.from("purchase_orders").insert({
    org_id: org.orgId,
    supplier_name: "Auto-reorder (assign supplier)",
    status: "ordered",
    total_paise: low.reduce((s, p) =>
      s + Math.max(10, p.reorder_level * 2 - p.stock_quantity) * p.price_paise, 0),
    items: low.map((p) => ({
      name: p.name,
      qty: Math.max(10, p.reorder_level * 2 - p.stock_quantity),
      price_paise: p.price_paise,
    })),
  });
  if (error) throw new Error(error.message);
  revalidatePath("/dashboard/inventory");
  redirect("/dashboard/inventory?done=" +
    encodeURIComponent(`Draft purchase order created for ${low.length} low-stock item(s).`));
}

/* ================= CAMPAIGNS: blocks, segments, A/B ================= */

export async function saveCampaignBlocks(campaignId: string, formData: FormData) {
  const org = await ctx();
  let blocks: CampaignBlock[] = [];
  try { blocks = JSON.parse(String(formData.get("blocks_json") ?? "[]")); } catch { /* keep empty */ }
  if (!Array.isArray(blocks) || blocks.length > 50) throw new Error("Invalid blocks.");
  const supabase = await createClient();
  const { error } = await supabase.from("campaigns").update({
    blocks,
    subject: cleanText(formData.get("subject"), 200) || null,
    subject_b: cleanText(formData.get("subject_b"), 200) || null,
    ab_split_percent: Math.min(90, Math.max(10, Number(formData.get("ab_split_percent")) || 50)),
    segment: {
      source: cleanText(formData.get("segment_source"), 60),
      status: cleanText(formData.get("segment_status"), 60),
      min_score: Number(formData.get("segment_min_score")) || 0,
    },
  }).eq("id", campaignId).eq("org_id", org.orgId);
  if (error) redirect(`/dashboard/campaigns/${campaignId}?error=` + encodeURIComponent(HINT));
  revalidatePath(`/dashboard/campaigns/${campaignId}`);
  redirect(`/dashboard/campaigns/${campaignId}?done=` + encodeURIComponent("Campaign saved."));
}

/** Real A/B split send to the segment (leads), suppression-checked. */
export async function sendCampaign(campaignId: string) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  const { data: campaign } = await supabase.from("campaigns")
    .select("*").eq("id", campaignId).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!campaign) redirect("/dashboard/campaigns");
  if (!isEmailConfigured()) {
    redirect(`/dashboard/campaigns/${campaignId}?error=` + encodeURIComponent(
      "Add RESEND_API_KEY + RESEND_FROM_EMAIL in Vercel to send for real."));
  }
  const segment = (campaign.segment ?? {}) as
    { source?: string; status?: string; min_score?: number };
  let leadQuery = supabase.from("leads")
    .select("id, first_name, email, score")
    .eq("org_id", org.orgId).not("email", "is", null).limit(1000);
  if (segment.source) leadQuery = leadQuery.eq("source", segment.source);
  if (segment.status) leadQuery = leadQuery.eq("status", segment.status);
  const { data: leads } = await leadQuery;
  const audience = (leads ?? []).filter((l) =>
    l.email && isValidEmail(l.email) && (l.score ?? 0) >= (segment.min_score ?? 0));
  const { data: suppressed } = await supabase.from("email_suppressions")
    .select("email").eq("org_id", org.orgId).limit(5000)
    .then((r) => r, () => ({ data: null }));
  const blocked = new Set((suppressed ?? []).map((s) => s.email.toLowerCase()));
  const blocks = (Array.isArray(campaign.blocks) ? campaign.blocks : []) as CampaignBlock[];
  const html = blocks.length > 0
    ? blocksToHtml(blocks, org.orgName)
    : emailShell(org.orgName, `<p>${escapeHtml(campaign.name)}</p>`);
  const splitAt = Math.round(audience.length * (campaign.ab_split_percent ?? 50) / 100);
  let sent = 0;
  for (const [index, lead] of audience.entries()) {
    if (blocked.has(lead.email.toLowerCase())) continue;
    const variant = campaign.subject_b && index >= splitAt ? "b" : "a";
    const subject = (variant === "b" ? campaign.subject_b : campaign.subject) ?? campaign.name;
    const res = await sendEmail({ to: lead.email, subject, html });
    await supabase.from("email_logs").insert({
      org_id: org.orgId, to_email: lead.email, subject,
      status: res.ok ? "sent" : "failed", provider_id: res.providerId ?? null,
      related_type: "campaign", related_id: campaignId,
    }).then(() => undefined, () => undefined);
    await supabase.from("campaign_members").insert({
      campaign_id: campaignId, lead_id: lead.id,
      status: res.ok ? "sent" : "bounced", variant, email: lead.email,
    }).then(() => undefined, () => undefined);
    if (res.ok) sent++;
  }
  await supabase.from("campaigns").update({
    status: "active", sent_count: sent, sent_at: new Date().toISOString(),
  }).eq("id", campaignId).eq("org_id", org.orgId)
    .then(() => undefined, () => undefined);
  revalidatePath(`/dashboard/campaigns/${campaignId}`);
  redirect(`/dashboard/campaigns/${campaignId}?done=` +
    encodeURIComponent(`Sent to ${sent} lead(s)${campaign.subject_b ? ` — A/B split ${campaign.ab_split_percent}/${100 - campaign.ab_split_percent}` : ""}.`));
}

/* ================= WHATSAPP: inbox ================= */

export async function replyWhatsApp(formData: FormData) {
  const org = await ctx();
  const phone = normalizePhone(cleanText(formData.get("phone"), 20));
  const body = cleanText(formData.get("body"), 4000);
  if (!phone || !body) redirect("/dashboard/whatsapp?error=" + encodeURIComponent("Phone and message required."));
  const supabase = await createClient();
  const res = await sendWhatsApp({ to: phone, body });
  await supabase.from("whatsapp_messages").insert({
    org_id: org.orgId, direction: "outbound", to_phone: phone, body,
    status: res.ok ? "sent" : "queued",
  });
  await supabase.from("whatsapp_conversations").upsert({
    org_id: org.orgId, phone, status: "open",
    assignee_id: org.userId, last_message_at: new Date().toISOString(),
  }, { onConflict: "org_id,phone" }).then(() => undefined, () => undefined);
  revalidatePath("/dashboard/whatsapp");
  redirect(`/dashboard/whatsapp?phone=${phone}&done=` +
    encodeURIComponent(res.ok ? "Message sent." : "Saved as queued — connect WhatsApp keys to deliver."));
}

export async function setConversationState(formData: FormData) {
  const org = await ctx();
  const phone = normalizePhone(cleanText(formData.get("phone"), 20));
  const supabase = await createClient();
  await supabase.from("whatsapp_conversations").upsert({
    org_id: org.orgId, phone,
    status: formData.get("status") === "resolved" ? "resolved" : "open",
    assignee_id: cleanText(formData.get("assignee_id"), 60) || org.userId,
    labels: cleanText(formData.get("labels"), 200) || null,
    last_message_at: new Date().toISOString(),
  }, { onConflict: "org_id,phone" })
    .then(() => undefined, () => undefined);
  revalidatePath("/dashboard/whatsapp");
  redirect(`/dashboard/whatsapp?phone=${phone}&done=` + encodeURIComponent("Conversation updated."));
}

export async function createQuickReply(formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const { error } = await supabase.from("whatsapp_quick_replies").insert({
    org_id: org.orgId,
    title: cleanText(formData.get("title"), 80),
    body: cleanText(formData.get("body"), 2000),
  });
  if (error) redirect("/dashboard/whatsapp?error=" + encodeURIComponent(
    error.message.includes("duplicate") ? "Quick reply already exists." : HINT));
  revalidatePath("/dashboard/whatsapp");
  redirect("/dashboard/whatsapp?done=" + encodeURIComponent("Quick reply saved."));
}

export async function createAutoReply(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  const { error } = await supabase.from("whatsapp_auto_replies").insert({
    org_id: org.orgId,
    keyword: cleanText(formData.get("keyword"), 60).toLowerCase(),
    reply: cleanText(formData.get("reply"), 2000),
  });
  if (error) redirect("/dashboard/whatsapp?error=" + encodeURIComponent(
    error.message.includes("duplicate") ? "Keyword already exists." : HINT));
  revalidatePath("/dashboard/whatsapp");
  redirect("/dashboard/whatsapp?done=" +
    encodeURIComponent("Auto-reply saved — it fires when a customer sends that keyword."));
}

export async function deleteAutoReply(formData: FormData) {
  const org = await ctx();
  if (!canDelete(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  await supabase.from("whatsapp_auto_replies").delete()
    .eq("id", cleanText(formData.get("rule_id"), 60)).eq("org_id", org.orgId);
  revalidatePath("/dashboard/whatsapp");
  redirect("/dashboard/whatsapp?done=" + encodeURIComponent("Auto-reply deleted."));
}

/* ================= PROJECTS: templates & approval ================= */

export async function createProjectTemplate(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const name = cleanText(formData.get("name"), 100);
  const tasks = cleanText(formData.get("tasks"), 6000).split("\n")
    .map((line) => line.trim()).filter(Boolean).slice(0, 50)
    .map((line) => {
      const [title, offset, duration] = line.split("|").map((s) => s?.trim());
      return {
        title: (title ?? "").slice(0, 160),
        days_offset: Math.max(0, Number(offset) || 0),
        duration_days: Math.max(1, Number(duration) || 1),
      };
    }).filter((t) => t.title);
  if (!name || tasks.length === 0) {
    redirect("/dashboard/projects?error=" + encodeURIComponent("Template needs a name and tasks."));
  }
  const supabase = await createClient();
  const { error } = await supabase.from("project_templates").insert({
    org_id: org.orgId, name, tasks,
  });
  if (error) redirect("/dashboard/projects?error=" + encodeURIComponent(
    error.message.includes("duplicate") ? "Template already exists." : HINT));
  revalidatePath("/dashboard/projects");
  redirect("/dashboard/projects?done=" + encodeURIComponent(`Template “${name}” saved.`));
}

export async function createProjectFromTemplate(formData: FormData) {
  const org = await ctx();
  const templateId = cleanText(formData.get("template_id"), 60);
  const projectName = cleanText(formData.get("project_name"), 160);
  const clientName = cleanText(formData.get("client_name"), 120) || null;
  const supabase = await createClient();
  const { data: template } = await supabase.from("project_templates")
    .select("name, tasks").eq("id", templateId).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!template || !projectName) redirect("/dashboard/projects");
  const tasks = (Array.isArray(template.tasks) ? template.tasks : []) as
    { title: string; days_offset: number; duration_days: number }[];
  const maxEnd = Math.max(1, ...tasks.map((t) => t.days_offset + t.duration_days));
  const start = new Date();
  const { data: project, error } = await supabase.from("projects").insert({
    org_id: org.orgId, owner_id: org.userId, name: projectName,
    status: "active", client_name: clientName, template_name: template.name,
    start_date: start.toISOString().slice(0, 10),
    due_date: new Date(start.getTime() + maxEnd * 86400000).toISOString().slice(0, 10),
  }).select("id").single().then((r) => r, () => ({ data: null, error: { message: "x" } }));
  if (error || !project) {
    const retry = await supabase.from("projects").insert({
      org_id: org.orgId, owner_id: org.userId, name: projectName, status: "active",
      start_date: start.toISOString().slice(0, 10),
      due_date: new Date(start.getTime() + maxEnd * 86400000).toISOString().slice(0, 10),
    }).select("id").single();
    if (retry.error || !retry.data) throw new Error(retry.error?.message ?? "Could not create project.");
    await insertTemplateTasks(org, retry.data.id, tasks, start);
    redirect(`/dashboard/projects/${retry.data.id}`);
  }
  await insertTemplateTasks(org, project.id, tasks, start);
  revalidatePath("/dashboard/projects");
  redirect(`/dashboard/projects/${project.id}?done=` +
    encodeURIComponent(`Project created from “${template.name}” with ${tasks.length} tasks.`));
}

async function insertTemplateTasks(
  org: { orgId: string; userId: string }, projectId: string,
  tasks: { title: string; days_offset: number; duration_days: number }[],
  start: Date,
) {
  const supabase = await createClient();
  const rows = tasks.map((t) => ({
    org_id: org.orgId, owner_id: org.userId, project_id: projectId,
    title: t.title, status: "open", priority: "medium",
    start_date: new Date(start.getTime() + t.days_offset * 86400000)
      .toISOString().slice(0, 10),
    due_at: new Date(start.getTime() + (t.days_offset + t.duration_days) * 86400000)
      .toISOString(),
  }));
  const { error } = await supabase.from("tasks").insert(rows)
    .then((r) => r, () => ({ error: { message: "pre-migration" } }));
  if (error) {
    await supabase.from("tasks").insert(rows.map(
      ({ start_date: _s, ...rest }) => rest));
  }
}

export async function moveProjectTask(taskId: string, status: string) {
  const org = await ctx();
  const supabase = await createClient();
  // Dependency gate: cannot start/finish while blocked_by is unfinished.
  if (status === "in_progress" || status === "done") {
    const { data: task } = await supabase.from("tasks")
      .select("blocked_by, project_id").eq("id", taskId).eq("org_id", org.orgId)
      .maybeSingle().then((r) => r, () => ({ data: null }));
    if (task?.blocked_by) {
      const { data: blocker } = await supabase.from("tasks")
        .select("title, status").eq("id", task.blocked_by).eq("org_id", org.orgId)
        .maybeSingle();
      if (blocker && blocker.status !== "done") {
        return { ok: false, error: `Blocked by “${blocker.title}” — finish that first.` };
      }
    }
  }
  const update: Record<string, unknown> = { status };
  if (status === "done") update.percent_complete = 100;
  if (status === "in_progress") update.percent_complete = 50;
  const { error } = await supabase.from("tasks").update(update)
    .eq("id", taskId).eq("org_id", org.orgId)
    .then((r) => r, () => ({ error: { message: "x" } }));
  if (error) {
    await supabase.from("tasks").update({ status })
      .eq("id", taskId).eq("org_id", org.orgId);
  }
  revalidatePath("/dashboard/projects");
  return { ok: true };
}

export async function approveTimeEntry(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  await supabase.from("time_entries")
    .update({ approval_status: formData.get("decision") === "rejected" ? "rejected" : "approved" })
    .eq("id", cleanText(formData.get("entry_id"), 60)).eq("org_id", org.orgId)
    .then(() => undefined, () => undefined);
  revalidatePath("/dashboard/projects");
  redirect("/dashboard/projects?done=" + encodeURIComponent("Timesheet updated."));
}
