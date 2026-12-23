import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { computeQuoteTotals, QUOTE_TAX_PERCENT } from "../src/lib/integration/quote-totals.ts";
import { createInvoiceFromQuote } from "../src/lib/integration/quote-invoice.ts";
import {
  closeDealForPaidInvoice, shouldCloseDealWon,
} from "../src/lib/integration/paid-deal-won.ts";
import {
  annualChargePaise, effectivePlanId, gatedAppForPath, gstOnPaise,
  monthlyChargePaise, planAllowsApp, planAllowsPath, planById,
  recordLimitDecision, subscriptionGstBreakup, workflowLimitDecision,
} from "../src/lib/plans.ts";
import { checkRecordLimit, checkWorkflowLimit } from "../src/lib/plan-limits.ts";
import { activationTerms } from "../src/lib/billing-core.ts";
import {
  externalProvider, getProvider, providerState,
} from "../src/lib/studio/provider.ts";

/**
 * P0-C regressions (MASTER_AUDIT §2.9–2.11):
 *  9. quote total computed from line items; ONE quote→invoice path;
 *     sales order from quote correct; paid invoice → deal won.
 * 10. AI provider honesty: own-engine only, env vars flip nothing.
 * 11. plan limits: workflows, per-plan app gating, record limit on
 *     core creates, subscription GST + tax-invoice breakup.
 */

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

/* ---------------- fake supabase (chainable, thenable) ---------------- */

type Row = Record<string, unknown>;
class FakeQuery {
  private filters: [string, unknown][] = [];
  private op: "select" | "insert" | "update" | "delete" = "select";
  private payload: Row | Row[] | null = null;
  private countHead = false;
  private limitN: number | null = null;
  private db: Record<string, Row[]>;
  private table: string;
  constructor(db: Record<string, Row[]>, table: string) {
    this.db = db;
    this.table = table;
  }
  select(_cols?: string, opts?: { count?: string; head?: boolean }) {
    if (opts?.head) this.countHead = true;
    return this;
  }
  insert(rows: Row | Row[]) { this.op = "insert"; this.payload = rows; return this; }
  update(patch: Row) { this.op = "update"; this.payload = patch; return this; }
  delete() { this.op = "delete"; return this; }
  eq(col: string, val: unknown) { this.filters.push([col, val]); return this; }
  neq(col: string, val: unknown) {
    this.filters.push([`!${col}`, val]); return this;
  }
  limit(n: number) { this.limitN = n; return this; }
  private rows(): Row[] {
    return (this.db[this.table] ?? []).filter((r) =>
      this.filters.every(([c, v]) =>
        c.startsWith("!") ? r[c.slice(1)] !== v : r[c] === v));
  }
  private execute(): { data: unknown; error: null; count?: number } {
    this.db[this.table] ??= [];
    if (this.op === "insert") {
      const rows = (Array.isArray(this.payload) ? this.payload : [this.payload!])
        .map((r, i) => ({ id: `${this.table}-${this.db[this.table].length + i + 1}`, ...r }));
      this.db[this.table].push(...rows);
      return { data: rows, error: null };
    }
    if (this.op === "update") {
      const hit = this.rows();
      for (const r of hit) Object.assign(r, this.payload);
      return { data: hit.map((r) => ({ id: r.id })), error: null };
    }
    if (this.op === "delete") {
      const hit = new Set(this.rows());
      this.db[this.table] = this.db[this.table].filter((r) => !hit.has(r));
      return { data: [...hit], error: null };
    }
    const hit = this.rows();
    if (this.countHead) return { data: null, error: null, count: hit.length };
    return { data: this.limitN ? hit.slice(0, this.limitN) : hit, error: null };
  }
  maybeSingle() {
    const r = this.execute();
    const rows = (r.data as Row[]) ?? [];
    return Promise.resolve({ data: rows[0] ?? null, error: null });
  }
  single() {
    const r = this.execute();
    const rows = (r.data as Row[]) ?? [];
    return Promise.resolve({
      data: rows[0] ?? null,
      error: rows[0] ? null : { message: "no rows" },
    });
  }
  then<T>(onFulfilled: (v: { data: unknown; error: null; count?: number }) => T) {
    return Promise.resolve(this.execute()).then(onFulfilled);
  }
}
const fakeDb = (tables: Record<string, Row[]>) => ({
  tables,
  client: { from: (t: string) => new FakeQuery(tables, t) } as never,
});

