import type { SupabaseClient } from "@supabase/supabase-js";
import { redactAuditDetail } from "./hardening";

/**
 * Append-only audit log. Written with the service client by server actions
 * (RLS gives app users no write access to audit_events by design).
 */
export async function logAudit(
  svc: SupabaseClient,
  input: {
    orgId: string;
    actorId: string | null;
    action: string;
    targetType: string;
    targetId?: string | null;
    detail?: Record<string, unknown>;
    /** Optional dedupe key: replays/retries write one audit row. */
    idempotencyKey?: string;
  }
): Promise<boolean> {
  const row = {
    org_id: input.orgId,
    actor_id: input.actorId,
    action: input.action,
    target_type: input.targetType,
    target_id: input.targetId ?? null,
    detail: redactAuditDetail(input.detail ?? {}),
  };
  if (input.idempotencyKey) {
    const { error } = await svc.from("audit_events")
      .insert({ ...row, idempotency_key: input.idempotencyKey.slice(0, 200) })
      .then((r) => r, () => ({ error: { message: "unavailable" } }));
    if (!error) return true;
    // Unique violation = already audited (idempotent success).
    if (/duplicate|unique/i.test(error.message)) return true;
    // Pre-migration (no column): fall through to the plain insert.
    if (!/idempotency_key|column|schema cache/i.test(error.message))
      return false;
  }
  const { error } = await svc.from("audit_events").insert(row)
    .then((r) => r, () => ({ error: { message: "unavailable" } }));
  return !error;
}
