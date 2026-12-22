/**
 * Page flow 6 — Support ticket + tracking + KB FAQ (public page → Desk).
 *
 * Server-only; service client + orgId + payload in, honest
 * { ok, ids, emails, warnings, error? } out.
 *
 * Reuses the ONE Desk ticket core (src/lib/desk-ticket.ts
 * createTicketCore — SLA from sla_policies with Desk defaults) and
 * existing tables: cases, contacts, kb_articles, record_files +
 * "org-files" storage, notifications, email_logs, domain_events.
 * No duplicate ticket logic, no new tables.
 *
 * Ticket code: a short human code (e.g. SUP-7K2QX9) stored in
 * cases.custom_values.ticket_code so customers can track with
 * code + email. trackTicket returns the SAME generic not_found for
 * "no such ticket" and "email does not match" — no enumeration leak.
 *
 * NOTE: page-flows/common.ts did not exist when this was written;
 * minimal helpers are local (see catering.ts header).
 */
import crypto from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createTicketCore } from "@/lib/desk-ticket";
import { emailShell, sendEmail, type SenderIdentity } from "@/lib/email";
import { loadSenderIdentity } from "@/lib/email-identity";
import { uploadCheck } from "@/lib/hardening";
import { rateLimit } from "@/lib/rate-limit";
import { cleanText, escapeHtml, isValidEmail, looksLikeBot } from "@/lib/security";

import { emitFlowEvents, flowEvent, flowEmitWarning } from "./emit.ts";

type Svc = SupabaseClient;
type Row = Record<string, unknown>;

export interface FlowEmailOutcome { to: string; ok: boolean; error?: string }
export interface SupportResult {
  ok: boolean;
  ids: { ticketId?: string; ticketCode?: string; contactId?: string; fileId?: string };
  emails: { ack?: FlowEmailOutcome; internalAlert?: FlowEmailOutcome[] };
  warnings: string[];
  bot?: boolean;
  deduped?: boolean;
  error?: string;
}

export interface SupportPayload {
  name: string;
  email: string;
  phone?: string;
  orderNo?: string;
  /** Short issue summary (ticket subject). */
  issue: string;
  category?: string;
  priority?: "low" | "medium" | "high" | "urgent";
  message: string;
  attachment?: { name: string; size: number; bytes?: Uint8Array | ArrayBuffer };
  pageId?: string;
  honeypot?: unknown;
  startedAt?: unknown;
  ip?: string;
  idempotencyKey?: string;
  isTest?: boolean;
}

const esc = (v: string) => v.replace(/[%_\\]/g, "\\$&");
const fail = (error: string, warnings: string[] = []): SupportResult =>
  ({ ok: false, ids: {}, emails: {}, warnings, error });

async function ownerRecipients(svc: Svc, orgId: string) {
  const { data } = await svc.from("organization_members")
    .select("profile_id, role, profiles(email)")
    .eq("org_id", orgId).in("role", ["owner", "admin"])
    .then((r) => r, () => ({ data: null }));
  return ((data ?? []) as Row[]).map((m) => ({
    profileId: String(m.profile_id), role: String(m.role),
    email: cleanText((m.profiles as Row | null)?.email, 160),
  }));
}

async function sendLogged(
  svc: Svc, orgId: string,
  input: { to: string; subject: string; html: string;
           relatedType: string; relatedId?: string;
           sender?: SenderIdentity }
): Promise<FlowEmailOutcome> {
  const sender = input.sender ?? await loadSenderIdentity(svc, orgId);
  const res = await sendEmail({ to: input.to, subject: input.subject, html: input.html, sender })
    .catch((e: Error) => ({ ok: false, providerId: undefined, error: e.message }));
  await svc.from("email_logs").insert({
    org_id: orgId, to_email: input.to, subject: input.subject,
    status: res.ok ? "sent" : "failed", provider_id: res.providerId ?? null,
    related_type: input.relatedType, related_id: input.relatedId ?? null,
  }).then(() => undefined, () => undefined);
  return { to: input.to, ok: res.ok, ...(res.ok ? {} : { error: res.error }) };
}

