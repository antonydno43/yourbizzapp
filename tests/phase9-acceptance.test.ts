import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  buildEventRow, buildOutboxRows, nextOutboxState, workflowRecordFor,
  WORKFLOW_TRIGGERS, EVENT_DEFS,
} from "../src/lib/integration/events-core.ts";
import { mappingDecision } from "../src/lib/forms/submission.ts";
import type { CrmMapping } from "../src/lib/forms/schema.ts";
import {
  appAccess, canAccess, permissionError, minRoleError,
} from "../src/lib/integration/permissions.ts";
import {
  approvalDecision, stripIdentityKeys, toolPermissionError,
  validateToolArgs,
} from "../src/lib/integration/tools.ts";
import { createInvoiceFromQuote } from "../src/lib/integration/quote-invoice.ts";
import {
  closeDealForPaidInvoice, shouldCloseDealWon,
} from "../src/lib/integration/paid-deal-won.ts";
import { buildLifecycleTrace } from "../src/lib/crm-lifecycle.ts";
import { writeFailure, assertWrite } from "../src/lib/write-check.ts";
import {
  applyContinuationEdit, checkDraftConcurrency, draftFingerprint,
  pageVersionSnapshot, pickUndoVersion,
} from "../src/lib/studio/continuation.ts";
import { buildSitePlan, generateSiteFromPlan } from "../src/lib/urbis/site-plan.ts";

/**
 * Phase 9 QA acceptance (MASTER_AUDIT §8).
 *
 * Honest scope: these run the REAL pure cores and the REAL
 * quote→invoice / paid→deal-won services against an in-memory fake
 * DB (below), plus source contracts for responsive/RLS pins that
 * cannot execute without a browser/Postgres. They do NOT prove
 * live RLS, live email, Razorpay, or rendered layout — that is
 * docs/QA_PLAYWRIGHT_PLAN.md, status NOT RUN (no @playwright/test
 * installed, no browsers present; heavy deps deliberately not
 * installed for this pass).
 */

const ORG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USER_A = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const read = (p: string) =>
  readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

/* ------------------------------------------------------------------ */
/* In-memory fake Supabase client: just the query-builder surface the */
/* services under test use (from/select/eq/insert/update/delete/     */
/* limit/maybeSingle/single, count-head, thenable). Filters are real: */
/* a query scoped to org B genuinely cannot see org A's rows, so      */
/* tenant-isolation assertions below are behavioural, not string     */
/* matching. It does not emulate RLS, joins (nested selects return    */
/* the seeded row shape) or constraints.                              */
/* ------------------------------------------------------------------ */

type Row = Record<string, unknown>;

class FakeDb {
  tables: Record<string, Row[]> = {};
  failInsert = new Set<string>();
  seq = 0;
  constructor(seed: Record<string, Row[]> = {}) {
    for (const [t, rows] of Object.entries(seed))
      this.tables[t] = rows.map((r) => ({ ...r }));
  }
  rows(table: string): Row[] {
    return (this.tables[table] ??= []);
  }
  nextId(table: string): string {
    return `fake-${table}-${++this.seq}`;
  }
  from(table: string) {
    return new FakeQuery(this, table);
  }
}

class FakeQuery {
  op: "select" | "insert" | "update" | "delete" = "select";
  filters: [string, unknown][] = [];
  payload: Row | Row[] | null = null;
  countHead = false;
  limitN: number | null = null;
  db: FakeDb;
  table: string;
  constructor(db: FakeDb, table: string) {
    this.db = db;
    this.table = table;
  }

