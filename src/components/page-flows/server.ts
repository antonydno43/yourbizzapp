/**
 * Server-only helpers for functional public-page blocks.
 *
 * IMPORTANT: import this only from server components / server actions
 * (page.tsx, actions.ts) — never from a client component.
 *
 * Flow logic lives in src/lib/page-flows/*.ts. loadFlow() resolves
 * each module's primary function by candidate export names and
 * yields null when a function is absent, so callers return an honest
 * "unavailable, please retry" error — never a fake success.
 *
 * Expected flow modules / exports (contract):
 *   menu.ts        getLiveMenu | liveMenu | menuFlow
 *   order.ts       submitOrder | orderFlow
 *   reservation.ts submitReservation | reservationFlow
 *   enquiry.ts     submitEnquiry | enquiryFlow
 *   catering.ts    submitCatering | cateringFlow
 *   support.ts     submitSupport | supportFlow, trackTicket | trackSupportTicket
 *   newsletter.ts  requestNewsletterSignup (double opt-in)
 *   reviews.ts     submitReview | reviewsFlow
 *   whatsapp.ts    whatsappLink | whatsappFlow
 *   analytics.ts   recordEvent | analyticsFlow
 *   qa.ts          listSubmissions, runTests, deleteTestData (+ matrix/gaps)
 * Each primary fn: (client, orgId, payload) -> { ok, ids?, emails?,
 * error?, message?, paid? }.
 */

import { createClient } from "@/lib/supabase/server";
import * as menuFlow from "@/lib/page-flows/menu";
import * as orderFlow from "@/lib/page-flows/order";
import * as reservationFlow from "@/lib/page-flows/reservation";
import * as enquiryFlow from "@/lib/page-flows/enquiry";
import * as cateringFlow from "@/lib/page-flows/catering";
import * as supportFlow from "@/lib/page-flows/support";
import * as newsletterFlow from "@/lib/page-flows/newsletter";
import * as reviewsFlow from "@/lib/page-flows/reviews";
import * as whatsappFlow from "@/lib/page-flows/whatsapp";
import * as analyticsFlow from "@/lib/page-flows/analytics";
import * as qaFlow from "@/lib/page-flows/qa";
import * as customModuleFlow from "@/lib/page-flows/custom-module";
import type {
  FlowFn, MenuCategoryData, MenuItemData, QaData, QaMatrixRow, QaSubmission,
} from "./types";

export type FlowName =
  | "menu" | "order" | "reservation" | "enquiry" | "catering"
  | "support" | "newsletter" | "reviews" | "whatsapp" | "analytics" | "qa"
  | "custom-module";

const EXPORT_CANDIDATES: Record<string, string[]> = {
  menu: ["getLiveMenu", "liveMenu", "menuFlow", "default"],
  order: ["submitOrder", "orderFlow", "createOrder", "default"],
  reservation: ["submitReservation", "reservationFlow", "createReservation", "default"],
  enquiry: ["submitEnquiry", "enquiryFlow", "createEnquiry", "default"],
  catering: ["submitCatering", "cateringFlow", "createCateringRequest", "default"],
  support: ["submitSupport", "supportFlow", "createTicket", "default"],
  "support-track": ["trackTicket", "trackSupportTicket", "getTicketStatus"],
  "support-kb": ["listKbFaqs"],
  "reviews-list": ["listApprovedReviews"],
  newsletter: ["requestNewsletterSignup", "submitNewsletter", "newsletterFlow", "subscribe", "default"],
  reviews: ["submitReview", "reviewsFlow", "createReview", "default"],
  whatsapp: ["buildWhatsAppChatUrl", "whatsappLink", "whatsappFlow", "default"],
  analytics: ["logPageEvent", "recordEvent", "analyticsFlow", "trackEvent", "default"],
  "qa-list": ["listFlowSubmissions", "listSubmissions", "qaSubmissions", "getQaData"],
  "qa-run": ["runFlowQaTests", "runTests", "runQaTests", "runAllTests"],
  "qa-delete": ["deleteFlowTestData", "deleteTestData", "deleteQaTestData"],
  "custom-module": ["submitCustomRecord"],
  "custom-module-list": ["loadPublicModule"],
};

