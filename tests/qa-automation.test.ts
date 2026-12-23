import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import {
  EVENT_DEFS, WORKFLOW_TRIGGERS, backoffMs, buildEventRow, isClaimable,
  minimizePayload, nextOutboxState,
} from "../src/lib/integration/events-core.ts";

/**
 * QA Task 6: automation/integrations — event creation, outbox,
 * webhook delivery/retry/dead-letter, duplicate events, idempotency,
 * approval pause/resume, cross-app triggers, concurrent claim
 * (one event must not execute the same workflow twice).
 * In-memory fake Supabase only: no production, no real messages
 * (global fetch is stubbed; webhook URLs are example.com).
 */
register(
  "data:text/javascript," + encodeURIComponent(`
    import { pathToFileURL } from "node:url";
    import { join } from "node:path";
    export async function resolve(specifier, context, next) {
      if (specifier === "@/lib/supabase/server")
        return { url: "data:text/javascript," + encodeURIComponent(
          "export async function createServiceClient(){ throw new Error('no svc in test'); }" +
          "export async function createClient(){ throw new Error('no client in test'); }"),
          shortCircuit: true };
      if (specifier.startsWith("@/")) {
        let p = join(process.cwd(), "src", specifier.slice(2));
        if (!/\\.(ts|tsx|js|mjs|json)$/.test(p)) p += ".ts";
        return { url: pathToFileURL(p).href, shortCircuit: true };
      }
      if ((specifier.startsWith("./") || specifier.startsWith("../")) &&
          !/\\.(ts|tsx|js|mjs|json)$/.test(specifier))
        return next(specifier + ".ts", context);
      return next(specifier, context);
    }`),
  import.meta.url,
);
const { emitEvent, emitAndProcess, processOutbox } =
  await import("../src/lib/integration/events.ts");
const { fireWorkflows, resumeWorkflowApproval } =
  await import("../src/lib/workflows.ts");
const { fireOutboundWebhooks } = await import("../src/lib/outbound-webhooks.ts");

const ORG = "11111111-1111-4111-8111-111111111111";
const LEAD = "33333333-3333-4333-8333-333333333333";
type Row = Record<string, unknown>;

/* In-memory Supabase-ish fake: filters, unique constraints,
   error injection, simulated latency (for concurrency). The .or()
   due-row filter is a no-op — isClaimable() re-checks every row. */
