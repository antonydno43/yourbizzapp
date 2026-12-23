import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  checkUrbisQuota,
  resetUrbisQuotaFloorForTests,
} from "../src/lib/urbis-quota.ts";
import { URBIS_DAILY_LIMITS, istDayStartIso } from "../src/lib/hardening.ts";

/**
 * QA Task C+4 — Urbis quota fail-safe suite.
 *
 * Policy under test (docs/QA_URBIS_QUOTA.md): a count that cannot
 * be read is never zero. ANY failed trail (partial DB failure
 * included) fails CLOSED with an honest message + structured log;
 * concurrency in one process cannot overshoot via the granted
 * floor; the IST-day boundary is exact.
 */

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NOW = new Date("2026-12-23T10:00:00Z"); // 15:30 IST

type Outcome =
  | { count: number }
  | { error: { message: string; code?: string } }
  | { count: unknown }
  | { throw: Error }
  | { hang: true };

interface CapturedQuery {
  table: string;
  filters: [string, unknown][];
  selectOpts?: unknown;
}

/** Minimal chainable fake of the Supabase count-query builder. */
function fakeClient(
  outcomes: Record<string, Outcome>,
  captured: CapturedQuery[] = []
) {
  return {
    from(table: string) {
      const q: CapturedQuery = { table, filters: [] };
      captured.push(q);
      const builder = {
        select(_cols: string, opts?: unknown) {
          q.selectOpts = opts;
          return builder;
        },
        eq(col: string, val: unknown) {
          q.filters.push([col, val]);
          return builder;
        },
        gte(col: string, val: unknown) {
          q.filters.push([col, val]);
          return builder;
        },
        then(
          resolve: (v: unknown) => void,
          reject: (e: unknown) => void
        ) {
          const o = outcomes[table];
          if (!o) return reject(new Error(`no fake outcome for ${table}`));
          if ("hang" in o) return; // never settles — timeout must fire
          if ("throw" in o) return reject(o.throw);
          if ("error" in o)
            return resolve({ count: null, error: o.error });
          return resolve({ count: o.count, error: null });
        },
      };
      return builder;
    },
  } as never;
}

const org = (over: Record<string, unknown> = {}) =>
  ({
    orgId: ORG,
    orgName: "QA",
    orgSlug: "qa",
    plan: "free",
    effectivePlan: "free",
    trialEndsAt: null,
    role: "owner",
    userId: "11111111-1111-4111-8111-111111111111",
    customRoleName: null,
    customPermissions: null,
    ...over,
  }) as never;

const ok = (a: number, t: number, b: number) => ({
  ai_actions: { count: a },
  tool_runs: { count: t },
  builder_runs: { count: b },
});

beforeEach(() => resetUrbisQuotaFloorForTests());

/* ---------- happy path + boundary ---------- */

test("under limit: allowed, sums all three trails, not degraded", async () => {
  const r = await checkUrbisQuota(fakeClient(ok(10, 5, 3)), org(), { now: NOW });
  assert.equal(r.allowed, true);
  assert.equal(r.used, 18);
  assert.equal(r.limit, URBIS_DAILY_LIMITS.free);
  assert.equal(r.degraded, false);
});

test("boundary: limit-1 allowed, exactly limit denied, over denied", async () => {
  const limit = URBIS_DAILY_LIMITS.free;
  let r = await checkUrbisQuota(fakeClient(ok(limit - 1, 0, 0)), org(), { now: NOW });
  assert.equal(r.allowed, true);
  resetUrbisQuotaFloorForTests();
  r = await checkUrbisQuota(fakeClient(ok(limit - 40, 25, 15)), org(), { now: NOW });
  assert.equal(r.used, limit);
  assert.equal(r.allowed, false);
  assert.match(r.message ?? "", /used its .* Urbis actions for today/);
  resetUrbisQuotaFloorForTests();
  r = await checkUrbisQuota(fakeClient(ok(limit + 500, 0, 0)), org(), { now: NOW });
  assert.equal(r.allowed, false);
});

test("plan limits apply; unknown plan falls back to free, never unlimited", async () => {
  let r = await checkUrbisQuota(
    fakeClient(ok(URBIS_DAILY_LIMITS.free, 0, 0)),
    org({ effectivePlan: "growth" }),
    { now: NOW }
  );
  assert.equal(r.allowed, true);
  assert.equal(r.limit, URBIS_DAILY_LIMITS.growth);
  resetUrbisQuotaFloorForTests();
  r = await checkUrbisQuota(
    fakeClient(ok(URBIS_DAILY_LIMITS.free, 0, 0)),
    org({ effectivePlan: "enterprise-hacked" }),
    { now: NOW }
  );
  assert.equal(r.limit, URBIS_DAILY_LIMITS.free);
  assert.equal(r.allowed, false);
});