const FLOW_MODULES: Record<FlowName, Record<string, unknown>> = {
  menu: menuFlow as Record<string, unknown>,
  order: orderFlow as Record<string, unknown>,
  reservation: reservationFlow as Record<string, unknown>,
  enquiry: enquiryFlow as Record<string, unknown>,
  catering: cateringFlow as Record<string, unknown>,
  support: supportFlow as Record<string, unknown>,
  newsletter: newsletterFlow as Record<string, unknown>,
  reviews: reviewsFlow as Record<string, unknown>,
  whatsapp: whatsappFlow as Record<string, unknown>,
  analytics: analyticsFlow as Record<string, unknown>,
  qa: qaFlow as Record<string, unknown>,
  "custom-module": customModuleFlow as Record<string, unknown>,
};

/** Load a flow module by name. */
export async function loadFlowModule(
  name: FlowName
): Promise<Record<string, unknown> | null> {
  return FLOW_MODULES[name] ?? null;
}

export async function loadFlow(
  name: FlowName, variant?: string
): Promise<FlowFn | null> {
  const mod = await loadFlowModule(name);
  if (!mod) return null;
  const candidates = EXPORT_CANDIDATES[variant ?? name] ?? ["default"];
  for (const key of candidates) {
    if (typeof mod[key] === "function") return mod[key] as FlowFn;
  }
  // Last resort: a module with exactly one function export.
  const fns = Object.values(mod).filter((v) => typeof v === "function");
  return fns.length === 1 ? (fns[0] as FlowFn) : null;
}

/**
 * Workspace-owner gate for the QA panel. Server-side only: resolves
 * the signed-in user from cookies and checks organization_members
 * for THIS org with role exactly "owner". Anyone else (signed out,
 * member, admin, owner of a different workspace) gets false.
 */
export async function workspaceOwner(
  orgId: string
): Promise<{ userId: string; email: string } | null> {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return null;
    const { data } = await supabase
      .from("organization_members")
      .select("role")
      .eq("org_id", orgId)
      .eq("profile_id", user.id)
      .maybeSingle();
    return data?.role === "owner"
      ? { userId: user.id, email: user.email ?? "" } : null;
  } catch {
    return null;
  }
}

export async function isWorkspaceOwner(orgId: string): Promise<boolean> {
  return (await workspaceOwner(orgId)) !== null;
}

/* ---------------- live menu resolution ---------------- */

const str = (v: unknown) => (typeof v === "string" ? v : "");
const strArr = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : [];
const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : {};
const recArr = (v: unknown) =>
  (Array.isArray(v) ? v : []).map(rec).filter((o) => Object.keys(o).length);

export interface LiveProduct {
  id: string;
  name: string;
  price_paise: number;
  description: string | null;
  stock_quantity?: number | null;
  active?: boolean | null;
  sku?: string | null;
  menu_published?: boolean | null;
  dietary_tags?: unknown;
}

/**
 * Merge block menu config with live products (fallback only — the
 * live-menu flow result, even when empty, wins over this; see
 * page.tsx). Checkout re-prices and rejects unknown/unpublished/
 * sold-out items, so this merge must never offer what checkout
 * would reject:
 * - A block item matching an inactive or menu_published=false
 *   product is DROPPED (never resurrected as orderable).
 * - A matched product with stock_quantity <= 0 is sold out
 *   (badge, no Add) — stock is always respected.
 * - A block item with NO live product match is not orderable
 *   (soldOut badge): it is display copy, not inventory.
 * - Dietary tags merge block tags + live product dietary_tags.
 * - No block items: one category from active + published products.
 */
