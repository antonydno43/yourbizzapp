/**
 * Domain event/outbox — DB shell (Phase 4). Server-only.
 *
 * emitEvent() persists the event + one outbox row per consumer in the
 * caller's workspace. processOutbox() delivers due rows (inline after
 * emit for low latency, and from the existing daily cron as the
 * retry/dead-letter sweeper). Delivery is at-least-once; every
 * consumer below is idempotent:
 *  - workflows: claim-first dedupe on (event_id, workflow_id)
 *    (migration 20261222100000) — re-delivery after a crash skips
 *    workflows already claimed for this event instead of re-sending.
 *  - outbound_webhooks: receivers get event_id to dedupe on.
 *  - timeline: checks its [event:<id>] marker before inserting.
 *
 * Pre-migration (20261219160000 not applied) emit returns null and
 * callers fall back to their previous inline behaviour — nothing
 * breaks, nothing double-fires.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  EVENT_DEFS, OUTBOX_LOCK_STALE_MS, buildEventRow, buildOutboxRows,
  isClaimable, istCalendar, nextOutboxState, scheduleTriggerDue,
  scheduleTriggerKey, workflowRecordFor, type DomainEventInput,
} from "./events-core";
import { fireWorkflows, type WorkflowEvent } from "@/lib/workflows";
import { fireOutboundWebhooks } from "@/lib/outbound-webhooks";
import { closeDealForPaidInvoice } from "./paid-deal-won";

export interface EmittedEvent {
  eventId: string;
  correlationId: string;
  duplicate: boolean;
}

export async function emitEvent(
  client: SupabaseClient,
  input: DomainEventInput
): Promise<EmittedEvent | null> {
  try {
    const row = buildEventRow(input);
    const { data, error } = await client
      .from("domain_events").insert(row)
      .select("id, org_id, event_type, correlation_id").single()
      .then((r) => r, () => ({ data: null, error: { message: "unavailable" } }));
    let event = data as
      | { id: string; org_id: string; event_type: string; correlation_id: string }
      | null;
    let duplicate = false;
    if (!event) {
      // Idempotency-key conflict → the event already exists; reuse it
      // (outbox rows below are insert-or-ignore, so no re-delivery).
      if (error && /duplicate|unique/i.test(error.message) && input.idempotencyKey) {
        const { data: existing } = await client.from("domain_events")
          .select("id, org_id, event_type, correlation_id")
          .eq("org_id", input.orgId)
          .eq("idempotency_key", input.idempotencyKey.trim().slice(0, 200))
          .maybeSingle().then((r) => r, () => ({ data: null }));
        event = existing as typeof event;
        duplicate = !!event;
      }
      if (!event) return null; // pre-migration or transient — caller falls back
    }
    const outbox = buildOutboxRows(event);
    if (outbox.length) {
      const { error: outboxError } = await client.from("event_outbox")
        .upsert(outbox, { onConflict: "event_id,consumer", ignoreDuplicates: true })
        .then((r) => r, () => ({ error: { message: "unavailable" } }));
      // Event row without outbox rows would never reach consumers
      // and the cron sweeper only sees outbox rows — report failure
      // so callers fall back to their inline behaviour. A later
      // re-emit with the same idempotency key retries the upsert.
      if (outboxError) return null;
    }
    return { eventId: event.id, correlationId: event.correlation_id, duplicate };
  } catch {
    return null;
  }
}

/** Emit, then try immediate delivery; cron sweeps whatever remains. */
export async function emitAndProcess(
  svc: SupabaseClient,
  input: DomainEventInput
): Promise<EmittedEvent | null> {
  const emitted = await emitEvent(svc, input);
  if (emitted) {
    // Duplicates process too: the first emit may have crashed after
    // persisting (or its outbox upsert may have just been repaired
    // by this re-emit), and waiting for the daily cron would delay
    // delivery by up to a day. Claims + consumer idempotency make
    // re-processing a delivered event a no-op.
    await processOutbox(svc, { limit: 20, eventId: emitted.eventId })
      .catch(() => undefined);
    // Paid → deal won (P0 §2.9): every invoice.paid path emits through
    // here, so the linked deal closes exactly once (idempotent under
    // duplicate emission) and deal.won fires for automations.
    if (input.eventType === "invoice.paid" && input.aggregateId) {
      const closed = await closeDealForPaidInvoice(
        svc, input.orgId, input.aggregateId
      ).catch(() => null);
      if (closed?.changed) {
        await emitAndProcess(svc, {
          orgId: input.orgId,
          eventType: "deal.won",
          aggregateType: "deal",
          aggregateId: closed.dealId,
          actorId: input.actorId ?? null,
          idempotencyKey: `deal-won:invoice-paid:${input.aggregateId}`,
          payload: {
            stage: closed.stage,
            invoice_id: input.aggregateId,
            via: "invoice_paid",
          },
        }).catch(() => undefined);
      }
    }
  }
  return emitted;
}