test("queries are org-scoped, IST-day-scoped, tool_runs executed-only", async () => {
  const captured: CapturedQuery[] = [];
  await checkUrbisQuota(fakeClient(ok(0, 0, 0), captured), org(), { now: NOW });
  assert.deepEqual(
    captured.map((c) => c.table).sort(),
    ["ai_actions", "builder_runs", "tool_runs"]
  );
  for (const c of captured) {
    assert.deepEqual(c.selectOpts, { count: "exact", head: true });
    assert.ok(c.filters.some(([k, v]) => k === "org_id" && v === ORG), c.table);
    assert.ok(
      c.filters.some(([k, v]) => k === "created_at" && v === istDayStartIso(NOW)),
      c.table
    );
  }
  const tools = captured.find((c) => c.table === "tool_runs")!;
  assert.ok(tools.filters.some(([k, v]) => k === "status" && v === "executed"));
});

test("IST day boundary: 18:29Z and 18:31Z are different quota days", async () => {
  // IST midnight = 18:30 UTC.
  assert.notEqual(
    istDayStartIso(new Date("2026-12-23T18:29:00Z")),
    istDayStartIso(new Date("2026-12-23T18:31:00Z"))
  );
  const captured: CapturedQuery[] = [];
  await checkUrbisQuota(fakeClient(ok(0, 0, 0), captured), org(), {
    now: new Date("2026-12-23T18:31:00Z"),
  });
  assert.ok(
    captured.every((c) =>
      c.filters.some(
        ([k, v]) => k === "created_at" && v === "2026-12-23T18:30:00.000Z"
      )
    )
  );
});

/* ---------- partial / total DB failure: fail closed, never zero ---------- */