async function recordSubmission(
  svc: Svc, orgId: string, ids: SupportResult["ids"],
  isTest: boolean, idempotencyKey?: string
): Promise<void> {
  // QA/idempotency record only — the domain event is case.created
  // via the outbox (emitFlowEvents at the call site), never a
  // page_flow.* orphan row in domain_events.
  await svc.from("page_flow_submissions").insert({
    org_id: orgId, flow: "support", status: "completed",
    payload_summary: { is_test: isTest }, record_ids: ids,
    idempotency_key: idempotencyKey ?? null,
  }).then(() => undefined, () => undefined);
}

async function findDeduped(
  svc: Svc, orgId: string, idempotencyKey?: string
): Promise<SupportResult["ids"] | null> {
  if (!idempotencyKey) return null;
  const { data } = await svc.from("page_flow_submissions").select("record_ids")
    .eq("org_id", orgId).eq("flow", "support")
    .eq("idempotency_key", idempotencyKey).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const ids = (data as Row | null)?.record_ids as Row | undefined;
  if (ids && Object.keys(ids).length) return ids as SupportResult["ids"];
  // Legacy rows written before proper domain events existed.
  const { data: legacy } = await svc.from("domain_events").select("payload")
    .eq("org_id", orgId).eq("idempotency_key", idempotencyKey)
    .eq("event_type", "page_flow.support").maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const payload = (legacy as Row | null)?.payload as Row | undefined;
  return payload?.ids ? (payload.ids as SupportResult["ids"]) : null;
}

function newTicketCode(): string {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = crypto.randomBytes(6);
  return `SUP-${Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("")}`;
}

