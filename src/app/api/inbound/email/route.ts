import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { cleanText, isValidEmail } from "@/lib/security";
import { rateLimitRequest } from "@/lib/rate-limit";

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
  return NextResponse.json({ ok: true, matched: true, type: match.type });
}
