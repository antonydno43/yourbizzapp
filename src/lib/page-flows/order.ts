/**
 * Flow 2 — Online order from a public page.
 *
 * Pipeline (each step reported, partial failures never hidden):
 *   guard (honeypot/rate) -> validate -> idempotency claim ->
 *   re-price cart from Inventory (client prices are never trusted;
 *   sold-out / unpublished items reject the order) -> upsert Contact
 *   by phone/email -> deduct stock (optimistic-lock updates) ->
 *   POS order (+ KOT for dine-in, reusing pos_orders.kot_number /
 *   status 'kot_sent') -> Books invoice with GST (per-item rate ->
 *   org Books config -> POS 5% default; composition scheme = 0%) ->
 *   payment state -> customer confirmation + invoice (portal link)
 *   and owner alert emails, all audited in email_logs.
 *
 * Payment honesty: an order is never marked paid here. COD/cash/card
 * = unpaid; UPI/Razorpay with keys configured creates a Razorpay
 * payment link for the invoice and stays 'pending' until the existing
 * Razorpay webhook confirms; without keys it stays 'unpaid' and the
 * customer email says payment is due on pickup/delivery.
 *
 * Double submit: same idempotencyKey returns the original order
 * (page_flow_submissions claim + pos_orders unique index backstop).
 */

import {
  StepLog, alertOwners, claimSubmission, cleanEmail, cleanText,
  consentError, createPortalLink, dashboardLinks, duplicateResult,
  escapeHtml, finishSubmission, formatINR, guardPublicSubmission,
  insertWithFallback, isMissingColumnError, isUniqueViolation,
  isValidEmail, loadOrgContext, normalizeGstin, normalizeIndianPhone,
  resolveBaseUrl, resolveGstRate, sendFlowEmail, upsertContact,
  type FlowEmail, type FlowOptions, type FlowResult,
  type PublicPayloadBase, type Svc,
} from "./common.ts";
import { loadSenderIdentity } from "../email-identity.ts";
import { normalizeDietaryTags } from "./menu.ts";
import { emitFlowEvents, flowEvent, flowEmitWarning } from "./emit.ts";

export type OrderType = "pickup" | "dine_in" | "delivery";
export type PaymentMethod = "cod" | "cash" | "card" | "upi" | "razorpay" | "khata";

export interface OrderCartItemInput {
  productId: string;
  qty: number;
  note?: string | null;
}

export interface OrderPayload extends PublicPayloadBase {
  name: string;
  phone: string;
  email: string;
  orderType: OrderType;
  /** Dine-in: pos_tables id, or a free-text table name. */
  tableId?: string | null;
  tableName?: string | null;
  deliveryAddress?: string | null;
  gstin?: string | null;
  notes?: string | null;
  paymentMethod?: PaymentMethod | null;
  items: OrderCartItemInput[];
}

export interface PricedOrderItem {
  productId: string;
  name: string;
  qty: number;
  unitPricePaise: number;
  lineTotalPaise: number;
  gstRatePercent: number;
  dietaryTags: string[];
  note: string | null;
}

export interface OrderData {
  orderNumber: string;
  orderType: OrderType;
  paymentMethod: PaymentMethod;
  paymentStatus: "unpaid" | "pending" | "paid";
  paymentLinkUrl: string | null;
  kotNumber: string | null;
  tableName: string | null;
  items: PricedOrderItem[];
  subtotalPaise: number;
  taxPaise: number;
  totalPaise: number;
  /** Effective GST % on the invoice (weighted when items differ). */
  taxPercent: number;
  invoiceNumber: string | null;
  idempotencyKey: string;
}

export interface OrderOptions extends FlowOptions {
  /** GST % override for every item (else product/org/POS default). */
  gstRatePercent?: number | null;
}

const ORDER_TYPES: OrderType[] = ["pickup", "dine_in", "delivery"];
const PAYMENT_METHODS: PaymentMethod[] =
  ["cod", "cash", "card", "upi", "razorpay", "khata"];

