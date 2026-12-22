import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  EVENT_DEFS, WORKFLOW_TRIGGERS, buildOutboxRows,
  deadWorkflowTriggerError, isDeadWorkflowTrigger, workflowRecordFor,
} from "../src/lib/integration/events-core.ts";
import {
  appAccess, permissionError,
} from "../src/lib/integration/permissions.ts";
import {
  createEvent, deleteEvent, entityPermissionError, leadCompany,
  markPaidEvents, markPaidPlan, updateEvents,
} from "../src/lib/integration/urbis-events.ts";
import { routeDoPrompt } from "../src/lib/urbis/do-route.ts";
import {
  emitFlowEvents, flowEvent, flowEmitWarning,
} from "../src/lib/page-flows/emit.ts";

/**
 * Integration fixes (auditor top flaws):
 * 1. Urbis generic CRUD emits domain events via the outbox.
 * 2. Dead workflow triggers removed; form.submitted is live.
 * 3. Page-flow submissions emit proper events, no page_flow.* rows.
 * 4. Execute-time app access (Books=none cannot invoice by prompt).
 * 5. do-route entries for previously unreachable tools.
 * 6. Lead company≠city; mark-paid records payment + events.
 */

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ID = "11111111-1111-4111-8111-111111111111";
const ctx = (role: string, customPermissions: Record<string, string> | null = null) =>
  ({ role, customPermissions }) as never;
const src = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

/* ---------- 1. Urbis CRUD events ---------- */

test("create events: every generic entity maps to a known event", () => {
  const expected: Record<string, string> = {
    lead: "lead.created", contact: "contact.created",
    account: "account.created", deal: "deal.created",
    task: "task.created", invoice: "invoice.created",
    ticket: "case.created", product: "product.created",
    employee: "employee.created", appointment: "booking.created",
    campaign: "campaign.created", project: "project.created",
    quote: "quote.created", expense: "expense.created",
    order: "order.created", supplier: "supplier.created",
    sequence: "sequence.created", page: "page.created",
    form: "form.created", module: "module.created",
    workflow: "workflow.created",
  };
  for (const [entity, eventType] of Object.entries(expected)) {
    const event = createEvent({
      orgId: ORG, actorId: ID, entity, id: ID, facts: { name: "X" },
    });
    assert.equal(event?.eventType, eventType, entity);
    assert.ok(EVENT_DEFS[eventType], eventType);
    assert.equal(event?.idempotencyKey, `${eventType.replace(".", "-")}:${ID}`);
  }
  // Workflow/webhook-bearing creates route to those consumers.
  assert.deepEqual(
    buildOutboxRows({ id: ID, org_id: ORG, event_type: "lead.created" })
      .map((r) => r.consumer).sort(),
    ["outbound_webhooks", "timeline", "workflows"]);
  assert.ok(buildOutboxRows({ id: ID, org_id: ORG, event_type: "case.created" })
    .some((r) => r.consumer === "workflows"));
  assert.equal(createEvent({ orgId: ORG, actorId: ID, entity: "nope", id: ID }), null);
});

test("update events: lifecycle transitions get real events", () => {
  const won = updateEvents({
    orgId: ORG, actorId: ID, entity: "deal", id: ID,
    before: { stage: "Proposal", title: "Sri Corp" },
    patch: { stage: "Closed Won" },
  });
  assert.equal(won[0].eventType, "deal.won");
  assert.equal(won[0].idempotencyKey, `deal-won:${ID}`);
  assert.ok(EVENT_DEFS["deal.won"].consumers.includes("outbound_webhooks"));
  assert.equal(EVENT_DEFS["deal.won"].workflowEvent, "deal.won");

  const moved = updateEvents({
    orgId: ORG, actorId: ID, entity: "deal", id: ID,
    before: { stage: "Qualification" }, patch: { stage: "Proposal" },
  });
  assert.equal(moved[0].eventType, "deal.stage_changed");
  assert.equal(EVENT_DEFS["deal.stage_changed"].workflowEvent, "deal.stage_changed");

  const closed = updateEvents({
    orgId: ORG, actorId: ID, entity: "ticket", id: ID,
    before: { status: "open", contact_id: ID }, patch: { status: "resolved" },
  });
  assert.equal(closed[0].eventType, "case.status_changed");
  assert.equal(closed[0].aggregateType, "case");

  const done = updateEvents({
    orgId: ORG, actorId: ID, entity: "task", id: ID,
    before: { status: "open", title: "Call" }, patch: { status: "done" },
  });
  assert.equal(done[0].eventType, "task.completed");

  const phone = updateEvents({
    orgId: ORG, actorId: ID, entity: "lead", id: ID,
    before: { phone: "1" }, patch: { phone: "9876543210" },
  });
  assert.equal(phone[0].eventType, "lead.updated");
  assert.ok(EVENT_DEFS["lead.updated"].consumers.includes("timeline"));

  // No actual change → no event (no spurious deal.won webhook).
  assert.deepEqual(updateEvents({
    orgId: ORG, actorId: ID, entity: "deal", id: ID,
    before: { stage: "Closed Won" }, patch: { stage: "Closed Won" },
  }), []);
});