  select(_cols?: string, opts?: { count?: string; head?: boolean }) {
    if (opts?.head) this.countHead = true;
    return this;
  }
  eq(col: string, val: unknown) {
    this.filters.push([col, val]);
    return this;
  }
  limit(n: number) {
    this.limitN = n;
    return this;
  }
  insert(rows: Row | Row[]) {
    this.op = "insert";
    this.payload = rows;
    return this;
  }
  update(patch: Row) {
    this.op = "update";
    this.payload = patch;
    return this;
  }
  delete() {
    this.op = "delete";
    return this;
  }
  matched(): Row[] {
    return this.db.rows(this.table).filter((r) =>
      this.filters.every(([c, v]) => r[c] === v));
  }
  exec(): { data: unknown; error: { message: string } | null; count?: number } {
    const rows = this.db.rows(this.table);
    if (this.op === "insert") {
      if (this.db.failInsert.has(this.table))
        return { data: null, error: { message: `${this.table} insert blocked (fake)` } };
      const incoming = (Array.isArray(this.payload)
        ? this.payload : [this.payload]) as Row[];
      const inserted = incoming.map((r) => {
        const row = { id: this.db.nextId(this.table), ...r };
        rows.push(row);
        return { ...row };
      });
      return { data: inserted, error: null };
    }
    if (this.op === "update") {
      const hit = this.matched();
      for (const r of hit) Object.assign(r, this.payload as Row);
      return { data: hit.map((r) => ({ ...r })), error: null };
    }
    if (this.op === "delete") {
      const hit = new Set(this.matched());
      this.db.tables[this.table] = rows.filter((r) => !hit.has(r));
      return { data: [...hit].map((r) => ({ ...r })), error: null };
    }
    const hit = this.matched();
    const limited = this.limitN == null ? hit : hit.slice(0, this.limitN);
    if (this.countHead)
      return { data: null, error: null, count: hit.length };
    return { data: limited.map((r) => ({ ...r })), error: null };
  }
  maybeSingle() {
    const r = this.exec();
    const data = Array.isArray(r.data) ? (r.data[0] ?? null) : r.data;
    return Promise.resolve({ data, error: r.error });
  }
  single() {
    const r = this.exec();
    const data = Array.isArray(r.data) ? (r.data[0] ?? null) : r.data;
    return Promise.resolve({
      data,
      error: r.error ?? (data ? null : { message: "no rows (fake)" }),
    });
  }
  then<T>(
    onFulfilled?: ((v: ReturnType<FakeQuery["exec"]>) => T) | null,
    onRejected?: ((e: unknown) => T) | null,
  ) {
    return Promise.resolve()
      .then(() => this.exec())
      .then(onFulfilled, onRejected);
  }
}

const asClient = (db: FakeDb) => db as never;

/* ---------------- cross-app workflow ---------------- */

test("cross-app event chain: one correlation, org-scoped, consumers wired, secrets stripped", () => {
  const chain = [
    "form.submitted", "lead.created", "quote.accepted",
    "invoice.created", "invoice.paid",
  ];
  for (const eventType of chain) {
    assert.ok(EVENT_DEFS[eventType], `${eventType} is a known event`);
    const row = buildEventRow({
      orgId: ORG_A, eventType, aggregateType: "lead",
      aggregateId: "lead-1", correlationId: "corr-9",
      idempotencyKey: `${eventType}:lead-1`,
      payload: { lead_id: "lead-1", api_key: "must-not-leak" },
    });
    assert.equal(row.org_id, ORG_A);
    assert.equal(row.correlation_id, "corr-9");
    assert.deepEqual(row.payload, { lead_id: "lead-1" });
    const outbox = buildOutboxRows({
      id: `ev-${eventType}`, org_id: ORG_A, event_type: eventType,
    });
    assert.ok(outbox.length >= 1, `${eventType} has consumers`);
    assert.ok(outbox.every((o) =>
      o.org_id === ORG_A && o.status === "pending" && o.max_attempts === 5));
  }
  // Automation triggers offered to users are all live event types.
  for (const t of WORKFLOW_TRIGGERS)
    if (!t.startsWith("schedule."))
      assert.ok(EVENT_DEFS[t], `workflow trigger ${t} has a producer event`);
  assert.throws(
    () => buildEventRow({ orgId: ORG_A, eventType: "made.up" }),
    /Unknown domain event/);
  assert.throws(
    () => buildEventRow({ orgId: "", eventType: "lead.created" }),
    /requires a workspace/);
});

