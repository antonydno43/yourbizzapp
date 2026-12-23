/**
 * Daily Urbis quota enforcement (Phase 7, spec §15/§16 Phase 7).
 * SERVER ONLY. Counts today's executed work from the three audit
 * trails that already exist — ai_actions (chat), tool_runs
 * (cross-app tools, executed only), builder_runs (Studio) — so no
 * new table/migration is needed and the count cannot drift from the
 * audit log.
 *
 * FAIL-SAFE POLICY (QA remediation, docs/QA_URBIS_QUOTA.md):
 * a count that cannot be read is NEVER treated as zero. If any of
 * the three count queries errors, throws, times out, or returns an
 * invalid count (null / negative / non-integer), the check FAILS
 * CLOSED: execution is refused with an honest "could not verify"
 * message and nothing runs. The previous behaviour — failed counts
 * counted as 0, and `degraded` only when ALL THREE failed — let a
 * single broken/missing audit table silently erase that trail's
 * usage and bypass the daily limit. Fail-closed can pause Urbis
 * execution while a migration is unapplied or the DB is unhealthy;
 * that is deliberate: a paused prompt with an honest message beats
 * unbounded execution with no audit trail. Read/preview paths do
 * not call this check and stay available.
 *
 * CONCURRENCY: the audit row for an execution is written after the
 * work runs, so N concurrent checks at limit-1 could all pass on
 * the same DB count. Within one server process a per-workspace
 * "granted floor" closes that race: each granted check raises the
 * floor synchronously (atomic in JS once the counts resolve), and
 * later checks use max(dbUsed, floor). The floor never double
 * counts — the DB count catches up to it as audit rows land — but
 * a granted check whose execution then fails still consumes its
 * slot in this process for the rest of the IST day (conservative;
 * ai_actions/builder_runs count failed attempts anyway). Across
 * processes/instances the race remains, bounded by the per-user
 * rate limits; an atomic cross-instance reservation needs a DB
 * counter/RPC (migration) and is documented as a residual limit.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { OrgContext } from "./org.ts";
import { istDayStartIso, quotaDecision, URBIS_DAILY_LIMITS } from "./hardening.ts";
import type { PlanId } from "./plans.ts";

export interface QuotaResult {
  allowed: boolean;
  limit: number;
  /**
   * Usage the decision used. On a degraded (failed-count) check this
   * is only the KNOWN lower bound from the trails that answered —
   * the true usage is unknown, which is why the check denies.
   */
  used: number;
  /** True when any count query failed — always denied (fail closed). */
  degraded: boolean;
  /** Audit tables whose count could not be read, when degraded. */
  failedTables?: string[];
  message?: string;
}

export interface QuotaCheckOptions {
  /** Clock injection for tests; defaults to now. */
  now?: Date;
  /** Per-query timeout; a hung count fails closed, never hangs execute. */
  timeoutMs?: number;
  /** Structured-log sink for degraded checks (tests); default console.warn. */
  logger?: (line: string) => void;
}

const TRAILS: { table: string; executedOnly: boolean }[] = [
  { table: "ai_actions", executedOnly: false },
  { table: "tool_runs", executedOnly: true },
  { table: "builder_runs", executedOnly: false },
];

const DEFAULT_TIMEOUT_MS = 5_000;

interface CountOutcome {
  table: string;
  count: number | null;
  /** Short failure reason for the structured log (no prompt/user data). */
  failure?: string;
}

