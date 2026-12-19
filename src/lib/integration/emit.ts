/**
 * Best-effort domain-event emission for existing server actions
 * (Phase 6 emitters). Prefers the service client so outbox rows are
 * created and consumers actually run; falls back to the member
 * client (event row recorded, consumers wait) when no secret key
 * is configured. Never throws — the mutation already succeeded.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/lib/supabase/server";
import { emitAndProcess, emitEvent } from "./events";
import type { DomainEventInput } from "./events-core";

/** Returns true when the event was persisted (outbox will deliver). */
export async function emitSafe(
  client: SupabaseClient, input: DomainEventInput
): Promise<boolean> {
  try {
    const svc = await createServiceClient().catch(() => null);
    if (svc) return !!(await emitAndProcess(svc, input).catch(() => null));
    return !!(await emitEvent(client, input).catch(() => null));
  } catch {
    return false; /* pre-migration / transient — mutation already succeeded */
  }
}