test("form submission routing: lead / ticket / booking / consent / store-only decisions", () => {
  const mapping = (over: Partial<CrmMapping>): CrmMapping => ({
    target: "lead", dedupeBy: ["email"], onDuplicate: "update",
    requireConsent: false, consentFieldId: null, ...over,
  });
  assert.equal(mappingDecision({
    mapping: mapping({}), consent: null, duplicate: null,
  }).action, "created");
  // Consent gate: no consent, no lead — never a silent create.
  assert.equal(mappingDecision({
    mapping: mapping({ requireConsent: true }),
    consent: false, duplicate: null,
  }).action, "none");
  // Duplicate held for review creates nothing yet.
  assert.equal(mappingDecision({
    mapping: mapping({ onDuplicate: "review" }),
    consent: true, duplicate: { matchedBy: "email" },
  }).action, "review");
  // Ticket target: every submission is a new Desk ticket.
  assert.equal(mappingDecision({
    mapping: mapping({ target: "ticket" }),
    consent: null, duplicate: { matchedBy: "email" },
  }).action, "created");
  // Booking without a parseable start creates nothing.
  assert.equal(mappingDecision({
    mapping: mapping({ target: "booking" }),
    consent: null, duplicate: null, bookingStartsAt: null,
  }).action, "none");
  // Subscriber without consent/email creates nothing (marketing law).
  assert.equal(mappingDecision({
    mapping: mapping({ target: "subscriber" }),
    consent: false, duplicate: null, email: "a@example.com",
  }).action, "none");
  // Store-only: responses stay in Forms, no cross-app record at all.
  assert.equal(mappingDecision({
    mapping: mapping({ target: "store_only" as CrmMapping["target"] }),
    consent: true, duplicate: null,
  }).action, "none");
});

test("automation record: related lead fills contact fields, fetched row wins, id pinned", () => {
  const record = workflowRecordFor(
    { aggregate_id: "sub-1", payload: { email: "stale@example.com", page_id: "p1" } },
    { id: "spoofed", email: "real@example.com", status: "new" },
    { email: "lead@example.com", phone: "9876543210", first_name: "Sri" },
  );
  assert.equal(record.id, "sub-1", "aggregate id cannot be spoofed");
  assert.equal(record.email, "real@example.com", "fetched row overrides payload");
  assert.equal(record.phone, "9876543210", "related lead fills the gap");
  assert.equal(record.page_id, "p1");
});

/* ---------------- permission / tenant isolation ---------------- */

test("permissions: viewer read-only, custom role only narrows, aliases cannot be bypassed", () => {
  const viewer = { role: "viewer" as const, customPermissions: null };
  assert.equal(canAccess(viewer, "crm", "view"), true);
  assert.equal(canAccess(viewer, "crm", "edit"), false);
  assert.match(permissionError(viewer, "crm", "edit")!, /can view crm but not change/);
  // A custom role granting edit never widens a viewer.
  assert.equal(appAccess(
    { role: "viewer", customPermissions: { crm: "edit" } }, "crm"), "view");
  // crm=none also blocks quotes (alias), marketing=none blocks the
  // finer apps Urbis names — no alias bypass.
  const narrowed = {
    role: "rep" as const,
    customPermissions: { crm: "none", marketing: "none", books: "view" },
  };
  for (const app of ["crm", "quotes", "campaigns", "whatsapp", "pages", "forms"])
    assert.equal(canAccess(narrowed, app, "view"), false, `${app} blocked`);
  assert.equal(canAccess(narrowed, "pos", "view"), true, "pos aliases to books view");
  assert.equal(canAccess(narrowed, "pos", "edit"), false);
  // Owner/admin are not restricted by a custom role (dashboard parity).
  assert.equal(appAccess(
    { role: "owner", customPermissions: { crm: "none" } }, "crm"), "edit");
  // Extra-strict gates: payroll owner/admin, finance manager+.
  assert.match(minRoleError(
    { role: "manager", customPermissions: { people: "edit" } },
    "owner_admin", "Payroll")!, /owner and admins/);
  assert.equal(minRoleError(
    { role: "manager", customPermissions: null }, "manager", "Finance"), null);
  assert.match(minRoleError(
    { role: "rep", customPermissions: null }, "manager", "Finance")!,
    /managers and above/);
});

