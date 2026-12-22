import { test } from "node:test";
import assert from "node:assert/strict";
import { EVENT_DEFS, buildOutboxRows } from "../src/lib/integration/events-core.ts";
import {
  campaignAudience, invoiceReminderDraft, lowStockItems,
  summarizeHeadcount, summarizeInsights, summarizeInvoices,
  summarizePayroll, summarizePosDay, summarizeProject,
  whatsAppConsentDecision,
} from "../src/lib/integration/insights.ts";
import {
  TOOLS, UNAVAILABLE_CAPABILITIES, toolPermissionError, validateToolArgs,
} from "../src/lib/integration/tools.ts";
import { routeDoPrompt, unavailableCapability } from "../src/lib/urbis/do-route.ts";

/**
 * Phase 6 Urbis Do/Insights acceptance (spec §11-12):
 * chat routes to the typed registry; every enabled tool is
 * permission-gated (payroll owner/admin only, finance manager+,
 * custom roles only narrow); sends are consent-gated; insights are
 * computed from real rows; untested capabilities are unavailable.
 */

const UUID = "11111111-1111-4111-8111-111111111111";
const ctx = (role: string, customPermissions: Record<string, string> | null = null) =>
  ({ role, customPermissions }) as never;

const PHASE6 = [
  "books.invoice_status", "books.reminder_draft",
  "inventory.stock_lookup", "inventory.low_stock", "inventory.po_draft",
  "pos.day_summary",
  "desk.create_ticket", "desk.assign_ticket", "desk.update_ticket_status",
  "whatsapp.send_message",
  "campaigns.audience_stats", "campaigns.send",
  "projects.create_task", "projects.create_milestone", "projects.summary",
  "people.headcount", "people.payroll_summary", "analytics.insights",
];

/* ---------- registry shape ---------- */

test("phase 6 tools are allowlisted with risk + approval policy", () => {
  for (const name of PHASE6) assert.ok(TOOLS[name], name);
  for (const name of PHASE6) {
    const tool = TOOLS[name];
    if (tool.risk === "read") assert.equal(tool.requiresApproval, false, name);
    else assert.equal(tool.requiresApproval, true, name);
  }
  assert.equal(TOOLS["whatsapp.send_message"].risk, "external");
  assert.equal(TOOLS["campaigns.send"].risk, "external");
  assert.equal(TOOLS["people.payroll_summary"].minRole, "owner_admin");
  for (const name of ["books.invoice_status", "books.reminder_draft",
    "pos.day_summary", "campaigns.send", "inventory.po_draft",
    "people.headcount", "analytics.insights"])
    assert.equal(TOOLS[name].minRole, "manager", name);
});

test("validators reject bad args and strip identity keys", () => {
  assert.throws(() => validateToolArgs("books.reminder_draft", { invoice_id: "x" }));
  assert.throws(() => validateToolArgs("desk.update_ticket_status",
    { case_id: UUID, status: "banana" }));
  assert.throws(() => validateToolArgs("whatsapp.send_message",
    { body: "hi" })); // no recipient record
  assert.throws(() => validateToolArgs("whatsapp.send_message",
    { contact_id: UUID, lead_id: UUID, body: "hi" })); // both
  assert.throws(() => validateToolArgs("people.payroll_summary",
    { month: "Dec 2026" }));
  assert.throws(() => validateToolArgs("pos.day_summary", { date: "19/12/2026" }));
  const { clean } = validateToolArgs("campaigns.send", {
    campaign_id: UUID, org_id: "other-workspace", role: "owner",
  });
  assert.deepEqual(clean, { campaign_id: UUID });
  assert.throws(() => validateToolArgs("payroll.run", {}));
  assert.throws(() => validateToolArgs("books.charge_payment", {}));
});

/* ---------- permission denial per tool ---------- */

test("payroll figures: owner/admin only, never lower roles", () => {
  const tool = TOOLS["people.payroll_summary"];
  assert.equal(toolPermissionError(ctx("owner"), tool), null);
  assert.equal(toolPermissionError(ctx("admin"), tool), null);
  for (const role of ["manager", "rep", "viewer"])
    assert.match(toolPermissionError(ctx(role), tool) ?? "",
      /owner and admins/, role);
  // A custom role granting people edit cannot widen payroll access.
  assert.ok(toolPermissionError(ctx("manager", { people: "edit" }), tool));
  assert.ok(toolPermissionError(ctx("rep", { people: "edit" }), tool));
});

