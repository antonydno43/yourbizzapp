/**
 * Phase 3-A finance/ops engine (docs/audit/finance-ops.md P0/P1).
 * Pure, own-engine logic shared by Books / Inventory / POS so the same
 * money maths is never re-implemented per surface (audit D3/D4/D10).
 * All amounts are integer paise unless a name says otherwise.
 */
import { resolvePlaceOfSupply, splitGst } from "./gst.ts";

const int = (n: unknown) => Math.round(Number(n) || 0);
const inRange = (date: string | null | undefined, from?: string, to?: string) => {
  const d = String(date ?? "").slice(0, 10);
  if (!d) return false;
  return (!from || d >= from) && (!to || d <= to);
};

/* ---------------- GL-lite: balanced journals + trial balance -------- */

export interface JournalLine {
  account: string;
  debitPaise: number;
  creditPaise: number;
}
export interface JournalCheck { ok: boolean; errors: string[]; debitPaise: number; creditPaise: number }

/** A journal must balance: >=2 lines, each line one-sided, Dr == Cr > 0. */
export function validateJournal(lines: JournalLine[]): JournalCheck {
  const errors: string[] = [];
  const clean = (lines ?? []).filter((l) => l && (int(l.debitPaise) !== 0 || int(l.creditPaise) !== 0 || String(l.account ?? "").trim()));
  if (clean.length < 2) errors.push("A journal needs at least two lines (one debit, one credit).");
  let debitPaise = 0, creditPaise = 0;
  for (const l of clean) {
    const d = int(l.debitPaise), c = int(l.creditPaise);
    if (!String(l.account ?? "").trim()) errors.push("Every journal line needs an account name.");
    if (d < 0 || c < 0) errors.push(`"${l.account}": amounts cannot be negative.`);
    if (d > 0 && c > 0) errors.push(`"${l.account}": a line is either debit or credit, not both.`);
    if (d === 0 && c === 0) errors.push(`"${l.account}": enter a debit or a credit amount.`);
    debitPaise += Math.max(0, d); creditPaise += Math.max(0, c);
  }
  if (debitPaise === 0 || creditPaise === 0) errors.push("A journal needs both a debit and a credit side.");
  else if (debitPaise !== creditPaise)
    errors.push(`Journal does not balance: debits ₹${(debitPaise / 100).toFixed(2)} vs credits ₹${(creditPaise / 100).toFixed(2)}.`);
  return { ok: errors.length === 0, errors, debitPaise, creditPaise };
}

export interface TrialBalanceRow { account: string; debitPaise: number; creditPaise: number; balancePaise: number }
export function trialBalance(
  rows: { account: string; debit_paise?: number; credit_paise?: number; debitPaise?: number; creditPaise?: number }[],
): { rows: TrialBalanceRow[]; totalDebitPaise: number; totalCreditPaise: number; balanced: boolean } {
  const by = new Map<string, TrialBalanceRow>();
  for (const r of rows ?? []) {
    const account = String(r.account ?? "").trim() || "(unnamed)";
    const row = by.get(account) ?? { account, debitPaise: 0, creditPaise: 0, balancePaise: 0 };
    row.debitPaise += int(r.debit_paise ?? r.debitPaise);
    row.creditPaise += int(r.credit_paise ?? r.creditPaise);
    row.balancePaise = row.debitPaise - row.creditPaise;
    by.set(account, row);
  }
  const out = [...by.values()].sort((a, b) => a.account.localeCompare(b.account));
  const totalDebitPaise = out.reduce((s, r) => s + r.debitPaise, 0);
  const totalCreditPaise = out.reduce((s, r) => s + r.creditPaise, 0);
  return { rows: out, totalDebitPaise, totalCreditPaise, balanced: totalDebitPaise === totalCreditPaise };
}

/** Standard account heads offered in the journal form (free text still allowed). */
export const GL_ACCOUNTS = [
  "Cash", "Bank", "Accounts receivable", "Accounts payable", "Sales",
  "Purchases", "Inventory", "GST input credit", "GST payable", "TDS payable",
  "Rent expense", "Salary expense", "Marketing expense", "Software expense",
  "Travel expense", "Utilities expense", "Depreciation expense",
  "Owner capital", "Owner drawings", "Loans payable", "Fixed assets",
] as const;

