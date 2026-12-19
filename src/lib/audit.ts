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
  }
): Promise<void> {
  await svc.from("audit_events").insert({
    org_id: input.orgId,
    actor_id: input.actorId,
    action: input.action,
    target_type: input.targetType,
    target_id: input.targetId ?? null,
    detail: redactAuditDetail(input.detail ?? {}),
  });
}
