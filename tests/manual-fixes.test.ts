import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import {
  isStoreOnlyForm, leadDecision, mappingDecision,
} from "../src/lib/forms/submission.ts";
import { questionsForRequest } from "../src/lib/urbis/questions.ts";
import { planErrors, planFromProject } from "../src/lib/custom-apps/plan.ts";

/**
 * Phase 5 manual-tester P1 fixes:
 * 1. Urbis workflow = paused draft. 2. store_only form creates no
 * lead/ticket. 3. Custom-app quick prompt and Studio share one
 * plan/module. 4. QUESTIONED includes ticket/task. 5. Approval
 * resume honesty when the service client is missing. 6. POS
 * settle discount clamped to [0, subtotal].
 * Server-action wiring is source-asserted (existing pattern);
 * every pure decision is executed for real.
 */
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const urbisActions = read("src/app/dashboard/urbis-actions.ts");
const fActions = read("src/app/f/actions.ts");

test("1. Urbis-created workflow inserts paused and says review/enable", () => {
  const insert = urbisActions.slice(
    urbisActions.indexOf('supabase.from("workflows").insert({'));
  assert.match(insert.slice(0, 600), /is_active: false/);
  assert.match(urbisActions, /Workflow draft created on .*PAUSED \(inactive\)/);
  assert.match(urbisActions, /Review it in Automation and enable it there/);
  // Preview plan says it before Confirm, too.
  assert.match(urbisActions, /Created PAUSED \(inactive\) — review it in Automation and enable it there/);
});

const mapping = (target: string, extra: Record<string, unknown> = {}) => ({
  target, dedupeBy: ["email", "phone"], onDuplicate: "update",
  requireConsent: false, consentFieldId: null, ...extra,
}) as never;

test("2. store_only decision: no lead/ticket, duplicate or not", () => {
  for (const duplicate of [null, { matchedBy: "email" as const }]) {
    assert.equal(
      leadDecision({ mapping: mapping("store_only"), consent: true, duplicate }).action,
      "none");
    assert.equal(
      mappingDecision({
        mapping: mapping("store_only"), consent: true, duplicate,
        email: "a@example.com", bookingStartsAt: new Date().toISOString(),
      }).action,
      "none");
  }
  // Regression guard: the old review encoding created a lead when
  // there was no duplicate — that is exactly what store_only fixes.
  assert.equal(
    leadDecision({
      mapping: mapping("lead", { onDuplicate: "review" }),
      consent: true, duplicate: null,
    }).action,
    "created");
  // Other targets unchanged.
  assert.equal(
    mappingDecision({ mapping: mapping("ticket"), consent: null, duplicate: null }).action,
    "created");
});

test("2. store_only marker survives publish normalisation (raw detection)", () => {
  // Guided draft as stored.
  assert.equal(isStoreOnlyForm(
    { crmMapping: { target: "store_only", onDuplicate: "review" },
      guidedDestination: "store_only" },
    { formDestination: "store_only" }), true);
  // After publish: settings normalised to target lead, guided
  // destination dropped — theme marker still carries it.
  assert.equal(isStoreOnlyForm(
    { crmMapping: { target: "lead", onDuplicate: "review" } },
    { formDestination: "store_only" }), true);
  // Legacy drafts: "store" + review.
  assert.equal(isStoreOnlyForm(
    { crmMapping: { target: "lead", onDuplicate: "review" } },
    { formDestination: "store" }), true);
  // Store/orders drafts share "store" but are NOT store-only.
  assert.equal(isStoreOnlyForm(
    { crmMapping: { target: "lead", onDuplicate: "update" },
      guidedDestination: "store" },
    { formDestination: "store" }), false);
  // Explicit builder target wins over a stale theme marker.
  assert.equal(isStoreOnlyForm(
    { crmMapping: { target: "ticket", onDuplicate: "update" } },
    { formDestination: "store_only" }), false);
  assert.equal(isStoreOnlyForm(null, null), false);
  assert.equal(isStoreOnlyForm({ crmMapping: { target: "lead" } }, {}), false);
});

test("2. guided draft stores target store_only; submission path honours it", () => {
  assert.match(urbisActions, /target: "store_only", onDuplicate: "review"/);
  assert.match(urbisActions, /const effectiveTarget = storeOnly \? "store_only" : destination\.target/);
  assert.match(urbisActions, /formDestination: effectiveTarget/);
  // f/actions restores the target after normalizeSettings and the
  // lead branch only runs for target lead / ticket for ticket.
  assert.match(fActions, /isStoreOnlyForm\(form\.settings, form\.theme\)/);
  assert.match(fActions, /settings\.crmMapping\.target = "store_only"/);
  assert.match(fActions, /const decision = target === "lead"/);
  assert.match(fActions, /decision\.action === "created" && target === "ticket"/);
});

/** Execute the real helper from the server-action file (it cannot
 *  be exported from a "use server" module) via transpile+eval. */
