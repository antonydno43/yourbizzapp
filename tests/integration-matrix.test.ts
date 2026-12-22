import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parsePrompt, describeUpdatePatch, honestRedirect, parseReportFilter,
  isAggregateFinanceAsk,
} from "../src/lib/urbis/parser.ts";
import { routeDoPrompt, unavailableCapability } from "../src/lib/urbis/do-route.ts";
import { destinationFor, ENTITY_DESTINATIONS } from "../src/lib/urbis/route.ts";

/**
 * Phase 4 integration matrix (docs/INTEGRATION_MATRIX.md): every app
 * × Urbis create/search/report/action, direct landing, events.
 * These tests pin the gaps closed in this sweep: send invoice,
 * record payment, credit note, stock update, leave/attendance,
 * wiki → Team Wiki (not Pages), invite honest redirect, POS counter
 * sale vs sales order, search/report for page/form/module/workflow,
 * report date/status filters, and the narrowed finance gate.
 */
const read = (p: string) =>
  readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const actions = read("src/app/dashboard/urbis-actions.ts");
const matrix = read("docs/INTEGRATION_MATRIX.md");

test("send invoice is a picker update on the named invoice", () => {
  for (const [prompt, target] of [
    ["send invoice INV-123 to Acme", "INV-123"],
    ["send the invoice for Acme", "Acme"],
    ["email invoice to acme@example.com", "acme@example.com"],
  ] as const) {
    const p = parsePrompt(prompt);
    assert.equal(p.kind, "update", prompt);
    assert.equal(p.entity, "invoice", prompt);
    assert.equal(p.fields.action, "send_invoice", prompt);
    assert.equal(p.targetQuery, target, prompt);
    assert.equal(describeUpdatePatch(p).patchable, true, prompt);
    assert.equal(routeDoPrompt(prompt), null, prompt);
  }
  // Reminder drafts stay with the Do-router; bulk stays unavailable.
  assert.equal(routeDoPrompt("draft payment reminder for invoice Acme")?.tool,
    "books.reminder_draft");
  assert.ok(unavailableCapability("send invoice to all customers"));
  // Execute really emails via Resend and only then moves draft→sent.
  assert.match(actions, /action === "send_invoice"/);
  assert.match(actions, /sendEmail\(\{/);
  assert.match(actions, /status: "sent"/);
});

test("record payment records against the invoice, amount required", () => {
  const p = parsePrompt("record payment of 5000 for invoice Acme");
  assert.equal(p.kind, "update");
  assert.equal(p.entity, "invoice");
  assert.equal(p.fields.action, "record_payment");
  assert.equal(p.fields.amount, 5000);
  assert.equal(p.targetQuery, "Acme");
  assert.equal(describeUpdatePatch(p).patchable, true);
  const byNumber = parsePrompt("record payment 500 against invoice INV-999");
  assert.equal(byNumber.targetQuery, "INV-999");
  assert.equal(byNumber.fields.amount, 500);
  // No amount → clarify, never a guessed payment.
  const noAmount = parsePrompt("record payment for invoice Acme");
  assert.equal(noAmount.kind, "clarify");
  assert.equal(noAmount.awaiting, "amount");
  // Charging/refunding money stays honestly unavailable.
  assert.ok(unavailableCapability("charge payment from Priya"));
  assert.ok(unavailableCapability("refund the customer"));
  assert.match(actions, /action === "record_payment"/);
  assert.match(actions, /invoice\.payment_recorded/);
});

test("credit note is real: amount + invoice, capped balance", () => {
  const p = parsePrompt("create credit note for Acme 2000");
  assert.equal(p.kind, "update");
  assert.equal(p.entity, "invoice");
  assert.equal(p.fields.action, "credit_note");
  assert.equal(p.fields.amount, 2000);
  assert.equal(p.targetQuery, "Acme");
  assert.equal(describeUpdatePatch(p).patchable, true);
  assert.equal(parsePrompt("issue credit note for invoice Acme").kind,
    "clarify");
  // Not a CRM note, not a fake success.
  assert.notEqual(p.entity, "note");
  assert.match(actions, /from\("credit_notes"\)\.insert/);
  assert.match(actions, /creditNoteId/);
});

test("stock update: set and delta, manager gate, logged", () => {
  const set = parsePrompt("set stock of Rice to 50");
  assert.equal(set.kind, "update");
  assert.equal(set.entity, "product");
  assert.equal(set.fields.action, "stock_set");
  assert.equal(set.fields.stockQty, 50);
  assert.equal(set.targetQuery, "Rice");
  assert.equal(describeUpdatePatch(set).patchable, true);
  const add = parsePrompt("add 20 units to stock of Rice");
  assert.equal(add.fields.action, "stock_delta");
  assert.equal(add.fields.stockDelta, 20);
  const remove = parsePrompt("reduce stock of Rice by 5");
  assert.equal(remove.fields.stockDelta, -5);
  // No longer blanket-unavailable, and not hijacked by stock lookup.
  assert.equal(unavailableCapability("adjust stock of coconut oil to 50"), null);
  assert.equal(routeDoPrompt("set stock of Rice to 50"), null);
  assert.equal(routeDoPrompt("stock of Rice")?.tool, "inventory.stock_lookup");
  assert.equal(routeDoPrompt("low stock")?.tool, "inventory.low_stock");
  // Same manager-only gate as the Inventory screen + adjustment log.
  assert.match(actions, /Stock adjustments are manager-only/);
  assert.match(actions, /from\("stock_adjustments"\)\.insert/);
});

test("leave and attendance land in People with employee picker", () => {
  const leave = parsePrompt("apply leave for Priya tomorrow");
  assert.equal(leave.kind, "create");
  assert.equal(leave.entity, "leave");
  assert.equal(leave.fields.name, "Priya");
  assert.ok(leave.fields.date);
  const att = parsePrompt("mark attendance for Priya today");
  assert.equal(att.kind, "create");
  assert.equal(att.entity, "attendance");
  assert.equal(att.fields.name, "Priya");
  assert.equal(att.fields.status, "present");
  assert.equal(parsePrompt("mark Priya absent today").fields.status, "absent");
  assert.equal(parsePrompt("check in Priya").entity, "attendance");
  assert.equal(parsePrompt("who is present today").kind, "report");
  assert.equal(parsePrompt("who is present today").entity, "attendance");
  assert.equal(destinationFor("attendance"), "/dashboard/people");
  assert.equal(destinationFor("leave"), "/dashboard/people");
  assert.match(actions, /from\("attendance"\)\.upsert/);
  assert.match(actions, /parsed\.entity === "attendance"/);
  // A module build about attendance is still a module.
  assert.equal(parsePrompt("build a custom app for attendance").entity, "module");
  assert.equal(
    parsePrompt("rename module Attendance to Staff Attendance").entity, "module");
  assert.equal(
    routeDoPrompt("search records in attendance module for Priya")?.tool,
    "custom.search_records");
});

test("wiki page goes to Team Wiki, never Pages", () => {
  const p = parsePrompt("create wiki page Refund SOP");
  assert.equal(p.kind, "create");
  assert.equal(p.entity, "wiki");
  assert.equal(p.fields.name, "Refund SOP");
  assert.equal(destinationFor("wiki"), "/dashboard/help-internal");
  assert.equal(ENTITY_DESTINATIONS.wiki.app, "Team Wiki");
  assert.equal(parsePrompt("create a wiki page about refunds").entity, "wiki");
  assert.equal(parsePrompt("find wiki refund").targetQuery, "Refund");
  assert.equal(parsePrompt("delete wiki page Refund SOP").kind, "delete");
  const rename = parsePrompt("rename wiki page Refund to Refunds");
  assert.equal(rename.kind, "update");
  assert.equal(rename.targetQuery, "Refund");
  // A public website is still Pages.
  assert.equal(parsePrompt("create website for my salon").entity, "page");
  assert.match(actions, /wiki: \{ table: "wiki_pages"/);
  assert.match(actions, /case "wiki":/);
});

test("invite user is an honest redirect to Team & Billing", () => {
  for (const prompt of [
    "invite user priya@example.com",
    "invite Priya to the workspace",
  ]) {
    const r = honestRedirect(prompt);
    assert.ok(r, prompt);
    assert.equal(r.app, "Team & Billing");
    assert.equal(r.href, "/dashboard/team");
    assert.match(r.message, /no invite was sent/i);
  }
  // Other deliberate in-app writes redirect honestly too.
  assert.equal(honestRedirect("create pipeline Sales")?.app, "CRM");
  assert.equal(honestRedirect("create template welcome email")?.app, "Templates");
  assert.equal(honestRedirect("approve expense 5000")?.app, "Approvals");
  assert.equal(honestRedirect("upgrade plan")?.href, "/dashboard/billing");
  // …but builds mentioning them as flows still build.
  assert.equal(
    honestRedirect("create website with team invite and approval flow"), null);
  assert.match(actions, /honestRedirect\(prompt\)/);
});

test("POS counter sale is not a sales order", () => {
  const pos = parsePrompt("create POS order for table 3 850");
  assert.equal(pos.kind, "create");
  assert.equal(pos.entity, "pos");
  assert.equal(pos.fields.name, "Table 3");
  assert.equal(pos.fields.amount, 850);
  assert.equal(destinationFor("pos"), "/dashboard/pos");
  const sale = parsePrompt("record pos sale 2 dosa 240 upi");
  assert.equal(sale.entity, "pos");
  assert.equal(sale.fields.amount, 240);
  assert.equal(sale.fields.paymentMode, "upi");
  // No amount → clarify, never a ₹0 sale.
  assert.equal(parsePrompt("create POS order for table 3").kind, "clarify");
  // Sales order stays a sales order in Inventory.
  const order = parsePrompt("create sales order for Acme 5000");
  assert.equal(order.entity, "order");
  assert.equal(destinationFor("order"), "/dashboard/inventory");
  // POS reports still reach the day-summary tool.
  assert.equal(routeDoPrompt("pos day summary")?.tool, "pos.day_summary");
  assert.equal(routeDoPrompt("today sales")?.tool, "pos.day_summary");
  assert.match(actions, /case "pos":/);
  assert.match(actions, /pos\.order_settled/);
});

test("search/report page, form, module, workflow with status filters", () => {
  for (const [prompt, entity, kind] of [
    ["find page Salon", "page", "search"],
    ["search form Contact", "form", "search"],
    ["show forms", "form", "search"],
    ["list modules", "module", "search"],
    ["how many workflows", "workflow", "report"],
    ["show workflows", "workflow", "search"],
    ["published pages", "page", "report"],
    ["draft pages", "page", "report"],
    ["active workflows", "workflow", "report"],
    ["inactive forms", "form", "report"],
  ] as const) {
    const p = parsePrompt(prompt);
    assert.equal(p.entity, entity, prompt);
    assert.equal(p.kind, kind, prompt);
  }
  assert.equal(parsePrompt("find page Salon").targetQuery, "Salon");
  // Module search results link by slug into the module, not a list.
  assert.match(actions, /slug: r\.slug \? String\(r\.slug\) : null/);
  assert.match(actions, /page: \{ table: "pages"/);
  assert.match(actions, /form: \{ table: "web_forms"/);
  assert.match(actions, /module: \{ table: "custom_modules"/);
  assert.match(actions, /workflow: \{ table: "workflows"/);
});

test("report date/status filters parse and reach answerQuery", () => {
  const now = new Date("2026-12-22T10:00:00+05:30");
  const appt = parsePrompt("appointments tomorrow", now);
  assert.equal(appt.kind, "report");
  assert.equal(appt.entity, "appointment");
  const f1 = parseReportFilter("appointments tomorrow", now);
  assert.equal(f1.from, "2026-12-23");
  assert.equal(f1.to, "2026-12-23");
  const won = parsePrompt("deals won this month", now);
  assert.equal(won.kind, "report");
  assert.equal(won.entity, "deal");
  assert.equal(won.targetQuery, null);
  const f2 = parseReportFilter("deals won this month", now);
  assert.equal(f2.status, "won");
  assert.equal(f2.from, "2026-12-01");
  assert.equal(f2.to, "2026-12-31");
  assert.equal(parsePrompt("how many deals won", now).targetQuery, null);
  const due = parsePrompt("tasks due tomorrow", now);
  assert.equal(due.kind, "report");
  assert.equal(due.entity, "task");
  const exp = parsePrompt("total expenses this month", now);
  assert.equal(exp.kind, "report");
  assert.equal(exp.entity, "expense");
  assert.equal(exp.targetQuery, null);
  assert.equal(parsePrompt("expenses sum", now).kind, "report");
  assert.equal(parseReportFilter("my deals won", now).own, true);
  // answerQuery applies the filters per entity.
  assert.match(actions, /parseReportFilter\(parsed\.prompt\)/);
  assert.match(actions, /gte\("starts_at", dayStart\(filter\.from\)\)/);
  assert.match(actions, /gte\("due_at", dayStart\(filter\.from\)\)/);
  assert.match(actions, /gte\("spent_on", filter\.from\)/);
});

test("finance gate: aggregates manager-only, named/own allowed", () => {
  assert.equal(isAggregateFinanceAsk("total sales this month"), true);
  assert.equal(isAggregateFinanceAsk("show overdue invoices"), true);
  assert.equal(isAggregateFinanceAsk("how much revenue"), true);
  assert.equal(isAggregateFinanceAsk("find invoice Acme"), false);
  assert.equal(isAggregateFinanceAsk("show my orders"), false);
  assert.equal(isAggregateFinanceAsk("my deals won"), false);
  assert.match(actions, /isAggregateFinanceAsk\(parsed\.prompt\)/);
  // Own-scope filtering where ownership exists; honest note where not.
  assert.match(actions, /query = query\.eq\("owner_id", userId\)/);
  assert.match(actions, /Sales orders do not record an owner/);
});

test("cadence is a sequence; approvals/verticals/templates/pipelines read", () => {
  const cadence = parsePrompt("create cadence follow up");
  assert.equal(cadence.kind, "create");
  assert.equal(cadence.entity, "sequence");
  assert.match(actions, /previewReadIntercept/);
  assert.match(actions, /from\("approvals"\)/);
  assert.match(actions, /from\("vertical_records"\)/);
  assert.match(actions, /from\("pipelines"\)/);
});

test("every entity has a direct destination in its own app", () => {
  for (const [entity, dest] of Object.entries(ENTITY_DESTINATIONS)) {
    assert.ok(dest.list.startsWith("/dashboard/"), entity);
    assert.ok(dest.app.length > 0, entity);
  }
  assert.equal(destinationFor("ticket", "x"), "/dashboard/cases/x");
  assert.equal(destinationFor("invoice", "x"), "/dashboard/books/x");
  assert.equal(destinationFor("form", "x"), "/dashboard/forms/x/builder");
  assert.equal(destinationFor("module", "x", { slug: "staff" }),
    "/dashboard/modules/staff");
});

test("matrix doc covers every app with honest gaps", () => {
  for (const app of [
    "CRM", "Quotes", "Forms", "Books", "Inventory", "POS", "Desk",
    "WhatsApp", "Campaigns", "Pages", "Automation", "Projects",
    "Analytics", "Verticals", "People", "Team Wiki", "Calendar",
    "Approvals", "Templates", "Cadences", "Custom modules",
    "Team & Billing",
  ]) assert.ok(matrix.includes(app), `matrix missing ${app}`);
  assert.match(matrix, /Honest remaining gaps/);
  assert.match(matrix, /Guided questions/);
  assert.match(matrix, /Events emitted/);
  assert.match(matrix, /Direct landing/);
});