test("tool proposals: tenant/user/payload/expiry bound, identity keys stripped", () => {
  const now = new Date("2026-12-23T10:00:00Z");
  const run = {
    org_id: ORG_A, user_id: USER_A, tool_name: "create_lead",
    payload_hash: "hash-1", status: "proposed",
    expires_at: "2026-12-23T11:00:00Z",
  };
  const base = { run, orgId: ORG_A, userId: USER_A, payloadHash: "hash-1", now };
  assert.deepEqual(approvalDecision(base), { ok: true });
  // Stolen proposal replayed from workspace B.
  assert.match(
    (approvalDecision({ ...base, orgId: ORG_B }) as { error: string }).error,
    /different workspace/);
  assert.match(
    (approvalDecision({ ...base, userId: ORG_B }) as { error: string }).error,
    /Only the person who previewed/);
  assert.match(
    (approvalDecision({ ...base, payloadHash: "tampered" }) as { error: string }).error,
    /payload changed/);
  assert.match(
    (approvalDecision({
      ...base, run: { ...run, expires_at: "2026-12-23T09:00:00Z" },
    }) as { error: string }).error, /expired/);
  // Unparseable expiry fails closed, never "never expires".
  assert.match(
    (approvalDecision({
      ...base, run: { ...run, expires_at: "not-a-date" },
    }) as { error: string }).error, /expired/);
  // Single-use: executed is an idempotent no-op, cancelled cannot run.
  assert.deepEqual(
    approvalDecision({ ...base, run: { ...run, status: "executed" } }),
    { ok: true, alreadyExecuted: true });
  assert.equal(
    approvalDecision({ ...base, run: { ...run, status: "cancelled" } }).ok,
    false);
  // Prompt-injected identity in tool args is stripped before validation.
  assert.deepEqual(
    stripIdentityKeys({ org_id: ORG_B, role: "owner", name: "Sri" }),
    { name: "Sri" });
  assert.throws(() => validateToolArgs("drop_everything", {}),
    /not allowlisted/);
  // Tool permission gate honours minRole + app access together.
  const payrollTool = {
    app: "people", risk: "read", minRole: "owner_admin",
    description: "Payroll summary. Figures.",
  } as never;
  assert.match(toolPermissionError(
    { role: "rep", customPermissions: { people: "edit" } }, payrollTool)!,
    /owner and admins/);
});

test("RLS source contract: core migration enables RLS with per-table policies (live proof is Playwright/DB plan)", () => {
  const core = read("supabase/migrations/20261215000000_yourbizz_core.sql");
  assert.match(core, /enable row level security/i);
  for (const op of ["select", "insert", "update", "delete"])
    assert.match(core, new RegExp(`create policy "%s_${op}"`),
      `${op} policy generated per table`);
});

/* ---------------- builder continuation ---------------- */

function salonProject() {
  const plan = buildSitePlan({
    prompt: "premium salon website in Chennai to get bookings",
    businessName: "Sri Salon",
  });
  const site = generateSiteFromPlan(plan, {
    orgName: "Sri Salon", phone: "9876543210",
    verifiedImages: ["https://images.example.com/a.jpg"],
  });
  return { blocks: site.pages[0].blocks, title: "Sri Salon" };
}