/* ---------------- 9. quote totals ---------------- */

test("quote total is computed from line items + discount + GST", () => {
  const t = computeQuoteTotals(
    [
      { qty: 2, unit_price_paise: 100000 }, // ₹2,000
      { qty: 1, unit_price_paise: 50000 },  // ₹500
    ],
    10
  );
  assert.equal(t.grossSubtotalPaise, 250000);
  assert.equal(t.subtotalPaise, 225000);
  assert.equal(t.taxPercent, QUOTE_TAX_PERCENT);
  assert.equal(t.taxPaise, 40500);
  assert.equal(t.totalPaise, 265500);
  // No items / junk discount never invents a total.
  assert.equal(computeQuoteTotals([], 0).totalPaise, 0);
  assert.equal(computeQuoteTotals(null, 999).discountPercent, 90);
  assert.equal(computeQuoteTotals([{ qty: 1, unit_price_paise: 100 }], -5).discountPercent, 0);
});

test("createInvoiceFromQuote: computed total, items, links, idempotent, quote re-synced", async () => {
  const { tables, client } = fakeDb({
    invoices: [],
    invoice_items: [],
    quotes: [{
      id: "q1", org_id: "org1", status: "sent", account_id: "a1",
      contact_id: "c1", deal_id: "d1", customer_name: null,
      customer_email: null, discount_percent: 10, total_paise: 999,
      accounts: { name: "Acme" },
      contacts: { first_name: "Asha", last_name: "Rao", email: "a@x.in" },
      quote_items: [
        { description: "Design", qty: 2, unit_price_paise: 100000, product_id: null },
        { description: "Hosting", qty: 1, unit_price_paise: 50000, product_id: "p1" },
      ],
    }],
  });
  const r = await createInvoiceFromQuote(client, {
    orgId: "org1", userId: null, quoteId: "q1", status: "sent",
  });
  assert.equal(r.totalPaise, 265500); // NOT the stale hand-typed 999
  assert.equal(r.alreadyExisted, false);
  const inv = tables.invoices[0];
  assert.equal(inv.quote_id, "q1");
  assert.equal(inv.account_id, "a1");
  assert.equal(inv.contact_id, "c1");
  assert.equal(inv.customer_name, "Acme");
  assert.equal(inv.subtotal_paise, 225000);
  assert.equal(inv.tax_paise, 40500);
  assert.equal(tables.invoice_items.length, 2);
  assert.equal(tables.quotes[0].status, "accepted");
  assert.equal(tables.quotes[0].total_paise, 265500);

  const again = await createInvoiceFromQuote(client, {
    orgId: "org1", userId: "u1", quoteId: "q1", status: "sent",
  });
  assert.equal(again.alreadyExisted, true);
  assert.equal(again.invoiceId, r.invoiceId);
  assert.equal(tables.invoices.length, 1);
});

test("no hand-typed total anywhere; all quote→invoice entry points delegate", () => {
  const batch = read("src/app/dashboard/batch-actions.ts");
  const quotesPage = read("src/app/dashboard/quotes/page.tsx");
  const publicPage = read("src/app/quote/[token]/page.tsx");
  const batch2 = read("src/app/dashboard/batch2-actions.ts");
  assert.ok(!batch.includes("total_rupees"), "accept link must not read a typed total");
  assert.ok(!quotesPage.includes("total_rupees"), "quotes form must not ask for a total");
  assert.match(batch, /computeQuoteTotals/);
  assert.match(publicPage, /createInvoiceFromQuote/);
  assert.ok(!publicPage.includes("18 / 118"), "public accept must not back-solve tax itself");
  assert.ok(!publicPage.includes('from("invoices").insert'), "public accept delegates invoicing");
  assert.match(publicPage, /quote\.accepted/);
  // Sales order: accepted-only + computed total; invoicing delegates.
  const so = batch2.slice(batch2.indexOf("export async function createSalesOrder"),
    batch2.indexOf("export async function invoiceSalesOrder"));
  assert.match(so, /computeQuoteTotals/);
  assert.match(so, /status !== "accepted"/);
  assert.ok(!so.includes("quote.total_paise ?? 0"), "₹0 sales-order bug must stay dead");
  const inv = batch2.slice(batch2.indexOf("export async function invoiceSalesOrder"),
    batch2.indexOf("export async function emailSupplierPO"));
  assert.match(inv, /createInvoiceFromQuote/);
});

