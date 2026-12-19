/**
 * Daily Urbis quota enforcement (Phase 7, spec §15/§16 Phase 7).
 * SERVER ONLY. Counts today's executed work from the three audit
 * trails that already exist — ai_actions (chat), tool_runs
 * (cross-app tools, executed only), builder_runs (Studio) — so no
 * new table/migration is needed and the count cannot drift from the
 * audit log. Pre-migration or on any query error the check fails
 * OPEN (degraded): quotas bound abuse, they must never lock a
 * workspace out because a table is not applied yet.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { OrgContext } from "./org";
import { istDayStartIso, quotaDecision } from "./hardening";

export interface QuotaResult {
  allowed: boolean;
  limit: number;
  used: number;
  /** True when a count query failed (missing table etc.) — allowed. */
  degraded: boolean;
  message?: string;
}

async function countToday(
  client: SupabaseClient,
  table: string,
  orgId: string,
  since: string,
  executedOnly: boolean
): Promise<number | null> {
  try {
    let q = client
      .from(table)
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId)
      .gte("created_at", since);
    if (executedOnly) q = q.eq("status", "executed");
    const { count, error } = await q;
    if (error || count == null) return null;
    return count;
  } catch {
    return null;
  }
}

export async function checkUrbisQuota(
  client: SupabaseClient,
  org: OrgContext
): Promise<QuotaResult> {
  const since = istDayStartIso();
  const [actions, tools, runs] = await Promise.all([
    countToday(client, "ai_actions", org.orgId, since, false),
    countToday(client, "tool_runs", org.orgId, since, true),
    countToday(client, "builder_runs", org.orgId, since, false),
  ]);
  const degraded = actions === null && tools === null && runs === null;
  const used = (actions ?? 0) + (tools ?? 0) + (runs ?? 0);
  const decision = quotaDecision(org.effectivePlan, used);
  return { ...decision, degraded, allowed: degraded || decision.allowed };
}