test("builder continuation: sequential edits apply, requirements + fingerprints chain, undo target found", () => {
  let { blocks, title } = salonProject();
  const requirements = ["premium salon website in Chennai to get bookings"];
  const versions: { snapshot: Record<string, unknown>; version_number: number }[] = [];
  const steps = [
    "change the name from Sri to Sria",
    "add another button that opens WhatsApp",
    "move the form before the faq",
  ];
  steps.forEach((prompt, i) => {
    const result = applyContinuationEdit(blocks, prompt, {
      options: { pageTitle: title, phone: "9876543210" },
      requirements: [...requirements, prompt],
      baseDraftVersion: i, theme: "cream",
    });
    assert.equal(result.applied, true,
      `step ${i + 1} "${prompt}": ${result.reason ?? ""}`);
    assert.ok(result.proposal, "structured before/after proposal");
    assert.equal(result.proposal!.baseFingerprint,
      draftFingerprint(blocks, title, "cream"));
    assert.notEqual(result.proposal!.resultFingerprint,
      result.proposal!.baseFingerprint);
    // Earlier requirements are retained across turns.
    assert.ok(result.requirements.includes(requirements[0]));
    assert.ok(result.requirements.includes(prompt));
    if (result.pageTitle) title = result.pageTitle;
    blocks = result.blocks;
    requirements.push(prompt);
    versions.push({
      version_number: i + 1,
      snapshot: pageVersionSnapshot({
        pageId: "page-1", title, theme: "cream", blocks,
        source: "editor-chat", proposal: result.proposal,
      }),
    });
  });
  assert.equal(title, "Sria Salon");
  const undo = pickUndoVersion([...versions].reverse(),
    draftFingerprint(blocks, title, "cream"));
  assert.ok(undo && undo.version_number === 2, "undo = previous distinct version");
  // Concurrency guard refuses to overwrite a moved draft.
  const conflict = checkDraftConcurrency(
    { baseDraftVersion: 1 }, { draftVersion: 3 });
  assert.equal(conflict.ok, false);
  assert.match(conflict.message!, /nothing was overwritten/);
});

test("builder continuation: junk / no-op prompts change nothing and say so", () => {
  const { blocks, title } = salonProject();
  const before = JSON.stringify(blocks);
  const junk = applyContinuationEdit(blocks, "asdf qwer zzzz", {
    options: { pageTitle: title, phone: "9876543210" },
    requirements: ["premium salon website"],
  });
  assert.equal(junk.applied, false);
  assert.match(junk.reason!, /nothing was changed/);
  assert.equal(JSON.stringify(junk.blocks), before, "blocks untouched");
  assert.equal(junk.changedSectionIds.length, 0);
});

/* ---------------- failed actions never fake success ---------------- */

test("write-check: error / zero-row / unprovable / partial writes are failures", () => {
  assert.match(writeFailure(
    { error: { message: "boom" }, data: null }, "Save")!, /Save: boom/);
  assert.match(writeFailure({ error: null, data: [] }, "Save")!,
    /nothing was changed/);
  assert.match(writeFailure({ error: null, data: null }, "Save")!,
    /could not be confirmed/);
  assert.match(writeFailure(
    { error: null, data: [{ id: "1" }] }, "Bulk",
    { expected: 3, noun: "leads" })!, /only 1 of 3 leads/);
  assert.equal(writeFailure({ error: null, data: [{ id: "1" }] }, "Save"), null);
  assert.throws(() => assertWrite({ error: null, data: [] }, "Delete"),
    /nothing was changed/);
});

test("outbox failure: retry with backoff, then dead-letter stays visible", () => {
  const now = new Date("2026-12-23T10:00:00Z");
  const retry = nextOutboxState(
    { ok: false, attempts: 1, maxAttempts: 5, now, error: "webhook 500" });
  assert.equal(retry.status, "failed");
  assert.equal(retry.last_error, "webhook 500");
  assert.ok(new Date(retry.next_attempt_at) > now);
  const dead = nextOutboxState(
    { ok: false, attempts: 5, maxAttempts: 5, now, error: "webhook 500" });
  assert.equal(dead.status, "dead");
  assert.equal(dead.last_error, "webhook 500");
  assert.equal(nextOutboxState(
    { ok: true, attempts: 1, maxAttempts: 5, now }).status, "done");
});