test("finance figures need manager+; reps/viewers denied", () => {
  for (const name of ["books.invoice_status", "pos.day_summary",
    "analytics.insights", "people.headcount"]) {
    const tool = TOOLS[name];
    assert.equal(toolPermissionError(ctx("manager"), tool), null, name);
    assert.ok(toolPermissionError(ctx("rep"), tool), `${name} rep`);
    assert.ok(toolPermissionError(ctx("viewer"), tool), `${name} viewer`);
    assert.ok(toolPermissionError(ctx("rep", { books: "edit", pos: "edit",
      analytics: "edit", people: "edit", crm: "edit" }), tool),
      `${name} custom edit cannot widen`);
  }
});

test("custom role none/view narrows every phase 6 tool", () => {
  for (const name of PHASE6) {
    const tool = TOOLS[name];
    assert.ok(toolPermissionError(ctx("manager", { [tool.app]: "none" }), tool),
      `${name} custom none`);
    if (tool.risk !== "read")
      assert.ok(toolPermissionError(ctx("manager", { [tool.app]: "view" }), tool),
        `${name} custom view cannot write/send`);
  }
  // Viewer is read-only: reads without minRole pass, writes denied.
  assert.equal(toolPermissionError(ctx("viewer"), TOOLS["inventory.low_stock"]), null);
  assert.ok(toolPermissionError(ctx("viewer"), TOOLS["desk.create_ticket"]));
  assert.ok(toolPermissionError(ctx("viewer"), TOOLS["whatsapp.send_message"]));
  // Rep can do operational writes/sends with app edit.
  assert.equal(toolPermissionError(ctx("rep"), TOOLS["desk.create_ticket"]), null);
  assert.equal(toolPermissionError(ctx("rep"), TOOLS["whatsapp.send_message"]), null);
  assert.ok(toolPermissionError(ctx("rep"), TOOLS["campaigns.send"])); // manager+
});

/* ---------- consent ---------- */

test("whatsapp consent: opt-in record required, DNC always blocks", () => {
  assert.equal(whatsAppConsentDecision({ record: null }).ok, false);
  assert.equal(whatsAppConsentDecision({
    record: { phone: "9876543210", whatsapp_opt_in: false },
  }).ok, false);
  assert.equal(whatsAppConsentDecision({
    record: { phone: "9876543210" }, // opt-in unknown != consent
  }).ok, false);
  assert.equal(whatsAppConsentDecision({
    record: { phone: "9876543210", whatsapp_opt_in: true, do_not_contact: true },
  }).ok, false);
  assert.equal(whatsAppConsentDecision({
    record: { phone: "123", whatsapp_opt_in: true },
  }).ok, false);
  const ok = whatsAppConsentDecision({
    record: { phone: "98765 43210", whatsapp_opt_in: true },
  });
  assert.deepEqual(ok, { ok: true, phone: "919876543210" });
});

test("campaign audience excludes suppressed + do-not-contact", () => {
  const leads = [
    { id: "1", email: "a@x.in", score: 10, source: "web", status: "new" },
    { id: "2", email: "b@x.in", score: 10, source: "web", status: "new" },
    { id: "3", email: "c@x.in", score: 10, source: "web", status: "new" },
    { id: "4", email: "not-an-email", score: 10, source: "web", status: "new" },
    { id: "5", email: "e@x.in", score: 1, source: "web", status: "new" },
  ];
  const audience = campaignAudience({
    leads, segment: { source: "web", min_score: 5 },
    suppressedEmails: ["B@x.in"], doNotContactEmails: ["c@x.in"],
  });
  assert.equal(audience.matched, 3);
  assert.equal(audience.excluded, 2);
  assert.deepEqual(audience.eligible.map((l) => l.id), ["1"]);
});

/* ---------- insights from real rows ---------- */