function fakeDb(seed: Record<string, Row[]> = {}, opts: {
  latencyMs?: number;
  unique?: Record<string, string[]>;
} = {}) {
  const tables = new Map<string, Row[]>(
    Object.entries(seed).map(([k, v]) => [k, v.map((r) => ({ ...r }))]));
  const stats = { queries: 0 };
  const failOps = new Map<string, string>(); // "table:op" -> error message
  let seq = 0;
  const rows = (t: string) => {
    if (!tables.has(t)) tables.set(t, []);
    return tables.get(t)!;
  };
  class Q {
    op = "select"; filters: ((r: Row) => boolean)[] = [];
    payload: Row | Row[] | null = null; singleFlag = false;
    limitN = Infinity; ignoreDup = false; table: string;
    constructor(table: string) { this.table = table; }
    select() { return this; }
    insert(p: Row | Row[]) { this.op = "insert"; this.payload = p; return this; }
    upsert(p: Row | Row[], o: { ignoreDuplicates?: boolean } = {}) {
      this.op = "upsert"; this.payload = p;
      this.ignoreDup = !!o.ignoreDuplicates; return this;
    }
    update(p: Row) { this.op = "update"; this.payload = p; return this; }
    eq(k: string, v: unknown) { this.filters.push((r) => r[k] === v); return this; }
    is(k: string, v: unknown) { this.filters.push((r) => (r[k] ?? null) === v); return this; }
    in(k: string, vs: unknown[]) { this.filters.push((r) => vs.includes(r[k])); return this; }
    ilike(k: string, pat: string) {
      const s = pat.replaceAll("%", "").toLowerCase();
      this.filters.push((r) => String(r[k] ?? "").toLowerCase().includes(s));
      return this;
    }
    contains(k: string, v: Row[]) {
      this.filters.push((r) => Array.isArray(r[k]) &&
        (r[k] as Row[]).some((a) =>
          Object.entries(v[0]).every(([kk, vv]) => a[kk] === vv)));
      return this;
    }
    or() { return this; }
    order() { return this; }
    limit(n: number) { this.limitN = n; return this; }
    maybeSingle() { this.singleFlag = true; return this.exec(); }
    single() { this.singleFlag = true; return this.exec(); }
    then(res: (v: unknown) => void, rej?: (e: unknown) => void) {
      return this.exec().then(res, rej);
    }
    async exec() {
      stats.queries++;
      if (opts.latencyMs)
        await new Promise((r) => setTimeout(r, opts.latencyMs));
      const fail = failOps.get(`${this.table}:${this.op}`);
      if (fail) return { data: null, error: { message: fail } };
      const match = (r: Row) => this.filters.every((f) => f(r));
      if (this.op === "insert" || this.op === "upsert") {
        const list = Array.isArray(this.payload) ? this.payload : [this.payload!];
        const out: Row[] = [];
        for (const item of list) {
          const uq = opts.unique?.[this.table];
          if (uq && item[uq[0]] != null &&
              rows(this.table).some((r) => uq.every((k) => r[k] === item[k]))) {
            if (this.op === "upsert" && this.ignoreDup) continue;
            return { data: null, error: {
              message: `duplicate key value violates unique constraint "${this.table}_uidx"` } };
          }
          const row = {
            id: `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`,
            correlation_id: `corr-${seq}`,
            // Postgres column defaults the real schema applies.
            ...(this.table === "event_outbox" ? {
              attempts: 0, locked_at: null,
              next_attempt_at: new Date().toISOString(),
            } : {}),
            ...item };
          rows(this.table).push(row); out.push(row);
        }
        return { data: this.singleFlag ? (out[0] ?? null) : out, error: null };
      }
      if (this.op === "update") {
        const hit = rows(this.table).filter(match);
        for (const r of hit) Object.assign(r, this.payload);
        return { data: this.singleFlag ? (hit[0] ?? null) : hit, error: null };
      }
      const hit = rows(this.table).filter(match).slice(0, this.limitN);
      return { data: this.singleFlag ? (hit[0] ?? null) : hit, error: null };
    }
  }
  return { tables, stats, failOps, from: (t: string) => new Q(t) };
}
const UNIQUE = {
  domain_events: ["org_id", "idempotency_key"],
  event_outbox: ["event_id", "consumer"],
  workflow_runs: ["event_id", "workflow_id"],
};
const leadWorkflow = (id = "wf-1"): Row => ({
  id, org_id: ORG, name: "Lead task", trigger_event: "lead.created",
  is_active: true, conditions: {},
  actions: [{ type: "create_task", title: "Follow up {{name}}" }],
});
const leadEvent = (key = "lead-created:" + LEAD) => ({
  orgId: ORG, eventType: "lead.created", aggregateType: "lead",
  aggregateId: LEAD, idempotencyKey: key,
  payload: { name: "Asha", email: "asha@example.com" },
});

/* ---------------- event creation / idempotency ---------------- */

test("duplicate emit (same idempotency key) creates one event, runs workflow once", async () => {
  const db = fakeDb({ workflows: [leadWorkflow()] }, { unique: UNIQUE });
  const first = await emitAndProcess(db as never, leadEvent());
  const second = await emitAndProcess(db as never, leadEvent());
  assert.equal(first?.duplicate, false);
  assert.equal(second?.duplicate, true);
  assert.equal(second?.eventId, first?.eventId);
  assert.equal(db.tables.get("domain_events")?.length, 1);
  assert.equal((db.tables.get("tasks") ?? []).length, 1);
  assert.ok((db.tables.get("event_outbox") ?? [])
    .every((r) => r.status === "done"));
});