/** Pure validation; returns field errors (empty object = valid). */
export function validateOrderPayload(
  payload: OrderPayload
): Record<string, string> {
  const fields: Record<string, string> = {};
  if (!cleanText(payload.name, 120)) fields.name = "Please add your name.";
  if (!normalizeIndianPhone(payload.phone)) {
    fields.phone = "Please add a valid 10-digit mobile number.";
  }
  if (!isValidEmail(cleanEmail(payload.email))) {
    fields.email = "Please add a valid email for your confirmation and invoice.";
  }
  if (!ORDER_TYPES.includes(payload.orderType)) {
    fields.orderType = "Please choose pickup, dine-in or delivery.";
  }
  if (payload.orderType === "dine_in" &&
      !cleanText(payload.tableId, 60) && !cleanText(payload.tableName, 40)) {
    fields.table = "Please add your table number for dine-in.";
  }
  if (payload.orderType === "delivery" &&
      cleanText(payload.deliveryAddress, 500).length < 10) {
    fields.deliveryAddress = "Please add your full delivery address.";
  }
  if (cleanText(payload.gstin, 15) && !normalizeGstin(payload.gstin)) {
    fields.gstin = "That GSTIN does not look valid (15 characters).";
  }
  if (payload.paymentMethod &&
      !PAYMENT_METHODS.includes(payload.paymentMethod)) {
    fields.paymentMethod = "Please choose a payment method.";
  }
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (!items.length) fields.items = "Your cart is empty.";
  if (items.length > 50) fields.items = "Too many different items in one order.";
  for (const item of items) {
    if (!cleanText(item?.productId, 60)) {
      fields.items = "One cart item is missing its product reference.";
      break;
    }
    const qty = Number(item.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 50) {
      fields.items = "Item quantities must be between 1 and 50.";
      break;
    }
  }
  return fields;
}

function newOrderNumber(): string {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const suffix = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `ORD-${stamp}-${suffix}`;
}

/** Deduct stock with an optimistic lock (compare-and-swap on the
 *  quantity just read) so two simultaneous orders cannot oversell or
 *  lose each other's deduction. Retries a few times on contention. */
async function deductStock(
  svc: Svc, orgId: string, productId: string, qty: number
): Promise<{ ok: boolean; detail: string }> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data: product } = await svc.from("products")
      .select("stock_quantity").eq("id", productId).eq("org_id", orgId)
      .maybeSingle().then((r) => r, () => ({ data: null }));
    if (!product) return { ok: false, detail: "product not found" };
    const current = Number((product as { stock_quantity: number }).stock_quantity ?? 0);
    if (current < qty) {
      return { ok: false, detail: `only ${current} left in stock` };
    }
    const { data: updated, error } = await svc.from("products")
      .update({ stock_quantity: current - qty })
      .eq("id", productId).eq("org_id", orgId)
      .eq("stock_quantity", current)
      .select("id").maybeSingle()
      .then((r) => r, () => ({ data: null, error: { message: "update failed" } }));
    if (updated) return { ok: true, detail: `${current} -> ${current - qty}` };
    if (error) return { ok: false, detail: error.message ?? "stock update failed" };
    // Lost the race; re-read and retry.
  }
  return { ok: false, detail: "stock changed repeatedly under contention" };
}

async function restoreStock(
  svc: Svc, orgId: string, productId: string, qty: number
): Promise<boolean> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data: product } = await svc.from("products")
      .select("stock_quantity").eq("id", productId).eq("org_id", orgId)
      .maybeSingle().then((r) => r, () => ({ data: null }));
    if (!product) return false;
    const current = Number((product as { stock_quantity: number }).stock_quantity ?? 0);
    const { data: updated } = await svc.from("products")
      .update({ stock_quantity: current + qty })
      .eq("id", productId).eq("org_id", orgId)
      .eq("stock_quantity", current)
      .select("id").maybeSingle().then((r) => r, () => ({ data: null }));
    if (updated) return true;
  }
  return false;
}

interface ProductRow {
  id: string; name: string; price_paise: number; stock_quantity: number;
  active: boolean; gst_rate?: number | string | null;
  dietary_tags?: unknown; menu_published?: boolean | null;
}

async function loadCartProducts(
  svc: Svc, orgId: string, ids: string[]
): Promise<{ rows: ProductRow[]; menuColumnsMissing: boolean }> {
  const full = await svc.from("products")
    .select("id, name, price_paise, stock_quantity, active, gst_rate, dietary_tags, menu_published")
    .eq("org_id", orgId).in("id", ids)
    .then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
  if (full.data) return { rows: full.data as ProductRow[], menuColumnsMissing: false };
  if (isMissingColumnError(full.error as never)) {
    const basic = await svc.from("products")
      .select("id, name, price_paise, stock_quantity, active")
      .eq("org_id", orgId).in("id", ids)
      .then((r) => r, () => ({ data: null }));
    return { rows: (basic.data as ProductRow[] | null) ?? [], menuColumnsMissing: true };
  }
  return { rows: [], menuColumnsMissing: false };
}

/** Razorpay payment link for the invoice (same API the Books
 *  "email invoice" action uses). Null when unconfigured/failed. */
async function createPaymentLink(input: {
  amountPaise: number; description: string;
  customerName: string; customerEmail: string; customerPhone: string;
  orgId: string; invoiceId: string; invoiceNumber: string;
}): Promise<{ url: string; id: string | null } | null> {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret || input.amountPaise <= 0) return null;
  try {
    const res = await fetch("https://api.razorpay.com/v1/payment_links", {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        amount: input.amountPaise, currency: "INR",
        description: input.description,
        customer: {
          name: input.customerName, email: input.customerEmail,
          contact: input.customerPhone,
        },
        notify: { sms: false, email: false }, reminder_enable: true,
        notes: {
          org_id: input.orgId, invoice_id: input.invoiceId,
          invoice_number: input.invoiceNumber,
        },
      }),
      signal: AbortSignal.timeout(10000),
    });
    const json = (await res.json().catch(() => ({}))) as
      { id?: string; short_url?: string };
    if (res.ok && json.short_url) return { url: json.short_url, id: json.id ?? null };
    return null;
  } catch {
    return null;
  }
}

