/**
 * Page-flow submissions → proper domain events via the outbox.
 *
 * Before this, flows 5–10 wrote `page_flow.*` rows straight into
 * domain_events: unknown event types with no outbox rows, so no
 * workflow, webhook or timeline ever fired for a support ticket,
 * catering deal, newsletter signup or review — and flows 1–4
 * emitted nothing at all. Now every flow emits the same event the
 * equivalent app door emits (case.created, deal.created,
 * subscriber.subscribed, custom_record.created, lead.created,
 * booking.created, pos.order_created, …) through emitAndProcess.
 *
 * QA/test submissions (isTest) never emit: a test order must not
 * fire real workflows/webhooks, same rule as custom-app test
 * records. Their QA record is page_flow_submissions.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { DomainEventInput } from "../integration/events-core.ts";

export type FlowEventInput = Omit<DomainEventInput, "orgId">;

/** Build one flow event with the standard idempotency convention. */
export function flowEvent(
  eventType: string,
  aggregateType: string,
  aggregateId: string | null | undefined,
  payload: Record<string, unknown> = {},
  idempotencyKey?: string
): FlowEventInput | null {
  if (!aggregateId) return null;
  return {
    eventType, aggregateType, aggregateId,
    idempotencyKey: idempotencyKey ??
      `${eventType.replace(".", "-")}:${aggregateId}`,
    payload: { source: "page_flow", ...payload },
  };
}

export interface FlowEmitOutcome {
  emitted: number;
  failed: number;
  skippedTest: boolean;
}

type Emitter = (
  svc: SupabaseClient, input: DomainEventInput
) => Promise<unknown>;

/**
 * Emit all events for one submission. Never throws — the core
 * record already exists; failures are counted so the caller can
 * report them honestly in steps/warnings.
 */
export async function emitFlowEvents(
  svc: SupabaseClient,
  orgId: string,
  isTest: boolean,
  events: (FlowEventInput | null)[],
  emitter?: Emitter
): Promise<FlowEmitOutcome> {
  const live = events.filter((e): e is FlowEventInput => !!e);
  if (isTest) return { emitted: 0, failed: 0, skippedTest: live.length > 0 };
  if (!live.length) return { emitted: 0, failed: 0, skippedTest: false };
  let emit = emitter;
  if (!emit) {
    try {
      const mod = await import("@/lib/integration/events");
      emit = mod.emitAndProcess as Emitter;
    } catch {
      return { emitted: 0, failed: live.length, skippedTest: false };
    }
  }
  let emitted = 0, failed = 0;
  for (const event of live) {
    try {
      const result = await emit(svc, { orgId, ...event });
      if (result) emitted++;
      else failed++;
    } catch {
      failed++;
    }
  }
  return { emitted, failed, skippedTest: false };
}

/** Honest warning/step text for a failed emission, or null. */
export function flowEmitWarning(outcome: FlowEmitOutcome): string | null {
  if (!outcome.failed) return null;
  return `Domain event(s) not emitted (${outcome.failed} failed — ` +
    `cross-app events migration 20261219160000 applied?); ` +
    `Automation/webhooks will not fire for this submission.`;
}
