import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { inferWorkflow } from "../src/lib/urbis/generate.ts";

/**
 * Phase-3 automation engine: conditions v2, merge tags, new actions,
 * approval pause/resume, dry-run, loop guard, consent gates intact.
 * workflows.ts uses the "@/..." alias (Next), so register a tiny
 * resolver before importing it under plain node --test.
 */
register(
  "data:text/javascript," + encodeURIComponent(`
    import { pathToFileURL } from "node:url";
    import { join } from "node:path";
    export async function resolve(specifier, context, next) {
      if (specifier.startsWith("@/")) {
        let p = join(process.cwd(), "src", specifier.slice(2));
        if (!/\\.(ts|tsx|js|mjs|json)$/.test(p)) p += ".ts";
        return { url: pathToFileURL(p).href, shortCircuit: true };
      }
      if ((specifier.startsWith("./") || specifier.startsWith("../")) &&
          !/\\.(ts|tsx|js|mjs|json)$/.test(specifier)) {
        return next(specifier + ".ts", context);
      }
      return next(specifier, context);
    }`),
  import.meta.url,
);
const wf = await import("../src/lib/workflows.ts");
const {
  evaluateConditions, matchesConditions, conditionFields, renderMergeTags,
  renderSampleMergeTags, dryRunWorkflow, validateUpdateField,
  workflowLoopGuard, recordWorkflowWrite, isSelfTriggeredWrite,
  fireWorkflows, runWorkflowActions, resumeWorkflowApproval,
} = wf;

const ORG = "11111111-1111-4111-8111-111111111111";
const OWNER = "22222222-2222-4222-8222-222222222222";
const LEAD = "33333333-3333-4333-8333-333333333333";

/* ---------------- conditions v2 ---------------- */

test("legacy single filter still matches (equals + in)", () => {
  assert.equal(matchesConditions({ field: "status", equals: "new" },
    { status: "new" }), true);
  assert.equal(matchesConditions({ field: "status", equals: "new" },
    { status: "contacted" }), false);
  assert.equal(matchesConditions(
    { field: "priority", in: ["high", "urgent"] }, { priority: "urgent" }), true);
  assert.equal(matchesConditions({}, { anything: 1 }), true);
});

test("operators: eq/neq/gt/lt/contains/isBlank/in + builder aliases", () => {
  const rec = { status: "New", amount_paise: 750000, company: "Verma Traders",
                email: "", tags: ["vip", "repeat"] };
  const yes: [string, string, unknown][] = [
    ["status", "eq", "new"], ["status", "not_equals", "lost"],
    ["amount_paise", "gt", 500000], ["amount_paise", "greater_than", "500000"],
    ["amount_paise", "lt", 1000000], ["amount_paise", "greater_or_equal", 750000],
    ["amount_paise", "less_or_equal", 750000],
    ["company", "contains", "verma"], ["company", "not_contains", "sharma"],
    ["company", "starts_with", "Verma"],
    ["email", "isBlank", null], ["email", "is_empty", ""],
    ["company", "is_not_empty", ""], ["status", "in", "new, contacted"],
    ["status", "in", ["new", "contacted"]], ["status", "notIn", ["lost"]],
    ["tags", "contains", "vip"],
  ];
  for (const [field, operator, value] of yes)
    assert.equal(evaluateConditions(
      { field, operator, value }, rec).matched, true,
      `${field} ${operator} ${JSON.stringify(value)}`);
  assert.equal(evaluateConditions(
    { field: "amount_paise", operator: "gt", value: 900000 }, rec).matched, false);
  assert.equal(evaluateConditions(
    { field: "missing", operator: "eq", value: "x" }, rec).matched, false);
  // Unknown operator fails closed, never silently passes.
  const bad = evaluateConditions(
    { field: "status", operator: "sounds_like", value: "new" }, rec);
  assert.equal(bad.matched, false);
  assert.match(bad.detail.join(" "), /unknown operator/);
});