/* ---------------- P&L over an explicit date range ------------------- */

export interface PlInvoice { status: string; issue_date?: string | null; subtotal_paise: number; tax_paise?: number; total_paise: number; doc_type?: string | null }
export interface PlExpense { spent_on?: string | null; amount_paise: number; category?: string | null }
export interface ProfitAndLoss {
  from: string; to: string;
  revenuePaise: number; creditNotesPaise: number; netRevenuePaise: number;
  cogsPaise: number; grossProfitPaise: number;
  expensesPaise: number; expensesByCategory: { category: string; amountPaise: number }[];
  netProfitPaise: number; invoiceCount: number; expenseCount: number;
}

/**
 * Accrual P&L, ex-GST: issued invoices (not draft/cancelled/proforma/
 * challan) by issue_date, minus credit notes, minus COGS (when the
 * caller can compute it from cost prices), minus expenses by spent_on.
 * Callers must pass ALL rows in range (paginate) — no silent caps.
 */
export function profitAndLoss(input: {
  invoices: PlInvoice[]; expenses: PlExpense[];
  creditNotes?: { amount_paise: number; created_at?: string | null }[];
  cogsPaise?: number; from: string; to: string;
}): ProfitAndLoss {
  const inv = (input.invoices ?? []).filter((i) =>
    !["draft", "cancelled"].includes(i.status) &&
    !["proforma", "challan"].includes(String(i.doc_type ?? "invoice")) &&
    inRange(i.issue_date, input.from, input.to));
  const revenuePaise = inv.reduce((s, i) => s + int(i.subtotal_paise), 0);
  const creditNotesPaise = (input.creditNotes ?? [])
    .filter((c) => inRange(c.created_at, input.from, input.to))
    .reduce((s, c) => s + int(c.amount_paise), 0);
  const exp = (input.expenses ?? []).filter((e) => inRange(e.spent_on, input.from, input.to));
  const byCat = new Map<string, number>();
  for (const e of exp) byCat.set(e.category || "other", (byCat.get(e.category || "other") ?? 0) + int(e.amount_paise));
  const expensesPaise = exp.reduce((s, e) => s + int(e.amount_paise), 0);
  const cogsPaise = Math.max(0, int(input.cogsPaise));
  const netRevenuePaise = revenuePaise - creditNotesPaise;
  const grossProfitPaise = netRevenuePaise - cogsPaise;
  return {
    from: input.from, to: input.to, revenuePaise, creditNotesPaise, netRevenuePaise,
    cogsPaise, grossProfitPaise, expensesPaise,
    expensesByCategory: [...byCat.entries()].map(([category, amountPaise]) => ({ category, amountPaise }))
      .sort((a, b) => b.amountPaise - a.amountPaise),
    netProfitPaise: grossProfitPaise - expensesPaise,
    invoiceCount: inv.length, expenseCount: exp.length,
  };
}

/* ---------------- GSTR-1 / GSTR-3B working summaries ---------------- */

export interface GstInvoice extends PlInvoice {
  number: string; customer_name: string; customer_gstin?: string | null;
  customer_state?: string | null; tax_percent?: number;
}
export interface Gstr1Row {
  section: "B2B" | "B2C"; number: string; issueDate: string; customerName: string;
  customerGstin: string; placeOfSupply: string; taxablePaise: number; ratePercent: number;
  cgstPaise: number; sgstPaise: number; igstPaise: number; totalPaise: number;
}

/** Filing-working GSTR-1 rows: period-filtered, draft/cancelled/proforma
 *  excluded, B2B when a buyer GSTIN exists, tax split by place of supply. */
