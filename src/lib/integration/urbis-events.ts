/**
 * Urbis generic CRUD → domain events + execute-time permissions.
 *
 * Pure builders so the mapping is unit-tested without a DB. The
 * server action (urbis-actions.ts) emits these via emitSafe — the
 * same outbox path form mapping / Desk / Books use — so a record
 * created, updated or deleted by prompt fires the same workflows,
 * outbound webhooks and timeline entries as the same record made
 * in its own app. Before this, generic Urbis CRUD emitted nothing.
 */
import type { DomainEventInput } from "./events-core.ts";
import {
  permissionError, type AccessLevel, type PermissionContext,
} from "./permissions.ts";

/**
 * Entity → app whose custom-role permission governs it. Keys are
 * the eight stored permission keys where one exists (quotes live
 * under crm, campaigns/sequences/pages/forms under marketing —
 * same mapping as the dashboard nav); automation has no stored
 * key yet, so only an explicit automation=none/view would narrow.
 */
export const ENTITY_APP: Record<string, string> = {
  lead: "crm", contact: "crm", account: "crm", deal: "crm",
  task: "crm", appointment: "crm", quote: "crm", module: "crm",
  invoice: "books", expense: "books",
  ticket: "desk",
  product: "inventory", order: "inventory", supplier: "inventory",
  employee: "people",
  campaign: "marketing", sequence: "marketing",
  page: "marketing", form: "marketing",
  project: "projects",
  workflow: "automation",
};

/** Execute/preview permission error for a generic Urbis entity, or null. */
export function entityPermissionError(
  ctx: PermissionContext, entity: string, need: AccessLevel
): string | null {
  const app = ENTITY_APP[entity];
  if (!app) return null;
  return permissionError(ctx, app, need);
}

/** Entity → (event type, aggregate type) for creates. */
const CREATE_EVENT: Record<string, [string, string]> = {
  lead: ["lead.created", "lead"],
  contact: ["contact.created", "contact"],
  account: ["account.created", "account"],
  deal: ["deal.created", "deal"],
  task: ["task.created", "task"],
  invoice: ["invoice.created", "invoice"],
  ticket: ["case.created", "case"],
  product: ["product.created", "product"],
  employee: ["employee.created", "employee"],
  appointment: ["booking.created", "appointment"],
  campaign: ["campaign.created", "campaign"],
  project: ["project.created", "project"],
  quote: ["quote.created", "quote"],
  expense: ["expense.created", "expense"],
  order: ["order.created", "order"],
  supplier: ["supplier.created", "supplier"],
  sequence: ["sequence.created", "sequence"],
  page: ["page.created", "page"],
  form: ["form.created", "form"],
  module: ["module.created", "custom_module"],
  workflow: ["workflow.created", "workflow"],
};

/** Table → entity, for the create paths that only know their table. */
export const TABLE_ENTITY: Record<string, string> = {
  leads: "lead", contacts: "contact", accounts: "account",
  deals: "deal", tasks: "task", invoices: "invoice", cases: "ticket",
  products: "product", employees: "employee",
  appointments: "appointment", campaigns: "campaign",
  projects: "project", quotes: "quote", expenses: "expense",
  sales_orders: "order", suppliers: "supplier", sequences: "sequence",
  pages: "page", web_forms: "form", custom_modules: "module",
  workflows: "workflow",
};

const cleanFacts = (facts: Record<string, unknown>) => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(facts))
    if (v !== undefined && v !== null && v !== "") out[k] = v;
  return out;
};

export function createEvent(input: {
  orgId: string; actorId: string; entity: string; id: string;
  facts?: Record<string, unknown>;
}): DomainEventInput | null {
  const mapped = CREATE_EVENT[input.entity];
  if (!mapped || !input.id) return null;
  const [eventType, aggregateType] = mapped;
  return {
    orgId: input.orgId, eventType, aggregateType,
    aggregateId: input.id, actorId: input.actorId,
    idempotencyKey: `${eventType.replace(".", "-")}:${input.id}`,
    payload: { source: "urbis", ...cleanFacts(input.facts ?? {}) },
  };
}

export function deleteEvent(input: {
  orgId: string; actorId: string; entity: string; id: string;
  name?: string;
}): DomainEventInput {
  return {
    orgId: input.orgId, eventType: "record.deleted",
    aggregateType: input.entity, aggregateId: input.id,
    actorId: input.actorId,
    payload: cleanFacts({
      source: "urbis", entity: input.entity, name: input.name,
    }),
  };
}

/**
 * Events for a generic update. Lifecycle transitions get their real
 * event (deal won/lost/stage, ticket status, task completed) so
 * workflows/webhooks fire; anything else is `<entity>.updated`.
 * A transition to the value the record already has emits nothing.
 * Invoice mark-paid is handled separately (payment record + events).
 */