test("AND/OR groups, nested, builder {match,rules} shape, note honesty", () => {
  const rec = { status: "new", source: "website", amount_paise: 100 };
  assert.equal(evaluateConditions({ op: "and", conditions: [
    { field: "status", operator: "eq", value: "new" },
    { field: "source", operator: "eq", value: "website" },
  ] }, rec).matched, true);
  assert.equal(evaluateConditions({ op: "or", conditions: [
    { field: "status", operator: "eq", value: "lost" },
    { op: "and", conditions: [
      { field: "source", operator: "eq", value: "website" },
      { field: "amount_paise", operator: "gt", value: 50 }] },
  ] }, rec).matched, true);
  // Builder shape incl. legacy mirror keys — rules win, no double-count.
  assert.equal(evaluateConditions({
    match: "any", field: "status", equals: "lost",
    rules: [{ field: "status", operator: "equals", value: "lost" },
            { field: "source", operator: "equals", value: "website" }],
  }, rec).matched, true);
  assert.equal(evaluateConditions({
    match: "all",
    rules: [{ field: "status", operator: "equals", value: "new" },
            { field: "source", operator: "equals", value: "referral" }],
  }, rec).matched, false);
  const note = evaluateConditions({ note: "only for big customers" }, rec);
  assert.equal(note.matched, true);
  assert.equal(note.enforced, false);
  assert.deepEqual(conditionFields({ match: "all", rules: [
    { field: "status" }, { field: "amount_paise" }] }).sort(),
    ["amount_paise", "status"]);
});

/* ---------------- merge tags ---------------- */

test("merge tags render, missing are empty + reported, sample is honest", () => {
  const rec = { first_name: "Asha", last_name: "Verma",
                customer_email: "asha@example.com", stage: "Won",
                nested: { city: "Pune" } };
  const r = renderMergeTags(
    "Hi {{name}} ({{email}}), stage {{record.stage}}, city {{record.nested.city}}",
    rec);
  assert.equal(r.text, "Hi Asha Verma (asha@example.com), stage Won, city Pune");
  assert.deepEqual(r.missing, []);
  const miss = renderMergeTags("Hello {{name}} from {{company}}!", { name: "Asha" });
  assert.equal(miss.text, "Hello Asha from!");
  assert.deepEqual(miss.missing, ["company"]);
  const sample = renderSampleMergeTags("Hi {{name}}, ref {{record.zzz}}");
  assert.match(sample.text, /Hi Asha Verma/);
  assert.match(sample.text, /\{\{record\.zzz\}\}/); // unknown stays visible
  assert.deepEqual(sample.missing, ["record.zzz"]);
});

/* ---------------- update_field allowlist ---------------- */

test("update_field allowlist, coercion, org-table resolution", () => {
  assert.deepEqual(
    validateUpdateField({ type: "update_field", field: "status", value: "Contacted" },
      {}, "leads"),
    { ok: true, table: "leads", field: "status", value: "contacted" });
  assert.equal(validateUpdateField(
    { type: "update_field", table: "deals", field: "amount_paise", value: "5000" },
    {}).ok, true);
  for (const bad of [
    { type: "update_field", table: "leads", field: "org_id", value: "x" },
    { type: "update_field", table: "leads", field: "owner_id", value: OWNER },
    { type: "update_field", table: "invoices", field: "status", value: "paid" },
    { type: "update_field", table: "leads", field: "status", value: "banana" },
    { type: "update_field", field: "status", value: "new" }, // no table anywhere
    { type: "update_field", table: "users", field: "role", value: "admin" },
  ]) {
    const check = validateUpdateField(bad, {});
    assert.equal(check.ok, false, JSON.stringify(bad));
  }
});

/* ---------------- loop guard (pure) ---------------- */

test("loop guard: chain, depth, origin, changed-fields, own-write echo", () => {
  const base = { workflowId: "wf1", event: "custom_record.updated",
                 conditions: { field: "status", equals: "new" } };
  assert.equal(workflowLoopGuard({ ...base, record: {} }).skip, false);
  assert.equal(workflowLoopGuard(
    { ...base, record: { _workflow_chain: ["wf1"] } }).skip, true);
  assert.equal(workflowLoopGuard(
    { ...base, record: { _workflow_depth: 3 } }).skip, true);
  assert.equal(workflowLoopGuard(
    { ...base, record: { _origin: "workflow:wf1" } }).skip, true);
  assert.equal(workflowLoopGuard(
    { ...base, record: { _changed_fields: ["notes"] } }).skip, true);
  assert.equal(workflowLoopGuard(
    { ...base, record: { _changed_fields: ["status"] } }).skip, false);
  recordWorkflowWrite(ORG, "leads", LEAD, "status", "contacted", "wf1");
  assert.ok(isSelfTriggeredWrite(ORG, "leads",
    { id: LEAD, status: "contacted" }, "wf1"));
  assert.equal(isSelfTriggeredWrite(ORG, "leads",
    { id: LEAD, status: "qualified" }, "wf1"), null);
  assert.equal(isSelfTriggeredWrite(ORG, "leads",
    { id: LEAD, status: "contacted" }, "other-wf"), null);
});

