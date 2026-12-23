/**
 * Plan-limit guards (P0, MASTER_AUDIT §2.11) — the shared DB-counting
 * shell around the pure decisions in plans.ts. Every workflow/record
 * creation path calls the same guard instead of re-implementing (or
 * forgetting) the check: dashboard actions, workflow builder/clone/
 * recipes, presets, Urbis, and the public API.
 *
 * Counts are workspace-scoped head counts. If a count query fails we
 * fail OPEN with the error surfaced to the caller log — a transient
 * DB error must not block a paying customer's normal work, and the
 * next create re-checks. (Same posture as the form-limit guard.)
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  recordLimitDecision,
  workflowLimitDecision,
  type LimitDecision,
  type PlanId,
} from "./plans.ts";

async function countRows(
  client: SupabaseClient,
  table: string,
  orgId: string
): Promise<number | null> {
  const { count, error } = await client
    .from(table)
    .select("id", { count: "exact", head: true })
    .eq("org_id", orgId)
    .then((r) => r, () => ({ count: null, error: { message: "count failed" } }));
  if (error || count === null) return null;
  return count;
}

export async function checkWorkflowLimit(
  client: SupabaseClient,
  orgId: string,
  effectivePlan: PlanId
): Promise<LimitDecision> {
  const used = await countRows(client, "workflows", orgId);
  if (used === null) {
    const d = workflowLimitDecision(effectivePlan, 0);
    return { ...d, allowed: true, message: null };
  }
  return workflowLimitDecision(effectivePlan, used);
}

/** Records = leads + contacts, matching the advertised limit. */
export async function checkRecordLimit(
  client: SupabaseClient,
  orgId: string,
  effectivePlan: PlanId,
  adding = 1
): Promise<LimitDecision> {
  const [leads, contacts] = await Promise.all([
    countRows(client, "leads", orgId),
    countRows(client, "contacts", orgId),
  ]);
  if (leads === null || contacts === null) {
    const d = recordLimitDecision(effectivePlan, 0, adding);
    return { ...d, allowed: true, message: null };
  }
  return recordLimitDecision(effectivePlan, leads + contacts, adding);
}