export function updateEvents(input: {
  orgId: string; actorId: string; entity: string; id: string;
  before: Record<string, unknown>;
  patch: Record<string, unknown>;
}): DomainEventInput[] {
  const { entity, id, before, patch } = input;
  const base = { orgId: input.orgId, actorId: input.actorId };
  const changed = Object.keys(patch)
    .filter((k) => String(before[k] ?? "") !== String(patch[k] ?? ""));
  if (!changed.length) return [];
  const events: DomainEventInput[] = [];

  if (entity === "deal" && changed.includes("stage")) {
    const stage = String(patch.stage);
    const eventType = /^(won|closed won)$/i.test(stage) ? "deal.won"
      : /^(lost|closed lost)$/i.test(stage) ? "deal.lost"
      : "deal.stage_changed";
    events.push({
      ...base, eventType, aggregateType: "deal", aggregateId: id,
      ...(eventType === "deal.won"
        ? { idempotencyKey: `deal-won:${id}` } : {}),
      payload: {
        source: "urbis", stage,
        previous_stage: before.stage ?? null,
        title: before.title ?? null,
        amount_paise: before.amount_paise ?? null,
        email: before.email ?? undefined,
      },
    });
  } else if (entity === "ticket" && changed.includes("status")) {
    events.push({
      ...base, eventType: "case.status_changed",
      aggregateType: "case", aggregateId: id,
      payload: {
        source: "urbis", status: patch.status,
        previous_status: before.status ?? null,
        contact_id: before.contact_id ?? null,
      },
    });
  } else if (entity === "task" && patch.status === "done" &&
             changed.includes("status")) {
    events.push({
      ...base, eventType: "task.completed",
      aggregateType: "task", aggregateId: id,
      payload: { source: "urbis", title: before.title ?? null },
    });
  }

  const rest = changed.filter((k) =>
    !(entity === "deal" && k === "stage") &&
    !(entity === "ticket" && k === "status") &&
    !(entity === "task" && k === "status"));
  if (rest.length || !events.length) {
    const aggregateType = entity === "ticket" ? "case" : entity;
    const eventType = entity === "ticket"
      ? "case.status_changed" : `${entity}.updated`;
    // case.updated has no def; a ticket priority change rides the
    // status event only when status actually changed (handled
    // above) — otherwise there is no honest event to emit.
    if (entity !== "ticket") {
      events.push({
        ...base, eventType, aggregateType, aggregateId: id,
        payload: {
          source: "urbis",
          changed: rest.length ? rest : changed,
          ...cleanFacts(Object.fromEntries(
            (rest.length ? rest : changed).map((k) => [k, patch[k]]))),
        },
      });
    }
  }
  return events;
}

/**
 * Lead company comes only from an explicit company field (confirm
 * card edit) — never from the city the parser spotted in the
 * prompt. "Create lead Priya in Chennai" used to store
 * company="Chennai".
 */
export function leadCompany(
  fields: Record<string, unknown>
): string | null {
  const company = String(fields.company ?? "").trim();
  return company ? company.slice(0, 160) : null;
}

export interface MarkPaidPlan {
  alreadyPaid: boolean;
  /** Balance still owed, to record as a payment row. */
  remainingPaise: number;
  patch: {
    status: "paid"; amount_paid_paise: number; paid_at: string;
  } | null;
}

/**
 * Mark-paid must look like Books' recordInvoicePayment, not a bare
 * status flip: amount_paid_paise reaches the total and the caller
 * inserts an invoice_payments row for the remaining balance, then
 * emits invoice.payment_recorded + invoice.paid.
 */
export function markPaidPlan(
  invoice: Record<string, unknown>, now: Date = new Date()
): MarkPaidPlan {
  const total = Math.max(0, Number(invoice.total_paise ?? 0));
  const paid = Math.max(0, Number(invoice.amount_paid_paise ?? 0));
  if (invoice.status === "paid" && paid >= total)
    return { alreadyPaid: true, remainingPaise: 0, patch: null };
  return {
    alreadyPaid: false,
    remainingPaise: Math.max(0, total - paid),
    patch: {
      status: "paid",
      amount_paid_paise: total,
      paid_at: now.toISOString(),
    },
  };
}

export function markPaidEvents(input: {
  orgId: string; actorId: string; invoiceId: string;
  totalPaise: number; remainingPaise: number;
}): DomainEventInput[] {
  const base = {
    orgId: input.orgId, actorId: input.actorId,
    aggregateType: "invoice", aggregateId: input.invoiceId,
  };
  const events: DomainEventInput[] = [];
  if (input.remainingPaise > 0)
    events.push({
      ...base, eventType: "invoice.payment_recorded",
      payload: {
        source: "urbis", amount_paise: input.remainingPaise,
        method: "other", status: "paid",
      },
    });
  events.push({
    ...base, eventType: "invoice.paid",
    idempotencyKey: `invoice-paid:${input.invoiceId}`,
    payload: { source: "urbis", total_paise: input.totalPaise },
  });
  return events;
}