interface OutboxRow {
  id: string; org_id: string; event_id: string; consumer: string;
  status: string; attempts: number; max_attempts: number;
  next_attempt_at: string; locked_at: string | null;
}
interface EventRow {
  id: string; org_id: string; event_type: string;
  aggregate_type: string | null; aggregate_id: string | null;
  correlation_id: string; payload: Record<string, unknown>;
}

export async function processOutbox(
  svc: SupabaseClient,
  opts: { limit?: number; eventId?: string } = {}
): Promise<{ processed: number; done: number; failed: number; dead: number }> {
  const summary = { processed: 0, done: 0, failed: 0, dead: 0 };
  const now = new Date();
  // Due rows: pending/failed whose retry time arrived, PLUS stale
  // 'processing' rows stranded by a crashed processor (locked longer
  // than OUTBOX_LOCK_STALE_MS) — isClaimable is the single rule.
  const staleBefore = new Date(now.getTime() - OUTBOX_LOCK_STALE_MS).toISOString();
  let query = svc.from("event_outbox")
    .select("id, org_id, event_id, consumer, status, attempts, max_attempts, next_attempt_at, locked_at")
    .or(
      `and(status.in.(pending,failed),next_attempt_at.lte.${now.toISOString()}),` +
      `and(status.eq.processing,locked_at.lt.${staleBefore}),` +
      `and(status.eq.processing,locked_at.is.null)`)
    .order("next_attempt_at", { ascending: true })
    .limit(opts.limit ?? 50);
  if (opts.eventId) query = query.eq("event_id", opts.eventId);
  const { data: due } = await query.then((r) => r, () => ({ data: null }));
  if (!due?.length) return summary;

  // Batch-fetch the events for the whole sweep in ONE query instead
  // of one query per outbox row (measured: 121 -> 63 queries for a
  // 30-row sweep with the consumer-run insert below also batched).
  const eventIds = [...new Set((due as OutboxRow[]).map((r) => r.event_id))];
  const { data: eventRows } = await svc.from("domain_events")
    .select("id, org_id, event_type, aggregate_type, aggregate_id, correlation_id, payload")
    .in("id", eventIds)
    .then((r) => r, () => ({ data: null }));
  const eventsById = new Map(
    ((eventRows ?? []) as EventRow[]).map((e) => [e.id, e]));
  const runLog: Record<string, unknown>[] = [];

  for (const row of due as OutboxRow[]) {
    if (!isClaimable(row, now)) continue;
    // Atomic claim: only the processor that flips the row (matching
    // its exact prior status AND lock stamp, so two reclaimers of a
    // stale row cannot both win) runs it. Fresh stamp per row — a
    // long sweep must not make later rows look stale-locked.
    const claimStamp = new Date().toISOString();
    let claimQuery = svc.from("event_outbox")
      .update({ status: "processing", locked_at: claimStamp })
      .eq("id", row.id).eq("status", row.status);
    claimQuery = row.locked_at
      ? claimQuery.eq("locked_at", row.locked_at)
      : claimQuery.is("locked_at", null);
    const { data: claimed } = await claimQuery
      .select("id").maybeSingle().then((r) => r, () => ({ data: null }));
    if (!claimed) continue;
    summary.processed++;

    const fetched = eventsById.get(row.event_id);
    const event = fetched && fetched.org_id === row.org_id ? fetched : null;

    let ok = true;
    let error = "";
    let detail: Record<string, unknown> = {};
    try {
      if (!event) throw new Error("event row missing");
      detail = await runConsumer(svc, row.consumer, event as EventRow);
    } catch (e) {
      ok = false;
      error = e instanceof Error ? e.message : "consumer failed";
    }
    const attempts = row.attempts + 1;
    const next = nextOutboxState({
      ok, attempts, maxAttempts: row.max_attempts, now: new Date(), error,
    });
    // Guarded finish: only the holder of THIS claim may write the
    // outcome. If the consumer ran past the stale-lock window and
    // another processor reclaimed (and possibly finished) the row,
    // this late write must not regress its status/attempts.
    const { data: finished } = await svc.from("event_outbox")
      .update({ ...next, attempts, locked_at: null })
      .eq("id", row.id).eq("org_id", row.org_id)
      .eq("status", "processing").eq("locked_at", claimStamp)
      .select("id").maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!finished) continue; // reclaimed — the new holder owns the outcome
    runLog.push({
      org_id: row.org_id, outbox_id: row.id, event_id: row.event_id,
      consumer: row.consumer, attempt: attempts,
      status: next.status === "done" ? "done" : next.status === "dead" ? "dead" : "failed",
      detail: ok ? detail : { error: next.last_error },
    });
    if (next.status === "done") summary.done++;
    else if (next.status === "dead") summary.dead++;
    else summary.failed++;
  }
  if (runLog.length)
    await svc.from("event_consumer_runs").insert(runLog)
      .then(() => undefined, () => undefined);
  return summary;
}

