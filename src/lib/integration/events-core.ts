/**
 * Cross-app domain events — pure core (Phase 4, spec §11-12).
 *
 * One event vocabulary for the whole suite. Producers emit an event
 * (domain_events row); each registered consumer gets an event_outbox
 * row and is delivered at-least-once with retries/backoff/dead-letter.
 * Consumers must therefore be idempotent. Payloads stay minimal
 * (ids + small facts); consumers re-fetch records org-scoped.
 *
 * This module is pure so the vocabulary, consumer routing, payload
 * minimisation and retry state machine are unit-tested without a DB.
 * The DB shell is src/lib/integration/events.ts.
 */

export const CROSS_APP_MIGRATION_FILE = "20261219160000_cross_app_events.sql";

/** Consumer names (outbox rows). Handlers live in events.ts. */
export type EventConsumer = "workflows" | "outbound_webhooks" | "timeline";

export interface EventDef {
  schemaVersion: number;
  consumers: EventConsumer[];
  /** Existing Automation trigger this maps to, if any (no duplicate engine). */
  workflowEvent?: string;
  /** Existing outbound-webhook event name, if subscribers may listen. */
  webhookEvent?: "lead.created" | "deal.won" | "invoice.paid" | "form.submitted";
}

export const EVENT_DEFS: Record<string, EventDef> = {
  "form.submitted": {
    schemaVersion: 1,
    consumers: ["outbound_webhooks", "timeline"],
    webhookEvent: "form.submitted",
  },
  "lead.created": {
    schemaVersion: 1,
    consumers: ["workflows", "outbound_webhooks", "timeline"],
    workflowEvent: "lead.created",
    webhookEvent: "lead.created",
  },
  "lead.qualified": { schemaVersion: 1, consumers: ["timeline"] },
  "contact.created": { schemaVersion: 1, consumers: ["timeline"] },
  "deal.created": {
    schemaVersion: 1,
    consumers: ["workflows", "timeline"],
    workflowEvent: "deal.created",
  },
  "task.created": { schemaVersion: 1, consumers: [] },
  "quote.created": { schemaVersion: 1, consumers: ["timeline"] },
  "quote.accepted": { schemaVersion: 1, consumers: ["timeline"] },
  "invoice.created": { schemaVersion: 1, consumers: ["timeline"] },
  "case.created": {
    schemaVersion: 1,
    consumers: ["workflows", "timeline"],
    workflowEvent: "case.created",
  },
  "subscriber.subscribed": { schemaVersion: 1, consumers: ["timeline"] },
  "booking.created": { schemaVersion: 1, consumers: [] },
  // Phase 5 custom apps: live custom-module records (never test/sample).
  "custom_record.created": {
    schemaVersion: 1,
    consumers: ["workflows", "timeline"],
    workflowEvent: "custom_record.created",
  },
  "custom_record.updated": {
    schemaVersion: 1,
    consumers: ["workflows"],
    workflowEvent: "custom_record.updated",
  },
  // Phase 6 Do/Insights breadth. Campaign signup already emits
  // subscriber.subscribed (Phase 4 form target); ticket creation
  // already emits case.created — these extend the same outbox.
  "pos.order_settled": {
    schemaVersion: 1,
    consumers: ["workflows"],
    workflowEvent: "pos.order_settled",
  },
  "inventory.low_stock": {
    schemaVersion: 1,
    consumers: ["workflows"],
    workflowEvent: "inventory.low_stock",
  },
  "inventory.po_draft_created": { schemaVersion: 1, consumers: [] },
  "invoice.payment_recorded": {
    schemaVersion: 1,
    consumers: ["workflows", "timeline"],
    workflowEvent: "invoice.payment_recorded",
  },
  "invoice.paid": {
    schemaVersion: 1,
    consumers: ["workflows", "outbound_webhooks", "timeline"],
    workflowEvent: "invoice.paid",
    webhookEvent: "invoice.paid",
  },
  "case.assigned": {
    schemaVersion: 1,
    consumers: ["workflows", "timeline"],
    workflowEvent: "case.assigned",
  },
  "case.status_changed": {
    schemaVersion: 1,
    consumers: ["workflows", "timeline"],
    workflowEvent: "case.status_changed",
  },
  "campaign.sent": {
    schemaVersion: 1,
    consumers: ["workflows"],
    workflowEvent: "campaign.sent",
  },
  "whatsapp.message_sent": {
    schemaVersion: 1,
    consumers: ["timeline"],
  },
  "project.task_created": { schemaVersion: 1, consumers: [] },
  "project.milestone_created": { schemaVersion: 1, consumers: [] },
};

export const isKnownEvent = (type: string) => type in EVENT_DEFS;