/* ---------------- lead → payment lifecycle (fake DB) ---------------- */

function lifecycleDb(over: Record<string, Row[]> = {}) {
  return new FakeDb({
    leads: [{
      id: "lead-1", org_id: ORG_A, first_name: "Sri", last_name: "K",
      status: "qualified", source: "website form",
      created_at: "2026-12-20T09:00:00Z",
    }],
    deals: [{
      id: "deal-1", org_id: ORG_A, title: "Salon package",
      stage: "Negotiation", pipeline_id: "pipe-1", amount_paise: 132750,
      created_at: "2026-12-20T10:00:00Z",
    }],
    deal_stages: [
      { id: "st-1", org_id: ORG_A, pipeline_id: "pipe-1", name: "Negotiation", is_closed_won: false, is_closed_lost: false },
      { id: "st-2", org_id: ORG_A, pipeline_id: "pipe-1", name: "Closed Won", is_closed_won: true, is_closed_lost: false },
      { id: "st-3", org_id: ORG_A, pipeline_id: "pipe-1", name: "Closed Lost", is_closed_won: false, is_closed_lost: true },
    ],
    quotes: [{
      id: "quote-1", org_id: ORG_A, status: "accepted",
      account_id: null, contact_id: null, deal_id: "deal-1",
      lead_id: "lead-1", customer_name: "Sri K",
      customer_email: "sri@example.com", discount_percent: 10,
      total_paise: 1, // stale hand-typed total: must be recomputed
      accounts: null, contacts: null,
      quote_items: [
        { description: "Haircut package", qty: 2, unit_price_paise: 50000, product_id: null },
        { description: "Spa add-on", qty: 1, unit_price_paise: 25000, product_id: null },
      ],
      created_at: "2026-12-21T09:00:00Z",
    }],
    invoices: [],
    invoice_items: [],
    payments: [],
    ...over,
  });
}

test("lead→payment: accepted quote becomes computed invoice, payment closes deal won, trace complete", async () => {
  const db = lifecycleDb();
  const result = await createInvoiceFromQuote(asClient(db), {
    orgId: ORG_A, userId: USER_A, quoteId: "quote-1",
    status: "sent", requireAccepted: true,
  });
  // 125000 gross −10% = 112500, +18% GST 20250 = 132750.
  assert.equal(result.totalPaise, 132750);
  assert.equal(result.alreadyExisted, false);
  assert.equal(result.number, "INV-0001");
  const invoice = db.rows("invoices")[0];
  assert.equal(invoice.org_id, ORG_A);
  assert.equal(invoice.lead_id, "lead-1", "invoice inherits the lead trace");
  assert.equal(invoice.quote_id, "quote-1");
  assert.equal(db.rows("invoice_items").length, 2);
  assert.equal(db.rows("quotes")[0].total_paise, 132750,
    "stale quote total re-synced to computed truth");

  // Idempotent: converting again returns the same invoice, no dupes.
  const again = await createInvoiceFromQuote(asClient(db), {
    orgId: ORG_A, userId: USER_A, quoteId: "quote-1",
    status: "sent", requireAccepted: true,
  });
  assert.equal(again.alreadyExisted, true);
  assert.equal(again.invoiceId, result.invoiceId);
  assert.equal(db.rows("invoices").length, 1);
  assert.equal(db.rows("invoice_items").length, 2);

  // Unpaid invoice must not close the deal.
  assert.equal(await closeDealForPaidInvoice(
    asClient(db), ORG_A, result.invoiceId), null);
  assert.equal(db.rows("deals")[0].stage, "Negotiation");

  // Record full payment → deal closes won exactly once.
  invoice.status = "paid";
  invoice.amount_paid_paise = 132750;
  db.rows("payments").push({
    id: "pay-1", org_id: ORG_A, invoice_id: result.invoiceId,
    amount_paise: 132750, created_at: "2026-12-22T09:00:00Z",
  });
  const closed = await closeDealForPaidInvoice(
    asClient(db), ORG_A, result.invoiceId);
  assert.deepEqual(closed, { dealId: "deal-1", stage: "Closed Won", changed: true });
  assert.equal(db.rows("deals")[0].probability, 100);
  const replay = await closeDealForPaidInvoice(
    asClient(db), ORG_A, result.invoiceId);
  assert.equal(replay!.changed, false, "event re-delivery is a no-op");

  // The whole chain traces lead → … → payment, every step done+linked.
  const trace = buildLifecycleTrace({
    lead: db.rows("leads")[0], deals: db.rows("deals"),
    followUps: [{ id: "task-1", status: "done", title: "Call Sri" }],
    quotes: db.rows("quotes"), invoices: db.rows("invoices"),
    payments: db.rows("payments"),
  });
  assert.ok(trace.every((s) => s.done),
    `all steps done: ${JSON.stringify(trace.map((s) => [s.key, s.done]))}`);
  assert.ok(trace.find((s) => s.key === "lead")!.href === "/dashboard/leads/lead-1");
  assert.match(trace.find((s) => s.key === "payment")!.detail, /received/);
});