/* ---------------- dry-run ---------------- */

test("dry-run renders, evaluates, gates after approval/delay, no fake sends", () => {
  const out = dryRunWorkflow({
    triggerEvent: "lead.created",
    conditions: { match: "all", rules: [
      { field: "source", operator: "equals", value: "website" }] },
    record: { name: "Asha", email: "asha@example.com", phone: "9876543210",
              source: "website", status: "new", whatsapp_opt_in: false },
    actions: [
      { type: "send_email", subject: "Hi {{name}}", body: "From {{company}}" },
      { type: "send_whatsapp", body: "Hi {{name}}" },
      { type: "update_field", field: "status", value: "new" },
      { type: "approval", title: "OK?" },
      { type: "create_deal", title: "Deal for {{name}}" },
      { type: "teleport" },
    ],
  });
  assert.equal(out.conditions.matched, true);
  assert.equal(out.steps[0].status, "would_run");
  assert.equal(out.steps[0].rendered?.subject, "Hi Asha");
  assert.deepEqual(out.steps[0].missingTags, ["company"]);
  assert.equal(out.steps[1].status, "skipped"); // no WhatsApp opt-in
  assert.match(out.steps[1].detail, /not opted in/);
  assert.equal(out.steps[2].status, "skipped"); // already new — loop guard
  assert.equal(out.steps[3].status, "would_pause");
  assert.equal(out.steps[4].status, "waiting_approval");
  assert.equal(out.steps[5].status, "waiting_approval");
  const blocked = dryRunWorkflow({
    conditions: { field: "source", equals: "referral" },
    record: { source: "website" },
    actions: [{ type: "create_task", title: "x" }],
  });
  assert.equal(blocked.conditions.matched, false);
  assert.equal(blocked.steps[0].status, "skipped");
  const sample = dryRunWorkflow({ actions: [
    { type: "send_email", subject: "Hi {{name}}", body: "Hello" }] });
  assert.match(sample.steps[0].rendered?.subject ?? "", /Asha/);
});

/* ---------------- fake supabase for live paths ---------------- */

type Row = Record<string, unknown>;
function fakeDb(seed: Record<string, Row[]> = {}) {
  const tables = new Map<string, Row[]>(
    Object.entries(seed).map(([k, v]) => [k, v.map((r) => ({ ...r }))]));
  let seq = 0;
  const rows = (t: string) => {
    if (!tables.has(t)) tables.set(t, []);
    return tables.get(t)!;
  };
  class Q {
    op = "select"; filters: [string, unknown][] = [];
    payload: Row | Row[] | null = null; single = false; limitN = Infinity;
    table: string;
    constructor(table: string) { this.table = table; }
    select() { return this; }
    insert(p: Row | Row[]) { this.op = "insert"; this.payload = p; return this; }
    update(p: Row) { this.op = "update"; this.payload = p; return this; }
    eq(k: string, v: unknown) { this.filters.push([k, v]); return this; }
    not() { return this; } or() { return this; }
    order() { return this; }
    limit(n: number) { this.limitN = n; return this; }
    maybeSingle() { this.single = true; return this.exec(); }
    then(res: (v: unknown) => void, rej?: (e: unknown) => void) {
      return this.exec().then(res, rej);
    }
    async exec() {
      const match = (r: Row) => this.filters.every(([k, v]) => r[k] === v);
      if (this.op === "insert") {
        const list = Array.isArray(this.payload) ? this.payload : [this.payload!];
        // Simulate the workflow_runs status check (no 'waiting' yet).
        if (this.table === "workflow_runs" &&
            list.some((r) => r.status === "waiting"))
          return { data: null, error: { message: "violates check constraint" } };
        const inserted = list.map((r) => {
          const row = { id: `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`, ...r };
          rows(this.table).push(row);
          return row;
        });
        return { data: this.single ? inserted[0] : inserted, error: null };
      }
      if (this.op === "update") {
        if (this.table === "workflow_runs" &&
            (this.payload as Row).status === "waiting")
          return { data: null, error: { message: "violates check constraint" } };
        const hit = rows(this.table).filter(match);
        for (const r of hit) Object.assign(r, this.payload);
        return { data: this.single ? (hit[0] ?? null) : hit, error: null };
      }
      const hit = rows(this.table).filter(match).slice(0, this.limitN);
      return { data: this.single ? (hit[0] ?? null) : hit, error: null };
    }
  }
  return { tables, from: (t: string) => new Q(t) };
}