export async function submitOrder(
  svc: Svc,
  orgId: string,
  payload: OrderPayload,
  options?: OrderOptions
): Promise<FlowResult<OrderData>> {
  const log = new StepLog();
  const emails: FlowEmail[] = [];
  const ids: Record<string, string | null> = {
    contact_id: null, pos_order_id: null, invoice_id: null, table_id: null,
  };
  const links: Record<string, string | null> = {};

  const fail = async (
    code: string, message: string,
    fields?: Record<string, string>, submissionId?: string | null
  ): Promise<FlowResult<OrderData>> => {
    await finishSubmission(svc, submissionId ?? null, {
      status: "failed", ids, links, steps: log.steps, emails, error: message,
    });
    return {
      ok: false, submissionId: submissionId ?? null, ids, links, emails,
      steps: log.steps, error: { code, message, ...(fields ? { fields } : {}) },
    };
  };

  // 1) Bot / rate guard (caller may fake-succeed for bots).
  const guard = await guardPublicSubmission(svc, {
    orgId, flow: "order", pageId: payload.pageId,
    honeypot: payload.honeypot, startedAt: payload.startedAt,
    rateLimit: options?.rateLimit,
  });
  if (guard.bot) {
    return { ok: false, bot: true, submissionId: null, ids, links, emails,
      steps: log.steps,
      error: { code: "rejected", message: "Submission rejected." } };
  }
  if (guard.rateLimited) {
    return fail("rate",
      "You've placed a few orders already — please wait a little while, or contact us directly.");
  }
  const consent = consentError(payload, options);
  if (consent) return fail("consent", consent, { consent });

  // 2) Validate before claiming, so fixing a field can reuse the key.
  const fieldErrors = validateOrderPayload(payload);
  if (Object.keys(fieldErrors).length) {
    return fail("validation", "Please check the highlighted fields.", fieldErrors);
  }
  const name = cleanText(payload.name, 120);
  const phone = normalizeIndianPhone(payload.phone)!;
  const email = cleanEmail(payload.email);
  const gstin = payload.gstin ? normalizeGstin(payload.gstin) : null;
  const paymentMethod: PaymentMethod = payload.paymentMethod ?? "cod";
  const notes = cleanText(payload.notes, 1000) || null;
  const deliveryAddress = payload.orderType === "delivery"
    ? cleanText(payload.deliveryAddress, 500) : null;

  // Merge duplicate cart lines for the same product.
  const cart = new Map<string, { qty: number; note: string | null }>();
  for (const item of payload.items) {
    const productId = cleanText(item.productId, 60);
    const existing = cart.get(productId);
    cart.set(productId, {
      qty: (existing?.qty ?? 0) + Number(item.qty),
      note: cleanText(item.note, 200) || existing?.note || null,
    });
  }

  // 3) Idempotency claim.
  const claim = await claimSubmission(svc, {
    orgId, flow: "order", pageId: payload.pageId,
    idempotencyKey: payload.idempotencyKey,
    payloadSummary: {
      ...(payload.isTest ? { is_test: true } : {}),
      name, email, phone: phone.e164, order_type: payload.orderType,
      payment_method: paymentMethod, consent: payload.consent ?? null,
      items: [...cart.entries()].map(([product_id, v]) => ({ product_id, qty: v.qty })),
    },
  });
  if (claim.duplicate) {
    const existingOrderId = claim.duplicate.ids.pos_order_id;
    let data: OrderData | undefined;
    if (existingOrderId) {
      const { data: order } = await svc.from("pos_orders")
        .select("order_number, order_type, payment_status, items, subtotal_paise, tax_paise, total_paise, kot_number, table_name")
        .eq("id", existingOrderId).eq("org_id", orgId).maybeSingle()
        .then((r) => r, () => ({ data: null }));
      if (order) {
        const o = order as Record<string, unknown>;
        data = {
          orderNumber: String(o.order_number ?? existingOrderId.slice(0, 8)),
          orderType: (o.order_type as OrderType) ?? payload.orderType,
          paymentMethod,
          paymentStatus: (o.payment_status as OrderData["paymentStatus"]) ?? "unpaid",
          paymentLinkUrl: null,
          kotNumber: (o.kot_number as string) ?? null,
          tableName: (o.table_name as string) ?? null,
          items: [],
          subtotalPaise: Number(o.subtotal_paise ?? 0),
          taxPaise: Number(o.tax_paise ?? 0),
          totalPaise: Number(o.total_paise ?? 0),
          taxPercent: Number(o.subtotal_paise ?? 0) > 0
            ? Math.round((Number(o.tax_paise ?? 0) / Number(o.subtotal_paise)) * 10000) / 100
            : 0,
          invoiceNumber: null,
          idempotencyKey: claim.idempotencyKey,
        };
      }
    }
    return duplicateResult(claim, data);
  }
  if (claim.tableMissing) {
    log.skip("submission_record",
      "page_flow_submissions not migrated yet; QA record + hard idempotency unavailable (20261219200000).");
  } else {
    log.ok("submission_record", claim.clientKeySupplied
      ? "Idempotency key claimed."
      : "No client idempotency key supplied; generated one (double-submit protection needs the form to send a stable key).");
  }

  const org = await loadOrgContext(svc, orgId);
  if (!org) {
    log.fail("org_lookup", "Workspace not found.");
    return fail("unavailable", "This page is unavailable right now.",
      undefined, claim.submissionId);
  }

  // 4) Re-price from Inventory; reject unknown/unpublished/sold-out.
  const { rows: products, menuColumnsMissing } =
    await loadCartProducts(svc, orgId, [...cart.keys()]);
  if (menuColumnsMissing) {
    log.skip("menu_columns",
      "Menu columns not migrated yet; pricing from base product fields.");
  }
  const byId = new Map(products.map((p) => [String(p.id), p]));
  const priced: PricedOrderItem[] = [];
  const problems: string[] = [];
  for (const [productId, line] of cart) {
    const product = byId.get(productId);
    if (!product || product.active === false || product.menu_published === false) {
      problems.push("an item that is no longer on the menu");
      continue;
    }
    if (Number(product.stock_quantity ?? 0) < line.qty) {
      problems.push(
        `${product.name} (only ${Math.max(0, Number(product.stock_quantity ?? 0))} left)`);
      continue;
    }
    const unitPricePaise = Math.max(0, Number(product.price_paise ?? 0));
    priced.push({
      productId, name: String(product.name), qty: line.qty,
      unitPricePaise, lineTotalPaise: unitPricePaise * line.qty,
      gstRatePercent: resolveGstRate({
        override: options?.gstRatePercent,
        compositionScheme: org.compositionScheme,
        productRate: product.gst_rate == null ? null : Number(product.gst_rate),
        orgRate: org.configuredGstRate,
      }),
      dietaryTags: normalizeDietaryTags(product.dietary_tags),
      note: line.note,
    });
  }
  if (problems.length) {
    log.fail("cart_pricing", `Unavailable: ${problems.join(", ")}.`);
    return fail("sold_out",
      `Sorry, ${problems.join(", ")} — please update your cart and try again.`,
      { items: problems.join(", ") }, claim.submissionId);
  }
  const subtotalPaise = priced.reduce((s, i) => s + i.lineTotalPaise, 0);
  const taxPaise = priced.reduce(
    (s, i) => s + Math.round((i.lineTotalPaise * i.gstRatePercent) / 100), 0);
  const totalPaise = subtotalPaise + taxPaise;
  const taxPercent = subtotalPaise > 0
    ? Math.round((taxPaise / subtotalPaise) * 10000) / 100 : 0;
  log.ok("cart_pricing",
    `Re-priced ${priced.length} item(s) from Inventory; subtotal ${formatINR(subtotalPaise)}, GST ${formatINR(taxPaise)}, total ${formatINR(totalPaise)}.`);

  // 5) Contact upsert.
  const contact = await upsertContact(svc, orgId, {
    name, email, phone: phone.e164,
    lifecycleStage: "customer", upgradeStageTo: "customer",
  });
  ids.contact_id = contact.id;
  if (contact.id) {
    links.contact = dashboardLinks.contact(contact.id);
    log.ok("contact_upsert", contact.created
      ? "New contact created."
      : `Matched existing contact by ${contact.matchedBy}.`);
  } else {
    log.fail("contact_upsert", contact.error ?? "contact could not be saved");
  }
  if (payload.consent === true && email) {
    await svc.from("email_suppressions").delete()
      .eq("org_id", orgId).ilike("email", email.replace(/[%_\\]/g, "\\$&"))
      .then(() => undefined, () => undefined);
    log.ok("consent", "Marketing consent recorded; prior opt-out cleared.");
  }

  // 6) Table resolution for dine-in.
  let tableId: string | null = null;
  let tableName: string | null = null;
  if (payload.orderType === "dine_in") {
    const wantedId = cleanText(payload.tableId, 60) || null;
    const wantedName = cleanText(payload.tableName, 40) || null;
    const query = svc.from("pos_tables").select("id, name, status")
      .eq("org_id", orgId);
    const { data: table } = await (wantedId
      ? query.eq("id", wantedId)
      : query.ilike("name", wantedName!.replace(/[%_\\]/g, "\\$&")))
      .limit(1).maybeSingle().then((r) => r, () => ({ data: null }));
    if (table) {
      tableId = String((table as { id: string }).id);
      tableName = String((table as { name: string }).name);
      log.ok("table_lookup", `Table ${tableName}.`);
    } else if (wantedName) {
      tableName = wantedName;
      log.skip("table_lookup",
        `Table "${wantedName}" is not in POS tables; order carries the name only.`);
    } else {
      log.fail("table_lookup", "Chosen table was not found.");
      return fail("validation", "That table could not be found — please check the table number.",
        { table: "Table not found." }, claim.submissionId);
    }
    ids.table_id = tableId;
  }

  // 7) Deduct stock first (guarded), so a failed order can restore it
  //    and a sold-out race rejects before any order record exists.
  const deducted: { productId: string; qty: number; name: string }[] = [];
  for (const item of priced) {
    const result = await deductStock(svc, orgId, item.productId, item.qty);
    if (!result.ok) {
      for (const done of deducted) {
        await restoreStock(svc, orgId, done.productId, done.qty);
      }
      log.fail("stock_deduct", `${item.name}: ${result.detail}. Deducted stock restored.`);
      return fail("sold_out",
        `Sorry, ${item.name} just sold out — please update your cart and try again.`,
        { items: item.name }, claim.submissionId);
    }
    deducted.push({ productId: item.productId, qty: item.qty, name: item.name });
  }
  log.ok("stock_deduct",
    `Deducted stock for ${deducted.length} item(s). (warehouse_stock rows are not adjusted; products.stock_quantity is the total.)`);

  // 8) POS order (+ KOT for dine-in).
  const orderNumber = newOrderNumber();
  const kotNumber = payload.orderType === "dine_in"
    ? `KOT-${orderNumber.slice(-6)}` : null;
  const itemsJson = priced.map((i) => ({
    product_id: i.productId, name: i.name, qty: i.qty,
    price_paise: i.unitPricePaise,
    ...(i.note ? { note: i.note } : {}),
  }));
  const orderRow: Record<string, unknown> = {
    org_id: orgId,
    table_id: tableId,
    table_name: tableName ?? (payload.orderType === "delivery" ? "Delivery" : "Pickup"),
    customer_name: name,
    items: itemsJson,
    status: payload.orderType === "dine_in" ? "kot_sent" : "open",
    kot_number: kotNumber,
    subtotal_paise: subtotalPaise,
    discount_paise: 0,
    tax_paise: taxPaise,
    total_paise: totalPaise,
    // payment_mode stays null until money is actually taken (POS
    // settle sets it); payment_status carries the honest state.
    payment_mode: null,
    idempotency_key: claim.idempotencyKey,
    order_number: orderNumber,
    source: "website",
    order_type: payload.orderType,
    contact_id: contact.id,
    payment_status: "unpaid",
    customer_phone: phone.e164,
    customer_email: email,
    delivery_address: deliveryAddress,
    notes,
  };
  const legacyOrderRow = { ...orderRow };
  for (const key of ["idempotency_key", "order_number", "source", "order_type",
    "contact_id", "payment_status", "customer_phone", "customer_email",
    "delivery_address", "notes"]) delete legacyOrderRow[key];

  let orderInsert = await insertWithFallback(
    svc, "pos_orders", [orderRow, legacyOrderRow]);
  // Order-number collision: regenerate once with the full row.
  if (!orderInsert.data && isUniqueViolation(orderInsert.error) &&
      /order_number/.test(String(orderInsert.error?.message ?? ""))) {
    orderRow.order_number = newOrderNumber();
    orderInsert = await insertWithFallback(svc, "pos_orders", [orderRow]);
  }
  if (!orderInsert.data) {
    // Unique idempotency backstop: a concurrent submit won the race.
    if (isUniqueViolation(orderInsert.error) && claim.clientKeySupplied) {
      const { data: existing } = await svc.from("pos_orders")
        .select("id, order_number, total_paise")
        .eq("org_id", orgId).eq("idempotency_key", claim.idempotencyKey)
        .maybeSingle().then((r) => r, () => ({ data: null }));
      if (existing) {
        for (const done of deducted) {
          await restoreStock(svc, orgId, done.productId, done.qty);
        }
        ids.pos_order_id = String((existing as { id: string }).id);
        links.pos_order = dashboardLinks.posOrder(ids.pos_order_id);
        log.ok("idempotency",
          "Concurrent duplicate submit; returning the original order, stock restored.");
        await finishSubmission(svc, claim.submissionId, {
          status: "partial", ids, links, steps: log.steps, emails,
        });
        return {
          ok: true, duplicate: true, submissionId: claim.submissionId,
          ids, links, emails, steps: log.steps,
          data: {
            orderNumber: String((existing as { order_number?: string }).order_number ?? orderNumber),
            orderType: payload.orderType, paymentMethod,
            paymentStatus: "unpaid", paymentLinkUrl: null,
            kotNumber, tableName, items: priced,
            subtotalPaise, taxPaise, totalPaise, taxPercent,
            invoiceNumber: null, idempotencyKey: claim.idempotencyKey,
          },
        };
      }
    }
    for (const done of deducted) {
      await restoreStock(svc, orgId, done.productId, done.qty);
    }
    log.fail("pos_order", orderInsert.error?.message ?? "POS order insert failed");
    return fail("unavailable",
      "Sorry, we couldn't place your order just now. Please try again in a moment.",
      undefined, claim.submissionId);
  }
  const posOrderId = String(orderInsert.data.id);
  ids.pos_order_id = posOrderId;
  links.pos_order = dashboardLinks.posOrder(posOrderId);
  const finalOrderNumber = orderInsert.variant === 0
    ? String(orderRow.order_number) : posOrderId.slice(0, 8).toUpperCase();
  log.ok("pos_order", orderInsert.variant === 0
    ? `POS order ${finalOrderNumber} created (${payload.orderType}).`
    : "POS order created without online-order columns (migration 20261219200000 pending); order number is the record id prefix.");
  if (kotNumber) log.ok("kot", `KOT ${kotNumber} sent to kitchen for table ${tableName}.`);
  if (tableId) {
    const { error } = await svc.from("pos_tables")
      .update({ status: "occupied" }).eq("id", tableId).eq("org_id", orgId)
      .then((r) => r, () => ({ error: { message: "update failed" } }));
    if (error) log.fail("table_occupied", error.message ?? "could not mark table occupied");
    else log.ok("table_occupied", `Table ${tableName} marked occupied.`);
  }

  // 9) Books invoice with GST.
  let invoiceId: string | null = null;
  let invoiceNumber: string | null = null;
  {
    const { count } = await svc.from("invoices")
      .select("id", { count: "exact", head: true }).eq("org_id", orgId)
      .then((r) => r, () => ({ count: null }));
    let attempt = 0;
    while (attempt < 5 && !invoiceId) {
      const number = `INV-${String((count ?? 0) + 1 + attempt).padStart(4, "0")}`;
      const row: Record<string, unknown> = {
        org_id: orgId,
        contact_id: contact.id,
        number,
        customer_name: name,
        customer_email: email,
        status: "sent",
        subtotal_paise: subtotalPaise,
        tax_percent: taxPercent,
        tax_paise: taxPaise,
        total_paise: totalPaise,
        amount_paid_paise: 0,
        due_date: new Date().toISOString().slice(0, 10),
        notes: `Online order ${finalOrderNumber} (${payload.orderType.replace("_", "-")})` +
          (notes ? ` — ${notes}` : ""),
        customer_gstin: gstin,
      };
      const legacy = { ...row };
      delete legacy.customer_gstin;
      const inserted = await insertWithFallback(svc, "invoices", [row, legacy]);
      if (inserted.data) {
        invoiceId = String(inserted.data.id);
        invoiceNumber = number;
      } else if (isUniqueViolation(inserted.error)) {
        attempt++;
      } else {
        log.fail("books_invoice", inserted.error?.message ?? "invoice insert failed");
        break;
      }
    }
    if (invoiceId) {
      ids.invoice_id = invoiceId;
      links.invoice = dashboardLinks.invoice(invoiceId);
      const itemRows = priced.map((i) => ({
        invoice_id: invoiceId, product_id: i.productId,
        description: i.name, qty: i.qty,
        unit_price_paise: i.unitPricePaise, gst_rate: i.gstRatePercent,
      }));
      const { error: itemsError } = await svc.from("invoice_items")
        .insert(itemRows).then((r) => r, () => ({ error: { message: "insert failed" } }));
      if (itemsError && isMissingColumnError(itemsError as never)) {
        const { error: retryError } = await svc.from("invoice_items")
          .insert(itemRows.map(({ gst_rate: _g, ...rest }) => rest))
          .then((r) => r, () => ({ error: { message: "insert failed" } }));
        if (retryError) log.fail("invoice_items", retryError.message ?? "items failed");
        else log.ok("invoice_items", "Invoice items saved (without per-item GST column).");
      } else if (itemsError) {
        log.fail("invoice_items", itemsError.message ?? "items failed");
      } else {
        log.ok("invoice_items", `${itemRows.length} invoice item(s) saved.`);
      }
      log.ok("books_invoice",
        `Invoice ${invoiceNumber} created; GST ${taxPercent}% (${formatINR(taxPaise)})` +
        (org.compositionScheme ? " — composition scheme, no GST charged." : "."));
      // Link invoice back onto the POS order when the column exists.
      await svc.from("pos_orders").update({ invoice_id: invoiceId })
        .eq("id", posOrderId).eq("org_id", orgId)
        .then(() => undefined, () => undefined);
    } else if (!log.steps.some((s) => s.step === "books_invoice")) {
      log.fail("books_invoice", "Invoice number kept colliding; invoice not created.");
    }
  }

  // 10) Payment state.
  let paymentStatus: OrderData["paymentStatus"] = "unpaid";
  let paymentLinkUrl: string | null = null;
  if (paymentMethod === "upi" || paymentMethod === "razorpay") {
    if (invoiceId && invoiceNumber) {
      const link = await createPaymentLink({
        amountPaise: totalPaise,
        description: `Order ${finalOrderNumber} at ${org.businessName}`,
        customerName: name, customerEmail: email,
        customerPhone: phone.e164,
        orgId, invoiceId, invoiceNumber,
      });
      if (link) {
        paymentLinkUrl = link.url;
        paymentStatus = "pending";
        await svc.from("invoices").update({
          payment_link_id: link.id, payment_link_url: link.url,
        }).eq("id", invoiceId).eq("org_id", orgId)
          .then(() => undefined, () => undefined);
        log.ok("payment",
          "Razorpay payment link created; order stays pending until the payment webhook confirms.");
      } else {
        log.skip("payment",
          "Razorpay is not configured (or link creation failed); order is unpaid — collect payment on pickup/delivery.");
      }
    } else {
      log.skip("payment", "No invoice, so no payment link; order is unpaid.");
    }
  } else {
    log.ok("payment",
      `${paymentMethod.toUpperCase()} chosen; order is unpaid until payment is collected.`);
  }
  if (paymentStatus !== "unpaid") {
    await svc.from("pos_orders").update({ payment_status: paymentStatus })
      .eq("id", posOrderId).eq("org_id", orgId)
      .then(() => undefined, () => undefined);
  }

  // 11) Emails: customer confirmation + invoice, owner alert.
  const baseUrl = await resolveBaseUrl(options);
  const portalLink = invoiceId
    ? await createPortalLink(svc, orgId, email, baseUrl) : null;
  if (invoiceId && !portalLink) {
    log.skip("invoice_link",
      baseUrl
        ? "Portal link could not be created; email carries the invoice summary only."
        : "No base URL known; email carries the invoice summary only (pass options.baseUrl).");
  } else if (portalLink) {
    log.ok("invoice_link", "Customer portal link created for invoice viewing.");
  }

  const itemLinesHtml = priced.map((i) =>
    `<tr><td style="padding:4px 0">${escapeHtml(i.name)} × ${i.qty}` +
    `${i.note ? ` <span style="color:#94a3b8">(${escapeHtml(i.note)})</span>` : ""}</td>` +
    `<td style="padding:4px 0;text-align:right">${formatINR(i.lineTotalPaise)}</td></tr>`
  ).join("");
  const fulfilment = payload.orderType === "dine_in"
    ? `Dine-in · Table ${tableName}`
    : payload.orderType === "delivery"
      ? `Delivery to ${deliveryAddress}`
      : "Pickup from the counter";
  const paymentLine = paymentStatus === "pending" && paymentLinkUrl
    ? `<p><a href="${escapeHtml(paymentLinkUrl)}" style="display:inline-block;background:#176b3a;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:600">Pay ${formatINR(totalPaise)} securely</a></p>`
    : `<p>Payment: <b>${formatINR(totalPaise)}</b> due ${payload.orderType === "delivery" ? "on delivery" : "at the counter"} (${paymentMethod.toUpperCase()}).</p>`;

  const sender = await loadSenderIdentity(svc, orgId,
    { pageId: payload.pageId });
  const business = sender.businessName;
  const customerEmail = await sendFlowEmail(svc, orgId, {
    kind: "order_confirmation",
    to: email,
    subject: `Order ${finalOrderNumber} confirmed — ${business}`,
    bodyHtml: `
      <p>Hi ${escapeHtml(name)}, thanks for ordering from <b>${escapeHtml(business)}</b>.</p>
      <p><b>Order ${escapeHtml(finalOrderNumber)}</b> · ${escapeHtml(fulfilment)}</p>
      <table style="width:100%;border-collapse:collapse">${itemLinesHtml}
        <tr><td style="padding:4px 0;color:#64748b">Subtotal</td>
            <td style="padding:4px 0;text-align:right">${formatINR(subtotalPaise)}</td></tr>
        <tr><td style="padding:4px 0;color:#64748b">GST (${taxPercent}%)</td>
            <td style="padding:4px 0;text-align:right">${formatINR(taxPaise)}</td></tr>
        <tr><td style="padding:6px 0;font-weight:700">Total</td>
            <td style="padding:6px 0;text-align:right;font-weight:700">${formatINR(totalPaise)}</td></tr>
      </table>
      ${invoiceNumber ? `<p>Invoice <b>${escapeHtml(invoiceNumber)}</b>${gstin ? ` · GSTIN ${escapeHtml(gstin)}` : ""}${portalLink ? ` — <a href="${escapeHtml(portalLink)}">view your invoice</a>` : ""}.</p>` : ""}
      ${paymentLine}
      ${notes ? `<p>Your note: ${escapeHtml(notes)}</p>` : ""}`,
    text: `Order ${finalOrderNumber} confirmed at ${business}. ${fulfilment}. ` +
      priced.map((i) => `${i.name} x${i.qty} ${formatINR(i.lineTotalPaise)}`).join(", ") +
      `. Total ${formatINR(totalPaise)} (incl. GST ${formatINR(taxPaise)}).` +
      (invoiceNumber ? ` Invoice ${invoiceNumber}.` : "") +
      (portalLink ? ` View invoice: ${portalLink}` : "") +
      (paymentLinkUrl ? ` Pay: ${paymentLinkUrl}` : ` Payment due ${payload.orderType === "delivery" ? "on delivery" : "at the counter"}.`),
    relatedType: "pos_order",
    relatedId: posOrderId,
    sender,
  });
  emails.push(customerEmail);
  if (customerEmail.status === "sent") log.ok("customer_email", `Confirmation sent to ${email}.`);
  else log.fail("customer_email", customerEmail.error ?? customerEmail.status);

  await alertOwners(svc, orgId, log, emails, {
    kind: "order_owner_alert",
    subject: `New online order ${finalOrderNumber} — ${formatINR(totalPaise)} (${payload.orderType.replace("_", "-")})`,
    bodyHtml: `
      <p><b>${escapeHtml(name)}</b> (${escapeHtml(phone.e164)}, ${escapeHtml(email)}) just ordered.</p>
      <p><b>Order ${escapeHtml(finalOrderNumber)}</b> · ${escapeHtml(fulfilment)}` +
      `${kotNumber ? ` · ${escapeHtml(kotNumber)}` : ""} · Payment ${paymentStatus} (${paymentMethod.toUpperCase()})</p>
      <table style="width:100%;border-collapse:collapse">${itemLinesHtml}</table>
      <p>Total <b>${formatINR(totalPaise)}</b> (GST ${formatINR(taxPaise)})` +
      `${invoiceNumber ? ` · Invoice ${escapeHtml(invoiceNumber)}` : " · Invoice could not be created — check Books"}</p>
      ${notes ? `<p>Customer note: ${escapeHtml(notes)}</p>` : ""}`,
    text: `New order ${finalOrderNumber} from ${name} (${phone.e164}). ${fulfilment}. Total ${formatINR(totalPaise)}, payment ${paymentStatus}.`,
    notifyTitle: `New online order ${finalOrderNumber}`,
    notifyBody: `${name} · ${formatINR(totalPaise)} · ${payload.orderType.replace("_", "-")}`,
    link: dashboardLinks.posOrder(posOrderId),
    relatedType: "pos_order",
    relatedId: posOrderId,
    sender: { ...sender, replyTo: email },
  });

  // Proper domain events via outbox (workflows/webhooks/timeline),
  // same as the POS/Books doors. Order is placed, not settled.
  const emitOutcome = await emitFlowEvents(svc, orgId, payload.isTest === true, [
    flowEvent("pos.order_created", "pos_order", posOrderId, {
      flow: "order", order_number: finalOrderNumber,
      order_type: payload.orderType, total_paise: totalPaise,
      payment_status: paymentStatus, contact_id: contact.id,
      email, phone: phone.e164, name,
    }),
    invoiceId ? flowEvent("invoice.created", "invoice", invoiceId, {
      flow: "order", number: invoiceNumber, total_paise: totalPaise,
      contact_id: contact.id,
    }) : null,
    contact.created && contact.id
      ? flowEvent("contact.created", "contact", contact.id, {
          flow: "order", email, phone: phone.e164, name,
        })
      : null,
  ]);
  if (emitOutcome.skippedTest)
    log.skip("domain_events", "QA/test submission — workflows/webhooks not fired.");
  else if (flowEmitWarning(emitOutcome))
    log.fail("domain_events", flowEmitWarning(emitOutcome)!);
  else if (emitOutcome.emitted)
    log.ok("domain_events", `${emitOutcome.emitted} domain event(s) emitted via outbox.`);

  const partial = log.hasFailures;
  await finishSubmission(svc, claim.submissionId, {
    status: partial ? "partial" : "completed",
    ids, links, steps: log.steps, emails,
  });

  return {
    ok: true,
    submissionId: claim.submissionId,
    ids, links, emails, steps: log.steps,
    data: {
      orderNumber: finalOrderNumber,
      orderType: payload.orderType,
      paymentMethod, paymentStatus, paymentLinkUrl,
      kotNumber, tableName, items: priced,
      subtotalPaise, taxPaise, totalPaise, taxPercent,
      invoiceNumber, idempotencyKey: claim.idempotencyKey,
    },
  };
}