test("lead→payment failures: cross-org, unaccepted, empty and item-failure create nothing", async () => {
  // Workspace B cannot invoice workspace A's quote (behavioural: the
  // org-scoped query genuinely finds no row).
  const dbB = lifecycleDb();
  await assert.rejects(
    createInvoiceFromQuote(asClient(dbB), {
      orgId: ORG_B, userId: USER_A, quoteId: "quote-1", status: "sent",
    }), /not found in this workspace/);
  assert.equal(dbB.rows("invoices").length, 0);

  // Unaccepted quote on the tool path is refused, with the reason.
  const dbDraft = lifecycleDb();
  dbDraft.rows("quotes")[0].status = "sent";
  await assert.rejects(
    createInvoiceFromQuote(asClient(dbDraft), {
      orgId: ORG_A, userId: USER_A, quoteId: "quote-1",
      status: "draft", requireAccepted: true,
    }), /only an accepted quote/);
  assert.equal(dbDraft.rows("invoices").length, 0);

  // No line items → no invoice.
  const dbEmpty = lifecycleDb();
  dbEmpty.rows("quotes")[0].quote_items = [];
  await assert.rejects(
    createInvoiceFromQuote(asClient(dbEmpty), {
      orgId: ORG_A, userId: USER_A, quoteId: "quote-1", status: "sent",
    }), /no line items/);
  assert.equal(dbEmpty.rows("invoices").length, 0);

  // Line-item insert failure rolls the header back and fails loudly —
  // never an item-less invoice reported as success.
  const dbFail = lifecycleDb();
  dbFail.failInsert.add("invoice_items");
  await assert.rejects(
    createInvoiceFromQuote(asClient(dbFail), {
      orgId: ORG_A, userId: USER_A, quoteId: "quote-1", status: "sent",
    }), /Invoice was NOT created/);
  assert.equal(dbFail.rows("invoices").length, 0, "header rolled back");
});