test("approval pauses, parks remainder, resume runs it only when approved", async () => {
  const db = fakeDb({
    workflows: [{
      id: "wf-approval", org_id: ORG, name: "Approve then task",
      trigger_event: "lead.created", is_active: true, conditions: {},
      actions: [
        { type: "approval", approver_id: OWNER, title: "Approve {{name}}?" },
        { type: "create_task", title: "After approval for {{name}}" },
      ],
    }],
    organization_members: [{ org_id: ORG, profile_id: OWNER }],
  });
  await fireWorkflows(db as never, ORG, "lead.created",
    { id: LEAD, name: "Asha", owner_id: OWNER });
  const approvals = db.tables.get("approvals") ?? [];
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].status, "pending");
  assert.equal((db.tables.get("tasks") ?? []).length, 1); // approver task only
  const parked = db.tables.get("workflow_delayed_runs") ?? [];
  assert.equal(parked.length, 1);
  assert.equal(parked[0].status, "pending");
  assert.ok(String(parked[0].run_at) > "2998"); // cron can never fire it
  const run = (db.tables.get("workflow_runs") ?? [])[0];
  assert.notEqual(run.status, "done"); // waiting, honestly not done
  assert.equal((run.detail as Row).waiting_approval, true);

  // Still pending: resume is a no-op.
  let out = await resumeWorkflowApproval(db as never, ORG, String(approvals[0].id));
  assert.equal(out.status, "waiting");
  assert.equal((db.tables.get("tasks") ?? []).length, 1);

  approvals[0].status = "approved";
  out = await resumeWorkflowApproval(db as never, ORG, String(approvals[0].id));
  assert.equal(out.resumed, 1);
  const tasks = db.tables.get("tasks") ?? [];
  assert.equal(tasks.length, 2);
  assert.match(String(tasks[1].title), /After approval for Asha/);
  // Second resume cannot double-run.
  out = await resumeWorkflowApproval(db as never, ORG, String(approvals[0].id));
  assert.equal(out.resumed, 0);
  assert.equal((db.tables.get("tasks") ?? []).length, 2);
});

test("rejected approval cancels parked steps", async () => {
  const db = fakeDb({
    workflows: [{
      id: "wf-reject", org_id: ORG, name: "Reject me",
      trigger_event: "lead.created", is_active: true, conditions: {},
      actions: [{ type: "approval", title: "OK?" },
                { type: "create_deal", title: "Deal" }],
    }],
  });
  await fireWorkflows(db as never, ORG, "lead.created", { id: LEAD, name: "Asha" });
  const approval = (db.tables.get("approvals") ?? [])[0];
  approval.status = "rejected";
  const out = await resumeWorkflowApproval(db as never, ORG, String(approval.id));
  assert.match(out.results.join(" "), /cancelled/);
  assert.equal((db.tables.get("deals") ?? []).length, 0);
});