export function gstr1Rows(invoices: GstInvoice[], opts: { period?: string; sellerGstin?: string | null } = {}): Gstr1Row[] {
  return (invoices ?? [])
    .filter((i) => !["draft", "cancelled"].includes(i.status))
    .filter((i) => !["proforma", "challan"].includes(String(i.doc_type ?? "invoice")))
    .filter((i) => !opts.period || String(i.issue_date ?? "").startsWith(opts.period))
    .map((i) => {
      const pos = resolvePlaceOfSupply({
        sellerGstin: opts.sellerGstin, buyerGstin: i.customer_gstin, buyerState: i.customer_state,
      });
      const gst = splitGst(int(i.tax_paise), pos.interState);
      return {
        section: i.customer_gstin ? "B2B" as const : "B2C" as const,
        number: i.number, issueDate: String(i.issue_date ?? ""), customerName: i.customer_name,
        customerGstin: i.customer_gstin ?? "",
        placeOfSupply: pos.placeOfSupplyCode ?? "",
        taxablePaise: int(i.subtotal_paise), ratePercent: Number(i.tax_percent ?? 0),
        cgstPaise: gst.cgstPaise, sgstPaise: gst.sgstPaise, igstPaise: gst.igstPaise,
        totalPaise: int(i.total_paise),
      };
    })
    .sort((a, b) => a.section.localeCompare(b.section) || a.issueDate.localeCompare(b.issueDate) || a.number.localeCompare(b.number));
}

export function gstr3bSummary(
  invoices: GstInvoice[],
  vendorBills: { bill_date?: string | null; tax_paise: number }[],
  opts: { period: string; sellerGstin?: string | null },
) {
  const rows = gstr1Rows(invoices, opts);
  const outwardTaxablePaise = rows.reduce((s, r) => s + r.taxablePaise, 0);
  const cgstPaise = rows.reduce((s, r) => s + r.cgstPaise, 0);
  const sgstPaise = rows.reduce((s, r) => s + r.sgstPaise, 0);
  const igstPaise = rows.reduce((s, r) => s + r.igstPaise, 0);
  const outputTaxPaise = cgstPaise + sgstPaise + igstPaise;
  const itcPaise = (vendorBills ?? [])
    .filter((b) => String(b.bill_date ?? "").startsWith(opts.period))
    .reduce((s, b) => s + int(b.tax_paise), 0);
  return {
    period: opts.period, invoiceCount: rows.length,
    b2bCount: rows.filter((r) => r.section === "B2B").length,
    b2cCount: rows.filter((r) => r.section === "B2C").length,
    outwardTaxablePaise, cgstPaise, sgstPaise, igstPaise, outputTaxPaise,
    itcPaise, netPayablePaise: Math.max(0, outputTaxPaise - itcPaise),
    itcCarriedForwardPaise: Math.max(0, itcPaise - outputTaxPaise),
  };
}

/** HSN-wise summary from invoice lines (hsn may be blank on legacy lines). */
export function hsnSummary(lines: { hsn_code?: string | null; description: string; qty: number; unit_price_paise: number; gst_rate?: number | null }[]) {
  const by = new Map<string, { hsn: string; description: string; qty: number; taxablePaise: number; ratePercent: number; taxPaise: number }>();
  for (const l of lines ?? []) {
    const hsn = String(l.hsn_code ?? "").trim() || "(no HSN)";
    const rate = Number(l.gst_rate ?? 0);
    const key = `${hsn}|${rate}`;
    const row = by.get(key) ?? { hsn, description: l.description, qty: 0, taxablePaise: 0, ratePercent: rate, taxPaise: 0 };
    const taxable = int(l.qty) * int(l.unit_price_paise);
    row.qty += int(l.qty); row.taxablePaise += taxable;
    row.taxPaise += Math.round(taxable * rate / 100);
    by.set(key, row);
  }
  return [...by.values()].sort((a, b) => a.hsn.localeCompare(b.hsn));
}

/* ---------------- TDS: section, PAN, base excluding GST ------------- */

/** Common sections + indicative default rates. The rate stays editable
 *  per bill (payee type/thresholds change it); section+PAN are recorded
 *  for the 26Q working sheet. Verify rates against current law. */
export const TDS_SECTIONS: Record<string, { label: string; defaultPercent: number }> = {
  "194C": { label: "194C — contractor payments", defaultPercent: 2 },
  "194J": { label: "194J — professional / technical services", defaultPercent: 10 },
  "194I": { label: "194I — rent (land/building/furniture)", defaultPercent: 10 },
  "194H": { label: "194H — commission / brokerage", defaultPercent: 2 },
  "194A": { label: "194A — interest (other than securities)", defaultPercent: 10 },
  "194D": { label: "194D — insurance commission", defaultPercent: 5 },
  "194Q": { label: "194Q — purchase of goods", defaultPercent: 0.1 },
  "194R": { label: "194R — benefit / perquisite", defaultPercent: 10 },
  "195": { label: "195 — payment to non-resident", defaultPercent: 20 },
};