test("duplicate re-emit still delivers a stranded pending outbox row", async () => {
  const db = fakeDb({ workflows: [leadWorkflow()] }, { unique: UNIQUE });
  // First emit persists but crashes before processing.
  const emitted = await emitEvent(db as never, leadEvent());
  assert.ok(emitted);
  assert.equal((db.tables.get("tasks") ?? []).length, 0);
  // Re-emit with the same key must process, not wait for daily cron.
  const again = await emitAndProcess(db as never, leadEvent());
  assert.equal(again?.duplicate, true);
  assert.equal((db.tables.get("tasks") ?? []).length, 1);
});

test("emit returns null when outbox upsert fails (caller fallback signal)", async () => {
  const db = fakeDb({}, { unique: UNIQUE });
  db.failOps.set("event_outbox:upsert", "unavailable");
  assert.equal(await emitEvent(db as never, leadEvent()), null);
});

test("blank idempotency key / ids normalise to null, secrets stripped", () => {
  const row = buildEventRow({
    orgId: ORG, eventType: "lead.created", aggregateId: "  ",
    actorId: "", idempotencyKey: "   ",
    payload: { name: "Asha", author_name: "Ram", session_id: "s3cr3t",
               auth_token: "t", nested: { api_key: "k", city: "Pune" } },
  });
  assert.equal(row.idempotency_key, null);
  assert.equal(row.aggregate_id, null);
  assert.equal(row.actor_id, null);
  assert.equal(row.payload.author_name, "Ram");
  assert.equal("session_id" in row.payload, false);
  assert.equal("auth_token" in row.payload, false);
  assert.deepEqual(row.payload.nested, { city: "Pune" });
  assert.throws(() => buildEventRow({ orgId: ORG, eventType: "nope.nope" }),
    /Unknown domain event/);
  assert.deepEqual(minimizePayload(undefined), {});
});

/* ---------------- concurrent claim: never twice ---------------- */

test("two concurrent outbox processors execute the workflow once", async () => {
  const db = fakeDb({ workflows: [leadWorkflow()] },
    { unique: UNIQUE, latencyMs: 2 });
  await emitEvent(db as never, leadEvent());
  const [a, b] = await Promise.all([
    processOutbox(db as never, { limit: 20 }),
    processOutbox(db as never, { limit: 20 }),
  ]);
  assert.equal((db.tables.get("tasks") ?? []).length, 1);
  assert.equal(a.processed + b.processed,
    (db.tables.get("event_outbox") ?? []).length);
});

test("two concurrent fireWorkflows for one event execute once (claim)", async () => {
  const db = fakeDb({ workflows: [leadWorkflow()] },
    { unique: UNIQUE, latencyMs: 2 });
  const record = { id: LEAD, name: "Asha" };
  await Promise.all([
    fireWorkflows(db as never, ORG, "lead.created", record,
      { eventId: "ev-1", throwOnError: true }),
    fireWorkflows(db as never, ORG, "lead.created", record,
      { eventId: "ev-1", throwOnError: true }),
  ]);
  assert.equal((db.tables.get("tasks") ?? []).length, 1);
  // Sequential re-delivery also skips.
  await fireWorkflows(db as never, ORG, "lead.created", record,
    { eventId: "ev-1", throwOnError: true });
  assert.equal((db.tables.get("tasks") ?? []).length, 1);
});

