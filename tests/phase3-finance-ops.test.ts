import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  validateJournal, trialBalance, profitAndLoss, gstr1Rows, gstr3bSummary,
  hsnSummary, TDS_SECTIONS, isValidPan, tdsForBill, parseBankCsv,
  planBankReconciliation, weightedAverageCost, stockValuation,
  cogsForLines, warehouseDivergences, posTax, posReceiptText,
  planPosReturn, khataLedger,
} from "../src/lib/finance-ops.ts";

/** Phase 3-A finance/ops (docs/audit/finance-ops.md): engine maths is
 *  executed; DB/action wiring is source-pinned (no Postgres in CI). */
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

/* GL-lite */
test("journal: balanced multi-line passes, unbalanced/single-sided refused", () => {
  assert.equal(validateJournal([
    { account: "Rent expense", debitPaise: 1500000, creditPaise: 0 },
    { account: "Bank", debitPaise: 0, creditPaise: 1500000 },
  ]).ok, true);
  assert.equal(validateJournal([
    { account: "Rent expense", debitPaise: 1500000, creditPaise: 0 },
  ]).ok, false);
  const bad = validateJournal([
    { account: "Rent", debitPaise: 100, creditPaise: 0 },
    { account: "Bank", debitPaise: 0, creditPaise: 99 },
  ]);
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(" "), /does not balance/);
  assert.equal(validateJournal([
    { account: "X", debitPaise: 100, creditPaise: 100 },
    { account: "Y", debitPaise: 0, creditPaise: 0 },
  ]).ok, false);
});
test("trial balance groups by account and reports balance state", () => {
  const tb = trialBalance([
    { account: "Bank", debit_paise: 0, credit_paise: 500 },
    { account: "Rent", debit_paise: 500, credit_paise: 0 },
    { account: "Bank", debit_paise: 200, credit_paise: 0 },
    { account: "Sales", debit_paise: 0, credit_paise: 200 },
  ]);
  assert.equal(tb.balanced, true);
  assert.equal(tb.rows.find((r) => r.account === "Bank")?.balancePaise, -300);
  assert.equal(trialBalance([{ account: "A", debit_paise: 1, credit_paise: 0 }]).balanced, false);
});

/* P&L */
test("P&L: date range, ex-GST, draft/cancelled/proforma excluded, credit notes + categories", () => {
  const pl = profitAndLoss({
    from: "2026-12-01", to: "2026-12-31",
    invoices: [
      { status: "paid", issue_date: "2026-12-05", subtotal_paise: 100000, tax_paise: 18000, total_paise: 118000 },
      { status: "sent", issue_date: "2026-12-20", subtotal_paise: 50000, total_paise: 59000 },
      { status: "cancelled", issue_date: "2026-12-20", subtotal_paise: 99900, total_paise: 99900 },
      { status: "draft", issue_date: "2026-12-20", subtotal_paise: 88800, total_paise: 88800 },
      { status: "sent", doc_type: "proforma", issue_date: "2026-12-20", subtotal_paise: 77700, total_paise: 77700 },
      { status: "paid", issue_date: "2026-11-30", subtotal_paise: 66600, total_paise: 66600 },
    ],
    expenses: [
      { spent_on: "2026-12-10", amount_paise: 30000, category: "rent" },
      { spent_on: "2026-12-11", amount_paise: 10000, category: "rent" },
      { spent_on: "2027-01-01", amount_paise: 50000, category: "salary" },
    ],
    creditNotes: [{ amount_paise: 5000, created_at: "2026-12-15T00:00:00Z" }],
    cogsPaise: 20000,
  });
  assert.equal(pl.revenuePaise, 150000);
  assert.equal(pl.netRevenuePaise, 145000);
  assert.equal(pl.grossProfitPaise, 125000);
  assert.equal(pl.expensesPaise, 40000);
  assert.equal(pl.netProfitPaise, 85000);
  assert.deepEqual(pl.expensesByCategory, [{ category: "rent", amountPaise: 40000 }]);
});

