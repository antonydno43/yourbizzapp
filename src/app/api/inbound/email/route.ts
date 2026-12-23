import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { cleanText, isValidEmail } from "@/lib/security";
import { rateLimitRequest } from "@/lib/rate-limit";
import { emitAndProcess } from "@/lib/integration/events";
import { stopCadencesOnReply } from "@/lib/crm-lifecycle";
import { createTicketCore } from "@/lib/desk-ticket";
import { parseTicketRef, stripRePrefixes } from "@/lib/service-work";

/**
 * Inbound email — CRM timeline + email-to-ticket (Phase 3-B).
 *
 * An inbound-mail provider (Resend inbound, Mailgun, etc.) POSTs
 * { from, to, subject, body, message_id?, in_reply_to? } with header
 * X-Inbound-Secret: $INBOUND_EMAIL_SECRET. Fails closed when the
 * secret is not configured.
 *
 * Org resolution, in order:
 *  1. `to` matches a Desk department support_email -> that
 *     workspace + department (a true support inbox; unknown
 *     senders still get a ticket, like Zoho Desk/Freshdesk).
 *  2. sender matches a contact/lead -> that workspace.
 *  3. otherwise nothing is created (no org can be resolved safely
 *     from a bare from-address).
 *
 * Ticket threading: a "[#YB-xxxxxxxx]" subject ref (added to agent
 * reply subjects) or in_reply_to matching a ticket's
 * external_message_id appends to that ticket and reopens it if
 * resolved/closed. Provider retries dedupe on message_id.
 * The CRM note/activity/email_log + cadence stop-on-reply behaviour
 * is unchanged for matched contacts/leads.
 */
