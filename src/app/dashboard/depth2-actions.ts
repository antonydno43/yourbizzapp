"use server";

/** Depth batch 2 actions — Books, Inventory, Campaigns, WhatsApp,
 *  Projects. Additive extensions only; schema-gated. */

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage, canDelete } from "@/lib/org";
import { cleanText } from "@/lib/security";
import { sendWhatsApp, normalizePhone } from "@/lib/whatsapp";
import type { CampaignBlock } from "@/lib/campaign-blocks";
import { isDoNotContact } from "@/lib/do-not-contact";
import { sendCampaignCore } from "@/lib/campaign-send";
import { emitSafe } from "@/lib/integration/emit";
import { writeFailure } from "@/lib/write-check";
import { closeApprovalMirror } from "@/lib/approvals-core";
import { TDS_SECTIONS, isValidPan, tdsForBill, weightedAverageCost } from "@/lib/finance-ops";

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
  const taxPaise = Math.round(amount * taxRate / (100 + taxRate));
  // TDS (Phase 3-A): section + vendor PAN recorded; percent defaults
  // from the section when not typed; base excludes GST.
  const sectionRaw = cleanText(formData.get("tds_section"), 10).toUpperCase();
  const tdsSection = sectionRaw in TDS_SECTIONS ? sectionRaw : null;
  const panRaw = cleanText(formData.get("vendor_pan"), 10).toUpperCase();
  if (panRaw && !isValidPan(panRaw))
    redirect("/dashboard/books?error=" + encodeURIComponent(
      `Vendor PAN "${panRaw}" does not look like a PAN (e.g. ABCDE1234F) — bill not recorded.`));
  if (tdsSection && !panRaw)
    redirect("/dashboard/books?error=" + encodeURIComponent(
      "TDS section chosen but vendor PAN is missing — PAN is required for the TDS return (26Q). Bill not recorded."));
  const typedPercent = formData.get("tds_percent");
  const tdsPercent = Math.min(30, Math.max(0,
    typedPercent !== null && String(typedPercent) !== ""
      ? Number(typedPercent) || 0
      : tdsSection ? TDS_SECTIONS[tdsSection].defaultPercent : 0));
  const tds = tdsForBill({ amountPaise: amount, taxPaise, tdsPercent });
  const baseRow = {
    org_id: org.orgId,
    vendor_name: cleanText(formData.get("vendor_name"), 120),
    bill_number: cleanText(formData.get("bill_number"), 60) || null,
    category: cleanText(formData.get("category"), 40) || "other",
    amount_paise: amount,
    tax_paise: taxPaise,
    tds_percent: tdsPercent,
    bill_date: cleanText(formData.get("bill_date"), 20) || new Date().toISOString().slice(0, 10),
    due_date: cleanText(formData.get("due_date"), 20) || null,
    notes: cleanText(formData.get("notes"), 500) || null,
  };
  let { error } = await supabase.from("vendor_bills").insert({
    ...baseRow, tds_section: tdsSection, vendor_pan: panRaw || null,
    tds_amount_paise: tds.tdsPaise,
  });
  if (error) {
    // Pre-Phase-3 migration: section/PAN columns absent. Record the
    // bill and say plainly that TDS detail needs the migration.
    ({ error } = await supabase.from("vendor_bills").insert(baseRow));
    if (!error && (tdsSection || panRaw))
      redirect("/dashboard/books?done=" + encodeURIComponent(
        "Vendor bill recorded, but TDS section/PAN were NOT saved — run migration 20261223235000_phase3_finance_ops.sql, then re-enter them."));
  }
  if (error) redirect("/dashboard/books?error=" + encodeURIComponent(HINT));
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books?done=" + encodeURIComponent(
    tds.tdsPaise > 0
      ? `Vendor bill recorded. TDS ${tdsSection ?? ""} ${tdsPercent}% on ex-GST base = ₹${(tds.tdsPaise / 100).toLocaleString("en-IN")}; payable ₹${(tds.payablePaise / 100).toLocaleString("en-IN")}.`
      : "Vendor bill recorded."));
}