export function isValidPan(pan: string | null | undefined): boolean {
  return /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(String(pan ?? "").trim().toUpperCase());
}

/** TDS is charged on the amount EXCLUDING GST (CBDT clarification),
 *  not on the GST-inclusive bill total the old code used. */
export function tdsForBill(input: { amountPaise: number; taxPaise: number; tdsPercent: number }) {
  const basePaise = Math.max(0, int(input.amountPaise) - int(input.taxPaise));
  const percent = Math.min(30, Math.max(0, Number(input.tdsPercent) || 0));
  const tdsPaise = Math.round(basePaise * percent / 100);
  return { basePaise, tdsPaise, payablePaise: Math.max(0, int(input.amountPaise) - tdsPaise) };
}

/* ---------------- Bank reconciliation: one line, one invoice -------- */

export interface BankLine { lineNo: number; date: string | null; amountPaise: number; reference: string; narration: string }
export interface ReconInvoice { id: string; number: string; total_paise: number; amount_paid_paise?: number; status: string; issue_date?: string | null }
export interface ReconMatch { line: BankLine; invoiceId: string; invoiceNumber: string; amountPaise: number; reason: string }
export interface ReconPlan { matches: ReconMatch[]; ambiguous: { line: BankLine; candidateNumbers: string[] }[]; unmatchedLines: BankLine[] }

