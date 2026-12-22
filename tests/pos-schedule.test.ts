import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEAD_WORKFLOW_TRIGGERS, EVENT_DEFS, WORKFLOW_TRIGGERS,
  buildOutboxRows, deadWorkflowTriggerError, isDeadWorkflowTrigger,
  scheduleIdempotencyKey,
} from "../src/lib/integration/events-core.ts";

/**
 * Phase 4 DEV-B: POS settle/quick-sale -> Inventory + Books, and
 * schedule producers (task.overdue / invoice.overdue /
 * leave.requested) from the daily cron.
 */

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const ID = "11111111-1111-4111-8111-111111111111";
const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

test("schedule triggers are live: defs, offered, no longer dead", () => {
  for (const trigger of ["task.overdue", "invoice.overdue", "leave.requested"]) {
    assert.equal(EVENT_DEFS[trigger]?.workflowEvent, trigger, trigger);
    assert.ok(EVENT_DEFS[trigger].consumers.includes("workflows"), trigger);
    assert.ok((WORKFLOW_TRIGGERS as readonly string[]).includes(trigger), trigger);
    assert.equal(isDeadWorkflowTrigger(trigger), false, trigger);
    assert.equal(deadWorkflowTriggerError(trigger), null, trigger);
    assert.ok(buildOutboxRows({ id: ID, org_id: ORG, event_type: trigger })
      .some((r) => r.consumer === "workflows"), trigger);
  }
  assert.deepEqual([...DEAD_WORKFLOW_TRIGGERS], []);
  // Every offered trigger still maps to a workflow event of itself.
  for (const trigger of WORKFLOW_TRIGGERS)
    assert.equal(EVENT_DEFS[trigger]?.workflowEvent, trigger, trigger);
});

test("schedule idempotency keys dedupe per record per day; leave once-ever", () => {
  assert.equal(
    scheduleIdempotencyKey("task.overdue", ID, "2026-12-22"),
    `task-overdue:${ID}:2026-12-22`);
  assert.equal(
    scheduleIdempotencyKey("invoice.overdue", ID, "2026-12-22"),
    `invoice-overdue:${ID}:2026-12-22`);
  assert.notEqual(
    scheduleIdempotencyKey("task.overdue", ID, "2026-12-22"),
    scheduleIdempotencyKey("task.overdue", ID, "2026-12-23"));
  assert.equal(
    scheduleIdempotencyKey("leave.requested", ID, "2026-12-22"),
    scheduleIdempotencyKey("leave.requested", ID, "2026-12-23"));
});

test("cron produces the three schedule events, bounded and deduped", () => {
  const cron = read("src/app/api/cron/daily/route.ts");
  for (const eventType of ["task.overdue", "invoice.overdue", "leave.requested"]) {
    assert.match(cron, new RegExp(`eventType: "${eventType.replace(".", "\\.")}"`), eventType);
    assert.match(cron, new RegExp(`scheduleIdempotencyKey\\("${eventType.replace(".", "\\.")}"`), eventType);
  }
  assert.match(cron, /from\("tasks"\)[\s\S]{0,300}in\("status", \["open", "in_progress"\]\)/);
  assert.match(cron, /from\("leave_requests"\)[\s\S]{0,200}eq\("status", "pending"\)/);
  assert.match(cron, /balance <= 0\) continue/);
  assert.match(cron, /taskOverdue: 0, invoiceOverdue: 0, leaveRequested: 0/);
});

test("POS settle deducts stock and posts a Books invoice idempotently", () => {
  const depth3 = read("src/app/dashboard/depth3-actions.ts");
  // Catalogue link kept on the order line.
  assert.match(depth3, /product_id: product\.id/);
  // Stock deduction with optimistic guard + honest notes.
  assert.match(depth3, /update\(\{ stock_quantity: after \}\)/);
  assert.match(depth3, /eq\("stock_quantity", before\)/);
  assert.match(depth3, /no matching inventory item/);
  assert.match(depth3, /more than one inventory item has that name/);
  // Books invoice keyed by source marker + deterministic number.
  assert.match(depth3, /pos_source:\$\{input\.source\}:\$\{input\.sourceId\}/);
  assert.match(depth3, /already posted/);
  assert.match(depth3, /from\("invoice_items"\)/);
  assert.match(depth3, /paymentMode !== "khata"/);
  // Settle actually calls it and surfaces partial-failure notes.
  assert.match(depth3, /source: "pos_order", sourceId: orderId/);
  assert.match(depth3, /notes\.join\("; "\)/);
});

test("quick sale deducts via product link or exact name, else says so", () => {
  const batch5 = read("src/app/dashboard/batch5-actions.ts");
  assert.match(batch5, /formData\.get\("product_id"\)/);
  assert.match(batch5, /source: "pos_sale", sourceId: String\(sale\.id\)/);
  assert.match(batch5, /stock not changed for/);
  assert.match(batch5, /Sale recorded\." \+ \(notes\.length/);
});

test("migration widens the trigger check additively with notify", () => {
  const sql = read("supabase/migrations/20261222130000_overdue_triggers.sql");
  assert.match(sql, /'invoice\.overdue'/);
  assert.match(sql, /'task\.overdue'/);
  assert.match(sql, /'leave\.requested'/);
  assert.match(sql, /notify pgrst, 'reload schema';/);
  assert.doesNotMatch(sql, /drop table|delete from|alter table public\.(?!workflows)/i);
});

test("workflow event type includes the schedule triggers", () => {
  const workflows = read("src/lib/workflows.ts");
  for (const t of ["task.overdue", "invoice.overdue", "leave.requested"])
    assert.match(workflows, new RegExp(`\\| "${t.replace(".", "\\.")}"`), t);
});