export async function submitSupport(
  svc: Svc, orgId: string, payload: SupportPayload
): Promise<SupportResult> {
  const warnings: string[] = [];
  const isTest = payload.isTest === true;
  const tag = isTest ? "[TEST] " : "";

  if (looksLikeBot({ honeypot: payload.honeypot, startedAt: payload.startedAt }))
    return { ok: true, ids: {}, emails: {}, warnings, bot: true };
  if (!rateLimit(`page-flow-support:${orgId}:${payload.ip ?? "unknown"}`, 10, 3600_000))
    return fail("rate_limited", ["Too many support requests from this connection; try again later."]);

  const deduped = await findDeduped(svc, orgId, payload.idempotencyKey);
  if (deduped) return { ok: true, ids: deduped, emails: {}, warnings, deduped: true };

  const name = cleanText(payload.name, 120);
  const email = cleanText(payload.email, 160).toLowerCase();
  const issue = cleanText(payload.issue, 160);
  const message = cleanText(payload.message, 5000);
  const orderNo = cleanText(payload.orderNo, 60);
  const category = cleanText(payload.category, 60) || "support";
  const priority = ["low", "medium", "high", "urgent"].includes(String(payload.priority))
    ? String(payload.priority) : "medium";
  if (!name || !issue || !message)
    return fail("fields", ["Name, issue and message are required."]);
  if (!isValidEmail(email))
    return fail("fields", ["A valid email is required so we can reply and you can track the ticket."]);

  /* Link/create the contact so the ticket sits on a CRM record. */
  let contactId: string | undefined;
  let accountId: string | undefined;
  let contactCreated = false;
  const { data: existing } = await svc.from("contacts")
    .select("id, account_id").eq("org_id", orgId).ilike("email", esc(email))
    .maybeSingle().then((r) => r, () => ({ data: null }));
  if (existing) {
    contactId = (existing as Row).id as string;
    accountId = ((existing as Row).account_id as string | null) ?? undefined;
  } else {
    const parts = name.split(/\s+/);
    const { data, error } = await svc.from("contacts").insert({
      org_id: orgId, first_name: parts[0],
      last_name: parts.slice(1).join(" ") || "-",
      email, phone: cleanText(payload.phone, 24) || null,
      lifecycle_stage: "lead",
    }).select("id").single().then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
    if (error || !data)
      warnings.push(`Contact not created (${error?.message ?? "unknown"}); ticket will carry the email only.`);
    else { contactId = (data as Row).id as string; contactCreated = true; }
  }
  if (contactId && isTest) {
    const { data } = await svc.from("contacts").select("custom_values")
      .eq("org_id", orgId).eq("id", contactId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (data) {
      const current = ((data as Row).custom_values ?? {}) as Record<string, unknown>;
      await svc.from("contacts").update({
        custom_values: { ...current, is_test: true, qa_created: contactCreated },
      }).eq("org_id", orgId).eq("id", contactId).then(() => undefined, () => undefined);
    }
  }

  const owners = await ownerRecipients(svc, orgId);
  const ownerId = owners.find((o) => o.role === "owner")?.profileId
    ?? owners[0]?.profileId;
  const ticketCode = newTicketCode();
  const subject = `${tag}${orderNo ? `[Order ${orderNo}] ` : ""}${issue}`;
  const description = [
    message,
    `\nCategory: ${category}`,
    orderNo ? `\nOrder no: ${orderNo}` : "",
    `\nFrom: ${name} <${email}>${payload.phone ? `, ${cleanText(payload.phone, 24)}` : ""}`,
    payload.attachment ? `\nAttachment: ${cleanText(payload.attachment.name, 120)}` : "",
    `\nTicket code: ${ticketCode}`,
  ].join("");

  let ticketId: string | undefined;
  let slaDueAt: string | null = null;
  try {
    if (!ownerId) throw new Error("no owner/admin member to own the ticket");
    const ticket = await createTicketCore(svc, {
      orgId, userId: ownerId, subject, description, priority,
      accountId: accountId ?? null, contactId: contactId ?? null,
      ticketType: "problem", channel: "web", category,
      customerEmail: email,
    });
    ticketId = String(ticket.id);
  } catch (e) {
    // Desk core needs a member owner; fall back to a direct insert with
    // the same Desk default SLA so a public ticket is never lost.
    const resHours = { urgent: 8, high: 24, medium: 48, low: 120 }[priority] ?? 48;
    slaDueAt = new Date(Date.now() + resHours * 3600_000).toISOString();
    const { data, error } = await svc.from("cases").insert({
      org_id: orgId, owner_id: ownerId ?? null,
      account_id: accountId ?? null, contact_id: contactId ?? null,
      subject, description, priority, sla_due_at: slaDueAt,
    }).select("id").single().then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
    if (error || !data)
      return fail("unavailable", [`Ticket could not be created: ${(e as Error).message}; fallback: ${error?.message ?? "unknown"}`]);
    ticketId = (data as Row).id as string;
    warnings.push("Ticket created via fallback insert (Desk core unavailable); SLA set from Desk defaults.");
  }

  /* Flow metadata on the ticket (order no, code, test flag). */
  const { error: metaError } = await svc.from("cases").update({
    custom_values: {
      flow: "support", ticket_code: ticketCode, order_no: orderNo || null,
      category,
      is_test: isTest, page_id: payload.pageId ?? null,
    },
  }).eq("org_id", orgId).eq("id", ticketId)
    .then((r) => r, () => ({ error: { message: "update failed" } }));
  if (metaError)
    warnings.push(`Ticket metadata (code/order) not stored (${metaError.message}); tracking by full ticket ID + email still works if customer_email was saved.`);
  if (!slaDueAt) {
    const { data } = await svc.from("cases").select("sla_due_at")
      .eq("org_id", orgId).eq("id", ticketId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    slaDueAt = ((data as Row | null)?.sla_due_at as string | null) ?? null;
  }

  /* Attachment: real upload when bytes supplied, else honest note. */
  let fileId: string | undefined;
  if (payload.attachment) {
    const fileName = cleanText(payload.attachment.name, 120);
    if (payload.attachment.bytes) {
      const check = uploadCheck({ name: fileName, size: payload.attachment.size });
      if (!check.ok) {
        warnings.push(`Attachment not uploaded: ${check.error} Filename recorded on the ticket.`);
      } else {
        const safeName = fileName.replace(/[^\w.\- ]+/g, "_").slice(0, 120);
        const path = `${orgId}/case/${ticketId}/${Date.now()}-${safeName}`;
        const { error: uploadError } = await svc.storage.from("org-files")
          .upload(path, payload.attachment.bytes, { contentType: check.contentType })
          .then((r) => r, () => ({ error: { message: "upload failed" } }));
        if (uploadError) {
          warnings.push(`Attachment upload failed (${uploadError.message}); filename recorded on the ticket.`);
        } else {
          const { data: fileRow } = await svc.from("record_files").insert({
            org_id: orgId, related_type: "case", related_id: ticketId,
            file_name: safeName, storage_path: path,
            size_bytes: payload.attachment.size,
          }).select("id").single().then((r) => r, () => ({ data: null }));
          fileId = (fileRow as Row | null)?.id as string | undefined;
          if (!fileId) warnings.push("Attachment stored but record_files row was not created.");
        }
      }
    } else {
      warnings.push(`Attachment "${fileName}" was filename-only (no file bytes reached the server); recorded on the ticket, not uploaded.`);
    }
  }

  const ids: SupportResult["ids"] = { ticketId, ticketCode, contactId, fileId };
  const sender = await loadSenderIdentity(svc, orgId,
    { pageId: payload.pageId });
  const business = sender.businessName;
  const emails: SupportResult["emails"] = {};
  emails.ack = await sendLogged(svc, orgId, {
    to: email,
    subject: `${tag}[${ticketCode}] We received your support request — ${business}`,
    html: emailShell("Support request received",
      `<p>Hi ${escapeHtml(name)}, your ticket <strong>${escapeHtml(ticketCode)}</strong> is open.</p>` +
      `<p>Issue: ${escapeHtml(issue)}<br/>Category: ${escapeHtml(category)}${orderNo ? `<br/>Order: ${escapeHtml(orderNo)}` : ""}` +
      `<br/>Priority: ${escapeHtml(priority)}` +
      (slaDueAt ? `<br/>Target resolution by: ${escapeHtml(new Date(slaDueAt).toLocaleString("en-IN"))}` : "") +
      `</p><p>Keep the ticket code and this email address to track status.</p>`),
    relatedType: "case", relatedId: ticketId, sender,
  });
  if (!emails.ack.ok) warnings.push(`Ticket acknowledgement email not sent (${emails.ack.error}); ticket ${ticketCode} still exists.`);

  if (owners.length) {
    await svc.from("notifications").insert(owners.map((o) => ({
      org_id: orgId, profile_id: o.profileId,
      title: `${tag}New support ticket ${ticketCode} (${priority})`,
      body: `${issue} — ${name} <${email}>${orderNo ? `, order ${orderNo}` : ""}`,
      link: "/dashboard/cases",
    }))).then(() => undefined, () => undefined);
  }
  emails.internalAlert = [];
  for (const o of owners.filter((x) => isValidEmail(x.email))) {
    emails.internalAlert.push(await sendLogged(svc, orgId, {
      to: o.email,
      subject: `${tag}New support ticket ${ticketCode} (${priority}) — ${issue}`,
      html: emailShell("New support ticket",
        `<p>${escapeHtml(description).replace(/\n/g, "<br/>")}</p>`, sender),
      relatedType: "case", relatedId: ticketId,
      sender: { ...sender, replyTo: email },
    }));
  }
  if (emails.internalAlert.some((e) => !e.ok))
    warnings.push("Internal alert email failed for at least one owner/admin (in-app notification was still created).");

  const emitOutcome = await emitFlowEvents(svc, orgId, isTest, [
    flowEvent("case.created", "case", ticketId, {
      flow: "support", subject, priority, ticket_code: ticketCode,
      contact_id: contactId ?? null, email, name,
    }),
    contactCreated && contactId
      ? flowEvent("contact.created", "contact", contactId, {
          flow: "support", email, name,
        })
      : null,
  ]);
  if (flowEmitWarning(emitOutcome)) warnings.push(flowEmitWarning(emitOutcome)!);
  await recordSubmission(svc, orgId, ids, isTest, payload.idempotencyKey);
  return { ok: true, ids, emails, warnings };
}

export interface TrackTicketResult {
  ok: boolean;
  ticket?: {
    ticketId: string; ticketCode: string | null; subject: string;
    status: string; priority: string; slaDueAt: string | null;
    createdAt: string; updatedAt: string;
  };
  error?: string;
}

/**
 * Public ticket lookup by code (or full UUID) + email. Both "unknown
 * ticket" and "email mismatch" return the identical generic error so
 * the endpoint cannot be used to enumerate tickets/emails.
 */
export async function trackTicket(
  svc: Svc, orgId: string, input: { ticketId: string; email: string }
): Promise<TrackTicketResult> {
  const notFound: TrackTicketResult = {
    ok: false,
    error: "We could not find a ticket matching that code and email. Check both and try again.",
  };
  const email = cleanText(input.email, 160).toLowerCase();
  const ref = cleanText(input.ticketId, 80);
  if (!isValidEmail(email) || !ref) return notFound;
  if (!rateLimit(`page-flow-track:${orgId}:${email}`, 20, 3600_000))
    return { ok: false, error: "Too many lookups; please wait a while and try again." };

  const select = "id, subject, status, priority, sla_due_at, created_at, updated_at, contact_id";
  let ticket: Row | null = null;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref)) {
    const { data } = await svc.from("cases").select(`${select}, customer_email, custom_values`)
      .eq("org_id", orgId).eq("id", ref).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    ticket = data as Row | null;
    if (!ticket) {
      const { data: bare } = await svc.from("cases").select(select)
        .eq("org_id", orgId).eq("id", ref).maybeSingle()
        .then((r) => r, () => ({ data: null }));
      ticket = bare as Row | null;
    }
  } else {
    const { data } = await svc.from("cases")
      .select(`${select}, customer_email, custom_values`)
      .eq("org_id", orgId)
      .eq("custom_values->>ticket_code", ref.toUpperCase())
      .limit(1).maybeSingle().then((r) => r, () => ({ data: null }));
    ticket = data as Row | null;
  }
  if (!ticket) return notFound;

  let ticketEmail = cleanText(ticket.customer_email, 160).toLowerCase();
  if (!ticketEmail && ticket.contact_id) {
    const { data: contact } = await svc.from("contacts").select("email")
      .eq("org_id", orgId).eq("id", String(ticket.contact_id)).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    ticketEmail = cleanText((contact as Row | null)?.email, 160).toLowerCase();
  }
  if (!ticketEmail || ticketEmail !== email) return notFound;

  const custom = (ticket.custom_values ?? {}) as Row;
  return {
    ok: true,
    ticket: {
      ticketId: String(ticket.id),
      ticketCode: cleanText(custom.ticket_code, 20) || null,
      subject: cleanText(ticket.subject, 200),
      status: cleanText(ticket.status, 30),
      priority: cleanText(ticket.priority, 30),
      slaDueAt: (ticket.sla_due_at as string | null) ?? null,
      createdAt: String(ticket.created_at),
      updatedAt: String(ticket.updated_at),
    },
  };
}

