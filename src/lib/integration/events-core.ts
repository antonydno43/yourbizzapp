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
  webhookEvent?: "lead.created" | "deal.won" | "invoice.paid" | "form.submitted"
    | "custom_record.created" | "custom_record.updated" | "custom_record.deleted";
}

export const EVENT_DEFS: Record<string, EventDef> = {
  "form.submitted": {
    schemaVersion: 1,
    consumers: ["workflows", "outbound_webhooks", "timeline"],
    workflowEvent: "form.submitted",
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
  "subscriber.subscribed": {
    schemaVersion: 1,
    consumers: ["workflows", "timeline"],
    workflowEvent: "subscriber.subscribed",
  },
  "booking.created": {
    schemaVersion: 1,
    consumers: ["workflows"],
    workflowEvent: "booking.created",
  },
  // Phase 5 custom apps: live custom-module records (never test/sample).
  "custom_record.created": {
    schemaVersion: 1,
    consumers: ["workflows", "outbound_webhooks", "timeline"],
    workflowEvent: "custom_record.created",
    webhookEvent: "custom_record.created",
  },
  "custom_record.updated": {
    schemaVersion: 1,
    consumers: ["workflows", "outbound_webhooks"],
    workflowEvent: "custom_record.updated",
    webhookEvent: "custom_record.updated",
  },
  "custom_record.deleted": {
    schemaVersion: 1,
    consumers: ["workflows", "outbound_webhooks"],
    workflowEvent: "custom_record.deleted",
    webhookEvent: "custom_record.deleted",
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
  // Schedule triggers (Phase 3-C): produced by cron/tick once per
  // org per IST day (weekly = Mondays), idempotency-keyed.
  "schedule.daily": {
    schemaVersion: 1, consumers: ["workflows"],
    workflowEvent: "schedule.daily",
  },
  "schedule.weekly": {
    schemaVersion: 1, consumers: ["workflows"],
    workflowEvent: "schedule.weekly",
  },
  "whatsapp.message_sent": {
    schemaVersion: 1,
    consumers: ["timeline"],
  },
  "project.task_created": { schemaVersion: 1, consumers: [] },
  "project.milestone_created": { schemaVersion: 1, consumers: [] },
  // Deal lifecycle: previously fired inline only (moveDealStage), so
  // Urbis stage moves produced no workflow/webhook/timeline at all.
  "deal.stage_changed": {
    schemaVersion: 1,
    consumers: ["workflows", "timeline"],
    workflowEvent: "deal.stage_changed",
  },
  "deal.won": {
    schemaVersion: 1,
    consumers: ["workflows", "outbound_webhooks", "timeline"],
    workflowEvent: "deal.won",
    webhookEvent: "deal.won",
  },
  "deal.lost": {
    schemaVersion: 1,
    consumers: ["workflows", "timeline"],
    workflowEvent: "deal.lost",
  },
  // Online (page-flow) POS order placed — not settled: payment may
  // still be pending, so pos.order_settled would be a false claim.
  "pos.order_created": {
    schemaVersion: 1,
    consumers: ["workflows"],
    workflowEvent: "pos.order_created",
  },
  // Generic Urbis CRUD vocabulary. Every entity Urbis can create /
  // update / delete emits the same event shape as the app doors;
  // consumers:[] still persists the domain_events audit row.
  "account.created": { schemaVersion: 1, consumers: ["timeline"] },
  "product.created": { schemaVersion: 1, consumers: [] },
  "employee.created": { schemaVersion: 1, consumers: [] },
  "campaign.created": { schemaVersion: 1, consumers: [] },
  "project.created": { schemaVersion: 1, consumers: [] },
  "expense.created": { schemaVersion: 1, consumers: [] },
  "order.created": { schemaVersion: 1, consumers: [] },
  "supplier.created": { schemaVersion: 1, consumers: [] },
  "sequence.created": { schemaVersion: 1, consumers: [] },
  "page.created": { schemaVersion: 1, consumers: [] },
  "form.created": { schemaVersion: 1, consumers: [] },
  "module.created": { schemaVersion: 1, consumers: [] },
  "workflow.created": { schemaVersion: 1, consumers: [] },
  "task.completed": { schemaVersion: 1, consumers: [] },
  "lead.updated": { schemaVersion: 1, consumers: ["timeline"] },
  "contact.updated": { schemaVersion: 1, consumers: ["timeline"] },
  "account.updated": { schemaVersion: 1, consumers: ["timeline"] },
  "deal.updated": { schemaVersion: 1, consumers: ["timeline"] },
  "task.updated": { schemaVersion: 1, consumers: [] },
  "invoice.updated": { schemaVersion: 1, consumers: [] },
  "product.updated": { schemaVersion: 1, consumers: [] },
  "employee.updated": { schemaVersion: 1, consumers: [] },
  "appointment.updated": { schemaVersion: 1, consumers: [] },
  "campaign.updated": { schemaVersion: 1, consumers: [] },
  "project.updated": { schemaVersion: 1, consumers: [] },
  "quote.updated": { schemaVersion: 1, consumers: [] },
  "expense.updated": { schemaVersion: 1, consumers: [] },
  "order.updated": { schemaVersion: 1, consumers: [] },
  "supplier.updated": { schemaVersion: 1, consumers: [] },
  "sequence.updated": { schemaVersion: 1, consumers: [] },
  // One delete event for every entity (payload carries entity+name);
  // no workflow trigger exists for deletes, and a timeline row on a
  // deleted record would be an orphan, so audit-row only.
  "record.deleted": { schemaVersion: 1, consumers: [] },
  // Schedule producers (Phase 4): emitted by the daily cron, deduped
  // per record per IST day via idempotency key (leave: once ever).
  "task.overdue": {
    schemaVersion: 1,
    consumers: ["workflows"],
    workflowEvent: "task.overdue",
  },
  "invoice.overdue": {
    schemaVersion: 1,
    consumers: ["workflows"],
    workflowEvent: "invoice.overdue",
  },
  "leave.requested": {
    schemaVersion: 1,
    consumers: ["workflows"],
    workflowEvent: "leave.requested",
  },
};

/**
 * Automation triggers that actually have a producer. The Automation
 * UI offers exactly these; anything else would create a workflow
 * that can never fire. task.overdue / invoice.overdue /
 * leave.requested are produced by the daily cron (Phase 4).
 */
export const WORKFLOW_TRIGGERS = [
  "lead.created",
  "deal.created",
  "deal.stage_changed",
  "deal.won",
  "deal.lost",
  "case.created",
  "form.submitted",
  "custom_record.created",
  "custom_record.updated",
  "custom_record.deleted",
  "pos.order_created",
  "pos.order_settled",
  "inventory.low_stock",
  "invoice.payment_recorded",
  "invoice.paid",
  "case.assigned",
  "case.status_changed",
  "campaign.sent",
  "booking.created",
  "subscriber.subscribed",
  "task.overdue",
  "invoice.overdue",
  "leave.requested",
  "schedule.daily",
  "schedule.weekly",
] as const;

/** Triggers with no producer anywhere — never offer or create these. */
export const DEAD_WORKFLOW_TRIGGERS = [] as const;

/**
 * Idempotency key for a schedule-produced event: one firing per
 * record per IST day, however often cron runs that day. Leave
 * requests are once-ever (no day suffix) — a request is made once.
 */
export function scheduleIdempotencyKey(
  eventType: "task.overdue" | "invoice.overdue" | "leave.requested",
  aggregateId: string,
  istDay: string
): string {
  const base = `${eventType.replace(".", "-")}:${aggregateId}`;
  return eventType === "leave.requested" ? base : `${base}:${istDay}`;
}

export function isDeadWorkflowTrigger(trigger: string): boolean {
  return (DEAD_WORKFLOW_TRIGGERS as readonly string[]).includes(trigger);
}

export function deadWorkflowTriggerError(trigger: string): string | null {
  if (!isDeadWorkflowTrigger(trigger)) return null;
  return `A workflow on “${trigger}” would never fire — nothing in YourBizz emits that event yet, so I have not created it. ` +
    `Use a live trigger instead (e.g. invoice.paid, lead.created, form.submitted), or set a follow-up task from Books/Tasks.`;
}

/**
 * Record handed to Automation for an event: payload facts first, the
 * re-fetched aggregate row overrides them, and a related record
 * (e.g. the lead a form submission created) only fills contact
 * fields the aggregate lacks — so send_email/send_whatsapp actions
 * on form.submitted have an address, exactly like lead.created.
 */
export function workflowRecordFor(
  event: { aggregate_id: string | null; payload: Record<string, unknown> },
  fetched: Record<string, unknown> | null,
  related?: Record<string, unknown> | null
): Record<string, unknown> {
  const record: Record<string, unknown> = {
    ...(related
      ? {
          email: related.email ?? undefined,
          phone: related.phone ?? undefined,
          first_name: related.first_name ?? undefined,
          last_name: related.last_name ?? undefined,
          company: related.company ?? undefined,
          owner_id: related.owner_id ?? undefined,
        }
      : {}),
    ...event.payload,
    ...(fetched ?? {}),
    id: event.aggregate_id,
  };
  for (const k of Object.keys(record))
    if (record[k] === undefined) delete record[k];
  return record;
}

export const isKnownEvent = (type: string) => type in EVENT_DEFS;

/**
 * Page/form attribution facts for an event payload (Phase 3): flat
 * snake_case keys so Automation conditions ({field:"page_id",…} /
 * {field:"utm_source",…}) can match them — nested objects cannot be
 * matched by the workflow engine. Only present, non-empty values are
 * included; unknown attribution is omitted, never faked as nulls the
 * condition matcher would compare against.
 */
export function attributionPayload(input: {
  pageId?: string | null;
  formId?: string | null;
  submissionId?: string | null;
  utm?: Record<string, string | null | undefined> | null;
}): Record<string, string> {
  const out: Record<string, string> = {};
  const put = (key: string, value: unknown) => {
    if (typeof value === "string" && value.trim())
      out[key] = value.trim().slice(0, 200);
  };
  put("page_id", input.pageId);
  put("form_id", input.formId);
  put("submission_id", input.submissionId);
  const utm = input.utm ?? {};
  for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"])
    put(k, utm[k]);
  return out;
}

/** Default idempotency key for a once-per-record created event. */
export function createdIdempotencyKey(eventType: string, aggregateId: string): string {
  return `${eventType.replace(".", "-")}:${aggregateId}`;
}

/**
 * Deal stage move → event type. Explicit stage-row flags win; the
 * stage NAME is only a fallback when no stage row exists (a custom
 * pipeline stage literally named "Won" with is_closed_won=false is
 * not a win).
 */
export function dealStageEventType(input: {
  stage: string;
  isClosedWon?: boolean | null;
  isClosedLost?: boolean | null;
}): "deal.won" | "deal.lost" | "deal.stage_changed" {
  if (input.isClosedWon === true) return "deal.won";
  if (input.isClosedLost === true) return "deal.lost";
  if (input.isClosedWon == null && input.isClosedLost == null) {
    if (/^(won|closed won)$/i.test(input.stage.trim())) return "deal.won";
    if (/^(lost|closed lost)$/i.test(input.stage.trim())) return "deal.lost";
  }
  return "deal.stage_changed";
}

/**
 * CSV import event cap: firing lead.created workflows/webhooks for a
 * 2,000-row import would send 2,000 welcome messages. Events fire
 * for at most this many imported records per import; the import
 * banner must say so honestly when the cap bites.
 */
export const IMPORT_EVENT_CAP = 100;

export function planImportEvents<T>(rows: T[], cap = IMPORT_EVENT_CAP): {
  emit: T[]; cappedCount: number;
} {
  const emit = rows.slice(0, Math.max(0, cap));
  return { emit, cappedCount: rows.length - emit.length };
}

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
  /(password|secret|token|api[_-]?key|authorization|cookie|otp|pin\b|card|cvv|credential|(^|[_-])(auth|session|private)([_-]|$))/i;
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

/** Empty/blank optional ids become null — an empty-string
 *  idempotency key would collide on the unique (org_id,
 *  idempotency_key) index across unrelated events, and an
 *  empty-string uuid column value fails the whole insert. */
const blankToNull = (v: string | null | undefined): string | null => {
  const t = typeof v === "string" ? v.trim() : "";
  return t ? t : null;
};

/** Row shape for domain_events (ids/timestamps default in Postgres). */
export function buildEventRow(input: DomainEventInput) {
  const def = EVENT_DEFS[input.eventType];
  if (!def) throw new Error(`Unknown domain event: ${input.eventType}`);
  if (!input.orgId) throw new Error("Domain event requires a workspace id");
  const correlationId = blankToNull(input.correlationId);
  return {
    org_id: input.orgId,
    event_type: input.eventType,
    schema_version: def.schemaVersion,
    aggregate_type: blankToNull(input.aggregateType),
    aggregate_id: blankToNull(input.aggregateId),
    actor_id: blankToNull(input.actorId),
    ...(correlationId ? { correlation_id: correlationId } : {}),
    causation_id: blankToNull(input.causationId),
    idempotency_key: blankToNull(input.idempotencyKey)?.slice(0, 200) ?? null,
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
  if (row.status === "processing") {
    // The claim update always stamps locked_at atomically, so a
    // processing row without one is stranded (manual edit / partial
    // write) and must be reclaimable, not stuck forever.
    if (!row.locked_at) return true;
    return now.getTime() - new Date(row.locked_at).getTime() > OUTBOX_LOCK_STALE_MS;
  }
  return false;
}

/** IST calendar facts for schedule producers (UTC+5:30, no DST). */
export function istCalendar(now = new Date()): {
  day: string; weekday: number; // 0=Sunday … 1=Monday
} {
  const ist = new Date(now.getTime() + 330 * 60000);
  return {
    day: ist.toISOString().slice(0, 10),
    weekday: ist.getUTCDay(),
  };
}

/** Is a schedule trigger due on this IST day? Weekly = Monday. */
export function scheduleTriggerDue(
  trigger: string, now = new Date(),
): boolean {
  if (trigger === "schedule.daily") return true;
  if (trigger === "schedule.weekly") return istCalendar(now).weekday === 1;
  return false;
}

export function scheduleTriggerKey(
  trigger: string, orgId: string, istDay: string,
): string {
  return `${trigger.replace(".", "-")}:${orgId}:${istDay}`;
}