/* ---------------- 9. paid → deal won ---------------- */

test("shouldCloseDealWon: paid only, never resurrect lost, already-won no-op", () => {
  assert.equal(shouldCloseDealWon({ invoiceStatus: "paid", dealStage: "Proposal" }), true);
  assert.equal(shouldCloseDealWon({ invoiceStatus: "partially_paid", dealStage: "Proposal" }), false);
  assert.equal(shouldCloseDealWon({ invoiceStatus: "paid", dealStage: "Closed Lost" }), false);
  assert.equal(shouldCloseDealWon({ invoiceStatus: "paid", dealStage: "Closed Won" }), false);
  assert.equal(shouldCloseDealWon({
    invoiceStatus: "paid", dealStage: "Won", stageIsClosedWon: true,
  }), false);
  assert.equal(shouldCloseDealWon({
    invoiceStatus: "paid", dealStage: "Dropped", stageIsClosedLost: true,
  }), false);
});

test("closeDealForPaidInvoice closes the linked deal in its pipeline's won stage", async () => {
  const { tables, client } = fakeDb({
    invoices: [{ id: "i1", org_id: "org1", status: "paid", quote_id: "q1" }],
    quotes: [{ id: "q1", org_id: "org1", deal_id: "d1" }],
    deals: [{ id: "d1", org_id: "org1", stage: "Negotiation", pipeline_id: "pipe1", probability: 75 }],
    deal_stages: [
      { org_id: "org1", pipeline_id: "pipe1", name: "Negotiation", is_closed_won: false, is_closed_lost: false },
      { org_id: "org1", pipeline_id: "pipe1", name: "Won", is_closed_won: true, is_closed_lost: false },
    ],
  });
  const r = await closeDealForPaidInvoice(client, "org1", "i1");
  assert.deepEqual(r, { dealId: "d1", stage: "Won", changed: true });
  assert.equal(tables.deals[0].stage, "Won");
  assert.equal(tables.deals[0].probability, 100);
  // Idempotent re-delivery.
  const again = await closeDealForPaidInvoice(client, "org1", "i1");
  assert.equal(again?.changed, false);
});

test("closeDealForPaidInvoice: unpaid / unlinked / lost deals untouched", async () => {
  const base = {
    quotes: [{ id: "q1", org_id: "org1", deal_id: "d1" }],
    deal_stages: [
      { org_id: "org1", pipeline_id: null, name: "Closed Won", is_closed_won: true, is_closed_lost: false },
    ],
  };
  const unpaid = fakeDb({
    ...base,
    invoices: [{ id: "i1", org_id: "org1", status: "sent", quote_id: "q1" }],
    deals: [{ id: "d1", org_id: "org1", stage: "Proposal", pipeline_id: null }],
  });
  assert.equal(await closeDealForPaidInvoice(unpaid.client, "org1", "i1"), null);
  assert.equal(unpaid.tables.deals[0].stage, "Proposal");

  const lost = fakeDb({
    ...base,
    invoices: [{ id: "i1", org_id: "org1", status: "paid", quote_id: "q1" }],
    deals: [{ id: "d1", org_id: "org1", stage: "Closed Lost", pipeline_id: null }],
  });
  const r = await closeDealForPaidInvoice(lost.client, "org1", "i1");
  assert.equal(r?.changed, false);
  assert.equal(lost.tables.deals[0].stage, "Closed Lost");

  const unlinked = fakeDb({
    ...base,
    invoices: [{ id: "i1", org_id: "org1", status: "paid", quote_id: null }],
    deals: [{ id: "d1", org_id: "org1", stage: "Proposal", pipeline_id: null }],
  });
  assert.equal(await closeDealForPaidInvoice(unlinked.client, "org1", "i1"), null);
});