const AGGREGATE_TABLE: Record<string, string> = {
  lead: "leads", contact: "contacts", account: "accounts",
  deal: "deals", case: "cases", task: "tasks",
  quote: "quotes", invoice: "invoices", custom_record: "custom_records",
  pos_order: "pos_orders", pos_sale: "pos_sales", product: "products",
  campaign: "campaigns", project: "projects",
  purchase_order: "purchase_orders",
  form: "web_forms", appointment: "appointments",
  employee: "employees",
};

async function runConsumer(
  svc: SupabaseClient,
  consumer: string,
  event: EventRow
): Promise<Record<string, unknown>> {
  const def = EVENT_DEFS[event.event_type];
  if (consumer === "workflows") {
    if (!def?.workflowEvent) return { skipped: "no workflow mapping" };
    // Re-fetch the record org-scoped; payload alone is never trusted
    // for identity, but its facts (form_slug, module_slug, …) ride
    // along so Automation conditions can match on them.
    let fetched: Record<string, unknown> | null = null;
    const table = event.aggregate_type ? AGGREGATE_TABLE[event.aggregate_type] : null;
    if (table && event.aggregate_id) {
      const { data } = await svc.from(table).select("*")
        .eq("id", event.aggregate_id).eq("org_id", event.org_id)
        .maybeSingle().then((r) => r, () => ({ data: null }));
      if (data) fetched = data as Record<string, unknown>;
    }
    // form.submitted: the aggregate is the form, which has no email —
    // pull contact fields from the lead the submission created so
    // send_email/send_whatsapp workflow actions can actually run.
    let related: Record<string, unknown> | null = null;
    const leadId = event.payload.lead_id;
    if (event.event_type === "form.submitted" &&
        typeof leadId === "string" && leadId) {
      const { data } = await svc.from("leads")
        .select("email, phone, first_name, last_name, company, owner_id")
        .eq("id", leadId).eq("org_id", event.org_id)
        .maybeSingle().then((r) => r, () => ({ data: null }));
      if (data) related = data as Record<string, unknown>;
    }
    let record = workflowRecordFor(event, fetched, related);
    // Custom records: expose module identity + field values so
    // Automation conditions ({field:"module_slug",equals:…}) can match.
    if (event.aggregate_type === "custom_record") {
      record = {
        ...record,
        ...((record.values as Record<string, unknown> | undefined) ?? {}),
        module_slug: event.payload.module_slug,
        module_name: event.payload.module_name,
      };
    }
    await fireWorkflows(svc, event.org_id, def.workflowEvent as WorkflowEvent, record,
      { eventId: event.id, throwOnError: true });
    return { workflow_event: def.workflowEvent };
  }
  if (consumer === "outbound_webhooks") {
    if (!def?.webhookEvent) return { skipped: "no webhook mapping" };
    const delivery = await fireOutboundWebhooks(event.org_id, def.webhookEvent, {
      ...event.payload,
      event_id: event.id,
      correlation_id: event.correlation_id,
    }, { svc });
    // A failed delivery must retry/backoff/dead-letter through the
    // outbox, never be marked done. Receivers that already got it
    // dedupe on event_id / X-YourBizz-Event-Id.
    if (delivery.failed > 0)
      throw new Error(
        `webhook delivery failed for ${delivery.failed}/${delivery.attempted || delivery.failed}: ` +
        delivery.failures.join("; ").slice(0, 400));
    return { webhook_event: def.webhookEvent, delivered: delivery.delivered };
  }
  if (consumer === "timeline") {
    const related = timelineTarget(event);
    if (!related) return { skipped: "no timeline target" };
    const marker = `[event:${event.id}]`;
    const { data: prior } = await svc.from("activities").select("id")
      .eq("org_id", event.org_id).eq("related_type", related.type)
      .eq("related_id", related.id).ilike("body", `%${marker}%`)
      .limit(1).maybeSingle().then((r) => r, () => ({ data: null }));
    if (prior) return { skipped: "already on timeline" };
    const { error } = await svc.from("activities").insert({
      org_id: event.org_id,
      kind: "note",
      subject: timelineSubject(event),
      body: `${timelineSubject(event)} ${marker}`,
      related_type: related.type,
      related_id: related.id,
    }).then((r) => r, () => ({ error: { message: "insert failed" } }));
    if (error) throw new Error(error.message);
    return { related_type: related.type, related_id: related.id };
  }
  return { skipped: `unknown consumer ${consumer}` };
}