/* GSTR */
const GST_INVOICES = [
  { number: "INV-1", customer_name: "TN Buyer", customer_gstin: "33ABCDE1234F1Z5", status: "paid", issue_date: "2026-12-03", subtotal_paise: 100000, tax_percent: 18, tax_paise: 18000, total_paise: 118000 },
  { number: "INV-2", customer_name: "KA Buyer", customer_gstin: "29ABCDE1234F1Z5", status: "sent", issue_date: "2026-12-04", subtotal_paise: 100000, tax_percent: 18, tax_paise: 18000, total_paise: 118000 },
  { number: "INV-3", customer_name: "Walk-in", status: "paid", issue_date: "2026-12-05", subtotal_paise: 10000, tax_percent: 5, tax_paise: 500, total_paise: 10500 },
  { number: "INV-4", customer_name: "Void", status: "cancelled", issue_date: "2026-12-05", subtotal_paise: 10000, tax_paise: 500, total_paise: 10500 },
  { number: "INV-5", customer_name: "Nov", status: "paid", issue_date: "2026-11-05", subtotal_paise: 10000, tax_paise: 500, total_paise: 10500 },
];
test("GSTR-1: period filter, B2B/B2C, IGST inter-state vs CGST/SGST intra", () => {
  const rows = gstr1Rows(GST_INVOICES, { period: "2026-12", sellerGstin: "33ZZZZZ9999Z1Z5" });
  assert.equal(rows.length, 3);
  const tn = rows.find((r) => r.number === "INV-1")!;
  assert.equal(tn.section, "B2B"); assert.equal(tn.cgstPaise, 9000); assert.equal(tn.igstPaise, 0);
  const ka = rows.find((r) => r.number === "INV-2")!;
  assert.equal(ka.igstPaise, 18000); assert.equal(ka.cgstPaise, 0); assert.equal(ka.placeOfSupply, "29");
  assert.equal(rows.find((r) => r.number === "INV-3")?.section, "B2C");
});
test("GSTR-3B: output heads, ITC, net payable / carried forward", () => {
  const s = gstr3bSummary(GST_INVOICES, [
    { bill_date: "2026-12-10", tax_paise: 10000 },
    { bill_date: "2026-11-10", tax_paise: 99900 },
  ], { period: "2026-12", sellerGstin: "33ZZZZZ9999Z1Z5" });
  assert.equal(s.outputTaxPaise, 36500);
  assert.equal(s.itcPaise, 10000);
  assert.equal(s.netPayablePaise, 26500);
  const carry = gstr3bSummary([], [{ bill_date: "2026-12-01", tax_paise: 700 }], { period: "2026-12" });
  assert.equal(carry.itcCarriedForwardPaise, 700);
  assert.equal(carry.netPayablePaise, 0);
});
test("HSN summary groups by code+rate, blank HSN never fabricated", () => {
  const rows = hsnSummary([
    { hsn_code: "6109", description: "Tee", qty: 2, unit_price_paise: 50000, gst_rate: 12 },
    { hsn_code: "6109", description: "Tee", qty: 1, unit_price_paise: 50000, gst_rate: 12 },
    { description: "Service", qty: 1, unit_price_paise: 100000, gst_rate: 18 },
  ]);
  assert.equal(rows.find((r) => r.hsn === "6109")?.taxablePaise, 150000);
  assert.ok(rows.some((r) => r.hsn === "(no HSN)"));
});

/* TDS */
test("TDS: base excludes GST, PAN validation, sections present", () => {
  const t = tdsForBill({ amountPaise: 118000, taxPaise: 18000, tdsPercent: 10 });
  assert.equal(t.basePaise, 100000);
  assert.equal(t.tdsPaise, 10000); // not 11800 on the inclusive amount
  assert.equal(t.payablePaise, 108000);
  assert.equal(isValidPan("ABCDE1234F"), true);
  assert.equal(isValidPan("abcde1234f"), true);
  assert.equal(isValidPan("ABC123"), false);
  assert.ok(TDS_SECTIONS["194C"] && TDS_SECTIONS["194J"]);
});

/* Bank reconciliation */
test("bank CSV: header columns read, debit/balance/date numbers ignored", () => {
  const lines = parseBankCsv([
    "Date,Narration,Debit,Credit,Balance",
    "2026-12-15,UPI INV-1001 ACME,,29500.00,150000",
    "2026-12-16,Rent paid,15000,,135000",
    "16/12/2026,NEFT INV-1002,,11800,146800",
  ].join("\n"));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].amountPaise, 2950000);
  assert.equal(lines[0].date, "2026-12-15");
  assert.equal(lines[1].date, "2026-12-16");
});
test("bank recon: one line one invoice; same-amount ambiguity never flips all", () => {
  const invoices = [
    { id: "a", number: "INV-1", total_paise: 100000, amount_paid_paise: 0, status: "sent" },
    { id: "b", number: "INV-2", total_paise: 100000, amount_paid_paise: 0, status: "sent" },
    { id: "c", number: "INV-3", total_paise: 50000, amount_paid_paise: 20000, status: "partially_paid" },
  ];
  const ambiguous = planBankReconciliation(
    parseBankCsv("Date,Narration,Credit\n2026-12-15,UPI payment,1000"), invoices);
  assert.equal(ambiguous.matches.length, 0);
  assert.deepEqual(ambiguous.ambiguous[0].candidateNumbers, ["INV-1", "INV-2"]);
  const named = planBankReconciliation(parseBankCsv([
    "Date,Narration,Credit",
    "2026-12-15,UPI INV-2 payment,1000",
    "2026-12-16,UPI INV-1 payment,1000",
    "2026-12-17,UPI INV-3 balance,300",
    "2026-12-18,UPI INV-3 again,300",
  ].join("\n")), invoices);
  assert.deepEqual(named.matches.map((m) => m.invoiceNumber), ["INV-2", "INV-1", "INV-3"]);
  assert.equal(named.unmatchedLines.length, 1); // INV-3 already used by prior line
});