const splitCsvLine = (line: string): string[] => {
  const out: string[] = []; let cur = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { out.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
};

const parseAmountPaise = (cell: string): number | null => {
  const cleaned = String(cell ?? "").replace(/[₹,\s]/g, "").replace(/\((.*)\)/, "-$1");
  if (!/^-?\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
};

const parseDateCell = (cell: string): string | null => {
  const s = String(cell ?? "").trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return null;
};

/**
 * Parse a pasted bank statement. With a header row we read the credit /
 * amount, date and reference/narration columns by name; without one we
 * take the LAST numeric cell as the amount (never every number in the
 * row — dates/UTRs/balances used to flip invoices paid, audit P0-5).
 * Only positive (money-in) lines are returned.
 */
export function parseBankCsv(csv: string): BankLine[] {
  const rawLines = String(csv ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (rawLines.length === 0) return [];
  const header = splitCsvLine(rawLines[0]).map((c) => c.toLowerCase());
  const hasHeader = header.some((c) => /amount|credit|deposit|date|narration|description|reference|particular/.test(c));
  const find = (...names: string[]) => header.findIndex((c) => names.some((n) => c.includes(n)));
  const amountIdx = hasHeader ? Math.max(find("credit", "deposit"), -1) : -1;
  const genericAmountIdx = hasHeader ? find("amount") : -1;
  const dateIdx = hasHeader ? find("date") : -1;
  const refIdx = hasHeader ? find("reference", "utr", "cheque", "ref") : -1;
  const narrIdx = hasHeader ? find("narration", "description", "particular", "remarks") : -1;
  const lines: BankLine[] = [];
  rawLines.slice(hasHeader ? 1 : 0).forEach((raw, i) => {
    const cells = splitCsvLine(raw);
    let amountPaise: number | null = null;
    const idx = amountIdx >= 0 ? amountIdx : genericAmountIdx;
    if (idx >= 0) amountPaise = parseAmountPaise(cells[idx] ?? "");
    if (amountPaise === null && !hasHeader) {
      for (let c = cells.length - 1; c >= 0; c--) {
        amountPaise = parseAmountPaise(cells[c]);
        if (amountPaise !== null) break;
      }
    }
    if (amountPaise === null || amountPaise <= 0) return;
    const date = (dateIdx >= 0 ? parseDateCell(cells[dateIdx] ?? "") : null)
      ?? cells.map(parseDateCell).find(Boolean) ?? null;
    const narration = narrIdx >= 0 ? (cells[narrIdx] ?? "") : cells.join(" ");
    const reference = refIdx >= 0 ? (cells[refIdx] ?? "") : narration;
    lines.push({ lineNo: i + (hasHeader ? 2 : 1), date, amountPaise, reference, narration });
  });
  return lines;
}

/**
 * One statement line pays at most one invoice, and one invoice is paid
 * by at most one line. A line matches only when its amount equals the
 * invoice balance due exactly; when several open invoices share that
 * amount, the line must name one of them (invoice number in the
 * reference/narration) or it is reported ambiguous and left alone —
 * the old flip-every-same-amount behaviour is gone.
 */
export function planBankReconciliation(lines: BankLine[], invoices: ReconInvoice[]): ReconPlan {
  const open = (invoices ?? []).filter((i) => ["sent", "overdue", "partially_paid"].includes(i.status));
  const dueOf = (i: ReconInvoice) => int(i.total_paise) - int(i.amount_paid_paise);
  const used = new Set<string>();
  const matches: ReconMatch[] = [];
  const ambiguous: ReconPlan["ambiguous"] = [];
  const unmatchedLines: BankLine[] = [];
  for (const line of lines ?? []) {
    const candidates = open.filter((i) => !used.has(i.id) && dueOf(i) === line.amountPaise && dueOf(i) > 0);
    if (candidates.length === 0) { unmatchedLines.push(line); continue; }
    const hay = `${line.reference} ${line.narration}`.toLowerCase();
    const named = candidates.filter((i) => i.number && hay.includes(i.number.toLowerCase()));
    const pick = named.length === 1 ? named[0] : candidates.length === 1 ? candidates[0] : null;
    if (!pick) {
      ambiguous.push({ line, candidateNumbers: candidates.map((c) => c.number) });
      continue;
    }
    used.add(pick.id);
    matches.push({
      line, invoiceId: pick.id, invoiceNumber: pick.number, amountPaise: line.amountPaise,
      reason: named.length === 1 ? "amount + invoice number in reference" : "unique amount match",
    });
  }
  return { matches, ambiguous, unmatchedLines };
}

/* ---------------- Inventory: cost, valuation, COGS, warehouses ------ */

export interface StockProduct {
  id: string; name: string; price_paise: number;
  cost_price_paise?: number | null; stock_quantity?: number | null;
}

/** Weighted-average cost after receiving qty at a unit cost. */
export function weightedAverageCost(input: {
  existingQty: number; existingCostPaise: number; receivedQty: number; receivedUnitCostPaise: number;
}): number {
  const eq = Math.max(0, int(input.existingQty)), rq = Math.max(0, int(input.receivedQty));
  if (rq === 0) return Math.max(0, int(input.existingCostPaise));
  if (eq === 0 || int(input.existingCostPaise) <= 0) return Math.max(0, int(input.receivedUnitCostPaise));
  return Math.round((eq * int(input.existingCostPaise) + rq * int(input.receivedUnitCostPaise)) / (eq + rq));
}

export function stockValuation(products: StockProduct[]) {
  let atCostPaise = 0, atSellingPaise = 0, units = 0, missingCostCount = 0;
  for (const p of products ?? []) {
    const qty = Math.max(0, int(p.stock_quantity));
    units += qty;
    atSellingPaise += qty * int(p.price_paise);
    if (int(p.cost_price_paise) > 0) atCostPaise += qty * int(p.cost_price_paise);
    else if (qty > 0) missingCostCount++;
  }
  return {
    atCostPaise, atSellingPaise, units, missingCostCount,
    potentialMarginPaise: atSellingPaise - atCostPaise,
  };
}

/** COGS for sold lines at current cost price; lines without a cost are
 *  counted so the P&L can say COGS is understated instead of hiding it. */
export function cogsForLines(
  lines: { product_id?: string | null; name?: string; qty: number }[],
  products: StockProduct[],
) {
  const byId = new Map((products ?? []).map((p) => [p.id, p]));
  const byName = new Map((products ?? []).map((p) => [p.name.toLowerCase(), p]));
  let cogsPaise = 0, missingCostLines = 0;
  for (const l of lines ?? []) {
    const p = (l.product_id && byId.get(l.product_id))
      || (l.name ? byName.get(l.name.toLowerCase()) : undefined);
    if (!p || int(p.cost_price_paise) <= 0) { missingCostLines++; continue; }
    cogsPaise += int(l.qty) * int(p.cost_price_paise);
  }
  return { cogsPaise, missingCostLines };
}

export interface WarehouseDivergence { productId: string; name: string; productTotal: number; warehouseTotal: number; correctedTotal: number }
/**
 * products.stock_quantity vs Σ warehouse_stock (audit D10). Only
 * products that HAVE warehouse rows are governed by locations; for
 * those, the warehouse sum is the truth and the product total is
 * corrected to it. Products with no location rows keep their total.
 */
export function warehouseDivergences(
  products: StockProduct[],
  warehouseStock: { product_id: string; quantity: number }[],
): WarehouseDivergence[] {
  const sums = new Map<string, number>();
  for (const r of warehouseStock ?? []) sums.set(r.product_id, (sums.get(r.product_id) ?? 0) + int(r.quantity));
  const out: WarehouseDivergence[] = [];
  for (const p of products ?? []) {
    if (!sums.has(p.id)) continue;
    const warehouseTotal = sums.get(p.id) ?? 0;
    const productTotal = int(p.stock_quantity);
    if (warehouseTotal !== productTotal)
      out.push({ productId: p.id, name: p.name, productTotal, warehouseTotal, correctedTotal: warehouseTotal });
  }
  return out;
}

/* ---------------- POS: per-item GST, receipt, returns, khata -------- */

export interface PosTaxLine { name: string; qty: number; price_paise: number; gst_rate?: number | null; product_id?: string | null }
export const POS_DEFAULT_GST_PERCENT = 5;

/**
 * One tax rule for both POS flows (audit D4): each line is taxed at its
 * product GST rate, falling back to the counter default only when the
 * product has no rate set. Discount is spread pro-rata before tax.
 */
export function posTax(lines: PosTaxLine[], discountPaise = 0, defaultRatePercent = POS_DEFAULT_GST_PERCENT) {
  const subtotalPaise = (lines ?? []).reduce((s, l) => s + int(l.qty) * int(l.price_paise), 0);
  const discount = Math.min(Math.max(0, int(discountPaise)), subtotalPaise);
  const factor = subtotalPaise > 0 ? (subtotalPaise - discount) / subtotalPaise : 1;
  const byRate = new Map<number, { ratePercent: number; taxablePaise: number; taxPaise: number }>();
  let taxPaise = 0;
  for (const l of lines ?? []) {
    const rate = l.gst_rate == null || !Number.isFinite(Number(l.gst_rate))
      ? defaultRatePercent : Math.min(100, Math.max(0, Number(l.gst_rate)));
    const taxable = Math.round(int(l.qty) * int(l.price_paise) * factor);
    const tax = Math.round(taxable * rate / 100);
    taxPaise += tax;
    const row = byRate.get(rate) ?? { ratePercent: rate, taxablePaise: 0, taxPaise: 0 };
    row.taxablePaise += taxable; row.taxPaise += tax;
    byRate.set(rate, row);
  }
  const taxablePaise = subtotalPaise - discount;
  return {
    subtotalPaise, discountPaise: discount, taxablePaise, taxPaise,
    totalPaise: taxablePaise + taxPaise,
    // Blended rate for the single tax_percent column on the Books invoice.
    blendedRatePercent: taxablePaise > 0 ? Math.round((taxPaise / taxablePaise) * 10000) / 100 : 0,
    byRate: [...byRate.values()].sort((a, b) => a.ratePercent - b.ratePercent),
  };
}

export function posReceiptText(input: {
  businessName: string; billNumber?: string | null; customerName?: string | null;
  lines: PosTaxLine[]; discountPaise?: number; paymentMode: string; date?: string;
}): string {
  const t = posTax(input.lines, input.discountPaise ?? 0);
  const rs = (p: number) => `₹${(p / 100).toFixed(2)}`;
  const out = [
    input.businessName,
    input.billNumber ? `Bill ${input.billNumber}` : "Bill",
    input.date ? `Date ${input.date}` : "",
    input.customerName ? `Customer ${input.customerName}` : "",
    "------------------------------",
    ...(input.lines ?? []).map((l) =>
      `${l.qty} x ${l.name}  ${rs(int(l.qty) * int(l.price_paise))}`),
    "------------------------------",
    `Subtotal  ${rs(t.subtotalPaise)}`,
    ...(t.discountPaise > 0 ? [`Discount  -${rs(t.discountPaise)}`] : []),
    ...t.byRate.map((r) => `GST ${r.ratePercent}%  ${rs(r.taxPaise)}`),
    `Total  ${rs(t.totalPaise)}`,
    `Paid via ${input.paymentMode}`,
    "Thank you!",
  ];
  return out.filter(Boolean).join("\n");
}

export interface PosReturnPlan {
  ok: boolean; errors: string[];
  refundPaise: number; taxPaise: number; taxablePaise: number;
  lines: { name: string; qty: number; price_paise: number; product_id?: string | null; gst_rate?: number | null }[];
}

/** Validate a return against what was actually sold (minus prior
 *  returns) and price the refund incl. the tax that was charged. */
export function planPosReturn(input: {
  soldLines: PosTaxLine[];
  alreadyReturned?: { name: string; qty: number; product_id?: string | null }[];
  returnLines: { name: string; qty: number; product_id?: string | null }[];
}): PosReturnPlan {
  const errors: string[] = [];
  const key = (l: { name: string; product_id?: string | null }) =>
    l.product_id ? `id:${l.product_id}` : `name:${l.name.toLowerCase()}`;
  const sold = new Map<string, PosTaxLine & { returnedQty: number }>();
  for (const l of input.soldLines ?? []) {
    const k = key(l);
    const row = sold.get(k) ?? { ...l, qty: 0, returnedQty: 0 };
    row.qty += int(l.qty); sold.set(k, row);
  }
  for (const r of input.alreadyReturned ?? []) {
    const row = sold.get(key(r));
    if (row) row.returnedQty += int(r.qty);
  }
  const lines: PosReturnPlan["lines"] = [];
  for (const r of input.returnLines ?? []) {
    const qty = int(r.qty);
    if (qty <= 0) continue;
    const row = sold.get(key(r));
    if (!row) { errors.push(`"${r.name}" was not on this bill.`); continue; }
    const returnable = row.qty - row.returnedQty;
    if (qty > returnable)
      errors.push(`"${r.name}": only ${Math.max(0, returnable)} returnable (sold ${row.qty}, already returned ${row.returnedQty}).`);
    else lines.push({ name: row.name, qty, price_paise: row.price_paise, product_id: row.product_id ?? null, gst_rate: row.gst_rate ?? null });
  }
  if (lines.length === 0 && errors.length === 0) errors.push("Pick at least one item to return.");
  const t = posTax(lines);
  return {
    ok: errors.length === 0, errors,
    refundPaise: t.totalPaise, taxPaise: t.taxPaise, taxablePaise: t.taxablePaise, lines,
  };
}

/** Khata (credit) ledger grouped by customer from open POS/Books dues. */
export function khataLedger(rows: {
  customer_name?: string | null; total_paise: number; amount_paid_paise?: number;
  status?: string; payment_mode?: string; created_at?: string | null; issue_date?: string | null;
}[]) {
  const by = new Map<string, { customerName: string; bills: number; outstandingPaise: number; oldestDate: string | null }>();
  for (const r of rows ?? []) {
    const isKhata = r.payment_mode === "khata"
      || ["sent", "overdue", "partially_paid"].includes(String(r.status ?? ""));
    if (!isKhata) continue;
    const due = int(r.total_paise) - int(r.amount_paid_paise);
    if (due <= 0) continue;
    const name = String(r.customer_name ?? "").trim() || "Walk-in";
    const row = by.get(name.toLowerCase()) ?? { customerName: name, bills: 0, outstandingPaise: 0, oldestDate: null };
    row.bills++; row.outstandingPaise += due;
    const d = String(r.issue_date ?? r.created_at ?? "").slice(0, 10) || null;
    if (d && (!row.oldestDate || d < row.oldestDate)) row.oldestDate = d;
    by.set(name.toLowerCase(), row);
  }
  return [...by.values()].sort((a, b) => b.outstandingPaise - a.outstandingPaise);
}