test("invoice.paid emission closes the deal centrally (all payment paths)", () => {
  const events = read("src/lib/integration/events.ts");
  assert.match(events, /closeDealForPaidInvoice/);
  assert.match(events, /deal-won:invoice-paid:/);
});

/* ---------------- 10. AI provider honesty ---------------- */

test("own-engine only: URBIS_LLM_* env vars change nothing, label never flips", async () => {
  const off = providerState({});
  const on = providerState({
    URBIS_LLM_PROVIDER: "some-llm",
    URBIS_LLM_API_KEY: "secret-value",
  });
  assert.deepEqual(on, off);
  assert.equal(on.active, "local");
  assert.equal(on.external.configured, false);
  assert.equal(on.external.providerName, null);
  assert.match(on.local.label, /own engine.*not an LLM/);
  assert.ok(!JSON.stringify(on).includes("secret-value"));
  assert.equal(getProvider({ URBIS_LLM_PROVIDER: "x", URBIS_LLM_API_KEY: "k" }).id, "local");
  await assert.rejects(
    () => externalProvider({ URBIS_LLM_PROVIDER: "x", URBIS_LLM_API_KEY: "k" })
      .generate({ prompt: "site", businessName: "Co" }),
    /own Urbis engine only/
  );
  const aiPage = read("src/app/dashboard/ai/page.tsx");
  assert.ok(!aiPage.includes("external.label"), "AI page must not render an external label");
  assert.match(aiPage, /AI engine:/);
  const envExample = read(".env.example");
  assert.ok(!envExample.includes("URBIS_LLM_PROVIDER="), "env example must not offer an LLM switch");
});

/* ---------------- 11. plan limits ---------------- */

test("workflow limit decision at the boundary, per plan", () => {
  assert.equal(workflowLimitDecision("free", 0).allowed, true);
  const blocked = workflowLimitDecision("free", 1);
  assert.equal(blocked.allowed, false);
  assert.match(blocked.message!, /Free plan includes 1 workflow/);
  assert.equal(workflowLimitDecision("growth", 49).allowed, true);
  assert.equal(workflowLimitDecision("growth", 50).allowed, false);
  assert.equal(workflowLimitDecision("scale", 500).allowed, false);
});

test("record limit decision (leads + contacts) at the boundary", () => {
  assert.equal(recordLimitDecision("free", 499).allowed, true);
  assert.equal(recordLimitDecision("free", 500).allowed, false);
  assert.equal(recordLimitDecision("starter", 4999, 2).allowed, false);
  assert.match(recordLimitDecision("free", 500).message!, /500 records/);
});

test("DB guards count workspace rows and apply the effective plan", async () => {
  const { client } = fakeDb({
    workflows: [{ id: "w1", org_id: "org1" }],
    leads: Array.from({ length: 300 }, (_, i) => ({ id: `l${i}`, org_id: "org1" })),
    contacts: Array.from({ length: 200 }, (_, i) => ({ id: `c${i}`, org_id: "org1" })),
  });
  assert.equal((await checkWorkflowLimit(client, "org1", "free")).allowed, false);
  assert.equal((await checkWorkflowLimit(client, "org1", "starter")).allowed, true);
  assert.equal((await checkRecordLimit(client, "org1", "free")).allowed, false);
  assert.equal((await checkRecordLimit(client, "org1", "growth")).allowed, true);
});