export function resolveMenuCategories(
  block: Record<string, unknown>,
  products: LiveProduct[]
): MenuCategoryData[] {
  const byId = new Map(products.map((p) => [p.id, p]));
  const bySku = new Map(products.filter((p) => p.sku).map((p) => [String(p.sku), p]));
  const byName = new Map(products.map((p) => [p.name.trim().toLowerCase(), p]));

  const toItem = (raw: Record<string, unknown>): MenuItemData | null => {
    const name = str(raw.name) || str(raw.title);
    const product =
      byId.get(str(raw.productId) || str(raw.product_id)) ??
      bySku.get(str(raw.sku)) ??
      (name ? byName.get(name.trim().toLowerCase()) : undefined);
    const displayName = name || product?.name || "";
    if (!displayName) return null;
    // Unpublished/inactive inventory is never resurrected.
    if (product && (product.active === false ||
        product.menu_published === false)) return null;
    const blockPrice = Number(raw.price);
    const price = product
      ? Math.round(Number(product.price_paise || 0)) / 100
      : Number.isFinite(blockPrice) ? blockPrice : 0;
    const soldOut =
      raw.soldOut === true || raw.sold_out === true || raw.available === false ||
      !product || // no live product -> checkout would reject it
      Number(product.stock_quantity ?? 0) <= 0;
    const dietary = [...new Set([
      ...strArr(raw.dietary),
      ...(Array.isArray(product?.dietary_tags)
        ? product.dietary_tags.filter((t): t is string => typeof t === "string")
        : []),
    ])];
    return {
      id: product?.id ?? (str(raw.id) || displayName.toLowerCase().replace(/[^a-z0-9]+/g, "-")),
      productId: product?.id,
      name: displayName,
      desc: str(raw.desc) || str(raw.description) || product?.description || undefined,
      price,
      dietary,
      soldOut,
      image: str(raw.image) || undefined,
    };
  };

  const categories: MenuCategoryData[] = [];
  for (const cat of recArr(block.categories)) {
    const items = recArr(cat.items).map(toItem).filter((i): i is MenuItemData => !!i);
    if (items.length) categories.push({ name: str(cat.name) || "Menu", items });
  }
  if (!categories.length) {
    const items = recArr(block.items).map(toItem).filter((i): i is MenuItemData => !!i);
    if (items.length) categories.push({ name: str(block.category) || "", items });
  }
  const sellable = products.filter(
    (p) => p.active !== false && p.menu_published !== false);
  if (!categories.length && sellable.length) {
    categories.push({
      name: str(block.category) || "",
      items: sellable.map((p) => ({
        id: p.id, productId: p.id, name: p.name,
        desc: p.description || undefined,
        price: Math.round(Number(p.price_paise || 0)) / 100,
        dietary: Array.isArray(p.dietary_tags)
          ? p.dietary_tags.filter((t): t is string => typeof t === "string")
          : [],
        soldOut: Number(p.stock_quantity ?? 0) <= 0,
      })),
    });
  }
  return categories;
}

/* ---------------- QA data normalisation ---------------- */

function normalizeSubmission(raw: unknown): QaSubmission | null {
  const o = rec(raw);
  if (!Object.keys(o).length) return null;
  const recordsRaw = Array.isArray(o.records) ? o.records : [];
  const records = recordsRaw.map((r) => {
    const rr = rec(r);
    return {
      label: str(rr.label) || str(rr.name) || str(rr.id) || "Record",
      href: str(rr.href) || str(rr.url) || undefined,
    };
  });
  if (!records.length && o.ids && typeof o.ids === "object") {
    for (const [k, v] of Object.entries(o.ids as Record<string, unknown>)) {
      if (v != null && v !== "") records.push({ label: `${k}: ${String(v)}`, href: undefined });
    }
  }
  const emailsRaw = Array.isArray(o.emails) ? o.emails : [];
  const emails = emailsRaw.map((e) => {
    const ee = rec(e);
    return { to: str(ee.to) || undefined, kind: str(ee.kind) || undefined,
      status: str(ee.status) || "unknown", error: str(ee.error) || undefined };
  });
  if (!emails.length && str(o.emailStatus))
    emails.push({ to: undefined, kind: undefined, status: str(o.emailStatus), error: undefined });
  const status = str(o.status) || (o.ok === true ? "passed" : o.ok === false ? "failed" : "");
  return {
    id: str(o.id) || str(o.submissionId) || `${str(o.flow)}-${str(o.time) || str(o.createdAt)}`,
    flow: str(o.flow) || str(o.type) || "unknown",
    time: str(o.time) || str(o.createdAt) || str(o.created_at),
    passed: typeof o.passed === "boolean" ? o.passed
      : typeof o.ok === "boolean" ? o.ok
      : /pass|success|ok/i.test(status) ? true
      : /fail|error/i.test(status) ? false : null,
    status: status || "recorded",
    records, emails,
    message: str(o.message) || str(o.error) || undefined,
    isTest: o.isTest === true || o.is_test === true,
  };
}

function normalizeMatrix(raw: unknown): QaMatrixRow[] {
  return (Array.isArray(raw) ? raw : []).map((r) => {
    const o = rec(r);
    return {
      flow: str(o.flow) || str(o.name) || "flow",
      label: str(o.label) || str(o.name) || str(o.flow) || "Check",
      status: str(o.status) || (o.passed === true ? "pass" : o.passed === false ? "fail" : "not-run"),
      detail: str(o.detail) || str(o.message) || undefined,
    };
  });
}

/**
 * Load QA panel data through the qa flow module. Any absence/failure
 * is reported in `unavailable` with the known renderer-side gaps —
 * the panel never fabricates submissions or pass marks.
 */