function timelineTarget(
  event: EventRow
): { type: string; id: string } | null {
  const allowed = ["lead", "contact", "account", "deal", "case"];
  if (event.aggregate_type && allowed.includes(event.aggregate_type) && event.aggregate_id)
    return { type: event.aggregate_type, id: event.aggregate_id };
  for (const type of allowed) {
    const id = event.payload[`${type}_id`];
    if (typeof id === "string" && id) return { type, id };
  }
  return null;
}

function timelineSubject(event: EventRow): string {
  const p = event.payload;
  switch (event.event_type) {
    case "form.submitted": return `Form submitted${p.form_name ? `: ${p.form_name}` : ""}`;
    case "lead.created": return "Lead created";
    case "lead.qualified": return "Lead qualified — deal + follow-up created";
    case "contact.created": return "Contact created";
    case "deal.created": return `Deal created${p.title ? `: ${p.title}` : ""}`;
    case "quote.created": return "Quote draft created";
    case "quote.accepted": return "Quote accepted";
    case "invoice.created": return `Invoice draft created${p.number ? `: ${p.number}` : ""}`;
    case "case.created": return `Ticket created${p.subject ? `: ${p.subject}` : ""}`;
    case "subscriber.subscribed": return "Subscribed via form (consent recorded)";
    case "booking.created": return "Booking created";
    case "invoice.payment_recorded": return `Payment recorded${p.number ? ` for invoice ${p.number}` : ""}`;
    case "invoice.paid": return `Invoice paid${p.number ? `: ${p.number}` : ""}`;
    case "case.assigned": return "Ticket assigned";
    case "case.status_changed": return `Ticket status → ${String(p.status ?? "").replace(/_/g, " ")}`;
    case "whatsapp.message_sent": return "WhatsApp message sent (consent-checked)";
    case "deal.stage_changed": return `Deal stage → ${String(p.stage ?? "")}`;
    case "deal.won": return "Deal won";
    case "deal.lost": return "Deal lost";
    case "account.created": return "Account created";
    case "lead.updated": return "Lead updated";
    case "contact.updated": return "Contact updated";
    case "account.updated": return "Account updated";
    case "deal.updated": return "Deal updated";
    default: return event.event_type;
  }
}

/**
 * Schedule-trigger producer (Phase 3-C): one schedule.daily /
 * schedule.weekly event per workspace that has an active workflow
 * on that trigger, per IST day (weekly = Monday). Idempotency keys
 * make frequent tick calls safe — Automation fires once a day.
 */
export async function emitScheduleTriggers(
  svc: SupabaseClient, now = new Date(),
): Promise<{ emitted: number; duplicates: number }> {
  const summary = { emitted: 0, duplicates: 0 };
  const { day, weekday } = istCalendar(now);
  const due = ["schedule.daily", "schedule.weekly"]
    .filter((t) => scheduleTriggerDue(t, now));
  for (const trigger of due) {
    const { data: workflows } = await svc.from("workflows")
      .select("org_id").eq("trigger_event", trigger).eq("is_active", true)
      .limit(2000).then((r) => r, () => ({ data: null }));
    const orgIds = [...new Set(
      ((workflows ?? []) as { org_id: string }[]).map((w) => w.org_id))];
    for (const orgId of orgIds) {
      const emitted = await emitAndProcess(svc, {
        orgId, eventType: trigger,
        aggregateType: "organization", aggregateId: orgId,
        idempotencyKey: scheduleTriggerKey(trigger, orgId, day),
        payload: {
          scheduled_day: day, weekday,
          name: trigger === "schedule.weekly" ? "Weekly schedule" : "Daily schedule",
        },
      }).catch(() => null);
      if (emitted?.duplicate) summary.duplicates++;
      else if (emitted) summary.emitted++;
    }
  }
  return summary;
}