export interface KbFaq {
  id: string; title: string; body: string | null;
  category: string; slug: string | null;
}

/** Published Desk KB articles for the public FAQ section. */
export async function listKbFaqs(
  svc: Svc, orgId: string,
  input: { category?: string; limit?: number } = {}
): Promise<{ ok: boolean; articles: KbFaq[]; warnings: string[]; error?: string }> {
  const limit = Math.max(1, Math.min(100, Math.floor(input.limit ?? 20)));
  const build = (select: string) => {
    let q = svc.from("kb_articles").select(select)
      .eq("org_id", orgId).eq("published", true);
    if (input.category) q = q.eq("category", cleanText(input.category, 60));
    return q.order("helpful_votes", { ascending: false }).limit(limit);
  };
  let { data, error } = await build("id, title, body, category, slug")
    .then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
  const warnings: string[] = [];
  if (error) {
    // slug arrives with the desk-depth migration; degrade to base columns.
    const retry = await build("id, title, body, category")
      .then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
    data = retry.data; error = retry.error;
    if (!error) warnings.push("kb_articles.slug not available yet (desk-depth migration); articles returned without slugs.");
  }
  if (error) return { ok: false, articles: [], warnings, error: error.message };
  return {
    ok: true, warnings,
    articles: ((data ?? []) as unknown as Row[]).map((a) => ({
      id: String(a.id), title: cleanText(a.title, 200),
      body: typeof a.body === "string" ? a.body : null,
      category: cleanText(a.category, 60) || "general",
      slug: cleanText(a.slug, 120) || null,
    })),
  };
}