/* Inventory */
test("weighted average cost + valuation at cost + COGS missing-cost honesty", () => {
  assert.equal(weightedAverageCost({
    existingQty: 10, existingCostPaise: 10000, receivedQty: 10, receivedUnitCostPaise: 20000,
  }), 15000);
  assert.equal(weightedAverageCost({
    existingQty: 0, existingCostPaise: 0, receivedQty: 5, receivedUnitCostPaise: 7000,
  }), 7000);
  const v = stockValuation([
    { id: "1", name: "A", price_paise: 50000, cost_price_paise: 30000, stock_quantity: 4 },
    { id: "2", name: "B", price_paise: 10000, cost_price_paise: 0, stock_quantity: 3 },
  ]);
  assert.equal(v.atCostPaise, 120000);
  assert.equal(v.atSellingPaise, 230000);
  assert.equal(v.missingCostCount, 1);
  const cogs = cogsForLines(
    [{ product_id: "1", qty: 2 }, { name: "B", qty: 1 }, { name: "Ghost", qty: 1 }],
    [{ id: "1", name: "A", price_paise: 50000, cost_price_paise: 30000 },
     { id: "2", name: "B", price_paise: 10000, cost_price_paise: 0 }]);
  assert.equal(cogs.cogsPaise, 60000);
  assert.equal(cogs.missingCostLines, 2);
});
test("warehouse divergence: only located products, warehouse sum is truth", () => {
  const d = warehouseDivergences(
    [
      { id: "1", name: "A", price_paise: 1, stock_quantity: 25 },
      { id: "2", name: "B", price_paise: 1, stock_quantity: 7 },
      { id: "3", name: "C", price_paise: 1, stock_quantity: 9 },
    ],
    [
      { product_id: "1", quantity: 10 }, { product_id: "1", quantity: 5 },
      { product_id: "3", quantity: 9 },
    ]);
  assert.deepEqual(d, [{ productId: "1", name: "A", productTotal: 25, warehouseTotal: 15, correctedTotal: 15 }]);
});

