/**
 * CRM lifecycle canonical linking (Phase 2-A).
 *
 * Root causes this closes (docs/audit/crm-sales.md R4/R7, S3/S4, T4/T5):
 * - invoices/quotes/cases carried contact_id/account_id columns but
 *   several creation doors left them null (free-typed customer_email
 *   only), appointments/POS/deals had no lead/account link at all, and
 *   qualify traced lead→deal through deals.source = 'lead:<id>' text.
 * - Cadence enrollment was free-typed email: lead_id/contact_id were
 *   never set, so a reply could not stop the sequence and cadence
 *   mail never appeared on the record timeline.
 * - Lead conversion left notes/activities/tasks/enrollments on the
 *   lead, so the new contact/deal started with an empty history.
 *
 * The database half (migration 20261223231000) adds the missing FK
 * columns, backfills by email/phone *within the same org*, and a
 * BEFORE INSERT/UPDATE trigger fills null links at every creation
 * door (UI, Urbis, workflows, API, public forms) — no door can
 * forget. This module is the code half: the same resolution for
 * pre-migration workspaces, stop-on-reply, and conversion history
 * preservation. Explicit links always win; resolution only fills
 * nulls and only ever matches inside the caller's org.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

type Row = Record<string, unknown>;

/* ---------------- pure helpers (regression-tested) ---------------- */