test("transient workflow-claim failure retries via outbox, never runs unclaimed", async () => {
  const db = fakeDb({ workflows: [leadWorkflow()] }, { unique: UNIQUE });
  await emitEvent(db as never, leadEvent());
  db.failOps.set("workflow_runs:insert", "connection reset");
  let summary = await processOutbox(db as never, { limit: 20 });
  assert.equal((db.tables.get("tasks") ?? []).length, 0);
  const wfRow = (db.tables.get("event_outbox") ?? [])
    .find((r) => r.consumer === "workflows")!;
  assert.equal(wfRow.status, "failed"); // retryable, not done
  assert.ok(summary.failed >= 1);
  db.failOps.delete("workflow_runs:insert");
  wfRow.next_attempt_at = new Date(Date.now() - 1000).toISOString();
  summary = await processOutbox(db as never, { limit: 20 });
  assert.equal((db.tables.get("tasks") ?? []).length, 1);
  assert.equal(wfRow.status, "done");
});

test("workflow lookup failure marks outbox failed, not done", async () => {
  const db = fakeDb({ workflows: [leadWorkflow()] }, { unique: UNIQUE });
  await emitEvent(db as never, leadEvent());
  db.failOps.set("workflows:select", "connection reset");
  await processOutbox(db as never, { limit: 20 });
  const wfRow = (db.tables.get("event_outbox") ?? [])
    .find((r) => r.consumer === "workflows")!;
  assert.equal(wfRow.status, "failed");
  assert.match(String(wfRow.last_error), /workflow lookup failed/);
});

/* ---------------- webhook delivery / retry / dead-letter ---------------- */

