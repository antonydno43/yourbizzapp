import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { generatePageDraft } from "../src/lib/urbis/generate.ts";
import { buildEventRow, buildOutboxRows } from
  "../src/lib/integration/events-core.ts";

/**
 * QA Task 8 (performance): only locally-measurable numbers.
 * Deterministic part: outbox sweep query count (the evidence-backed
 * fix — batch event fetch + batched consumer-run insert took a
 * 30-row sweep from 121 queries to 63, measured with this fake
 * before/after; see report). Latency parts use loose ceilings so
 * they catch order-of-magnitude regressions without flaking on a
 * shared CI box; they do not claim production latency.
 */
register(
  "data:text/javascript," + encodeURIComponent(`
    import { pathToFileURL } from "node:url";
    import { join } from "node:path";
    export async function resolve(specifier, context, next) {
      if (specifier === "@/lib/supabase/server")
        return { url: "data:text/javascript," + encodeURIComponent(
          "export async function createServiceClient(){ throw new Error('no svc'); }" +
          "export async function createClient(){ throw new Error('no client'); }"),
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
const { processOutbox } = await import("../src/lib/integration/events.ts");

const ORG = "11111111-1111-4111-8111-111111111111";
type Row = Record<string, unknown>;

function countingDb(seed: Record<string, Row[]>, latencyMs = 0) {
  const tables = new Map(Object.entries(seed)
    .map(([k, v]) => [k, v.map((r) => ({ ...r }))]));
  const stats = { queries: 0, byTable: {} as Record<string, number> };
  const rows = (t: string) => {
    if (!tables.has(t)) tables.set(t, []);
    return tables.get(t)!;
  };
  class Q {
    op = "select"; filters: ((r: Row) => boolean)[] = [];
    payload: Row | Row[] | null = null; singleFlag = false; table: string;
    constructor(table: string) { this.table = table; }
    select() { return this; }
    insert(p: Row | Row[]) { this.op = "insert"; this.payload = p; return this; }
    update(p: Row) { this.op = "update"; this.payload = p; return this; }
    eq(k: string, v: unknown) { this.filters.push((r) => r[k] === v); return this; }
    is(k: string, v: unknown) { this.filters.push((r) => (r[k] ?? null) === v); return this; }
    in(k: string, vs: unknown[]) { this.filters.push((r) => vs.includes(r[k])); return this; }
    or() { return this; }
    order() { return this; }
    limit() { return this; }
    maybeSingle() { this.singleFlag = true; return this.exec(); }
    then(res: (v: unknown) => void, rej?: (e: unknown) => void) {
      return this.exec().then(res, rej);
    }
    async exec() {
      stats.queries++;
      stats.byTable[this.table] = (stats.byTable[this.table] ?? 0) + 1;
      if (latencyMs) await new Promise((r) => setTimeout(r, latencyMs));
      const match = (r: Row) => this.filters.every((f) => f(r));
      if (this.op === "insert") {
        const list = Array.isArray(this.payload) ? this.payload : [this.payload!];
        for (const item of list) rows(this.table).push({ ...item });
        return { data: list, error: null };
      }
      if (this.op === "update") {
        const hit = rows(this.table).filter(match);
        for (const r of hit) Object.assign(r, this.payload);
        return { data: this.singleFlag ? (hit[0] ?? null) : hit, error: null };
      }
      const hit = rows(this.table).filter(match);
      return { data: this.singleFlag ? (hit[0] ?? null) : hit, error: null };
    }
  }
  return { tables, stats, from: (t: string) => new Q(t) };
}

test("outbox sweep: 30 rows in 63 queries (was 121 before batching)", async () => {
  const N = 30;
  const now = new Date().toISOString();
  const events: Row[] = [], outbox: Row[] = [];
  for (let i = 0; i < N; i++) {
    events.push({ id: `ev-${i}`, org_id: ORG, event_type: "lead.created",
      aggregate_type: "lead", aggregate_id: null,
      correlation_id: `c${i}`, payload: {} });
    // Unknown consumer isolates processor overhead from consumer work.
    outbox.push({ id: `ob-${i}`, org_id: ORG, event_id: `ev-${i}`,
      consumer: "noop", status: "pending", attempts: 0, max_attempts: 5,
      next_attempt_at: now, locked_at: null });
  }
  const db = countingDb({ domain_events: events, event_outbox: outbox }, 2);
  const t0 = performance.now();
  const summary = await processOutbox(db as never, { limit: 50 });
  const wall = performance.now() - t0;
  console.log(`outbox sweep: rows=${N} queries=${db.stats.queries} ` +
    `byTable=${JSON.stringify(db.stats.byTable)} ` +
    `wall@2ms/query=${wall.toFixed(1)}ms`);
  assert.equal(summary.done, N);
  // 1 due-select + 1 batch event fetch + 30 claims + 30 guarded
  // finishes + 1 batched consumer-run insert = 63.
  assert.equal(db.stats.queries, 63);
  assert.equal(db.stats.byTable.domain_events, 1);
  assert.equal(db.stats.byTable.event_consumer_runs, 1);
});

test("urbis page generation latency has no order-of-magnitude regression", () => {
  const prompts = [
    "Create a website for my coffee shop in Pune with online ordering, menu, gallery and contact form",
    "Build a site for a dental clinic with appointment booking and services",
    "Make a landing page for a catering business with enquiry form and WhatsApp button",
    "Create a website for a gym with membership plans, trainers and trial booking",
  ];
  generatePageDraft(prompts[0], "Warmup");
  const times: number[] = [];
  for (let i = 0; i < 40; i++) {
    const t0 = performance.now();
    generatePageDraft(prompts[i % prompts.length], "Test Biz " + i);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  const p95 = times[Math.floor(times.length * 0.95)];
  console.log(`generatePageDraft n=40 mean=${mean.toFixed(2)}ms ` +
    `p50=${times[20].toFixed(2)}ms p95=${p95.toFixed(2)}ms`);
  assert.ok(mean < 100, `mean ${mean}ms`);
  assert.ok(p95 < 250, `p95 ${p95}ms`);
});

test("event row + outbox construction is sub-millisecond", () => {
  const t0 = performance.now();
  for (let i = 0; i < 20000; i++) {
    const row = buildEventRow({ orgId: ORG, eventType: "lead.created",
      aggregateId: "a" + i, idempotencyKey: "k" + i,
      payload: { name: "x".repeat(50), email: "a@b.c" } });
    buildOutboxRows({ id: "e", org_id: ORG, event_type: row.event_type });
  }
  const total = performance.now() - t0;
  console.log(`buildEventRow+buildOutboxRows n=20000 total=${total.toFixed(1)}ms ` +
    `mean=${(total / 20000).toFixed(4)}ms`);
  assert.ok(total / 20000 < 0.1);
});
