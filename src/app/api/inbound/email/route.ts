import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { cleanText, isValidEmail } from "@/lib/security";
import { rateLimitRequest } from "@/lib/rate-limit";
import { emitAndProcess } from "@/lib/integration/events";

/**
 * Email-to-record: an inbound-mail provider (Resend inbound, Mailgun,
 * etc.) POSTs { from, subject, body } with header
 * X-Inbound-Secret: $INBOUND_EMAIL_SECRET. The sender is matched to a
 * contact/lead by email and the message lands on their timeline as a
 * note + activity. Fails closed when the secret is not configured.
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
  const subject = cleanText(body.subject, 200) || "(no subject)";
  const text = cleanText(body.body, 5000);
  if (!isValidEmail(from)) {
    return NextResponse.json({ error: "valid from email required" }, { status: 400 });
  }
  const svc = await createServiceClient().catch(() => null);
  if (!svc) return NextResponse.json({ error: "unavailable" }, { status: 503 });

  const { data: contact } = await svc.from("contacts")
    .select("id, org_id").ilike("email", from).limit(1).maybeSingle();
  const { data: lead } = contact
    ? { data: null }
    : await svc.from("leads").select("id, org_id").ilike("email", from).limit(1).maybeSingle();
  const match = contact
    ? { type: "contact", id: contact.id, orgId: contact.org_id }
    : lead
      ? { type: "lead", id: lead.id, orgId: lead.org_id }
      : null;
  if (!match) {
    return NextResponse.json({ ok: true, matched: false });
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
    related_type: match.type,
    related_id: match.id,
  }).then(() => undefined, () => undefined);
  // No record is created here (matched contact/lead only), and no
  // email.received workflow trigger exists — inventing one would
  // need a workflows trigger-constraint migration. Emit the
  // existing updated event (timeline + audit) so the inbound mail
  // is visible cross-app; provider retries dedupe on message_id
  // when supplied. Unmatched senders create nothing (no org can be
  // resolved safely from a bare from-address).
  const messageId = cleanText(body.message_id ?? body.messageId ?? body.id, 120);
  await emitAndProcess(svc, {
    orgId: match.orgId,
    eventType: match.type === "contact" ? "contact.updated" : "lead.updated",
    aggregateType: match.type, aggregateId: match.id,
    idempotencyKey: messageId ? `inbound-email:${messageId}` : null,
    payload: { via: "inbound_email", subject, from },
  }).catch(() => null);
  return NextResponse.json({ ok: true, matched: true, type: match.type });
}