test("new actions write org-scoped rows; consent + loop guards hold live", async () => {
  const db = fakeDb({
    organization_members: [{ org_id: ORG, profile_id: OWNER }],
    leads: [{ id: LEAD, org_id: ORG, status: "new", owner_id: null }],
  });
  const record = { id: LEAD, name: "Asha Verma", email: "asha@example.com",
                   phone: "9876543210", whatsapp_opt_in: false, owner_id: null };
  const results = await runWorkflowActions(db as never, ORG, [
    { type: "assign_owner", owner_id: OWNER },
    { type: "assign_owner", owner_id: "99999999-9999-4999-8999-999999999999" },
    { type: "create_deal", title: "Deal for {{name}}", amount: 5000 },
    { type: "create_invoice_draft", title: "Consulting", amount: 1000, due_days: 7 },
    { type: "create_project", name: "Project for {{name}}" },
    { type: "update_field", field: "status", value: "contacted" },
    { type: "update_field", field: "status", value: "contacted" },
    { type: "send_whatsapp", body: "Hi {{name}}" },
  ], record, { triggerEvent: "lead.created", workflowId: "wf-live" });
  assert.match(results[0], /owner assigned/);
  assert.match(results[1], /not a member/);
  const deal = (db.tables.get("deals") ?? [])[0];
  assert.equal(deal.title, "Deal for Asha Verma");
  assert.equal(deal.amount_paise, 500000);
  assert.equal(deal.org_id, ORG);
  const invoice = (db.tables.get("invoices") ?? [])[0];
  assert.equal(invoice.status, "draft");
  assert.equal(invoice.customer_name, "Asha Verma");
  assert.equal(invoice.subtotal_paise, 100000);
  assert.equal(invoice.total_paise, 118000);
  assert.equal((db.tables.get("invoice_items") ?? [])[0].description, "Consulting");
  assert.equal((db.tables.get("projects") ?? [])[0].name, "Project for Asha Verma");
  assert.match(results[5], /leads\.status/);
  assert.match(results[6], /already.*loop guard/);
  assert.match(results[7], /not opted in/);
  assert.equal((db.tables.get("whatsapp_messages") ?? []).length, 0);
  // Dry-run through runWorkflowActions writes nothing.
  const before = JSON.stringify([...db.tables.entries()]);
  const dry = await runWorkflowActions(db as never, ORG,
    [{ type: "create_task", title: "Nope {{name}}" }], record,
    { dryRun: true, triggerEvent: "lead.created" });
  assert.match(dry[0], /\[dry-run\]/);
  assert.equal(JSON.stringify([...db.tables.entries()]), before);
});

test("fireWorkflows: conditions gate pre-run + own-write echo skipped", async () => {
  const db = fakeDb({
    workflows: [{
      id: "wf-cond", org_id: ORG, name: "Website only",
      trigger_event: "lead.created", is_active: true,
      conditions: { match: "all", rules: [
        { field: "source", operator: "equals", value: "website" },
        { field: "score", operator: "greater_than", value: "50" }] },
      actions: [{ type: "create_task", title: "Hot lead {{name}}" }],
    }],
  });
  await fireWorkflows(db as never, ORG, "lead.created",
    { id: LEAD, name: "Cold", source: "website", score: 10 });
  assert.equal((db.tables.get("tasks") ?? []).length, 0);
  assert.equal((db.tables.get("workflow_runs") ?? [])[0].status, "skipped");
  await fireWorkflows(db as never, ORG, "lead.created",
    { id: LEAD, name: "Hot", source: "website", score: 90,
      _workflow_chain: ["wf-cond"] });
  assert.equal((db.tables.get("tasks") ?? []).length, 0); // loop guard
  await fireWorkflows(db as never, ORG, "lead.created",
    { id: LEAD, name: "Hot", source: "website", score: 90 });
  assert.equal((db.tables.get("tasks") ?? []).length, 1);
});

/* ---------------- inferWorkflow wiring ---------------- */

test("inferWorkflow emits approval + phase-3 actions + merge tags", () => {
  const guided = inferWorkflow("create a workflow", { answers: {
    trigger: "when a form is submitted",
    action: "send a WhatsApp and create a deal and a project",
    condition: "source is website",
    approver: "Priya (manager)",
  } });
  assert.equal(guided.actions[0].type, "approval");
  assert.equal(guided.actions[0].approver, "Priya (manager)");
  const types = guided.actions.map((a) => a.type);
  assert.ok(types.includes("send_whatsapp"));
  assert.ok(types.includes("create_deal"));
  assert.ok(types.includes("create_project"));
  assert.match(String(guided.actions.find(
    (a) => a.type === "send_whatsapp")?.body), /\{\{name\}\}/);
  assert.ok(guided.summary.some((s) => /pauses/.test(s)));
  // Trigger mention alone must not invent record actions.
  const plain = inferWorkflow("when a deal is created send whatsapp");
  assert.ok(!plain.actions.some((a) => a.type === "create_deal"));
  const invoice = inferWorkflow(
    "when a deal is won create an invoice and assign it and set status to contacted");
  const itypes = invoice.actions.map((a) => a.type);
  assert.ok(itypes.includes("create_invoice_draft"));
  assert.ok(itypes.includes("assign_owner"));
  assert.ok(itypes.includes("update_field"));
});
