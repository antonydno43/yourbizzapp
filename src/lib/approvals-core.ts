/**
 * Approvals one-engine core (Phase 3-B, audit service-work §6).
 *
 * Leave, expense claims, timesheets and change requests used to
 * decide in four separate queues while Approvals claimed to be the
 * one engine. Now every such decision is mirrored into the one
 * `approvals` queue with a typed source link
 * (source_type/source_id, migration 20261223243000):
 *
 *  - creation at the source calls mirrorApproval() (best-effort:
 *    pre-migration it no-ops and the source queue still works);
 *  - deciding in Approvals applies the source record
 *    (applyApprovalSource, called by decideApproval);
 *  - deciding at the source closes the mirror
 *    (closeApprovalMirror) so the queue never shows stale items.
 *
 * The unique partial index approvals_pending_source_uidx makes
 * mirroring idempotent — a source can have at most one pending
 * approval.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { APPROVAL_SOURCES, type ApprovalSourceType } from "@/lib/service-work";

export async function mirrorApproval(
  client: SupabaseClient,
  input: {
    orgId: string; sourceType: ApprovalSourceType; sourceId: string;
    title: string; detail?: string | null; amountPaise?: number | null;
    requestedBy?: string | null;
  },
): Promise<void> {
  const kind = APPROVAL_SOURCES[input.sourceType].kind;
  await client.from("approvals").insert({
    org_id: input.orgId, kind,
    title: input.title.slice(0, 160),
    detail: input.detail?.slice(0, 500) ?? null,
    amount_paise: input.amountPaise && input.amountPaise > 0
      ? input.amountPaise : null,
    requested_by: input.requestedBy ?? null,
    source_type: input.sourceType, source_id: input.sourceId,
  }).then(() => undefined, () => undefined);
}

/** Close the pending mirror after a decision at the source app. */
export async function closeApprovalMirror(
  client: SupabaseClient,
  input: {
    orgId: string; sourceType: ApprovalSourceType; sourceId: string;
    decision: "approved" | "rejected"; decidedBy: string;
  },
): Promise<void> {
  await client.from("approvals")
    .update({
      status: input.decision, decided_by: input.decidedBy,
      decided_at: new Date().toISOString(),
    })
    .eq("org_id", input.orgId)
    .eq("source_type", input.sourceType)
    .eq("source_id", input.sourceId)
    .eq("status", "pending")
    .then(() => undefined, () => undefined);
}

/**
 * Apply an approvals-queue decision to its source record.
 * Returns a human side-effect note, or an error string when the
 * source could not be updated (caller reverts the approval).
 * Conditional on the source still being pending, so a decision
 * already made at the source is reported, never double-applied.
 */
export async function applyApprovalSource(
  client: SupabaseClient,
  input: {
    orgId: string; sourceType: string; sourceId: string;
    decision: "approved" | "rejected";
  },
): Promise<{ note: string } | { error: string }> {
  const { orgId, sourceId, decision } = input;
  const done = (label: string) => ({ note: `${label} ${decision}` });
  const stale = (label: string) => ({
    error: `The ${label} is no longer pending (already decided at the source)`,
  });
  switch (input.sourceType) {
    case "leave_request": {
      const r = await client.from("leave_requests")
        .update({ status: decision })
        .eq("id", sourceId).eq("org_id", orgId).eq("status", "pending")
        .select("id");
      if (r.error) return { error: `Could not update the leave request: ${r.error.message}` };
      return r.data?.length ? done("leave request") : stale("leave request");
    }
    case "expense_claim": {
      const r = await client.from("expense_claims")
        .update({ status: decision })
        .eq("id", sourceId).eq("org_id", orgId).eq("status", "pending")
        .select("id");
      if (r.error) return { error: `Could not update the expense claim: ${r.error.message}` };
      return r.data?.length ? done("expense claim") : stale("expense claim");
    }
    case "time_entry": {
      const r = await client.from("time_entries")
        .update({ approval_status: decision })
        .eq("id", sourceId).eq("org_id", orgId).eq("approval_status", "pending")
        .select("id");
      if (r.error) return { error: `Could not update the timesheet: ${r.error.message}` };
      return r.data?.length ? done("timesheet") : stale("timesheet");
    }
    case "change_request": {
      const r = await client.from("change_requests")
        .update({ status: decision })
        .eq("id", sourceId).eq("org_id", orgId).eq("status", "pending")
        .select("id");
      if (r.error) return { error: `Could not update the change request: ${r.error.message}` };
      return r.data?.length ? done("change request") : stale("change request");
    }
    default:
      return { error: `Unknown approval source "${input.sourceType}"` };
  }
}