export async function POST(request: Request) {
  const secret = process.env.INBOUND_EMAIL_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "inbound email not configured" }, { status: 503 });
  }
  if (request.headers.get("x-inbound-secret") !== secret) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!(await rateLimitRequest("inbound-email", 60, 60 * 1000))) {
    return NextResponse.json({ error: "rate limited" }, { status: 429 });
  }
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const from = cleanText(body.from, 254).toLowerCase();
  const to = cleanText(body.to ?? body.recipient, 254).toLowerCase();
  const subject = cleanText(body.subject, 200) || "(no subject)";
  const text = cleanText(body.body, 5000);
  const messageId = cleanText(body.message_id ?? body.messageId ?? body.id, 200);
  const inReplyTo = cleanText(body.in_reply_to ?? body.inReplyTo, 200);
  if (!isValidEmail(from)) {
    return NextResponse.json({ error: "valid from email required" }, { status: 400 });
  }
  const svc = await createServiceClient().catch(() => null);
  if (!svc) return NextResponse.json({ error: "unavailable" }, { status: 503 });

  // 1) Department support inbox routing.
  let department: { id: string; org_id: string } | null = null;
  if (isValidEmail(to)) {
    const { data } = await svc.from("departments")
      .select("id, org_id").ilike("support_email", to).limit(1).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    department = data;
  }
  // 2) Sender -> contact/lead (scoped to the department's org when routed).
  let contactQuery = svc.from("contacts").select("id, org_id, account_id")
    .ilike("email", from);
  if (department) contactQuery = contactQuery.eq("org_id", department.org_id);
  const { data: contact } = await contactQuery.limit(1).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  let lead: { id: string; org_id: string } | null = null;
  if (!contact) {
    let leadQuery = svc.from("leads").select("id, org_id").ilike("email", from);
    if (department) leadQuery = leadQuery.eq("org_id", department.org_id);
    const res = await leadQuery.limit(1).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    lead = res.data;
  }
  const match = contact
    ? { type: "contact" as const, id: contact.id, orgId: contact.org_id }
    : lead
      ? { type: "lead" as const, id: lead.id, orgId: lead.org_id }
      : null;
  const orgId = department?.org_id ?? match?.orgId ?? null;
  if (!orgId) {
    return NextResponse.json({ ok: true, matched: false, ticket: null });
  }

  /* ---------- Email-to-ticket ---------- */
  let ticketId: string | null = null;
  let ticketAction: "created" | "threaded" | "duplicate" | null = null;

  // Provider retry: same message_id already ticketed in this org.
  if (messageId) {
    const { data: dup } = await svc.from("cases").select("id")
      .eq("org_id", orgId).eq("external_message_id", messageId)
      .limit(1).maybeSingle().then((r) => r, () => ({ data: null }));
    if (dup) { ticketId = dup.id; ticketAction = "duplicate"; }
  }
  // Threading: subject ref, else in-reply-to.
  if (!ticketId) {
    const ref = parseTicketRef(subject);
    if (ref) {
      const { data: candidates } = await svc.from("cases")
        .select("id, status, owner_id").eq("org_id", orgId)
        .ilike("customer_email", from)
        .order("created_at", { ascending: false }).limit(50)
        .then((r) => r, () => ({ data: null }));
      const hit = (candidates ?? []).find(
        (c) => c.id.replace(/-/g, "").toLowerCase().startsWith(ref));
      if (hit) ticketId = hit.id;
    }
    if (!ticketId && inReplyTo) {
      const { data: hit } = await svc.from("cases").select("id")
        .eq("org_id", orgId).eq("external_message_id", inReplyTo)
        .limit(1).maybeSingle().then((r) => r, () => ({ data: null }));
      if (hit) ticketId = hit.id;
    }
    if (ticketId) ticketAction = "threaded";
  }

  if (ticketAction === "threaded" && ticketId) {
    await svc.from("case_messages").insert({
      org_id: orgId, case_id: ticketId, author_name: from,
      kind: "customer", channel: "email",
      body: text || subject,
    }).then(() => undefined, () => undefined);
    // A customer reply reopens a resolved/closed ticket.
    await svc.from("cases").update({ status: "open" })
      .eq("id", ticketId).eq("org_id", orgId)
      .in("status", ["resolved", "closed", "waiting"])
      .then(() => undefined, () => undefined);
  } else if (!ticketId && (department || body.create_ticket === true)) {
    // New tickets only from a routed support inbox (or an explicit
    // provider flag) — a sales/cadence reply from a contact must
    // not pollute the Desk queue; it still lands on the CRM
    // timeline below and stops cadences.
    try {
      const ticket = await createTicketCore(svc, {
        orgId, userId: null,
        subject: stripRePrefixes(subject) || subject,
        description: text || null,
        departmentId: department?.id ?? null,
        channel: "email", ticketType: "question",
        customerEmail: from,
        contactId: match?.type === "contact" ? match.id : null,
        accountId: contact?.account_id ?? null,
        leadId: match?.type === "lead" ? match.id : null,
        externalMessageId: messageId || null,
      });
      ticketId = String(ticket.id);
      ticketAction = "created";
      await svc.from("case_messages").insert({
        org_id: orgId, case_id: ticketId, author_name: from,
        kind: "customer", channel: "email", body: text || subject,
      }).then(() => undefined, () => undefined);
      await emitAndProcess(svc, {
        orgId, eventType: "case.created",
        aggregateType: "case", aggregateId: ticketId,
        idempotencyKey: messageId ? `inbound-ticket:${messageId}` : null,
        payload: { via: "inbound_email", subject, from },
      }).catch(() => null);
    } catch {
      // Ticket creation failed (e.g. pre-migration schema): CRM
      // timeline below still records the mail; never 500 the provider.
      ticketId = null; ticketAction = null;
    }
  }
  // Notify owners/admins/managers about a new/threaded ticket.
  if (ticketId && ticketAction !== "duplicate") {
    const { data: managers } = await svc.from("organization_members")
      .select("profile_id").eq("org_id", orgId)
      .in("role", ["owner", "admin", "manager"]).limit(20)
      .then((r) => r, () => ({ data: null }));
    if (managers?.length) {
      await svc.from("notifications").insert(managers.map((m) => ({
        org_id: orgId, profile_id: m.profile_id,
        title: ticketAction === "created"
          ? `New support ticket from ${from}` : `Customer replied: ${subject}`,
        body: stripRePrefixes(subject), link: `/dashboard/cases/${ticketId}`,
      }))).then(() => undefined, () => undefined);
    }
  }

  /* ---------- CRM timeline (unchanged behaviour) ---------- */
  if (!match) {
    return NextResponse.json({
      ok: true, matched: false, ticket: ticketId, ticketAction,
    });
  }
  await svc.from("notes").insert({
    org_id: match.orgId,
    related_type: match.type,
    related_id: match.id,
    body: `Email received — ${subject}\n\n${text}`,
  }).then(() => undefined, () => undefined);
  await svc.from("activities").insert({
    org_id: match.orgId,
    kind: "email",
    subject: `Email: ${subject}`,
    body: text || null,
    direction: "inbound",
    related_type: match.type,
    related_id: match.id,
    completed_at: new Date().toISOString(),
  }).then(() => undefined, () => undefined);
  const inboundLog = {
    org_id: match.orgId, to_email: from, subject,
    status: "delivered", related_type: match.type, related_id: match.id,
  };
  const logResult = await svc.from("email_logs").insert({
    ...inboundLog, direction: "inbound",
    contact_id: match.type === "contact" ? match.id : null,
    lead_id: match.type === "lead" ? match.id : null,
  }).then((r) => r, () => ({ error: { message: "x" } }));
  if (logResult.error) {
    await svc.from("email_logs").insert(inboundLog)
      .then(() => undefined, () => undefined);
  }
  const cadencesStopped = await stopCadencesOnReply(svc, {
    orgId: match.orgId, channel: "email", email: from,
    leadId: match.type === "lead" ? match.id : null,
    contactId: match.type === "contact" ? match.id : null,
  }).catch(() => 0);
  await emitAndProcess(svc, {
    orgId: match.orgId,
    eventType: match.type === "contact" ? "contact.updated" : "lead.updated",
    aggregateType: match.type, aggregateId: match.id,
    idempotencyKey: messageId ? `inbound-email:${messageId}` : null,
    payload: { via: "inbound_email", subject, from },
  }).catch(() => null);
  return NextResponse.json({
    ok: true, matched: true, type: match.type, cadencesStopped,
    ticket: ticketId, ticketAction,
  });
}