test("invoice summary: outstanding + overdue from rows", () => {
  const s = summarizeInvoices([
    { status: "sent", total_paise: 100000, amount_paid_paise: 0, due_date: "2026-12-01" },
    { status: "partially_paid", total_paise: 50000, amount_paid_paise: 20000, due_date: "2027-01-01" },
    { status: "paid", total_paise: 30000, amount_paid_paise: 30000, due_date: "2026-11-01" },
  ], "2026-12-19");
  assert.equal(s.outstandingPaise, 130000);
  assert.equal(s.overdueCount, 1);
  assert.equal(s.overduePaise, 100000);
  const draft = invoiceReminderDraft({
    orgName: "Charan Coco", customerName: "Priya", number: "INV-1",
    outstandingPaise: 100000, dueDate: "2026-12-01",
  });
  assert.match(draft.subject, /INV-1/);
  assert.match(draft.body, /₹1,000/);
});

test("low stock + suggested reorder qty", () => {
  const low = lowStockItems([
    { id: "1", name: "Oil", stock_quantity: 2, reorder_level: 5, price_paise: 10000, active: true },
    { id: "2", name: "Rice", stock_quantity: 50, reorder_level: 5, price_paise: 5000, active: true },
    { id: "3", name: "Old", stock_quantity: 0, reorder_level: 5, price_paise: 1, active: false },
  ]);
  assert.equal(low.length, 1);
  assert.equal(low[0].name, "Oil");
  assert.equal(low[0].suggestedQty, 10);
});

test("pos day summary splits payment modes + open orders", () => {
  const s = summarizePosDay({
    date: "2026-12-19",
    sales: [
      { total_paise: 10000, payment_mode: "cash" },
      { total_paise: 25000, payment_mode: "upi" },
      { total_paise: 5000, payment_mode: "cash" },
    ],
    orders: [
      { status: "open", total_paise: 7000 },
      { status: "paid", total_paise: 9000 },
    ],
  });
  assert.equal(s.totalPaise, 40000);
  assert.equal(s.byMode.cash.count, 2);
  assert.equal(s.openOrders, 1);
});

test("headcount has no salary fields; payroll is aggregate only", () => {
  const h = summarizeHeadcount(
    [
      { status: "active", department: "Sales", salary_paise: 999 },
      { status: "on_leave", department: "Sales" },
      { status: "exited", department: "Ops" },
    ],
    [
      { status: "pending", end_date: "2026-12-25" },
      { status: "approved", end_date: "2026-12-20" },
    ],
    "2026-12-19");
  assert.equal(h.active, 1);
  assert.equal(h.pendingLeave, 1);
  assert.equal(JSON.stringify(h).includes("999"), false);
  const p = summarizePayroll(
    { month: "2026-12", status: "finalized", total_net_paise: 180000 },
    [
      { gross_paise: 100000, net_paise: 90000, employee_name: "A" },
      { gross_paise: 100000, net_paise: 90000, employee_name: "B" },
    ]);
  assert.equal(p.payslipCount, 2);
  assert.equal(p.totalDeductionsPaise, 20000);
  assert.equal(JSON.stringify(p).includes("employee"), false);
});

test("analytics revenue/pipeline/funnel from rows", () => {
  const s = summarizeInsights({
    invoices: [
      { status: "paid", total_paise: 100000, amount_paid_paise: 100000 },
      { status: "sent", total_paise: 50000, amount_paid_paise: 0 },
    ],
    deals: [
      { stage: "Proposal", amount_paise: 200000 },
      { stage: "Closed Won", amount_paise: 100000 },
      { stage: "Closed Lost", amount_paise: 50000 },
    ],
    leads: [{ status: "new" }, { status: "qualified" }, { status: "converted" }],
  });
  assert.equal(s.revenue.outstandingPaise, 50000);
  assert.equal(s.pipeline.openValuePaise, 200000);
  assert.equal(s.funnel.dealWinPct, 50);
  assert.equal(s.funnel.leadToDealPct, 100);
});

test("project summary counts open/overdue/milestones", () => {
  const s = summarizeProject(
    { name: "Launch", status: "active" },
    [
      { status: "open", due_at: "2026-12-01T00:00:00Z" },
      { status: "done", due_at: "2026-12-01T00:00:00Z" },
    ],
    [{ done_at: "2026-12-10" }, { done_at: null }],
    "2026-12-19");
  assert.equal(s.openTasks, 1);
  assert.equal(s.overdueTasks, 1);
  assert.equal(s.milestonesDone, 1);
});

/* ---------- NL routing ---------- */