export async function payVendorBill(formData: FormData) {
  const org = await ctx();
  const id = cleanText(formData.get("bill_id"), 60);
  const supabase = await createClient();
  const { data: bill } = await supabase.from("vendor_bills")
    .select("amount_paise, tax_paise, amount_paid_paise, tds_percent, vendor_name")
    .eq("id", id).eq("org_id", org.orgId).maybeSingle();
  if (!bill) redirect("/dashboard/books?error=" + encodeURIComponent("Vendor bill not found — no payment recorded."));
  const payable = tdsForBill({
    amountPaise: bill.amount_paise, taxPaise: bill.tax_paise ?? 0,
    tdsPercent: Number(bill.tds_percent),
  }).payablePaise;
  const pay = rupees(formData, "pay_rupees") || Math.max(0, payable - bill.amount_paid_paise);
  if (!(pay > 0))
    redirect("/dashboard/books?error=" + encodeURIComponent(
      "This bill is already fully paid (after TDS) — no payment was recorded."));
  const result = await supabase.from("vendor_bills")
    .update({ amount_paid_paise: Math.min(payable, bill.amount_paid_paise + pay) })
    .eq("id", id).eq("org_id", org.orgId)
    .eq("amount_paid_paise", bill.amount_paid_paise).select("id");
  const failure = writeFailure(result, "Payment not recorded");
  if (failure) redirect("/dashboard/books?error=" + encodeURIComponent(
    `${failure} Refresh and retry.`));
  revalidatePath("/dashboard/books");
  redirect("/dashboard/books?done=" + encodeURIComponent(`Payment recorded for ${bill.vendor_name}.`));
}