function loadPlanHelper() {
  const start = urbisActions.indexOf("const MODULE_PLAN_FIELD_TYPES");
  const end = urbisActions.indexOf("/**\n * Form draft from the Urbis brain");
  assert.ok(start > 0 && end > start, "helper extraction anchors");
  const snippet = urbisActions.slice(start, end);
  const js = ts.transpileModule(snippet, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} as Record<string, unknown> };
  new Function("module", "exports",
    `${js}\nmodule.exports = { customAppPlanFromModule };`)(mod, mod.exports);
  return mod.exports.customAppPlanFromModule as (input: {
    name: string; slug: string; prompt: string;
    fields: Record<string, unknown>[];
    guidedConfig: Record<string, unknown> | null;
  }) => {
    appName: string; appKey: string;
    entities: { name: string; slug: string; fields: { key: string; type: string }[];
      config: { permissions: Record<string, string[]> } }[];
  };
}

test("3. plan derived from module is Studio-valid and reuses the module", () => {
  const planFromModule = loadPlanHelper();
  const plan = planFromModule({
    name: "Vehicle Service", slug: "vehicle-service",
    prompt: "create a vehicle service tracker app",
    fields: [
      { key: "name", label: "Name", type: "text", required: true },
      { key: "status", label: "Status", type: "select",
        options: ["Received", "In repair", "Ready"] },
      { key: "amount", label: "Amount (₹)", type: "number" },
      { key: "customer_ref", label: "Customer", type: "lookup" },
      { key: "total", label: "Total", type: "computed" },
      { key: "status", label: "Status again", type: "text" },
    ],
    guidedConfig: { permissions: { view: ["manager", "rep"], edit: ["manager"], delete: ["manager"] } },
  });
  // Same identity the module row carries -> buildDraftModules
  // matches by slug + app_key and reuses instead of duplicating.
  assert.equal(plan.appKey, "vehicle-service");
  assert.equal(plan.entities.length, 1);
  assert.equal(plan.entities[0].slug, "vehicle-service");
  assert.deepEqual(plan.entities[0].config.permissions.view, ["manager", "rep"]);
  // Lookup/computed without target/formula downgraded, dupes dropped.
  const types = Object.fromEntries(plan.entities[0].fields.map((f) => [f.key, f.type]));
  assert.equal(types.customer_ref, "text");
  assert.equal(types.total, "number");
  assert.equal(plan.entities[0].fields.filter((f) => f.key === "status").length, 1);
  // Studio reads it back and its own validation passes.
  const stored = planFromProject({ state: "draft", customAppPlan: plan });
  assert.ok(stored);
  assert.deepEqual(planErrors(stored!), []);
});

test("3. module insert + project artifact carry the linking keys", () => {
  assert.match(urbisActions, /app_key: appPlan\.appKey/);
  assert.match(urbisActions, /config: storedConfig, draft_config: storedConfig/);
  assert.match(urbisActions, /module_ids: \{ \[moduleSlug\]: moduleId \}/);
  assert.match(urbisActions, /kind: "custom_app", app_key: appPlan\.appKey/);
  assert.match(urbisActions, /customAppPlan: artifact\.customAppPlan/);
  assert.match(urbisActions, /state: "draft", schema_version: "1\.0", steps: \[\],\s+customAppPlan: artifact\.customAppPlan/);
});

test("4. QUESTIONED includes create ticket/task and slots exist", () => {
  const panel = read("src/components/urbis.tsx");
  assert.match(panel,
    /create: \["campaign", "sequence", "invoice", "ticket", "task"\]/);
  const ticket = questionsForRequest({
    entity: "ticket", kind: "create", prompt: "create a ticket for wifi down",
    fields: {},
  });
  assert.deepEqual(ticket.map((q) => q.id), ["priority", "assignee"]);
  const task = questionsForRequest({
    entity: "task", kind: "create", prompt: "create a task to call Priya",
    fields: {},
  });
  assert.deepEqual(task.map((q) => q.id), ["dueDate"]);
});

test("5. decideApproval: service client missing -> resume pending, honest retry", () => {
  const phase2 = read("src/app/dashboard/phase2-actions.ts");
  const decide = phase2.slice(phase2.indexOf("export async function decideApproval"));
  assert.match(decide, /automation resume PENDING/);
  assert.match(decide, /SUPABASE_SECRET_KEY is not set in Vercel/);
  assert.match(decide, /parked steps\s+" \+\s+"have not run|parked steps/);
  assert.match(decide, /deciding this approval again will not do it/);
  // No user-client resume (claimed-then-RLS-blocked steps are lost).
  assert.doesNotMatch(decide, /resumeWorkflowApproval\(supabase/);
  // Warning only when automation is actually parked (or unknown).
  assert.match(decide, /if \(mine \|\| parkedError\)/);
});

test("6. POS settle discount clamped to [0, subtotal]", () => {
  const depth3 = read("src/app/dashboard/depth3-actions.ts");
  const settle = depth3.slice(depth3.indexOf("export async function settlePosOrder"));
  assert.match(settle, /const rawDiscount = Math\.round/);
  assert.match(settle,
    /const discount = Math\.min\(\s+Math\.max\(0, rawDiscount\),\s+Math\.max\(0, Math\.round\(Number\(order\.subtotal_paise\) \|\| 0\)\)\)/);
  // The clamp expression itself, executed:
  const clamp = (raw: number, subtotal: number) =>
    Math.min(Math.max(0, raw), Math.max(0, Math.round(subtotal || 0)));
  assert.equal(clamp(-5000, 10000), 0); // negative cannot inflate the bill
  assert.equal(clamp(999999, 10000), 10000); // never above subtotal
  assert.equal(clamp(1500, 10000), 1500);
  assert.equal(clamp(1500, 0), 0);
});