test("paid invoice never resurrects a lost deal; cross-org close is a no-op", async () => {
  assert.equal(shouldCloseDealWon(
    { invoiceStatus: "paid", dealStage: "Closed Lost" }), false);
  assert.equal(shouldCloseDealWon(
    { invoiceStatus: "sent", dealStage: "Negotiation" }), false);
  const db = lifecycleDb();
  const { invoiceId } = await createInvoiceFromQuote(asClient(db), {
    orgId: ORG_A, userId: USER_A, quoteId: "quote-1", status: "sent",
  });
  db.rows("invoices")[0].status = "paid";
  db.rows("deals")[0].stage = "Closed Lost";
  const lost = await closeDealForPaidInvoice(asClient(db), ORG_A, invoiceId);
  assert.equal(lost!.changed, false);
  assert.equal(db.rows("deals")[0].stage, "Closed Lost");
  // Same invoice id from workspace B: invisible, nothing changes.
  db.rows("deals")[0].stage = "Negotiation";
  assert.equal(await closeDealForPaidInvoice(asClient(db), ORG_B, invoiceId), null);
  assert.equal(db.rows("deals")[0].stage, "Negotiation");
});

test("lifecycle trace: missing stages are pending, never invented", () => {
  const trace = buildLifecycleTrace({
    lead: { id: "lead-9", first_name: "New", last_name: "Lead", status: "new" },
  });
  const byKey = Object.fromEntries(trace.map((s) => [s.key, s]));
  assert.equal(byKey.lead.done, true);
  for (const k of ["qualify", "deal", "follow-up", "quote", "invoice", "payment"]) {
    assert.equal(byKey[k].done, false, `${k} pending`);
    assert.match(byKey[k].detail, /No |Not |yet/);
  }
});

/* ---------------- responsive pins (source contracts) ---------------- */

test("responsive shell: viewport meta, mobile header/nav, sidebar hidden below md", () => {
  const layout = read("src/app/layout.tsx");
  assert.match(layout, /width: "device-width"/);
  assert.match(layout, /initialScale: 1/);
  const dash = read("src/app/dashboard/layout.tsx");
  assert.match(dash, /md:hidden/, "mobile header/nav below md");
  assert.match(dash, /overflow-x-auto[^"]*"[^>]*aria-label="YourBizz apps"|aria-label="YourBizz apps"/);
  const sidebar = read("src/components/dashboard-sidebar.tsx");
  assert.match(sidebar, /hidden shrink-0 md:block/,
    "desktop sidebar does not squeeze mobile");
});

test("responsive data surfaces: tables/boards scroll inside, builder device frames differ", () => {
  for (const p of [
    "src/app/dashboard/leads/page.tsx",
    "src/app/dashboard/deals/page.tsx",
    "src/app/dashboard/deals/board.tsx",
    "src/app/dashboard/books/[id]/page.tsx",
  ]) assert.match(read(p), /overflow-x-auto/, `${p} scrolls internally`);
  const builder = read("src/components/page-builder.tsx");
  assert.match(builder, /tablet: "768px", mobile: "390px"/);
  assert.match(builder, /desktop: "100%"/);
  assert.notEqual(
    builder.match(/tablet: "(\d+)px"/)![1],
    builder.match(/mobile: "(\d+)px"/)![1],
    "tablet and mobile frames are genuinely different widths");
});

/* ---------------- orphan-test wiring ---------------- */

test("orphan check: every tests/*.test.ts is wired into npm test, no stale/duplicate entries", () => {
  const pkg = JSON.parse(read("package.json")) as {
    scripts: { test: string };
  };
  const wired = [...pkg.scripts.test.matchAll(/tests\/([\w.-]+\.test\.ts)/g)]
    .map((m) => m[1]);
  const onDisk = readdirSync(new URL("../tests/", import.meta.url))
    .filter((f) => f.endsWith(".test.ts")).sort();
  const orphans = onDisk.filter((f) => !wired.includes(f));
  assert.deepEqual(orphans, [],
    `orphan test files not run by npm test: ${orphans.join(", ")} — ` +
    `add each to package.json scripts.test`);
  const stale = wired.filter((f) => !onDisk.includes(f));
  assert.deepEqual(stale, [], `wired but missing on disk: ${stale.join(", ")}`);
  assert.equal(new Set(wired).size, wired.length,
    "no test file wired twice");
});