export async function deleteVendorBill(formData: FormData) {
  const org = await ctx();
  if (!canDelete(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  const { data: deleted, error } = await supabase.from("vendor_bills").delete()
    .eq("id", cleanText(formData.get("bill_id"), 60)).eq("org_id", org.orgId)
    .select("id");
  if (error) redirect("/dashboard/books?error=" + encodeURIComponent(
    `Bill not deleted: ${error.message}`));
  if (!deleted || deleted.length === 0) {
    redirect("/dashboard/books?error=" + encodeURIComponent("Bill not found — nothing was deleted."));
  }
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
  if (quantity < 0)
    redirect("/dashboard/inventory?error=" + encodeURIComponent("Warehouse quantity cannot be negative. Nothing was changed."));
  const supabase = await createClient();
  const [{ data: warehouse }, { data: product }] = await Promise.all([
    supabase.from("warehouses").select("id").eq("id", warehouseId).eq("org_id", org.orgId).maybeSingle(),
    supabase.from("products").select("id").eq("id", productId).eq("org_id", org.orgId).maybeSingle(),
  ]);
  if (!warehouse || !product)
    redirect("/dashboard/inventory?error=" + encodeURIComponent(
      "Warehouse or item is not in this workspace. Nothing was changed."));
  const result = await supabase.from("warehouse_stock").upsert({
    org_id: org.orgId, warehouse_id: warehouseId, product_id: productId, quantity,
  }, { onConflict: "warehouse_id,product_id" }).select("id");
  const failure = writeFailure(result, "Could not set warehouse stock");
  if (failure) redirect("/dashboard/inventory?error=" + encodeURIComponent(
    result.error ? HINT : `${failure} Nothing was changed.`));
  // Keep product total = sum across warehouses.
  const { data: rows } = await supabase.from("warehouse_stock")
    .select("quantity").eq("org_id", org.orgId).eq("product_id", productId);
  const total = (rows ?? []).reduce((s, r) => s + r.quantity, 0);
  const totalResult = await supabase.from("products").update({ stock_quantity: total })
    .eq("id", productId).eq("org_id", org.orgId).select("id");
  revalidatePath("/dashboard/inventory");
  redirect(writeFailure(totalResult, "total")
    ? "/dashboard/inventory?error=" + encodeURIComponent(
        "Warehouse stock saved, but the product total could not be updated — check the item in Inventory.")
    : "/dashboard/inventory?done=" + encodeURIComponent("Warehouse stock updated."));
}

export async function receivePurchase(formData: FormData) {
  const org = await ctx();
  const productId = cleanText(formData.get("product_id"), 60) || null;
  const quantity = Math.max(1, Math.trunc(Number(formData.get("quantity")) || 0));
  const warehouseId = cleanText(formData.get("warehouse_id"), 60) || null;
  const supabase = await createClient();
  let productName = cleanText(formData.get("product_name"), 120);
  if (!productId && !productName) {
    redirect("/dashboard/inventory?error=" + encodeURIComponent(
      "Pick a catalogue item or type the received item's name."));
  }
  let stockUpdated = false;
  if (productId) {
    const { data: product } = await supabase.from("products")
      .select("name, stock_quantity, cost_price_paise").eq("id", productId).eq("org_id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    let productRow = product as { name: string; stock_quantity: number; cost_price_paise?: number | null } | null;
    if (!productRow) {
      const retry = await supabase.from("products")
        .select("name, stock_quantity").eq("id", productId).eq("org_id", org.orgId).maybeSingle()
        .then((r) => r, () => ({ data: null }));
      productRow = retry.data;
    }
    if (!productRow) {
      redirect("/dashboard/inventory?error=" + encodeURIComponent(
        "That item is not in this workspace's catalogue."));
    }
    productName = productName || productRow!.name;
    const stockResult = await supabase.from("products")
      .update({ stock_quantity: productRow!.stock_quantity + quantity })
      .eq("id", productId).eq("org_id", org.orgId)
      .eq("stock_quantity", productRow!.stock_quantity).select("id");
    stockUpdated = !writeFailure(stockResult, "stock");
  }
  // Cost price (Phase 3-A): weighted average when a unit cost is given.
  const unitCost = rupees(formData, "unit_cost_rupees");
  if (productId && unitCost > 0 && stockUpdated) {
    const { data: cur } = await supabase.from("products")
      .select("stock_quantity, cost_price_paise").eq("id", productId).eq("org_id", org.orgId)
      .maybeSingle().then((r) => r, () => ({ data: null }));
    if (cur) {
      const newCost = weightedAverageCost({
        existingQty: Math.max(0, (cur.stock_quantity ?? 0) - quantity),
        existingCostPaise: cur.cost_price_paise ?? 0,
        receivedQty: quantity, receivedUnitCostPaise: unitCost,
      });
      const costResult = await supabase.from("products").update({ cost_price_paise: newCost })
        .eq("id", productId).eq("org_id", org.orgId).select("id")
        .then((r) => r, () => ({ data: null, error: { message: "cost update failed" } }));
      if (writeFailure(costResult, "cost price")) stockUpdated = false;
    }
  }
  if (warehouseId && productId) {
    const { data: row } = await supabase.from("warehouse_stock")
      .select("quantity").eq("org_id", org.orgId)
      .eq("warehouse_id", warehouseId).eq("product_id", productId)
      .maybeSingle().then((r) => r, () => ({ data: null }));
    const whResult = await supabase.from("warehouse_stock").upsert({
      org_id: org.orgId, warehouse_id: warehouseId, product_id: productId,
      quantity: (row?.quantity ?? 0) + quantity,
    }, { onConflict: "warehouse_id,product_id" }).select("id")
      .then((r) => r, () => ({ data: null, error: { message: "x" } }));
    if (writeFailure(whResult, "warehouse"))
      stockUpdated = false;
    else {
      // Warehouse sum is the truth for located products (audit D10):
      // re-derive the product total instead of trusting total+qty.
      const { data: rows } = await supabase.from("warehouse_stock")
        .select("quantity").eq("org_id", org.orgId).eq("product_id", productId)
        .then((r) => r, () => ({ data: null }));
      if (rows && rows.length > 0) {
        const total = rows.reduce((sum, r) => sum + r.quantity, 0);
        const fix = await supabase.from("products").update({ stock_quantity: total })
          .eq("id", productId).eq("org_id", org.orgId).select("id")
          .then((r) => r, () => ({ data: null, error: { message: "x" } }));
        if (writeFailure(fix, "total")) stockUpdated = false;
      }
    }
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
  let poNote = "";
  if (poId) {
    const poResult = await supabase.from("purchase_orders").update({ status: "received" })
      .eq("id", poId).eq("org_id", org.orgId).select("id");
    if (writeFailure(poResult, "po"))
      poNote = " The purchase order status could not be marked received.";
  }
  revalidatePath("/dashboard/inventory");
  redirect("/dashboard/inventory?done=" + encodeURIComponent(
    (stockUpdated
      ? `Received ${quantity} × ${productName} — stock updated.`
      : `Received ${quantity} × ${productName} — recorded only; stock ` +
        "levels did not change (pick a catalogue item to update stock).") + poNote));
}

/**
 * Move stock between two warehouses: decrements warehouse_stock at the
 * source and increments it at the destination, then logs the transfer.
 * products.stock_quantity is the cross-warehouse total, so it is
 * unchanged by a move. Refuses when the source holds less than qty.
 */
export async function transferStock(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) {
    redirect("/dashboard/inventory?error=" + encodeURIComponent(
      "Only owners, admins and managers can transfer stock."));
  }
  const supabase = await createClient();
  const productId = cleanText(formData.get("product_id"), 60);
  const qty = Math.max(1, Math.trunc(Number(formData.get("qty")) || 0));
  let fromId = cleanText(formData.get("from_warehouse_id"), 60);
  let toId = cleanText(formData.get("to_warehouse_id"), 60);
  const fail = (msg: string) =>
    redirect("/dashboard/inventory?error=" + encodeURIComponent(msg));
  if (!productId) fail("Pick an item to transfer.");
  // Older cached forms sent free-text locations; resolve them by name.
  const fromText = cleanText(formData.get("from_location"), 80);
  const toText = cleanText(formData.get("to_location"), 80);
  if ((!fromId && fromText) || (!toId && toText)) {
    const { data: whs } = await supabase.from("warehouses")
      .select("id, name").eq("org_id", org.orgId)
      .then((r) => r, () => ({ data: null }));
    const byName = (name: string) =>
      (whs ?? []).find((w) => w.name.toLowerCase() === name.toLowerCase())?.id ?? "";
    if (!fromId && fromText) fromId = byName(fromText);
    if (!toId && toText) toId = byName(toText);
  }
  if (!fromId || !toId) {
    fail("Pick a source and destination warehouse (add warehouses above first).");
  }
  if (fromId === toId) fail("Source and destination warehouse must differ.");
  const [{ data: product }, { data: warehouses }] = await Promise.all([
    supabase.from("products").select("id, name")
      .eq("id", productId).eq("org_id", org.orgId).maybeSingle(),
    supabase.from("warehouses").select("id, name")
      .eq("org_id", org.orgId).in("id", [fromId, toId])
      .then((r) => r, () => ({ data: null })),
  ]);
  if (!product) fail("That item is not in this workspace's catalogue.");
  const fromName = (warehouses ?? []).find((w) => w.id === fromId)?.name;
  const toName = (warehouses ?? []).find((w) => w.id === toId)?.name;
  if (!fromName || !toName) fail("Those warehouses are not in this workspace.");
  const stockAt = async (warehouseId: string) => {
    const { data, error } = await supabase.from("warehouse_stock")
      .select("quantity").eq("org_id", org.orgId)
      .eq("warehouse_id", warehouseId).eq("product_id", productId)
      .maybeSingle();
    return { qty: data?.quantity ?? 0, error };
  };
  const source = await stockAt(fromId);
  if (source.error) fail(HINT);
  if (source.qty < qty) {
    fail(`Only ${source.qty} × ${product!.name} at ${fromName} — ` +
      "set stock by location first, then transfer.");
  }
  const dest = await stockAt(toId);
  const fromResult = await supabase.from("warehouse_stock").upsert({
    org_id: org.orgId, warehouse_id: fromId, product_id: productId,
    quantity: source.qty - qty,
  }, { onConflict: "warehouse_id,product_id" }).select("id");
  if (writeFailure(fromResult, "from")) fail(HINT);
  const toResult = await supabase.from("warehouse_stock").upsert({
    org_id: org.orgId, warehouse_id: toId, product_id: productId,
    quantity: dest.qty + qty,
  }, { onConflict: "warehouse_id,product_id" }).select("id");
  if (writeFailure(toResult, "to")) {
    // Roll the source back so stock is never lost mid-transfer.
    const rolledBack = await supabase.from("warehouse_stock").upsert({
      org_id: org.orgId, warehouse_id: fromId, product_id: productId,
      quantity: source.qty,
    }, { onConflict: "warehouse_id,product_id" }).select("id")
      .then((r) => r, () => ({ data: null, error: { message: "x" } }));
    fail(writeFailure(rolledBack, "rollback")
      ? `Transfer failed midway and ${fromName} stock could NOT be restored — check both warehouses before retrying.`
      : HINT);
  }
  const { error } = await supabase.from("stock_transfers").insert({
    org_id: org.orgId, product_id: productId,
    from_location: fromName, to_location: toName, qty,
  });
  revalidatePath("/dashboard/inventory");
  redirect("/dashboard/inventory?done=" + encodeURIComponent(
    `Moved ${qty} × ${product!.name} from ${fromName} to ${toName}` +
    (error ? " (transfer log needs the groups_200 migration)." : ".")));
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
    encodeURIComponent(`Purchase order created (status: ordered — assign a supplier) for ${low.length} low-stock item(s).`));
}

/* ================= CAMPAIGNS: blocks, segments, A/B ================= */

export async function saveCampaignBlocks(campaignId: string, formData: FormData) {
  const org = await ctx();
  let blocks: CampaignBlock[] = [];
  try { blocks = JSON.parse(String(formData.get("blocks_json") ?? "[]")); } catch { /* keep empty */ }
  if (!Array.isArray(blocks) || blocks.length > 50) throw new Error("Invalid blocks.");
  const supabase = await createClient();
  const result = await supabase.from("campaigns").update({
    blocks,
    subject: cleanText(formData.get("subject"), 200) || null,
    subject_b: cleanText(formData.get("subject_b"), 200) || null,
    ab_split_percent: Math.min(90, Math.max(10, Number(formData.get("ab_split_percent")) || 50)),
    segment: {
      audience: ["leads", "contacts", "subscribers", "all"].includes(
        cleanText(formData.get("segment_audience"), 20))
        ? cleanText(formData.get("segment_audience"), 20) : "leads",
      source: cleanText(formData.get("segment_source"), 60),
      status: cleanText(formData.get("segment_status"), 60),
      min_score: Number(formData.get("segment_min_score")) || 0,
    },
  }).eq("id", campaignId).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not save the campaign");
  if (failure) redirect(`/dashboard/campaigns/${campaignId}?error=` + encodeURIComponent(
    result.error ? HINT : `${failure} Nothing was saved.`));
  revalidatePath(`/dashboard/campaigns/${campaignId}`);
  redirect(`/dashboard/campaigns/${campaignId}?done=` + encodeURIComponent("Campaign saved."));
}

/** Real A/B split send to the segment (leads), suppression-checked.
 *  Core lives in lib/campaign-send.ts, shared with the Urbis
 *  campaigns.send tool — one consent filter, one claim-then-send. */
export async function sendCampaign(campaignId: string) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  const result = await sendCampaignCore(supabase, {
    orgId: org.orgId, orgName: org.orgName, campaignId,
  });
  if (!result.ok) {
    if (result.code === "not_found") redirect("/dashboard/campaigns");
    redirect(`/dashboard/campaigns/${campaignId}?error=` +
      encodeURIComponent(result.error));
  }
  await emitSafe(supabase, {
    orgId: org.orgId, eventType: "campaign.sent",
    aggregateType: "campaign", aggregateId: campaignId,
    actorId: org.userId,
    idempotencyKey: `campaign-sent:${campaignId}`,
    payload: { sent: result.sent, audience: result.audience },
  });
  revalidatePath(`/dashboard/campaigns/${campaignId}`);
  redirect(`/dashboard/campaigns/${campaignId}?done=` +
    encodeURIComponent(result.remaining > 0
      ? `Sent this chunk to ${result.sent} recipient(s); ${result.remaining} still queued — press Send again to continue (nobody gets it twice).`
      : `Sent to ${result.sent} recipient(s).`));
}

/* ================= WHATSAPP: inbox ================= */

export async function replyWhatsApp(formData: FormData) {
  const org = await ctx();
  const phone = normalizePhone(cleanText(formData.get("phone"), 20));
  const body = cleanText(formData.get("body"), 4000);
  if (!phone || !body) redirect("/dashboard/whatsapp?error=" + encodeURIComponent("Phone and message required."));
  const supabase = await createClient();
  if (await isDoNotContact(supabase, org.orgId, { phone })) {
    redirect("/dashboard/whatsapp?error=" + encodeURIComponent(
      "This person is marked Do not contact — message not sent."));
  }
  const res = await sendWhatsApp({ to: phone, body });
  await supabase.from("whatsapp_messages").insert({
    org_id: org.orgId, direction: "outbound", to_phone: phone, body,
    status: res.ok ? "sent" : "queued",
    provider_message_id: res.providerId ?? null,
  });
  const convResult = await supabase.from("whatsapp_conversations").upsert({
    org_id: org.orgId, phone, status: "open",
    assignee_id: org.userId, last_message_at: new Date().toISOString(),
  }, { onConflict: "org_id,phone" }).select("id")
    .then((r) => r, () => ({ data: null, error: { message: "x" } }));
  const convNote = writeFailure(convResult, "conversation")
    ? " The conversation thread could not be updated in the inbox."
    : "";
  revalidatePath("/dashboard/whatsapp");
  redirect(`/dashboard/whatsapp?phone=${phone}&done=` +
    encodeURIComponent((res.ok ? "Message sent." : "Saved as queued — connect WhatsApp keys to deliver.") + convNote));
}

export async function setConversationState(formData: FormData) {
  const org = await ctx();
  const phone = normalizePhone(cleanText(formData.get("phone"), 20));
  if (!phone) redirect("/dashboard/whatsapp?error=" + encodeURIComponent("Phone required."));
  const supabase = await createClient();
  // Blank assignee/labels keep the saved values — resolving a chat
  // must not silently reassign it to whoever clicked.
  const { data: current } = await supabase.from("whatsapp_conversations")
    .select("status, assignee_id, labels")
    .eq("org_id", org.orgId).eq("phone", phone).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const statusRaw = cleanText(formData.get("status"), 20);
  const assigneeId = cleanText(formData.get("assignee_id"), 60) ||
    current?.assignee_id || org.userId;
  if (assigneeId !== org.userId) {
    const { data: member } = await supabase.from("organization_members")
      .select("profile_id").eq("org_id", org.orgId).eq("profile_id", assigneeId)
      .maybeSingle();
    if (!member)
      redirect(`/dashboard/whatsapp?phone=${phone}&error=` + encodeURIComponent(
        "That assignee is not a member of this workspace. Conversation not updated."));
  }
  const result = await supabase.from("whatsapp_conversations").upsert({
    org_id: org.orgId, phone,
    status: statusRaw === "resolved" || statusRaw === "open"
      ? statusRaw : (current?.status ?? "open"),
    assignee_id: assigneeId,
    labels: cleanText(formData.get("labels"), 200) || current?.labels || null,
    last_message_at: new Date().toISOString(),
  }, { onConflict: "org_id,phone" }).select("id");
  const failure = writeFailure(result, "Conversation not updated");
  if (failure) redirect(`/dashboard/whatsapp?phone=${phone}&error=` + encodeURIComponent(
    `${failure} Nothing was changed.`));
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
  const result = await supabase.from("whatsapp_auto_replies").delete()
    .eq("id", cleanText(formData.get("rule_id"), 60)).eq("org_id", org.orgId)
    .select("id");
  const failure = writeFailure(result, "Could not delete the auto-reply");
  if (failure)
    redirect("/dashboard/whatsapp?error=" + encodeURIComponent(`${failure} The auto-reply was NOT deleted.`));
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
  if (!["open", "in_progress", "done"].includes(status))
    return { ok: false, error: `Unknown task status "${status}". Nothing was changed.` };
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
  let result = await supabase.from("tasks").update(update)
    .eq("id", taskId).eq("org_id", org.orgId).select("id")
    .then((r) => r, () => ({ data: null, error: { message: "x" } }));
  if (result.error && /percent_complete|column|schema cache|PGRST204|x/.test(result.error.message)) {
    result = await supabase.from("tasks").update({ status })
      .eq("id", taskId).eq("org_id", org.orgId).select("id");
  }
  const failure = writeFailure(result, "Could not move the task");
  if (failure) return { ok: false, error: `${failure} Nothing was changed.` };
  revalidatePath("/dashboard/projects");
  return { ok: true };
}

export async function approveTimeEntry(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const supabase = await createClient();
  const decision = formData.get("decision") === "rejected" ? "rejected" : "approved";
  // No self-approval, pending-only (Phase 3-B one-engine rules).
  const { data: entry } = await supabase.from("time_entries")
    .select("id, profile_id, approval_status")
    .eq("id", cleanText(formData.get("entry_id"), 60)).eq("org_id", org.orgId)
    .maybeSingle().then((r) => r, () => ({ data: null }));
  if (!entry)
    redirect("/dashboard/projects?error=" + encodeURIComponent("Time entry not found — nothing was updated."));
  if (decision === "approved" && entry!.profile_id === org.userId)
    redirect("/dashboard/projects?error=" + encodeURIComponent(
      "You cannot approve your own timesheet — another manager must decide it. Nothing was changed."));
  const { data: updated, error } = await supabase.from("time_entries")
    .update({ approval_status: decision })
    .eq("id", cleanText(formData.get("entry_id"), 60)).eq("org_id", org.orgId)
    .eq("approval_status", "pending")
    .select("id");
  if (error) redirect("/dashboard/projects?error=" + encodeURIComponent(
    `Timesheet not updated: ${error.message}`));
  if (!updated || updated.length === 0) {
    redirect("/dashboard/projects?error=" + encodeURIComponent("Time entry is no longer pending — nothing was updated."));
  }
  await closeApprovalMirror(supabase, {
    orgId: org.orgId, sourceType: "time_entry",
    sourceId: cleanText(formData.get("entry_id"), 60),
    decision: formData.get("decision") === "rejected" ? "rejected" : "approved",
    decidedBy: org.userId,
  });
  revalidatePath("/dashboard/projects");
  revalidatePath("/dashboard/approvals");
  redirect("/dashboard/projects?done=" + encodeURIComponent("Timesheet updated."));
}