async function countToday(
  client: SupabaseClient,
  table: string,
  orgId: string,
  since: string,
  executedOnly: boolean,
  timeoutMs: number
): Promise<CountOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    let q = client
      .from(table)
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId)
      .gte("created_at", since);
    if (executedOnly) q = q.eq("status", "executed");
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`count query timed out after ${timeoutMs}ms`)),
        timeoutMs
      );
    });
    const { count, error } = await Promise.race([q, timedOut]);
    if (error)
      return {
        table,
        count: null,
        failure: `${(error as { code?: string }).code ?? "db_error"}: ${String(
          (error as { message?: string }).message ?? "count failed"
        ).slice(0, 200)}`,
      };
    // A count we cannot trust (null, negative, fractional, NaN) is a
    // failed count — never silently zero.
    if (typeof count !== "number" || !Number.isInteger(count) || count < 0)
      return { table, count: null, failure: `invalid count: ${String(count)}` };
    return { table, count };
  } catch (e) {
    return {
      table,
      count: null,
      failure: (e instanceof Error ? e.message : "count query threw").slice(0, 200),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * In-process granted floor per workspace+IST day (see header).
 * Keyed `${orgId}|${dayStartIso}`; stale days pruned on each grant
 * so a warm instance cannot grow this without bound.
 */
const grantedFloor = new Map<string, number>();

function logDegraded(
  logger: (line: string) => void,
  fields: Record<string, unknown>
): void {
  try {
    logger(
      JSON.stringify({
        event: "urbis_quota_degraded",
        decision: "deny_fail_closed",
        ...fields,
      })
    );
  } catch {
    /* logging must never break the (denying) decision */
  }
}

export async function checkUrbisQuota(
  client: SupabaseClient,
  org: OrgContext,
  opts: QuotaCheckOptions = {}
): Promise<QuotaResult> {
  const logger = opts.logger ?? ((line: string) => console.warn(line));
  const now = opts.now ?? new Date();
  const plan: PlanId =
    org?.effectivePlan && org.effectivePlan in URBIS_DAILY_LIMITS
      ? org.effectivePlan
      : "free";
  const limit = URBIS_DAILY_LIMITS[plan];

  // No workspace identity = no trustworthy count scope. Deny rather
  // than count (or zero-count) some other/empty org_id.
  if (!org?.orgId || typeof org.orgId !== "string" || !org.orgId.trim()) {
    logDegraded(logger, {
      reason: "missing_workspace_identity",
      plan,
      limit,
      at: now.toISOString(),
    });
    return {
      allowed: false,
      limit,
      used: 0,
      degraded: true,
      failedTables: TRAILS.map((t) => t.table),
      message:
        "Urbis could not verify this workspace, so nothing was run. " +
        "Pick a workspace and try again.",
    };
  }

  const since = istDayStartIso(now);
  const outcomes = await Promise.all(
    TRAILS.map((t) =>
      countToday(
        client,
        t.table,
        org.orgId,
        since,
        t.executedOnly,
        opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
      )
    )
  );
  const failed = outcomes.filter((o) => o.count === null);
  const knownUsed = outcomes.reduce((sum, o) => sum + (o.count ?? 0), 0);

  if (failed.length > 0) {
    // FAIL CLOSED on ANY failed trail (partial failure included):
    // knownUsed is a lower bound, so "under the limit" is unproven.
    logDegraded(logger, {
      reason: "count_query_failed",
      orgId: org.orgId,
      plan,
      limit,
      knownUsed,
      failedTables: failed.map((f) => f.table),
      failures: failed.map((f) => `${f.table}: ${f.failure ?? "unknown"}`),
      dayStart: since,
      at: now.toISOString(),
    });
    return {
      allowed: false,
      limit,
      used: knownUsed,
      degraded: true,
      failedTables: failed.map((f) => f.table),
      message:
        "Urbis could not verify today's usage for this workspace, so " +
        "nothing was run. This is a safety pause, not a plan limit — " +
        "try again in a minute, and if it keeps happening the " +
        "workspace admin should check that all database migrations " +
        "are applied.",
    };
  }

  // All counts read. Decide against max(DB count, in-process floor)
  // and raise the floor synchronously on grant so concurrent checks
  // in this process cannot all pass on the same stale count.
  const floorKey = `${org.orgId}|${since}`;
  const floor = grantedFloor.get(floorKey) ?? 0;
  const used = Math.max(knownUsed, floor);
  const decision = quotaDecision(plan, used);
  if (decision.allowed) {
    for (const key of grantedFloor.keys())
      if (!key.endsWith(`|${since}`)) grantedFloor.delete(key);
    grantedFloor.set(floorKey, used + 1);
  }
  return { ...decision, used, degraded: false };
}

/** Test hook: clear the in-process granted floor between scenarios. */
export function resetUrbisQuotaFloorForTests(): void {
  grantedFloor.clear();
}