test("chat prompts route to the right tools", () => {
  const cases: [string, string][] = [
    ["Show overdue invoices", "books.invoice_status"],
    ["How much is outstanding?", "books.invoice_status"],
    ["Draft a payment reminder for Priya", "books.reminder_draft"],
    ["Stock of coconut oil", "inventory.stock_lookup"],
    ["Show low stock items", "inventory.low_stock"],
    ["Draft a purchase order for low stock", "inventory.po_draft"],
    ["POS day summary", "pos.day_summary"],
    ["Create a ticket printer not working", "desk.create_ticket"],
    ["Assign ticket printer not working to Priya", "desk.assign_ticket"],
    ["Close ticket printer not working", "desk.update_ticket_status"],
    ["WhatsApp Priya: your order is ready", "whatsapp.send_message"],
    ["How many subscribers do we have?", "campaigns.audience_stats"],
    ["Send campaign Diwali Offer", "campaigns.send"],
    ["Add task design banner to project Website Launch", "projects.create_task"],
    ["Add milestone beta launch to project Website Launch", "projects.create_milestone"],
    ["Project Website Launch status", "projects.summary"],
    ["How many employees do we have?", "people.headcount"],
    ["Payroll summary for December 2026", "people.payroll_summary"],
    ["Revenue insights", "analytics.insights"],
    ["Pipeline summary", "analytics.insights"],
    ["Qualify lead Priya", "crm.qualify_lead"],
    ["Customer 360 of Priya", "crm.customer_360"],
  ];
  for (const [prompt, tool] of cases)
    assert.equal(routeDoPrompt(prompt)?.tool, tool, prompt);
});

test("routing extracts args and named-record resolution", () => {
  const wa = routeDoPrompt("WhatsApp Priya Sharma: your order is ready");
  assert.equal(wa?.args.body, "your order is ready");
  assert.equal(wa?.resolve?.kind, "person");
  assert.equal(wa?.resolve?.query, "Priya Sharma");
  const payroll = routeDoPrompt("payroll total for 2026-11");
  assert.equal(payroll?.args.month, "2026-11");
  const assign = routeDoPrompt("Assign ticket printer issue to priya@x.in");
  assert.equal(assign?.resolve?.kind, "case");
  assert.equal(assign?.resolveSecond?.kind, "member");
  const pos = routeDoPrompt("POS summary yesterday",
    new Date("2026-12-19T10:00:00Z"));
  assert.equal(pos?.args.date, "2026-12-18");
});

test("non-tool prompts fall through to the existing parser", () => {
  for (const prompt of [
    "Create a lead Priya 9876543210",
    "Create a website for my salon",
    "Create an invoice for Priya 5000",
    "Create a form for enquiries",
    "Move deal Sri Corp to Proposal",
    "How many hot leads?",
  ]) assert.equal(routeDoPrompt(prompt), null, prompt);
});

test("untested capabilities are honestly unavailable", () => {
  for (const prompt of [
    "Run payroll for December",
    "Charge payment from Priya",
    "Refund the customer",
    "Delete invoice INV-1",
    "Broadcast WhatsApp to all customers",
  ]) assert.ok(unavailableCapability(prompt), prompt);
  assert.ok(UNAVAILABLE_CAPABILITIES.length >= 5);
  // ...while the tested neighbours stay available.
  assert.equal(unavailableCapability("Payroll summary"), null);
  assert.equal(unavailableCapability("Stock of coconut oil"), null);
  assert.equal(unavailableCapability("Adjust stock of coconut oil to 50"), null); // implemented Phase 4
  assert.equal(unavailableCapability("WhatsApp Priya: hello"), null);
});

/* ---------- events ---------- */

test("phase 6 events exist with outbox consumers", () => {
  for (const type of [
    "pos.order_settled", "inventory.low_stock", "invoice.payment_recorded",
    "invoice.paid", "case.assigned", "case.status_changed",
    "campaign.sent", "whatsapp.message_sent", "subscriber.subscribed",
    "case.created",
  ]) assert.ok(EVENT_DEFS[type], type);
  assert.deepEqual(
    buildOutboxRows({ id: UUID, org_id: UUID, event_type: "invoice.paid" })
      .map((r) => r.consumer).sort(),
    ["outbound_webhooks", "timeline", "workflows"]);
  assert.deepEqual(
    buildOutboxRows({ id: UUID, org_id: UUID, event_type: "pos.order_settled" })
      .map((r) => r.consumer),
    ["workflows"]);
});
