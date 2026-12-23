import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/**
 * QA B+3 app audit (code level): validation / permission / isolation /
 * boundary defects found while applying affected-row checks across
 * CRM, Books, Inventory, Desk, Projects, People, Campaigns, WhatsApp,
 * Forms, Automation, Analytics-adjacent POS, Approvals, Calendar-
 * adjacent tasks and Pages. Each assertion pins a fixed defect so it
 * cannot regress silently. DB-backed behaviour is covered by the
 * helper unit tests in qa-zero-row.test.ts.
 */

const read = (p: string) =>
  readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

function body(src: string, name: string): string {
  const start = src.indexOf(`export async function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const rest = src.slice(start + 10);
  const next = rest.indexOf("\nexport async function ");
  return next >= 0 ? rest.slice(0, next) : rest;
}

test("People: invalid expense-claim decision cannot reopen a claim", () => {
  const b = body(read("src/app/dashboard/batch3-actions.ts"), "decideExpenseClaim");
  assert.doesNotMatch(b, /: "pending"/);
  assert.match(b, /Unknown claim decision/);
  const leave = body(read("src/app/dashboard/suite-actions.ts"), "decideLeaveRequest");
  assert.match(leave, /Unknown leave decision/);
  assert.match(leave, /eq\("status", "pending"\)/);
});

test("Books: bank reconciliation is manager-gated and counts real updates", () => {
  const b = body(read("src/app/dashboard/batch3-actions.ts"), "reconcileBankCsv");
  assert.match(b, /canManage\(org\.role\)/);
  assert.match(b, /failed\+\+/);
  assert.match(b, /could NOT be updated/);
});

test("Books: credit note validates invoice before issuing", () => {
  const b = body(read("src/app/dashboard/phase-actions.ts"), "createCreditNote");
  assert.ok(b.indexOf("Invoice not found") < b.indexOf('from("credit_notes").insert'));
  assert.match(b, /balance could NOT be reduced/);
});

test("CRM: inline status cannot fake-convert a lead", () => {
  const b = body(read("src/app/dashboard/phase3-actions.ts"), "inlineLeadStatus");
  assert.match(b, /Use Convert on the lead page/);
  assert.match(b, /already converted/);
  // first_response_at is set once, not overwritten on every change.
  assert.match(b, /lead\.first_response_at/);
});

test("CRM: merge duplicates ignores blank emails, checks removed count", () => {
  // Phase 2: merge delegated to shared crm-merge core (repoint-then-checked-delete);
  // blank-email grouping guard lives in crm-depth findDuplicateGroups.
  const b = body(read("src/app/dashboard/phase-actions.ts"), "mergeDuplicateLeads");
  assert.match(b, /mergeCrmRecords/);
  assert.match(read("src/lib/crm-depth.ts"), /normalizeEmail/);
  assert.match(read("src/lib/crm-merge.ts"), /zero rows is a failure/);
});

test("Desk: ticket fields validate status/priority/department/assignee in-org", () => {
  const b = body(read("src/app/dashboard/desk-actions.ts"), "updateCaseFields");
  assert.match(b, /Unknown ticket status or priority/);
  assert.match(b, /department is not in this workspace/);
  assert.match(b, /assignee is not a member of this workspace/);
  assert.match(b, /ticket was NOT updated/);
});

test("Desk: merge verifies both tickets before moving notes", () => {
  const b = body(read("src/app/dashboard/batch2-actions.ts"), "mergeTickets");
  assert.match(b, /length !== 2/);
  assert.match(b, /duplicate ticket was NOT closed/);
});

test("Projects: invalid health/delivery/status values error, never silently reset", () => {
  assert.match(body(read("src/app/dashboard/batch4-actions.ts"), "setProjectHealth"),
    /Unknown project health/);
  assert.match(body(read("src/app/dashboard/batch4-actions.ts"), "updateOrderDelivery"),
    /Unknown delivery status/);
  assert.match(body(read("src/app/dashboard/depth2-actions.ts"), "moveProjectTask"),
    /Unknown task status/);
});

test("Inventory: stock writes are optimistic-guarded against lost updates", () => {
  for (const [file, name] of [
    ["src/app/dashboard/batch2-actions.ts", "adjustStockWithReason"],
    ["src/app/dashboard/suite-actions.ts", "adjustStock"],
    ["src/app/dashboard/depth2-actions.ts", "receivePurchase"],
  ] as const) {
    assert.match(body(read(file), name), /eq\("stock_quantity",/,
      `${name} guards on the stock level it read`);
  }
  assert.match(body(read("src/app/dashboard/depth2-actions.ts"), "setWarehouseStock"),
    /cannot be negative/);
});

test("POS: settled bills cannot take items/KOT; rollback failure is honest", () => {
  const src = read("src/app/dashboard/depth3-actions.ts");
  assert.match(body(src, "addPosItem"), /already settled/);
  assert.match(body(src, "sendKot"), /neq\("status", "paid"\)/);
  assert.match(body(src, "settlePosOrder"), /could not be reopened/);
  assert.match(body(src, "createPosOrder"), /not in this workspace/);
});

test("Automation: webhook token is only shown when its hash was stored", () => {
  const b = body(read("src/app/dashboard/depth3-actions.ts"), "generateWebhookToken");
  assert.match(b, /writeFailure\(result/);
  assert.match(b, /No token was created/);
  const phase = read("src/app/dashboard/phase-actions.ts");
  assert.match(body(phase, "revokeApiKey"), /may still be active/);
});

test("Forms/Pages: draft saves and publish/archive/restore are checked", () => {
  assert.match(body(read("src/app/dashboard/batch5-actions.ts"), "saveFormBuilder"),
    /draft was NOT saved/);
  const publish = read("src/lib/forms/publish.ts");
  assert.match(publish, /form was NOT published/);
  assert.match(publish, /orphan version/);
  assert.match(read("src/app/dashboard/pages/actions.ts"), /reclaimNote/);
});

test("Settings: branding rejects invalid values instead of wiping them", () => {
  const b = body(read("src/app/dashboard/phase2-actions.ts"), "updateBranding");
  assert.match(b, /Brand colour must be a hex colour/);
  assert.match(b, /Unsupported currency/);
  assert.doesNotMatch(b, /: "INR"\s*$/m);
});

test("Saved views: entity cannot traverse out of /dashboard", () => {
  const b = body(read("src/app/dashboard/growth-actions.ts"), "deleteView");
  assert.match(b, /\^\[a-z\]\[a-z0-9-\]\*\$/);
});

test("Files: record delete removes row before storage, manager-gated", () => {
  const b = body(read("src/app/dashboard/phase2-actions.ts"), "deleteRecordFile");
  assert.match(b, /canManage\(org\.role\)/);
  assert.ok(b.indexOf('from("record_files").delete()') <
            b.indexOf('storage\n    .from("org-files")') ||
            b.indexOf('from("record_files").delete()') <
            b.indexOf('.from("org-files").remove'),
    "checked row delete happens before storage removal");
});

test("Roadmap vote: missing item / lost race never claims a vote", () => {
  const b = body(read("src/app/dashboard/batch2-actions.ts"), "voteRoadmap");
  assert.match(b, /no vote was recorded/);
  assert.match(b, /eq\("votes", item\.votes/);
});

test("Payroll: month format validated before running", () => {
  const b = body(read("src/app/dashboard/depth3-actions.ts"), "runPayroll");
  assert.match(b, /Payroll month must be YYYY-MM/);
});