test("core create paths call the shared guards (no import-only limit)", () => {
  const actions = read("src/app/dashboard/actions.ts");
  for (const fn of ["createLead", "createContact"]) {
    const slice = actions.slice(actions.indexOf(`export async function ${fn}`));
    assert.match(slice.slice(0, 2500), /checkRecordLimit/, `${fn} must check record limit`);
  }
  // Phase 8: dead createWorkflow/installAutomationPreset copies
  // retired — the live creation paths are builder/clone/recipe
  // (depth3) and Urbis, and each checks the workflow limit.
  assert.doesNotMatch(actions, /export async function createWorkflow\(/);
  assert.doesNotMatch(actions, /export async function toggleWorkflow\(/);
  assert.doesNotMatch(read("src/app/dashboard/growth-actions.ts"),
    /installAutomationPreset/);
  const depth3 = read("src/app/dashboard/depth3-actions.ts");
  assert.ok((depth3.match(/checkWorkflowLimit/g) ?? []).length >= 3,
    "builder + clone + recipe must check workflow limit");
  const urbis = read("src/app/dashboard/urbis-actions.ts");
  assert.match(urbis, /checkWorkflowLimit/);
  assert.match(urbis, /checkRecordLimit/);
});

test("per-plan app gating matches advertised bundles; trial unlocks Growth apps", () => {
  // Free: CRM/forms/desk/reports open; Books+ locked.
  assert.equal(planAllowsApp("free", "crm"), true);
  assert.equal(planAllowsApp("free", "desk"), true);
  assert.equal(planAllowsApp("free", "books"), false);
  assert.equal(planAllowsApp("free", "whatsapp"), false);
  assert.equal(planAllowsApp("starter", "books"), true);
  assert.equal(planAllowsApp("starter", "campaigns"), true);
  assert.equal(planAllowsApp("starter", "automation"), false);
  assert.equal(planAllowsApp("growth", "automation"), true);
  assert.equal(planAllowsApp("growth", "inventory"), true);
  assert.equal(planAllowsApp("scale", "whatsapp"), true);
  // Unadvertised apps are not invented into a tier.
  assert.equal(planAllowsApp("free", "pages"), true);
  assert.equal(planAllowsApp("free", "pos"), true);

  assert.equal(gatedAppForPath("/dashboard/books/123"), "books");
  assert.equal(gatedAppForPath("/dashboard/leads"), null);
  assert.equal(planAllowsPath("free", "/dashboard/whatsapp"), false);
  assert.equal(planAllowsPath("free", "/dashboard/billing"), true);

  const trial = effectivePlanId(
    "free", new Date(Date.now() + 86400000).toISOString());
  assert.equal(trial, "growth");
  assert.equal(planAllowsApp(trial, "automation"), true);

  const proxy = read("src/proxy.ts");
  assert.match(proxy, /gatedAppForPath/);
  assert.match(proxy, /planAllowsApp/);
});

/* ---------------- 11. subscription GST + tax invoice ---------------- */

test("subscription charge is price + 18% GST; ex-GST amount no longer activates", () => {
  const starter = planById("starter");
  assert.equal(gstOnPaise(starter.pricePaise), 8982);
  assert.equal(monthlyChargePaise(starter), 49900 + 8982);
  assert.equal(annualChargePaise(starter), 499000 + gstOnPaise(499000));

  assert.deepEqual(
    activationTerms("starter", monthlyChargePaise(starter), "INR"),
    { interval: "monthly", periodDays: 30 });
  assert.deepEqual(
    activationTerms("starter", annualChargePaise(starter), "INR"),
    { interval: "annual", periodDays: 365 });
  // The old bug: bare ex-GST price.
  assert.equal(activationTerms("starter", starter.pricePaise, "INR"), null);
  assert.equal(activationTerms("starter", starter.pricePaise * 10, "INR"), null);

  const order = read("src/app/api/billing/order/route.ts");
  assert.match(order, /monthlyChargePaise/);
  assert.match(order, /annualChargePaise/);
  const subscribe = read("src/app/api/billing/subscribe/route.ts");
  assert.match(subscribe, /amount: monthlyChargePaise\(plan\)/);
});

test("tax-invoice GST breakup is exact, and honest for legacy payments", () => {
  const starter = planById("starter");
  assert.deepEqual(
    subscriptionGstBreakup("starter", monthlyChargePaise(starter)),
    { basePaise: 49900, gstPaise: 8982, totalPaise: 58882, interval: "monthly" });
  assert.equal(
    subscriptionGstBreakup("starter", annualChargePaise(starter))?.interval,
    "annual");
  // Legacy ex-GST payment: no invented split.
  assert.equal(subscriptionGstBreakup("starter", starter.pricePaise), null);
  assert.equal(subscriptionGstBreakup("free", 0), null);

  const invoice = read("src/app/dashboard/billing/invoice/[id]/page.tsx");
  assert.match(invoice, /subscriptionGstBreakup/);
  assert.match(invoice, /YOURBIZZ_GSTIN/);
  assert.match(invoice, /\.eq\("org_id", org\.orgId\)/);
});
