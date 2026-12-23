/**
 * Phase 6 pure insight/consent logic (spec §11-12).
 *
 * Every number Urbis reports is computed here from real workspace
 * rows fetched org-scoped by tool-service — never invented, never
 * another workspace's data. Pure so each summariser and consent
 * decision is unit-tested without a DB.
 */

export const inr = (paise: number) =>
  `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

type Row = Record<string, unknown>;
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/* ---------------- Books ---------------- */

export interface InvoiceSummary {
  count: number;
  totalPaise: number;
  paidPaise: number;
  outstandingPaise: number;
  overdueCount: number;
  overduePaise: number;
}

export function summarizeInvoices(
  rows: Row[], todayIso: string
): InvoiceSummary {
  let total = 0, paid = 0, overdueCount = 0, overdue = 0;
  for (const r of rows) {
    const t = num(r.total_paise), p = num(r.amount_paid_paise);
    total += t; paid += Math.min(p, t);
    const open = ["sent", "partially_paid", "overdue"].includes(String(r.status));
    const due = typeof r.due_date === "string" ? r.due_date.slice(0, 10) : null;
    if (open && (r.status === "overdue" || (due && due < todayIso))) {
      overdueCount++;
      overdue += Math.max(0, t - p);
    }
  }
  return {
    count: rows.length, totalPaise: total, paidPaise: paid,
    outstandingPaise: Math.max(0, total - paid),
    overdueCount, overduePaise: overdue,
  };
}

/** Reminder draft text — a draft for human review, never auto-sent. */
export function invoiceReminderDraft(input: {
  orgName: string; customerName: string; number: string;
  outstandingPaise: number; dueDate: string | null;
}): { subject: string; body: string } {
  return {
    subject: `Reminder: invoice ${input.number} from ${input.orgName} — ${inr(input.outstandingPaise)} due`,
    body:
      `Hello ${input.customerName},\n\nA friendly reminder that invoice ` +
      `${input.number} from ${input.orgName} has ${inr(input.outstandingPaise)} ` +
      `outstanding${input.dueDate ? ` (due ${input.dueDate})` : ""}. ` +
      `Please let us know if you need the invoice resent or have already paid.\n\nThank you.`,
  };
}

/* ---------------- Inventory ---------------- */

export interface LowStockItem {
  id: string; name: string; stock: number; reorderLevel: number;
  pricePaise: number; suggestedQty: number;
}

export function lowStockItems(rows: Row[]): LowStockItem[] {
  return rows
    .filter((r) => r.active !== false)
    .map((r) => ({
      id: String(r.id), name: String(r.name ?? "Product"),
      stock: num(r.stock_quantity),
      reorderLevel: r.reorder_level == null ? 5 : num(r.reorder_level),
      pricePaise: num(r.price_paise),
    }))
    .filter((p) => p.stock <= p.reorderLevel)
    .map((p) => ({
      ...p,
      // Same reorder maths as the existing low-stock PO action.
      suggestedQty: Math.max(10, p.reorderLevel * 2 - p.stock),
    }))
    .sort((a, b) => a.stock - b.stock || a.name.localeCompare(b.name));
}

/* ---------------- POS ---------------- */

export interface PosDaySummary {
  date: string; salesCount: number; totalPaise: number;
  byMode: Record<string, { count: number; totalPaise: number }>;
  openOrders: number; openTotalPaise: number;
}

export function summarizePosDay(input: {
  date: string; sales: Row[]; orders: Row[];
}): PosDaySummary {
  const byMode: PosDaySummary["byMode"] = {};
  let total = 0;
  for (const s of input.sales) {
    const mode = String(s.payment_mode ?? "cash");
    byMode[mode] ??= { count: 0, totalPaise: 0 };
    byMode[mode].count++;
    byMode[mode].totalPaise += num(s.total_paise);
    total += num(s.total_paise);
  }
  const open = input.orders.filter((o) =>
    ["open", "kot_sent", "billed"].includes(String(o.status)));
  return {
    date: input.date, salesCount: input.sales.length, totalPaise: total,
    byMode, openOrders: open.length,
    openTotalPaise: open.reduce((sum, o) => sum + num(o.total_paise), 0),
  };
}

/* ---------------- Consent (WhatsApp / Campaigns) ---------------- */

export interface WhatsAppConsentInput {
  /** Matched lead/contact row, or null when no record matches. */
  record: { phone?: unknown; whatsapp_opt_in?: unknown; do_not_contact?: unknown } | null;
}

/**
 * Urbis WhatsApp consent gate — stricter than the manual inbox:
 * a matched CRM record is required, it must have explicitly opted
 * in (whatsapp_opt_in === true), must not be do-not-contact, and
 * must have a usable phone. Anything else is refused with a reason.
 */
export function whatsAppConsentDecision(
  input: WhatsAppConsentInput
): { ok: true; phone: string } | { ok: false; error: string } {
  const r = input.record;
  if (!r)
    return { ok: false, error: "No matching lead/contact in this workspace — Urbis only messages people with a recorded opt-in." };
  if (r.do_not_contact === true)
    return { ok: false, error: "This person is marked Do not contact — message not sent." };
  if (r.whatsapp_opt_in !== true)
    return { ok: false, error: "This person has not opted in to WhatsApp messages — message not sent. Record their opt-in on their record first." };
  const phone = String(r.phone ?? "").replace(/\D/g, "");
  if (phone.length < 10)
    return { ok: false, error: "This record has no usable WhatsApp phone number." };
  return { ok: true, phone: phone.length === 10 ? `91${phone}` : phone };
}

export type CampaignAudienceKind = "leads" | "contacts" | "subscribers" | "all";

export interface CampaignSegment {
  source?: string; status?: string; min_score?: number;
  /** Who the campaign mails. Default "leads" (legacy campaigns). */
  audience?: CampaignAudienceKind;
  /** Saved audience_segments id — resolved by campaign-send. */
  segment_id?: string;
  lifecycle?: string; city?: string;
}

export interface CampaignAudience {
  /** People that will actually receive mail (each tagged _kind). */
  eligible: Row[];
  /** Segment matches excluded by suppression / do-not-contact. */
  excluded: number;
  /** Segment matches before consent exclusions. */
  matched: number;
  byKind: Record<"lead" | "contact", number>;
}

const validEmail = (v: unknown) =>
  typeof v === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim());

/**
 * Campaign consent filter shared by stats, preview and the real
 * send: segment-matched leads/contacts/subscribers minus email
 * suppressions minus do-not-contact, deduped by email (a lead and a
 * contact with the same email get ONE mail; the lead row wins so
 * campaign_members.lead_id stays populated). Subscribers are
 * contacts with a recorded email opt-in (email_opt_in === true,
 * set by the Forms subscriber target / newsletter flow) — never
 * presumed. One implementation — stats can never promise a bigger
 * audience than the send will mail.
 */
export function campaignAudience(input: {
  leads: Row[];
  contacts?: Row[];
  segment: CampaignSegment;
  suppressedEmails: Iterable<string>;
  doNotContactEmails: Iterable<string>;
}): CampaignAudience {
  const blocked = new Set<string>();
  for (const e of input.suppressedEmails) blocked.add(e.trim().toLowerCase());
  for (const e of input.doNotContactEmails) blocked.add(e.trim().toLowerCase());
  const seg = input.segment;
  const kind = seg.audience ?? "leads";
  const leadMatches = (kind === "leads" || kind === "all")
    ? input.leads.filter((l) => {
        if (!validEmail(l.email)) return false;
        if (seg.source && l.source !== seg.source) return false;
        if (seg.status && l.status !== seg.status) return false;
        if (num(l.score) < (seg.min_score ?? 0)) return false;
        return true;
      }).map((l): Row => ({ ...l, _kind: "lead" }))
    : [];
  const contactMatches = (kind !== "leads")
    ? (input.contacts ?? []).filter((c) => {
        if (!validEmail(c.email)) return false;
        if (kind === "subscribers" && c.email_opt_in !== true) return false;
        if (seg.lifecycle && c.lifecycle_stage !== seg.lifecycle) return false;
        if (seg.city && String(c.city ?? c.billing_city ?? "").toLowerCase()
          !== seg.city.toLowerCase()) return false;
        if (seg.status && c.lifecycle_stage !== seg.status) return false;
        return true;
      }).map((c): Row => ({ ...c, _kind: "contact" }))
    : [];
  const seen = new Set<string>();
  const matchedRows: Row[] = [];
  for (const r of [...leadMatches, ...contactMatches]) {
    const key = String(r.email).trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    matchedRows.push(r);
  }
  const eligible = matchedRows.filter(
    (l) => !blocked.has(String(l.email).trim().toLowerCase()));
  return {
    eligible, matched: matchedRows.length,
    excluded: matchedRows.length - eligible.length,
    byKind: {
      lead: eligible.filter((r) => r._kind === "lead").length,
      contact: eligible.filter((r) => r._kind === "contact").length,
    },
  };
}

/* ---------------- People ---------------- */

export interface HeadcountSummary {
  total: number; active: number; onLeave: number; exited: number;
  byDepartment: Record<string, number>;
  pendingLeave: number; upcomingApprovedLeave: number;
}

export function summarizeHeadcount(
  employees: Row[], leave: Row[], todayIso: string
): HeadcountSummary {
  const byDepartment: Record<string, number> = {};
  let active = 0, onLeave = 0, exited = 0;
  for (const e of employees) {
    if (e.status === "active") active++;
    else if (e.status === "on_leave") onLeave++;
    else if (e.status === "exited") exited++;
    if (e.status !== "exited") {
      const dept = String(e.department ?? "").trim() || "No department";
      byDepartment[dept] = (byDepartment[dept] ?? 0) + 1;
    }
  }
  return {
    total: employees.length, active, onLeave, exited, byDepartment,
    pendingLeave: leave.filter((l) => l.status === "pending").length,
    upcomingApprovedLeave: leave.filter((l) =>
      l.status === "approved" &&
      typeof l.end_date === "string" && l.end_date.slice(0, 10) >= todayIso
    ).length,
  };
}

export interface PayrollSummary {
  month: string; status: string; totalNetPaise: number;
  payslipCount: number; totalGrossPaise: number; totalDeductionsPaise: number;
}

/** Aggregate only — individual salaries never leave this function. */
export function summarizePayroll(run: Row, payslips: Row[]): PayrollSummary {
  const gross = payslips.reduce((s, p) => s + num(p.gross_paise), 0);
  const net = payslips.reduce((s, p) => s + num(p.net_paise), 0);
  return {
    month: String(run.month), status: String(run.status),
    totalNetPaise: num(run.total_net_paise) || net,
    payslipCount: payslips.length,
    totalGrossPaise: gross,
    totalDeductionsPaise: Math.max(0, gross - net),
  };
}

/* ---------------- Analytics insights ---------------- */

export interface InsightsSummary {
  revenue: {
    invoicedPaise: number; collectedPaise: number;
    outstandingPaise: number; invoiceCount: number;
  };
  pipeline: {
    openDeals: number; openValuePaise: number;
    wonDeals: number; wonValuePaise: number; lostDeals: number;
    byStage: Record<string, { count: number; valuePaise: number }>;
  };
  funnel: {
    leads: number; qualifiedLeads: number; convertedLeads: number;
    deals: number; wonDeals: number;
    leadToDealPct: number | null; dealWinPct: number | null;
  };
}

export function summarizeInsights(input: {
  invoices: Row[]; deals: Row[]; leads: Row[];
}): InsightsSummary {
  const inv = summarizeInvoices(input.invoices, "9999-12-31");
  const byStage: InsightsSummary["pipeline"]["byStage"] = {};
  let openDeals = 0, openValue = 0, won = 0, wonValue = 0, lost = 0;
  for (const d of input.deals) {
    const stage = String(d.stage ?? "Unknown");
    byStage[stage] ??= { count: 0, valuePaise: 0 };
    byStage[stage].count++;
    byStage[stage].valuePaise += num(d.amount_paise);
    if (/won/i.test(stage)) { won++; wonValue += num(d.amount_paise); }
    else if (/lost/i.test(stage)) lost++;
    else if (!/closed/i.test(stage)) { openDeals++; openValue += num(d.amount_paise); }
  }
  const qualified = input.leads.filter((l) =>
    ["qualified", "converted"].includes(String(l.status))).length;
  const converted = input.leads.filter((l) => l.status === "converted").length;
  const pct = (a: number, b: number) =>
    b > 0 ? Math.round((a / b) * 1000) / 10 : null;
  return {
    revenue: {
      invoicedPaise: inv.totalPaise, collectedPaise: inv.paidPaise,
      outstandingPaise: inv.outstandingPaise, invoiceCount: inv.count,
    },
    pipeline: {
      openDeals, openValuePaise: openValue, wonDeals: won,
      wonValuePaise: wonValue, lostDeals: lost, byStage,
    },
    funnel: {
      leads: input.leads.length, qualifiedLeads: qualified,
      convertedLeads: converted, deals: input.deals.length, wonDeals: won,
      leadToDealPct: pct(input.deals.length, input.leads.length),
      dealWinPct: pct(won, won + lost),
    },
  };
}

/* ---------------- Projects ---------------- */

export interface ProjectSummary {
  name: string; status: string;
  openTasks: number; doneTasks: number; overdueTasks: number;
  milestonesTotal: number; milestonesDone: number;
}

export function summarizeProject(
  project: Row, tasks: Row[], milestones: Row[], todayIso: string
): ProjectSummary {
  const open = tasks.filter((t) => !["done", "completed"].includes(String(t.status)));
  return {
    name: String(project.name ?? "Project"),
    status: String(project.status ?? "active"),
    openTasks: open.length,
    doneTasks: tasks.length - open.length,
    overdueTasks: open.filter((t) =>
      typeof t.due_at === "string" && t.due_at.slice(0, 10) < todayIso).length,
    milestonesTotal: milestones.length,
    milestonesDone: milestones.filter((m) => m.done_at).length,
  };
}