/* POS */
test("POS tax: per-item product rate, discount pro-rata, blended rate", () => {
  const t = posTax([
    { name: "Food", qty: 2, price_paise: 10000, gst_rate: 5 },
    { name: "Gadget", qty: 1, price_paise: 100000, gst_rate: 18 },
    { name: "Mystery", qty: 1, price_paise: 10000, gst_rate: null },
  ]);
  assert.equal(t.subtotalPaise, 130000);
  assert.equal(t.taxPaise, 1000 + 18000 + 500);
  assert.equal(t.totalPaise, 149500);
  assert.equal(t.byRate.length, 2);
  const discounted = posTax([{ name: "Food", qty: 1, price_paise: 10000, gst_rate: 5 }], 2000);
  assert.equal(discounted.taxablePaise, 8000);
  assert.equal(discounted.taxPaise, 400);
});
test("POS receipt carries lines, GST heads, total, mode", () => {
  const text = posReceiptText({
    businessName: "Charan Coco", billNumber: "BILL-123", customerName: "Ram",
    lines: [{ name: "Coffee", qty: 2, price_paise: 15000, gst_rate: 5 }],
    paymentMode: "upi", date: "2026-12-23",
  });
  assert.match(text, /Charan Coco/);
  assert.match(text, /2 x Coffee/);
  assert.match(text, /GST 5% {2}₹15\.00/);
  assert.match(text, /Total {2}₹315\.00/);
});
test("POS return: capped by sold minus prior returns, refund incl tax", () => {
  const sold = [{ name: "Coffee", qty: 3, price_paise: 15000, gst_rate: 5, product_id: "p1" }];
  const ok = planPosReturn({
    soldLines: sold, alreadyReturned: [{ name: "Coffee", qty: 1, product_id: "p1" }],
    returnLines: [{ name: "Coffee", qty: 2, product_id: "p1" }],
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.refundPaise, 31500);
  const tooMany = planPosReturn({
    soldLines: sold, alreadyReturned: [{ name: "Coffee", qty: 1, product_id: "p1" }],
    returnLines: [{ name: "Coffee", qty: 3, product_id: "p1" }],
  });
  assert.equal(tooMany.ok, false);
  assert.match(tooMany.errors.join(" "), /only 2 returnable/);
  assert.equal(planPosReturn({
    soldLines: sold, returnLines: [{ name: "Tea", qty: 1 }],
  }).ok, false);
});
test("khata ledger groups open dues by customer, paid excluded", () => {
  const rows = khataLedger([
    { customer_name: "Ram", total_paise: 100000, amount_paid_paise: 40000, status: "partially_paid", issue_date: "2026-12-01" },
    { customer_name: "ram", total_paise: 50000, amount_paid_paise: 0, status: "sent", issue_date: "2026-12-10" },
    { customer_name: "Ram", total_paise: 50000, amount_paid_paise: 50000, status: "paid" },
    { customer_name: "Sita", total_paise: 20000, payment_mode: "khata", created_at: "2026-12-05" },
  ]);
  assert.equal(rows[0].customerName, "Ram");
  assert.equal(rows[0].outstandingPaise, 110000);
  assert.equal(rows[0].bills, 2);
  assert.equal(rows[0].oldestDate, "2026-12-01");
});

/* Wiring pins */
test("wiring: journal action validates balance; bank action one-to-one + ledger + dedupe", () => {
  const batch5 = read("src/app/dashboard/batch5-actions.ts");
  assert.match(batch5, /validateJournal\(lines\)/);
  assert.match(batch5, /journal_id: journalId/);
  assert.doesNotMatch(batch5, /taxPaise: 0,\s*\n\s*totalPaise: qty \* pricePaise, taxPercent: 0/);
  assert.match(batch5, /createPosReturn/);
  assert.match(batch5, /from\("pos_returns"\)/);
  const batch3 = read("src/app/dashboard/batch3-actions.ts");
  assert.match(batch3, /planBankReconciliation\(lines, invoices/);
  assert.match(batch3, /bank_reconciliation_matches/);
  assert.match(batch3, /from\("invoice_payments"\)\.insert/);
  assert.doesNotMatch(batch3, /amounts\.has\(due\)/);
});
test("wiring: POS table flow uses per-item GST, not flat 5%", () => {
  const depth3 = read("src/app/dashboard/depth3-actions.ts");
  assert.match(depth3, /posTax\(items, order\.discount_paise/);
  assert.match(depth3, /settleCalc\.blendedRatePercent/);
  assert.doesNotMatch(depth3, /\* 0\.05\)/);
});
test("wiring: vendor bill TDS section/PAN + ex-GST; receive weighted cost + warehouse truth", () => {
  const depth2 = read("src/app/dashboard/depth2-actions.ts");
  assert.match(depth2, /tds_section: tdsSection, vendor_pan: panRaw/);
  assert.match(depth2, /isValidPan\(panRaw\)/);
  assert.match(depth2, /weightedAverageCost\(/);
  assert.match(depth2, /Warehouse sum is the truth/);
});
test("wiring: Books P&L paginated + date range; export GSTR period entities", () => {
  const books = read("src/app/dashboard/books/page.tsx");
  assert.match(books, /fetchAll</);
  assert.match(books, /profitAndLoss\(\{/);
  assert.match(books, /trialBalance\(allJournal\)/);
  const exp = read("src/app/api/export/route.ts");
  assert.match(exp, /entity === "gstr1" \|\| entity === "gstr3b"/);
  assert.match(exp, /gstr1Rows\(invoices, \{ period, sellerGstin \}\)/);
});
test("migration: additive columns + new tables with grants/RLS/notify; registry updated", () => {
  const mig = read("supabase/migrations/20261223235000_phase3_finance_ops.sql");
  for (const needle of [
    "cost_price_paise", "tds_section", "vendor_pan", "tds_amount_paise",
    "journal_id", "hsn_code", "create table if not exists public.pos_returns",
    "create table if not exists public.bank_reconciliation_matches",
    "grant select, insert, update, delete", "enable row level security",
    "notify pgrst, 'reload schema'",
  ]) assert.ok(mig.includes(needle), needle);
  const registry = read("src/lib/feature-registry.ts");
  assert.match(registry, /"bank_reconciliation_matches"/);
  assert.match(registry, /"pos_returns"/);
});