for (const failedTable of ["ai_actions", "tool_runs", "builder_runs"]) {
  test(`partial failure (${failedTable} errors, others 0) denies — no bypass`, async () => {
    const outcomes: Record<string, Outcome> = ok(0, 0, 0);
    outcomes[failedTable] = {
      error: { message: "relation does not exist", code: "42P01" },
    };
    const logs: string[] = [];
    const r = await checkUrbisQuota(fakeClient(outcomes), org(), {
      now: NOW,
      logger: (l) => logs.push(l),
    });
    assert.equal(r.allowed, false, "failed count must not read as zero usage");
    assert.equal(r.degraded, true);
    assert.deepEqual(r.failedTables, [failedTable]);
    assert.match(r.message ?? "", /could not verify today's usage/);
    assert.match(r.message ?? "", /nothing was run/);
    // Structured log: parseable JSON, names the trail + decision.
    assert.equal(logs.length, 1);
    const entry = JSON.parse(logs[0]);
    assert.equal(entry.event, "urbis_quota_degraded");
    assert.equal(entry.decision, "deny_fail_closed");
    assert.deepEqual(entry.failedTables, [failedTable]);
    assert.equal(entry.orgId, ORG);
  });
}

test("partial failure near limit: known usage is a lower bound, still denies", async () => {
  // 99 known + one unreadable trail could already be over 100.
  const r = await checkUrbisQuota(
    fakeClient({
      ai_actions: { count: 99 },
      tool_runs: { error: { message: "boom" } },
      builder_runs: { count: 0 },
    }),
    org(),
    { now: NOW, logger: () => {} }
  );
  assert.equal(r.allowed, false);
  assert.equal(r.used, 99); // known lower bound, honestly reported
  assert.equal(r.degraded, true);
});

test("all three trails fail: denies (previously failed OPEN, unlimited)", async () => {
  const err = { error: { message: "db down" } };
  const r = await checkUrbisQuota(
    fakeClient({ ai_actions: err, tool_runs: err, builder_runs: err }),
    org(),
    { now: NOW, logger: () => {} }
  );
  assert.equal(r.allowed, false);
  assert.equal(r.degraded, true);
  assert.equal(r.failedTables?.length, 3);
});

test("thrown query (network/provider failure) denies", async () => {
  const r = await checkUrbisQuota(
    fakeClient({
      ai_actions: { throw: new Error("fetch failed") },
      tool_runs: { count: 0 },
      builder_runs: { count: 0 },
    }),
    org(),
    { now: NOW, logger: () => {} }
  );
  assert.equal(r.allowed, false);
  assert.deepEqual(r.failedTables, ["ai_actions"]);
});

test("invalid counts (null/negative/fractional/NaN/string) deny, never zero", async () => {
  for (const bad of [null, -1, 1.5, NaN, "0", undefined]) {
    resetUrbisQuotaFloorForTests();
    const r = await checkUrbisQuota(
      fakeClient({
        ai_actions: { count: bad },
        tool_runs: { count: 0 },
        builder_runs: { count: 0 },
      }),
      org(),
      { now: NOW, logger: () => {} }
    );
    assert.equal(r.allowed, false, `count=${String(bad)}`);
    assert.equal(r.degraded, true);
  }
});

test("hung count query times out and denies instead of hanging execute", async () => {
  const started = Date.now();
  const r = await checkUrbisQuota(
    fakeClient({
      ai_actions: { hang: true },
      tool_runs: { count: 0 },
      builder_runs: { count: 0 },
    }),
    org(),
    { now: NOW, timeoutMs: 50, logger: () => {} }
  );
  assert.equal(r.allowed, false);
  assert.deepEqual(r.failedTables, ["ai_actions"]);
  assert.ok(Date.now() - started < 2000, "must not hang");
});

test("degraded denial does not consume quota: recovery allows again", async () => {
  const err = { error: { message: "db down" } };
  let r = await checkUrbisQuota(
    fakeClient({ ai_actions: err, tool_runs: err, builder_runs: err }),
    org(),
    { now: NOW, logger: () => {} }
  );
  assert.equal(r.allowed, false);
  r = await checkUrbisQuota(fakeClient(ok(0, 0, 0)), org(), { now: NOW });
  assert.equal(r.allowed, true);
  assert.equal(r.used, 0);
});

test("logger throwing cannot flip the denial into an allow/crash", async () => {
  const r = await checkUrbisQuota(
    fakeClient({
      ai_actions: { error: { message: "x" } },
      tool_runs: { count: 0 },
      builder_runs: { count: 0 },
    }),
    org(),
    {
      now: NOW,
      logger: () => {
        throw new Error("log sink down");
      },
    }
  );
  assert.equal(r.allowed, false);
});

/* ---------- identity ---------- */

test("missing/blank workspace identity denies without querying", async () => {
  for (const badOrg of [org({ orgId: "" }), org({ orgId: "   " }), null, undefined]) {
    const captured: CapturedQuery[] = [];
    const logs: string[] = [];
    const r = await checkUrbisQuota(
      fakeClient(ok(0, 0, 0), captured),
      badOrg as never,
      { now: NOW, logger: (l) => logs.push(l) }
    );
    assert.equal(r.allowed, false);
    assert.equal(r.degraded, true);
    assert.equal(captured.length, 0, "must not count an unscoped org");
    assert.equal(JSON.parse(logs[0]).reason, "missing_workspace_identity");
  }
});

/* ---------- concurrency / duplicate execution pressure ---------- */

test("concurrent checks at limit-1: exactly one grant in this process", async () => {
  const limit = URBIS_DAILY_LIMITS.free;
  const client = fakeClient(ok(limit - 1, 0, 0));
  const results = await Promise.all(
    Array.from({ length: 20 }, () =>
      checkUrbisQuota(client, org(), { now: NOW })
    )
  );
  assert.equal(results.filter((r) => r.allowed).length, 1);
  assert.equal(results.filter((r) => !r.allowed).length, 19);
});

test("sequential grants raise the floor; DB catching up does not double-count", async () => {
  // DB count lags at 0 (audit rows not yet landed): floor still bounds.
  const client = fakeClient(ok(0, 0, 0));
  let last;
  for (let i = 0; i < URBIS_DAILY_LIMITS.free; i++)
    last = await checkUrbisQuota(client, org(), { now: NOW });
  assert.equal(last!.allowed, true);
  const over = await checkUrbisQuota(client, org(), { now: NOW });
  assert.equal(over.allowed, false);
  assert.equal(over.used, URBIS_DAILY_LIMITS.free);
});

test("floor is per-workspace: one workspace at limit does not block another", async () => {
  const limit = URBIS_DAILY_LIMITS.free;
  const client = fakeClient(ok(limit - 1, 0, 0));
  const a = await checkUrbisQuota(client, org(), { now: NOW });
  assert.equal(a.allowed, true);
  const b = await checkUrbisQuota(
    client,
    org({ orgId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }),
    { now: NOW }
  );
  assert.equal(b.allowed, true);
  const a2 = await checkUrbisQuota(client, org(), { now: NOW });
  assert.equal(a2.allowed, false);
});

test("floor resets on the next IST day", async () => {
  const limit = URBIS_DAILY_LIMITS.free;
  const client = fakeClient(ok(limit - 1, 0, 0));
  assert.equal(
    (await checkUrbisQuota(client, org(), { now: NOW })).allowed,
    true
  );
  assert.equal(
    (await checkUrbisQuota(client, org(), { now: NOW })).allowed,
    false
  );
  const tomorrow = new Date(NOW.getTime() + 24 * 60 * 60 * 1000);
  const fresh = fakeClient(ok(0, 0, 0));
  const r = await checkUrbisQuota(fresh, org(), { now: tomorrow });
  assert.equal(r.allowed, true);
  assert.equal(r.used, 0);
});