function stubFetch(handler: (url: string, init: RequestInit) => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test("webhook 500 retries with backoff, then dead-letters; manual reset delivers", async () => {
  const db = fakeDb({
    outbound_webhooks: [{
      id: "h1", org_id: ORG, event: "lead.created", active: true,
      url: "https://hooks.example.com/secret-path-token", secret: "shh",
    }],
  }, { unique: UNIQUE });
  const stub = stubFetch(() => new Response("no", { status: 500 }));
  try {
    await emitEvent(db as never, leadEvent());
    const row = (db.tables.get("event_outbox") ?? [])
      .find((r) => r.consumer === "outbound_webhooks")!;
    row.max_attempts = 2;
    let summary = await processOutbox(db as never, { limit: 20 });
    assert.equal(row.status, "failed");
    assert.equal(row.attempts, 1);
    assert.ok(String(row.next_attempt_at) > new Date().toISOString());
    assert.match(String(row.last_error), /hooks\.example\.com: failed_500/);
    assert.doesNotMatch(String(row.last_error), /secret-path-token/);
    assert.ok(summary.failed >= 1);
    // Not yet due: a sweep now must not re-deliver.
    const callsBefore = stub.calls.length;
    await processOutbox(db as never, { limit: 20 });
    assert.equal(stub.calls.length, callsBefore);
    // Due again, still failing: dead-letter at max_attempts.
    row.next_attempt_at = new Date(Date.now() - 1000).toISOString();
    summary = await processOutbox(db as never, { limit: 20 });
    assert.equal(row.status, "dead");
    assert.equal(summary.dead, 1);
    // Manual retry (depth3 retryOutboxEvent shape) + receiver fixed.
    stub.restore();
    const ok = stubFetch(() => new Response("ok", { status: 200 }));
    try {
      Object.assign(row, { status: "pending", attempts: 0, locked_at: null,
        next_attempt_at: new Date().toISOString() });
      summary = await processOutbox(db as never, { limit: 20 });
      assert.equal(row.status, "done");
      const headers = ok.calls[0].init.headers as Record<string, string>;
      assert.ok(headers["X-YourBizz-Signature"]);
      assert.ok(headers["X-YourBizz-Event-Id"]);
      const body = JSON.parse(String(ok.calls[0].init.body));
      assert.equal(body.data.event_id, headers["X-YourBizz-Event-Id"]);
    } finally { ok.restore(); }
  } finally { stub.restore(); }
  const deliveries = db.tables.get("webhook_deliveries") ?? [];
  assert.deepEqual(deliveries.map((d) => d.status),
    ["failed_500", "failed_500", "delivered"]);
});

test("outbound webhooks: SSRF URL never fetched, 3xx is not delivered, >10 all attempted", async () => {
  const hooks: Row[] = [{
    id: "bad", org_id: ORG, event: "lead.created", active: true,
    url: "https://127.0.0.1/admin", secret: "s",
  }];
  for (let i = 0; i < 12; i++) hooks.push({
    id: `h${i}`, org_id: ORG, event: "lead.created", active: true,
    url: `https://hooks${i}.example.com/x`, secret: "s",
  });
  const db = fakeDb({ outbound_webhooks: hooks });
  const fetched: string[] = [];
  const result = await fireOutboundWebhooks(ORG, "lead.created",
    { event_id: "ev-9" }, {
      svc: db as never,
      fetchFn: (async (url: string) => {
        fetched.push(String(url));
        return new Response("", { status: 302 });
      }) as typeof fetch,
    });
  assert.equal(result.attempted, 13); // no silent 10-hook truncation
  assert.equal(result.delivered, 0);
  assert.equal(result.failed, 13);
  assert.ok(!fetched.some((u) => u.includes("127.0.0.1")));
  assert.ok(result.failures.some((f) => f.includes("failed_invalid_url")));
  assert.ok(result.failures.some((f) => f.includes("failed_302")));
});

test("late finish after stale reclaim does not overwrite the new holder", async () => {
  const db = fakeDb({
    outbound_webhooks: [{
      id: "h1", org_id: ORG, event: "lead.created", active: true,
      url: "https://hooks.example.com/x", secret: "shh",
    }],
  }, { unique: UNIQUE });
  await emitEvent(db as never, leadEvent());
  const row = (db.tables.get("event_outbox") ?? [])
    .find((r) => r.consumer === "outbound_webhooks")!;
  // During delivery, a reclaimer takes over and finishes the row.
  const stub = stubFetch(() => {
    Object.assign(row, { status: "done", attempts: 7, locked_at: null });
    return new Response("ok", { status: 200 });
  });
  try {
    const summary = await processOutbox(db as never, { limit: 20 });
    assert.equal(row.status, "done");
    assert.equal(row.attempts, 7); // not regressed to 1
    assert.equal(summary.done, 2); // workflows + timeline only
    assert.ok(!(db.tables.get("event_consumer_runs") ?? [])
      .some((r) => r.consumer === "outbound_webhooks"));
  } finally { stub.restore(); }
});

/* ---------------- approval pause / resume ---------------- */

test("approval resume: concurrent double-resume runs parked steps once", async () => {
  const db = fakeDb({
    approvals: [{ id: "ap-1", org_id: ORG, status: "approved" }],
    workflow_delayed_runs: [{
      id: "dr-1", org_id: ORG, workflow_id: "wf-1", status: "pending",
      run_at: "2999-01-01T00:00:00.000Z", claimed_at: null,
      actions: [{ type: "approval_gate", approval_id: "ap-1" },
                { type: "create_task", title: "After approval" }],
      record: { id: LEAD, name: "Asha" },
    }],
  }, { latencyMs: 2 });
  const [a, b] = await Promise.all([
    resumeWorkflowApproval(db as never, ORG, "ap-1"),
    resumeWorkflowApproval(db as never, ORG, "ap-1"),
  ]);
  assert.equal(a.resumed + b.resumed, 1);
  assert.equal((db.tables.get("tasks") ?? []).length, 1);
});

test("approval resume finds gate behind >200 pending delays; stale processing reclaimed", async () => {
  const delayed: Row[] = [];
  for (let i = 0; i < 250; i++) delayed.push({
    id: `dr-x${i}`, org_id: ORG, workflow_id: "wf-x", status: "pending",
    run_at: new Date().toISOString(), claimed_at: null,
    actions: [{ type: "create_task", title: "Unrelated delay" }],
    record: {},
  });
  delayed.push({
    id: "dr-mine", org_id: ORG, workflow_id: "wf-1", status: "processing",
    run_at: "2999-01-01T00:00:00.000Z",
    claimed_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    actions: [{ type: "approval_gate", approval_id: "ap-2" },
              { type: "create_task", title: "Resumed after crash" }],
    record: { id: LEAD, name: "Asha" },
  });
  const db = fakeDb({
    approvals: [{ id: "ap-2", org_id: ORG, status: "approved" }],
    workflow_delayed_runs: delayed,
  });
  const out = await resumeWorkflowApproval(db as never, ORG, "ap-2");
  assert.equal(out.resumed, 1);
  assert.equal((db.tables.get("tasks") ?? []).length, 1);
  assert.equal((db.tables.get("workflow_delayed_runs") ?? [])
    .find((r) => r.id === "dr-mine")?.status, "done");
});

test("approval still pending is a no-op; rejected cancels parked steps", async () => {
  const db = fakeDb({
    approvals: [{ id: "ap-3", org_id: ORG, status: "pending" }],
    workflow_delayed_runs: [{
      id: "dr-3", org_id: ORG, workflow_id: "wf-1", status: "pending",
      run_at: "2999-01-01T00:00:00.000Z", claimed_at: null,
      actions: [{ type: "approval_gate", approval_id: "ap-3" },
                { type: "create_task", title: "Never" }],
      record: { id: LEAD },
    }],
  });
  let out = await resumeWorkflowApproval(db as never, ORG, "ap-3");
  assert.equal(out.status, "waiting");
  assert.equal((db.tables.get("tasks") ?? []).length, 0);
  db.tables.get("approvals")![0].status = "rejected";
  out = await resumeWorkflowApproval(db as never, ORG, "ap-3");
  assert.match(out.results.join(" "), /cancelled/);
  assert.equal((db.tables.get("tasks") ?? []).length, 0);
});

/* ---------------- cross-app triggers / state machine ---------------- */

test("every offered workflow trigger routes to the workflows consumer", () => {
  for (const trigger of WORKFLOW_TRIGGERS) {
    const def = EVENT_DEFS[trigger];
    assert.ok(def, `${trigger} has an event def`);
    assert.equal(def.workflowEvent, trigger);
    assert.ok(def.consumers.includes("workflows"), trigger);
  }
  for (const [type, def] of Object.entries(EVENT_DEFS)) {
    if (def.webhookEvent)
      assert.ok(def.consumers.includes("outbound_webhooks"), type);
    if (def.workflowEvent)
      assert.ok(def.consumers.includes("workflows"), type);
  }
});

test("outbox claimability + backoff + dead-letter state machine", () => {
  const now = new Date("2026-12-23T10:00:00Z");
  assert.equal(isClaimable({ status: "pending",
    next_attempt_at: "2026-12-23T09:00:00Z" }, now), true);
  assert.equal(isClaimable({ status: "failed",
    next_attempt_at: "2026-12-23T11:00:00Z" }, now), false);
  assert.equal(isClaimable({ status: "processing",
    next_attempt_at: now.toISOString(),
    locked_at: "2026-12-23T09:59:00Z" }, now), false);
  assert.equal(isClaimable({ status: "processing",
    next_attempt_at: now.toISOString(),
    locked_at: "2026-12-23T09:30:00Z" }, now), true);
  assert.equal(isClaimable({ status: "processing",
    next_attempt_at: now.toISOString(), locked_at: null }, now), true);
  assert.equal(isClaimable({ status: "dead",
    next_attempt_at: now.toISOString() }, now), false);
  assert.equal(backoffMs(1), 60_000);
  assert.equal(backoffMs(3), 240_000);
  assert.equal(backoffMs(99), 3_600_000);
  assert.equal(nextOutboxState({ ok: false, attempts: 5, maxAttempts: 5, now })
    .status, "dead");
  assert.equal(nextOutboxState({ ok: false, attempts: 1, maxAttempts: 5, now })
    .status, "failed");
  assert.equal(nextOutboxState({ ok: true, attempts: 1, maxAttempts: 5, now })
    .status, "done");
});