export function normalizeEmail(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

/** Last-10-digits phone key: +91 98765 43210 ≡ 9876543210. */
export function phoneSuffix(value: unknown): string {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits.length >= 7 ? digits.slice(-10) : "";
}

/** Escape a literal for PostgREST ilike (exact-match pattern). */
export function likeExact(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

export interface CustomerLink {
  contactId: string | null;
  accountId: string | null;
  leadId: string | null;
}

export const EMPTY_LINK: CustomerLink = {
  contactId: null, accountId: null, leadId: null,
};

/**
 * Decide the canonical link from candidate rows already fetched
 * org-scoped. Pure so the matching rules are testable without a DB:
 * email exact (case-insensitive) beats phone suffix; a converted
 * lead contributes its contact/account; the contact's account fills
 * a missing account; explicit ids are never overridden here (the
 * caller merges with explicit-first).
 */
export function decideCustomerLink(input: {
  email?: string | null;
  phone?: string | null;
  contacts?: Row[];
  leads?: Row[];
}): CustomerLink {
  const email = normalizeEmail(input.email);
  const suffix = phoneSuffix(input.phone);
  const byEmail = (rows: Row[]) =>
    email
      ? rows.find((r) => normalizeEmail(r.email) === email) ?? null
      : null;
  const byPhone = (rows: Row[]) =>
    suffix
      ? rows.find((r) => phoneSuffix(r.phone) === suffix) ?? null
      : null;

  const contacts = input.contacts ?? [];
  const leads = input.leads ?? [];
  const lead = byEmail(leads) ?? byPhone(leads);
  let contact = byEmail(contacts) ?? byPhone(contacts);
  // A converted lead IS this contact — reuse, never duplicate.
  if (!contact && lead?.converted_contact_id) {
    contact =
      contacts.find((c) => c.id === lead.converted_contact_id) ??
      ({ id: lead.converted_contact_id, account_id: lead.converted_account_id ?? null } as Row);
  }
  const accountId =
    (contact?.account_id as string | null) ??
    (lead?.converted_account_id as string | null) ??
    null;
  return {
    contactId: (contact?.id as string | null) ?? null,
    accountId: accountId ?? null,
    leadId: (lead?.id as string | null) ?? null,
  };
}

/** Explicit form/API ids win; resolved values only fill nulls. */
export function mergeCustomerLink(
  explicit: Partial<CustomerLink>,
  resolved: CustomerLink,
): CustomerLink {
  return {
    contactId: explicit.contactId || resolved.contactId,
    accountId: explicit.accountId || resolved.accountId,
    leadId: explicit.leadId || resolved.leadId,
  };
}

export type ReplyChannel = "email" | "whatsapp";

/** Patch written when a reply stops a cadence enrollment. */
export function cadenceStopPatch(channel: ReplyChannel, now = new Date()) {
  return {
    status: "stopped",
    stopped_at: now.toISOString(),
    stop_reason: channel === "email" ? "replied_email" : "replied_whatsapp",
  };
}

/** Human label for an enrollment status + stop reason (UI + tests). */
export function enrollmentStatusLabel(row: {
  status?: string | null;
  stop_reason?: string | null;
}): string {
  if (row.status === "stopped") {
    if (row.stop_reason === "replied_email") return "Stopped — they replied by email";
    if (row.stop_reason === "replied_whatsapp") return "Stopped — they replied on WhatsApp";
    if (row.stop_reason === "manual") return "Stopped manually";
    return "Stopped";
  }
  return String(row.status ?? "active");
}

/* ---------------- lifecycle trace (pure assembly) ---------------- */

export interface TraceStep {
  key: string;
  label: string;
  detail: string;
  href: string | null;
  at: string | null;
  done: boolean;
}

const inr = (paise: unknown) =>
  `₹${(Number(paise ?? 0) / 100).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;

/**
 * Lead → qualify → deal → follow-up → quote → invoice → payment as
 * one traceable chain. Every present record links to its page;
 * missing stages are shown as pending, never invented.
 */
export function buildLifecycleTrace(input: {
  lead?: Row | null;
  contact?: Row | null;
  deals?: Row[];
  followUps?: Row[];
  quotes?: Row[];
  invoices?: Row[];
  payments?: Row[];
}): TraceStep[] {
  const steps: TraceStep[] = [];
  const lead = input.lead ?? null;
  const contact = input.contact ?? null;
  if (lead) {
    steps.push({
      key: "lead",
      label: `Lead — ${lead.first_name ?? ""} ${lead.last_name ?? ""}`.trim(),
      detail: `${lead.status ?? "new"}${lead.source ? ` · via ${lead.source}` : ""}`,
      href: `/dashboard/leads/${lead.id}`,
      at: (lead.created_at as string) ?? null,
      done: true,
    });
    const qualified = ["qualified", "converted"].includes(String(lead.status));
    steps.push({
      key: "qualify",
      label: qualified ? "Qualified" : "Qualify",
      detail: lead.status === "converted"
        ? "Converted to contact" + (contact ? ` — ${contact.first_name ?? ""} ${contact.last_name ?? ""}`.trimEnd() : "")
        : qualified ? "Marked qualified" : "Not qualified yet",
      href: contact ? `/dashboard/contacts/${contact.id}` : `/dashboard/leads/${lead.id}`,
      at: null,
      done: qualified,
    });
  } else if (contact) {
    steps.push({
      key: "contact",
      label: `Contact — ${contact.first_name ?? ""} ${contact.last_name ?? ""}`.trim(),
      detail: String(contact.lifecycle_stage ?? "lead"),
      href: `/dashboard/contacts/${contact.id}`,
      at: (contact.created_at as string) ?? null,
      done: true,
    });
  }
  for (const deal of input.deals ?? []) {
    steps.push({
      key: `deal-${deal.id}`,
      label: `Deal — ${deal.title}`,
      detail: `${deal.stage} · ${inr(deal.amount_paise)}`,
      href: `/dashboard/deals/${deal.id}`,
      at: (deal.created_at as string) ?? null,
      done: true,
    });
  }
  if (!(input.deals?.length)) {
    steps.push({
      key: "deal", label: "Deal", detail: "No deal yet",
      href: null, at: null, done: false,
    });
  }
  const openFollowUps = (input.followUps ?? []).filter(
    (t) => !["done", "cancelled"].includes(String(t.status ?? "open")));
  const doneFollowUps = (input.followUps ?? []).length - openFollowUps.length;
  steps.push({
    key: "follow-up",
    label: "Follow-up",
    detail: (input.followUps?.length)
      ? `${openFollowUps.length} open · ${doneFollowUps} done — ${String((openFollowUps[0] ?? input.followUps[0]).title ?? "")}`
      : "No follow-up task yet",
    href: input.followUps?.length ? "/dashboard/tasks" : null,
    at: (input.followUps?.[0]?.due_at as string) ?? null,
    done: doneFollowUps > 0 && openFollowUps.length === 0,
  });
  for (const quote of input.quotes ?? []) {
    steps.push({
      key: `quote-${quote.id}`,
      label: "Quote",
      detail: `${quote.status}${Number(quote.total_paise) > 0 ? ` · ${inr(quote.total_paise)}` : ""}`,
      href: `/dashboard/quotes/${quote.id}`,
      at: (quote.created_at as string) ?? null,
      done: quote.status === "accepted",
    });
  }
  if (!(input.quotes?.length)) {
    steps.push({
      key: "quote", label: "Quote", detail: "No quote yet",
      href: null, at: null, done: false,
    });
  }
  for (const invoice of input.invoices ?? []) {
    steps.push({
      key: `invoice-${invoice.id}`,
      label: `Invoice ${invoice.number ?? ""}`.trim(),
      detail: `${invoice.status} · ${inr(invoice.total_paise)}` +
        (Number(invoice.amount_paid_paise) > 0
          ? ` · paid ${inr(invoice.amount_paid_paise)}` : ""),
      href: `/dashboard/books/${invoice.id}`,
      at: (invoice.created_at as string) ?? null,
      done: invoice.status === "paid",
    });
  }
  if (!(input.invoices?.length)) {
    steps.push({
      key: "invoice", label: "Invoice", detail: "No invoice yet",
      href: null, at: null, done: false,
    });
  }
  const payments = input.payments ?? [];
  const paidPaise = payments.reduce(
    (sum, p) => sum + Number(p.amount_paise ?? 0), 0);
  const invoicePaid = (input.invoices ?? []).reduce(
    (sum, i) => sum + Number(i.amount_paid_paise ?? 0), 0);
  steps.push({
    key: "payment",
    label: "Payment",
    detail: payments.length
      ? `${payments.length} payment(s) · ${inr(paidPaise)} received`
      : invoicePaid > 0
        ? `${inr(invoicePaid)} recorded on invoice(s)`
        : "No payment yet",
    href: input.invoices?.[0] ? `/dashboard/books/${input.invoices[0].id}` : null,
    at: (payments[0]?.created_at as string) ??
      ((input.invoices ?? []).find((i) => i.paid_at)?.paid_at as string) ?? null,
    done: paidPaise > 0 || invoicePaid > 0,
  });
  return steps;
}

/* ---------------- DB resolution (org-scoped) ---------------- */

async function fetchCandidates(
  client: SupabaseClient, table: "contacts" | "leads",
  orgId: string, email: string, suffix: string,
): Promise<Row[]> {
  const cols = table === "contacts"
    ? "id, email, phone, account_id"
    : "id, email, phone, converted_contact_id, converted_account_id";
  const found = new Map<string, Row>();
  if (email) {
    const { data } = await client.from(table).select(cols)
      .eq("org_id", orgId).ilike("email", likeExact(email)).limit(5)
      .then((r) => r, () => ({ data: null }));
    for (const row of (data ?? []) as unknown as Row[]) found.set(String(row.id), row);
  }
  if (suffix && found.size === 0) {
    const { data } = await client.from(table).select(cols)
      .eq("org_id", orgId).ilike("phone", `%${suffix}%`).limit(10)
      .then((r) => r, () => ({ data: null }));
    for (const row of (data ?? []) as unknown as Row[]) found.set(String(row.id), row);
  }
  return [...found.values()];
}

/**
 * Resolve the canonical contact/account/lead for a customer identity
 * inside one org. Explicit ids are validated against the org (a
 * forged cross-org id is dropped, never linked); missing pieces are
 * filled by email, then phone suffix. Never creates records.
 */
export async function resolveCustomerLink(
  client: SupabaseClient,
  orgId: string,
  input: {
    email?: string | null;
    phone?: string | null;
    contactId?: string | null;
    accountId?: string | null;
    leadId?: string | null;
  },
): Promise<CustomerLink> {
  const email = normalizeEmail(input.email);
  const suffix = phoneSuffix(input.phone);
  const explicit: CustomerLink = { ...EMPTY_LINK };

  if (input.contactId) {
    const { data } = await client.from("contacts")
      .select("id, account_id, email, phone")
      .eq("id", input.contactId).eq("org_id", orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (data) {
      explicit.contactId = String((data as Row).id);
      explicit.accountId = ((data as Row).account_id as string) ?? null;
    }
  }
  if (input.accountId) {
    const { data } = await client.from("accounts").select("id")
      .eq("id", input.accountId).eq("org_id", orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (data) explicit.accountId = String((data as Row).id);
  }
  if (input.leadId) {
    const { data } = await client.from("leads")
      .select("id, converted_contact_id, converted_account_id")
      .eq("id", input.leadId).eq("org_id", orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (data) {
      explicit.leadId = String((data as Row).id);
      explicit.contactId ??=
        ((data as Row).converted_contact_id as string) ?? null;
      explicit.accountId ??=
        ((data as Row).converted_account_id as string) ?? null;
    }
  }
  if (explicit.contactId && explicit.accountId && explicit.leadId)
    return explicit;
  if (!email && !suffix) return explicit;

  const [contacts, leads] = await Promise.all([
    fetchCandidates(client, "contacts", orgId, email, suffix),
    fetchCandidates(client, "leads", orgId, email, suffix),
  ]);
  return mergeCustomerLink(
    explicit, decideCustomerLink({ email, phone: input.phone, contacts, leads }));
}

/* ---------------- cadence stop-on-reply ---------------- */

/**
 * A reply (inbound email or WhatsApp) stops every live cadence
 * enrollment for that person in the org — matched by enrollment FK
 * (lead/contact) or by enrollment email. Completed/unsubscribed
 * rows are untouched; paused rows stop too (a reply ends the
 * cadence, it does not wait for a resume). Pre-migration fallback:
 * status 'paused' (the old check has no 'stopped'), so the sending
 * cron — which only sends 'active' — still never mails them again.
 * Returns how many enrollments were stopped.
 */
export async function stopCadencesOnReply(
  client: SupabaseClient,
  input: {
    orgId: string;
    channel: ReplyChannel;
    email?: string | null;
    leadId?: string | null;
    contactId?: string | null;
  },
): Promise<number> {
  const email = normalizeEmail(input.email);
  if (!email && !input.leadId && !input.contactId) return 0;
  const patch = cadenceStopPatch(input.channel);

  const applyTo = async (
    column: "lead_id" | "contact_id" | "email", value: string,
  ): Promise<number> => {
    const run = (p: Record<string, unknown>) =>
      client.from("sequence_enrollments").update(p)
        .eq("org_id", input.orgId).eq(column, value)
        .in("status", ["active", "paused"]).select("id")
        .then((r) => r, () => ({ data: null, error: { message: "x" } }));
    let result = await run(patch);
    if (result.error) {
      // Pre-migration: no stopped status/columns yet.
      result = await run({ status: "paused" });
    }
    return result.data?.length ?? 0;
  };

  let stopped = 0;
  // FK matches first, then email — a row matched twice is already
  // stopped by the first update, so the status filter prevents
  // double counting.
  if (input.leadId) stopped += await applyTo("lead_id", input.leadId);
  if (input.contactId) stopped += await applyTo("contact_id", input.contactId);
  if (email) stopped += await applyTo("email", email);
  return stopped;
}

/* ---------------- conversion history preservation ---------------- */

/**
 * After a lead converts, its history must be visible from the
 * contact/deal, not stranded on the lead (audit R7):
 * - notes/activities/WhatsApp/email-log rows repoint lead → contact
 *   (the lead page timeline reads through the conversion alias, so
 *   nothing disappears from the lead either);
 * - open follow-up tasks repoint to the contact;
 * - cadence enrollments gain contact_id (lead_id kept as origin);
 * - deals from this lead (lead_id FK or legacy source marker) gain
 *   contact/account where missing;
 * - invoices/quotes/cases/appointments/POS rows carrying this
 *   customer's email gain the canonical FKs where missing.
 * Best-effort per table with honest counts — conversion itself has
 * already committed; a failed repoint is reported in the counts,
 * never faked, and timeline aliasing still surfaces the history.
 */
export async function preserveLeadHistoryOnConversion(
  client: SupabaseClient,
  input: {
    orgId: string;
    leadId: string;
    contactId: string;
    accountId: string | null;
    email?: string | null;
  },
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const repoint = async (table: string, extra?: (q: never) => never) => {
    let query = client.from(table)
      .update({ related_type: "contact", related_id: input.contactId })
      .eq("org_id", input.orgId)
      .eq("related_type", "lead").eq("related_id", input.leadId);
    if (extra) query = extra(query as never) as typeof query;
    const { data, error } = await query.select("id")
      .then((r) => r, () => ({ data: null, error: { message: "x" } }));
    counts[table] = error ? 0 : (data?.length ?? 0);
  };
  await repoint("notes");
  await repoint("activities");
  await repoint("whatsapp_messages");
  await repoint("email_logs");
  // Only open tasks move — completed lead tasks stay as lead history
  // (still visible via the timeline alias).
  await repoint("tasks", ((q: {
    in: (c: string, v: string[]) => unknown;
  }) => q.in("status", ["open", "in_progress"])) as never);

  const enroll = await client.from("sequence_enrollments")
    .update({ contact_id: input.contactId })
    .eq("org_id", input.orgId).eq("lead_id", input.leadId)
    .is("contact_id", null).select("id")
    .then((r) => r, () => ({ data: null, error: { message: "x" } }));
  counts.sequence_enrollments = enroll.error ? 0 : (enroll.data?.length ?? 0);

  // Deals born from this lead: FK first, legacy marker as fallback.
  for (const [column, value] of [
    ["lead_id", input.leadId],
    ["source", `lead:${input.leadId}`],
  ] as const) {
    const { data, error } = await client.from("deals")
      .update({
        contact_id: input.contactId,
        ...(input.accountId ? { account_id: input.accountId } : {}),
        ...(column === "source" ? { lead_id: input.leadId } : {}),
      })
      .eq("org_id", input.orgId).eq(column, value)
      .is("contact_id", null).select("id")
      .then((r) => r, () => ({ data: null, error: { message: "x" } }));
    if (error && column === "source") {
      // Pre-migration (no deals.lead_id yet): link contact/account only.
      const retry = await client.from("deals")
        .update({
          contact_id: input.contactId,
          ...(input.accountId ? { account_id: input.accountId } : {}),
        })
        .eq("org_id", input.orgId).eq("source", value)
        .is("contact_id", null).select("id")
        .then((r) => r, () => ({ data: null, error: { message: "x" } }));
      counts.deals = (counts.deals ?? 0) +
        (retry.error ? 0 : (retry.data?.length ?? 0));
      continue;
    }
    counts.deals = (counts.deals ?? 0) + (error ? 0 : (data?.length ?? 0));
  }

  // Customer records that only carried the email get canonical FKs.
  const email = normalizeEmail(input.email);
  if (email) {
    const tables: [string, string][] = [
      ["invoices", "customer_email"],
      ["quotes", "customer_email"],
      ["cases", "customer_email"],
      ["appointments", "email"],
      ["pos_orders", "customer_email"],
      ["pos_sales", "customer_email"],
    ];
    for (const [table, emailColumn] of tables) {
      const patch: Record<string, unknown> = {
        contact_id: input.contactId,
        lead_id: input.leadId,
        ...(input.accountId ? { account_id: input.accountId } : {}),
      };
      let result = await client.from(table).update(patch)
        .eq("org_id", input.orgId)
        .ilike(emailColumn, likeExact(email))
        .is("contact_id", null).select("id")
        .then((r) => r, () => ({ data: null, error: { message: "x" } }));
      if (result.error) {
        // Pre-migration table (no lead_id/account_id yet): link what exists.
        result = await client.from(table)
          .update({ contact_id: input.contactId })
          .eq("org_id", input.orgId)
          .ilike(emailColumn, likeExact(email))
          .is("contact_id", null).select("id")
          .then((r) => r, () => ({ data: null, error: { message: "x" } }));
      }
      counts[table] = result.error ? 0 : (result.data?.length ?? 0);
    }
  }
  return counts;
}