test("delete emits record.deleted audit event; urbis-actions emits via emitSafe", () => {
  const event = deleteEvent({
    orgId: ORG, actorId: ID, entity: "lead", id: ID, name: "Priya",
  });
  assert.equal(event.eventType, "record.deleted");
  assert.equal(event.payload?.entity, "lead");
  assert.ok(EVENT_DEFS["record.deleted"]);

  const actions = src("src/app/dashboard/urbis-actions.ts");
  assert.match(actions, /emitSafe\(supabase, event\)/);
  assert.match(actions, /deleteEvent\(/);
  assert.match(actions, /updateEvents\(/);
});

/* ---------- 2. Dead workflow triggers ---------- */

test("form.submitted fires workflows; overdue triggers have cron producers and are offered", () => {
  assert.equal(EVENT_DEFS["form.submitted"].workflowEvent, "form.submitted");
  assert.ok(EVENT_DEFS["form.submitted"].consumers.includes("workflows"));
  assert.ok(buildOutboxRows({ id: ID, org_id: ORG, event_type: "form.submitted" })
    .some((r) => r.consumer === "workflows"));

  for (const live of ["invoice.overdue", "task.overdue", "leave.requested"]) {
    assert.equal(isDeadWorkflowTrigger(live), false, live);
    assert.ok((WORKFLOW_TRIGGERS as readonly string[]).includes(live), live);
    assert.equal(deadWorkflowTriggerError(live), null, live);
  }
  assert.ok((WORKFLOW_TRIGGERS as readonly string[]).includes("form.submitted"));
  assert.ok((WORKFLOW_TRIGGERS as readonly string[]).includes("pos.order_created"));
  // Every offered trigger has a workflow mapping or an inline producer.
  for (const trigger of WORKFLOW_TRIGGERS) {
    const def = EVENT_DEFS[trigger];
    assert.ok(def, `${trigger} has an event def`);
    assert.equal(def.workflowEvent, trigger, trigger);
  }
  // Automation UI offers exactly the live list.
  const page = src("src/app/dashboard/automation/page.tsx");
  assert.match(page, /WORKFLOW_TRIGGERS/);
  assert.doesNotMatch(page, /"task\.overdue"/);
  // Urbis execute/preview refuse dead-trigger workflows.
  const actions = src("src/app/dashboard/urbis-actions.ts");
  assert.match(actions, /deadWorkflowTriggerError\(inferWorkflow\(prompt\)\.trigger\)/);
});

test("workflow record: form.submitted gets lead contact fields for actions", () => {
  const record = workflowRecordFor(
    { aggregate_id: ID, payload: { form_slug: "enquiry", lead_id: "lead-1" } },
    { id: ID, name: "Enquiry form" },
    { email: "priya@x.in", phone: "9876543210", first_name: "Priya" },
  );
  assert.equal(record.email, "priya@x.in");
  assert.equal(record.phone, "9876543210");
  assert.equal(record.form_slug, "enquiry");
  assert.equal(record.id, ID);
});

/* ---------- 3. Page-flow events ---------- */

test("flowEvent builds proper events; test submissions never emit", async () => {
  const event = flowEvent("case.created", "case", ID, { flow: "support" });
  assert.equal(event?.idempotencyKey, `case-created:${ID}`);
  assert.equal(event?.payload?.source, "page_flow");
  assert.equal(flowEvent("case.created", "case", null), null);
  assert.ok(EVENT_DEFS["pos.order_created"]);
  assert.equal(EVENT_DEFS["pos.order_created"].workflowEvent, "pos.order_created");

  const seen: string[] = [];
  const emitter = async (_svc: never, input: { eventType: string }) => {
    seen.push(input.eventType);
    return { eventId: ID };
  };
  const live = await emitFlowEvents({} as never, ORG, false,
    [event, null], emitter as never);
  assert.deepEqual(live, { emitted: 1, failed: 0, skippedTest: false });
  const testRun = await emitFlowEvents({} as never, ORG, true,
    [event], emitter as never);
  assert.equal(testRun.skippedTest, true);
  assert.deepEqual(seen, ["case.created"]); // test run emitted nothing

  const failed = await emitFlowEvents({} as never, ORG, false,
    [event], (async () => null) as never);
  assert.equal(failed.failed, 1);
  assert.match(flowEmitWarning(failed) ?? "", /not emitted/);
});

test("page flows emit proper events and write no page_flow.* domain rows", () => {
  const flows: Record<string, string[]> = {
    order: ["pos.order_created", "invoice.created", "contact.created"],
    enquiry: ["lead.created", "lead.updated", "task.created"],
    reservation: ["booking.created", "contact.created"],
    support: ["case.created", "contact.created"],
    catering: ["deal.created", "quote.created", "account.created"],
    newsletter: ["subscriber.subscribed", "lead.created"],
    reviews: ["custom_record.created", "case.created"],
  };
  for (const [flow, types] of Object.entries(flows)) {
    const code = src(`src/lib/page-flows/${flow}.ts`);
    assert.match(code, /emitFlowEvents\(/, flow);
    for (const type of types)
      assert.ok(code.includes(`"${type}"`), `${flow} emits ${type}`);
    // No new orphan rows: page_flow.* only as legacy dedupe reads.
    assert.doesNotMatch(code,
      /from\("domain_events"\)\.insert/, `${flow} inserts no domain row directly`);
  }
});

/* ---------- 4. Execute-time permissions ---------- */

test("Books=none cannot create or mark-paid an invoice by prompt", () => {
  const noBooks = ctx("rep", { books: "none" });
  assert.match(entityPermissionError(noBooks, "invoice", "edit") ?? "",
    /no access to books/);
  assert.match(entityPermissionError(noBooks, "expense", "edit") ?? "",
    /no access/);
  assert.equal(entityPermissionError(noBooks, "lead", "edit"), null);
  const viewBooks = ctx("manager", { books: "view" });
  assert.match(entityPermissionError(viewBooks, "invoice", "edit") ?? "",
    /can view books but not change/);
  assert.equal(entityPermissionError(viewBooks, "invoice", "view"), null);
  assert.equal(entityPermissionError(ctx("owner", { books: "none" }),
    "invoice", "edit"), null);
  assert.match(entityPermissionError(ctx("viewer"), "lead", "edit") ?? "",
    /can view/);

  // Execute (not only preview) enforces it + unavailable capabilities.
  const actions = src("src/app/dashboard/urbis-actions.ts");
  const execute = actions.slice(actions.indexOf("export async function executeUrbis"));
  assert.match(execute, /entityPermissionError\(org,\s*parsed\.entity === "leave" \? "employee" : parsed\.entity, "edit"\)/);
  assert.match(execute, /unavailableCapability\(prompt\)/);
});

test("custom-role aliases: marketing/crm narrowing covers finer apps", () => {
  assert.equal(appAccess(ctx("rep", { marketing: "none" }), "campaigns"), "none");
  assert.equal(appAccess(ctx("rep", { marketing: "none" }), "whatsapp"), "none");
  assert.equal(appAccess(ctx("rep", { marketing: "view" }), "pages"), "view");
  assert.equal(appAccess(ctx("rep", { crm: "none" }), "quotes"), "none");
  assert.equal(appAccess(ctx("rep", { books: "none" }), "pos"), "none");
  // Direct key still wins when present.
  assert.equal(appAccess(ctx("rep", { campaigns: "view", marketing: "none" }),
    "campaigns"), "view");
  assert.match(permissionError(ctx("rep", { crm: "none" }), "quote", "edit") ?? "",
    /no access/);
});

/* ---------- 5. do-route entries ---------- */

test("previously unreachable tools route from chat prompts", () => {
  const quote = routeDoPrompt("Create quote for deal Sri Corp worth 50000");
  assert.equal(quote?.tool, "quotes.create_draft");
  assert.equal(quote?.resolve?.kind, "deal");
  assert.equal(quote?.resolve?.query, "Sri Corp");
  assert.deepEqual(quote?.args.items, [{
    description: "Quote for Sri Corp", qty: 1, unit_price_paise: 5_000_000,
  }]);
  assert.equal(
    routeDoPrompt("Draft a quote for deal Website Redesign for ₹1.5 lakh")?.tool,
    "quotes.create_draft");
  // No deal/amount → generic parser keeps its shallow quote path.
  assert.equal(routeDoPrompt("Create a quote for Priya 5000"), null);

  const accepted = routeDoPrompt("Mark quote Sri Corp accepted");
  assert.equal(accepted?.tool, "quotes.mark_accepted");
  assert.equal(accepted?.resolve?.kind, "quote");
  assert.equal(routeDoPrompt("Accept quote Website Redesign")?.tool,
    "quotes.mark_accepted");

  const invoice = routeDoPrompt("Create invoice from quote Sri Corp");
  assert.equal(invoice?.tool, "books.invoice_draft_from_quote");
  assert.equal(invoice?.resolve?.argKey, "quote_id");
  assert.equal(routeDoPrompt("Convert quote Sri Corp to invoice")?.tool,
    "books.invoice_draft_from_quote");
  // Plain invoice creation still falls through to the generic parser.
  assert.equal(routeDoPrompt("Create an invoice for Priya 5000"), null);

  const search = routeDoPrompt("Search records in complaints module for printer");
  assert.equal(search?.tool, "custom.search_records");
  assert.equal(search?.args.module_slug, "complaints");
  assert.equal(search?.args.query, "printer");
  assert.equal(routeDoPrompt("Search custom records for coconut")?.tool,
    "custom.search_records");

  const create = routeDoPrompt(
    "Add record to complaints module: Printer broken priority=high");
  assert.equal(create?.tool, "custom.create_record");
  assert.equal(create?.args.module_slug, "complaints");
  assert.equal(create?.args.title, "Printer broken");
  assert.deepEqual(create?.args.values, { priority: "high" });
  // Creating a module itself is not stolen from the generate path.
  assert.equal(routeDoPrompt("Create a module for complaints"), null);

  const task = routeDoPrompt("Create task Call Priya for lead Priya Sharma in 3 days");
  assert.equal(task?.tool, "crm.create_task");
  assert.equal(task?.args.title, "Call Priya");
  assert.equal(task?.args.due_days, 3);
  assert.equal(task?.resolve?.kind, "lead");
  assert.equal(task?.resolve?.argKey, "related");
  assert.equal(routeDoPrompt("Follow up task for deal Sri Corp tomorrow")?.tool,
    "crm.create_task");
  // Plain tasks and project tasks keep their existing routes.
  assert.equal(routeDoPrompt("Create task buy milk"), null);
  assert.equal(routeDoPrompt("Add task design banner to project Website Launch")?.tool,
    "projects.create_task");
});

/* ---------- 6. Shallow-record fixes ---------- */

test("lead company never comes from the city", () => {
  assert.equal(leadCompany({ city: "Chennai" }), null);
  assert.equal(leadCompany({ city: "Chennai", company: "Sri Corp" }), "Sri Corp");
  assert.equal(leadCompany({}), null);
  const actions = src("src/app/dashboard/urbis-actions.ts");
  assert.match(actions, /company: leadCompany\(f\)/);
  assert.doesNotMatch(actions, /company: f\.city/);
});

test("mark-paid records remaining balance and emits Books events", () => {
  const plan = markPaidPlan(
    { status: "partially_paid", total_paise: 118_000, amount_paid_paise: 18_000 },
    new Date("2026-12-21T10:00:00Z"));
  assert.equal(plan.alreadyPaid, false);
  assert.equal(plan.remainingPaise, 100_000);
  assert.deepEqual(plan.patch, {
    status: "paid", amount_paid_paise: 118_000,
    paid_at: "2026-12-21T10:00:00.000Z",
  });

  const events = markPaidEvents({
    orgId: ORG, actorId: ID, invoiceId: ID,
    totalPaise: 118_000, remainingPaise: 100_000,
  });
  assert.deepEqual(events.map((e) => e.eventType),
    ["invoice.payment_recorded", "invoice.paid"]);
  assert.equal(events[1].idempotencyKey, `invoice-paid:${ID}`);
  assert.ok(buildOutboxRows({ id: ID, org_id: ORG, event_type: "invoice.paid" })
    .some((r) => r.consumer === "workflows"));

  assert.equal(markPaidPlan(
    { status: "paid", total_paise: 100, amount_paid_paise: 100 }).alreadyPaid,
    true);
  // Status paid but amount short (old shallow flip) gets repaired.
  const repair = markPaidPlan(
    { status: "paid", total_paise: 100, amount_paid_paise: 0 });
  assert.equal(repair.alreadyPaid, false);
  assert.equal(repair.remainingPaise, 100);

  const actions = src("src/app/dashboard/urbis-actions.ts");
  assert.match(actions, /from\("invoice_payments"\)\.insert/);
  assert.match(actions, /markPaidEvents\(/);
});