const QA_FLOWS = [
  "menu", "order", "reservation", "enquiry", "catering", "support",
  "newsletter", "reviews", "whatsapp", "analytics",
];

export async function loadQaData(
  client: unknown, orgId: string, pageId: string, userId?: string
): Promise<QaData> {
  const rendererGaps = [
    "Catering photo uploads are capped at 900 KB (server-action body limit); larger photos need a storage upload route.",
    "QA Run-all order test deducts 1 unit of stock for a real product (TEST-tagged order/invoice); deleting test data does not restore that stock.",
    "WhatsApp MENU auto-reply only reaches senders who already exist as a lead/contact (single global Meta number); unknown senders get no reply.",
    "Analytics order_paid fires only on confirmed payment (Razorpay webhook), never at checkout; unpaid orders do not count as paid conversions.",
    "Page analytics uses page_flow_events when migrated, else domain_events fallback; UTM history only exists where events were stored.",
  ];
  const fn = await loadFlow("qa", "qa-list");
  if (!fn) {
    return { submissions: [], matrix: [], gaps: rendererGaps,
      unavailable: "QA flow module (src/lib/page-flows/qa.ts) is not integrated yet, so submissions and test runs are unavailable. Nothing below is simulated." };
  }
  try {
    const res = (await fn(client, orgId, {
      userId: userId ?? "", pageId, limit: 100,
      meta: { pageId, pageUrl: "", submissionId: "qa-list", utm: {} },
    })) as unknown as Record<string, unknown>;
    const submissionsRaw = Array.isArray(res?.submissions) ? res.submissions : [];
    const submissions = submissionsRaw
      .map(normalizeSubmission).filter((s): s is QaSubmission => !!s);
    // No matrix export in the QA flow: derive an honest one from the
    // submissions actually recorded per flow (never a fake pass).
    const matrix = normalizeMatrix(res?.matrix).length
      ? normalizeMatrix(res?.matrix)
      : QA_FLOWS.map((flow) => {
          const rows = submissions.filter((x) =>
            x.flow === flow || x.flow.startsWith(`${flow}_`) ||
            x.flow.startsWith(`${flow}-`));
          const tests = rows.filter((x) => x.isTest);
          return {
            flow, label: flow,
            status: tests.length ? "test recorded" : rows.length ? "recorded" : "not-run",
            detail: rows.length
              ? `${rows.length} submission(s)${tests.length ? `, ${tests.length} test` : ""}; latest ${rows[0].time ? new Date(rows[0].time).toLocaleString("en-IN") : "unknown time"}`
              : "No submissions recorded for this flow yet.",
          };
        });
    return {
      submissions, matrix,
      gaps: [...strArr(res?.gaps),
        ...(Array.isArray(res?.warnings) ? strArr(res.warnings) : []),
        ...rendererGaps],
      unavailable: res?.ok === false
        ? str(res.message) || str(res.error) || "QA data could not be loaded."
        : undefined,
    };
  } catch {
    return { submissions: [], matrix: [], gaps: rendererGaps,
      unavailable: "QA data could not be loaded just now — please refresh to retry." };
  }
}

/* ---------------- custom-module live block data ---------------- */

/**
 * Load live records for every owner-bound custom-list block on a
 * page, keyed by block id. Blocks that never opted in
 * (liveRecords/allowSubmit) are absent from the map, so the
 * renderer keeps their static items — naming a module alone never
 * publishes its records. Failures degrade to an absent entry (the
 * block shows its empty/static state), never fabricated records.
 */
export async function loadCustomModuleBlocks(
  client: unknown, orgId: string,
  blocks: Record<string, unknown>[],
): Promise<Map<string, import("@/lib/page-flows/custom-module").PublicModuleData>> {
  const out = new Map();
  const bound = (Array.isArray(blocks) ? blocks : []).filter(
    (b) => b?.type === "custom-list" &&
      typeof b.moduleSlug === "string" && b.moduleSlug &&
      (b.liveRecords === true || b.allowSubmit === true));
  if (!bound.length) return out;
  const fn = await loadFlow("custom-module", "custom-module-list")
    .catch(() => null);
  if (!fn) return out;
  await Promise.all(bound.map(async (block) => {
    try {
      const data = await fn(client, orgId, block as never);
      if (data && typeof data === "object")
        out.set(String(block.id), data);
    } catch { /* absent entry = honest empty/static fallback */ }
  }));
  return out;
}