export interface DomainEventInput {
  orgId: string;
  eventType: string;
  aggregateType?: string | null;
  aggregateId?: string | null;
  actorId?: string | null;
  correlationId?: string | null;
  causationId?: string | null;
  idempotencyKey?: string | null;
  payload?: Record<string, unknown>;
}

const SENSITIVE_KEY =
  /(password|secret|token|api[_-]?key|authorization|cookie|otp|pin\b|card|cvv)/i;
const MAX_PAYLOAD_KEYS = 24;
const MAX_STRING = 300;

/**
 * Minimal, safe payload: drop secret-looking keys at any depth, cap
 * string length / key count, drop functions/undefined. Event payloads
 * reach webhook receivers and run logs, so they never carry secrets
 * or bulk personal data.
 */
export function minimizePayload(
  payload: Record<string, unknown> | undefined
): Record<string, unknown> {
  if (!payload || typeof payload !== "object") return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload).slice(0, MAX_PAYLOAD_KEYS)) {
    if (SENSITIVE_KEY.test(key)) continue;
    out[key] = minimizeValue(value, 0);
  }
  return out;
}

function minimizeValue(value: unknown, depth: number): unknown {
  if (value == null || typeof value === "number" || typeof value === "boolean")
    return value;
  if (typeof value === "string") return value.slice(0, MAX_STRING);
  if (Array.isArray(value))
    return depth >= 2 ? [] : value.slice(0, 10).map((v) => minimizeValue(v, depth + 1));
  if (typeof value === "object") {
    if (depth >= 2) return {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 12)) {
      if (SENSITIVE_KEY.test(k)) continue;
      out[k] = minimizeValue(v, depth + 1);
    }
    return out;
  }
  return null;
}

/** Row shape for domain_events (ids/timestamps default in Postgres). */
export function buildEventRow(input: DomainEventInput) {
  const def = EVENT_DEFS[input.eventType];
  if (!def) throw new Error(`Unknown domain event: ${input.eventType}`);
  if (!input.orgId) throw new Error("Domain event requires a workspace id");
  return {
    org_id: input.orgId,
    event_type: input.eventType,
    schema_version: def.schemaVersion,
    aggregate_type: input.aggregateType ?? null,
    aggregate_id: input.aggregateId ?? null,
    actor_id: input.actorId ?? null,
    ...(input.correlationId ? { correlation_id: input.correlationId } : {}),
    causation_id: input.causationId ?? null,
    idempotency_key: input.idempotencyKey?.slice(0, 200) ?? null,
    payload: minimizePayload(input.payload),
  };
}

/** Outbox rows for a persisted event: one per registered consumer. */
export function buildOutboxRows(event: {
  id: string;
  org_id: string;
  event_type: string;
}) {
  const def = EVENT_DEFS[event.event_type];
  if (!def) return [];
  return def.consumers.map((consumer) => ({
    org_id: event.org_id,
    event_id: event.id,
    consumer,
    status: "pending",
    max_attempts: 5,
  }));
}

/** Exponential backoff with a ceiling: 1m, 2m, 4m, 8m, … max 1h. */
export function backoffMs(attempt: number): number {
  const n = Math.max(1, Math.floor(attempt));
  return Math.min(60 * 60 * 1000, 60 * 1000 * 2 ** (n - 1));
}

export type OutboxStatus = "pending" | "processing" | "done" | "failed" | "dead";

/**
 * Delivery outcome → next outbox state. `attempts` is the count after
 * this try. Failure before max_attempts schedules a retry; at the cap
 * the row dead-letters (stays visible, never silently dropped).
 */
export function nextOutboxState(input: {
  ok: boolean;
  attempts: number;
  maxAttempts: number;
  now: Date;
  error?: string;
}): { status: OutboxStatus; next_attempt_at: string; last_error: string | null } {
  if (input.ok)
    return {
      status: "done",
      next_attempt_at: input.now.toISOString(),
      last_error: null,
    };
  const error = (input.error ?? "consumer failed").slice(0, 500);
  if (input.attempts >= input.maxAttempts)
    return { status: "dead", next_attempt_at: input.now.toISOString(), last_error: error };
  return {
    status: "failed",
    next_attempt_at: new Date(input.now.getTime() + backoffMs(input.attempts)).toISOString(),
    last_error: error,
  };
}

/** A processing row whose lock is older than this is reclaimable. */
export const OUTBOX_LOCK_STALE_MS = 10 * 60 * 1000;

export function isClaimable(
  row: { status: string; next_attempt_at: string; locked_at?: string | null },
  now: Date
): boolean {
  if (row.status === "pending" || row.status === "failed")
    return new Date(row.next_attempt_at).getTime() <= now.getTime();
  if (row.status === "processing" && row.locked_at)
    return now.getTime() - new Date(row.locked_at).getTime() > OUTBOX_LOCK_STALE_MS;
  return false;
}
