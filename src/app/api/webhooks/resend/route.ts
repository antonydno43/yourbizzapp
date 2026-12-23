import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { cleanText } from "@/lib/security";
import {
  resendEventDecision, statusShouldAdvance, verifyResendWebhook,
} from "@/lib/engagement";

/**
 * Resend engagement webhook (P0-B, master audit §2 item 7).
 *
 * Until now campaign open/click/bounce stats were displayed but
 * nothing ever wrote them. This route is the producer: Resend POSTs
 * email.sent/delivered/opened/clicked/bounced/complained events and
 * we write the real status onto email_logs (matched by provider_id =
 * Resend email id) and campaign_members (provider_id, falling back
 * to campaign + recipient email for members sent before the
 * provider_id column existed). Bounce/complaint also upserts an
 * email_suppressions row so the address is never mailed again.
 *
 * Setup (one-time, in Resend + Vercel): enable open/click tracking
 * on the sending domain, add a webhook for those events pointing at
 * /api/webhooks/resend, and set RESEND_WEBHOOK_SECRET to the signing
 * secret Resend shows (whsec_…). Without the secret this route
 * refuses everything (fail closed) — forged events must never be
 * able to fake engagement or suppress a workspace's customers.
 *
 * Writes are monotonic (statusShouldAdvance): out-of-order or
 * retried events never downgrade clicked → opened etc.
 */
export async function POST(request: Request) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) {
    console.error("Resend webhook received but RESEND_WEBHOOK_SECRET is not set; rejecting.");
    return NextResponse.json({ error: "webhook not configured" }, { status: 503 });
  }
  const raw = await request.text();
  const verified = verifyResendWebhook({
    secret,
    id: request.headers.get("svix-id"),
    timestamp: request.headers.get("svix-timestamp"),
    signature: request.headers.get("svix-signature"),
    rawBody: raw,
  });
  if (!verified)
    return NextResponse.json({ error: "invalid signature" }, { status: 403 });

  let body: { type?: string; data?: Record<string, unknown> };
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    return NextResponse.json({ received: true });
  }
  const decision = resendEventDecision(body.type);
  if (!decision) return NextResponse.json({ received: true, ignored: body.type ?? null });

  const data = body.data ?? {};
  const providerId = cleanText(data.email_id, 120) || null;
  const recipients = Array.isArray(data.to) ? data.to : [data.to];
  const recipient = cleanText(recipients[0], 254).toLowerCase() || null;
  if (!providerId && !recipient)
    return NextResponse.json({ received: true, ignored: "no email id or recipient" });

  const svc = await createServiceClient();
  try {
    // email_logs is the org anchor: provider_id was stored at send
    // time with the workspace, so the event can only ever touch that
    // workspace's rows.
    interface LogRow {
      id: string; org_id: string; status: string;
      related_type: string | null; related_id: string | null;
      to_email: string;
    }
    let log: LogRow | null = null;
    if (providerId) {
      const { data: row } = await svc.from("email_logs")
        .select("id, org_id, status, related_type, related_id, to_email")
        .eq("provider_id", providerId).limit(1).maybeSingle()
        .then((r) => r, () => ({ data: null }));
      log = (row as LogRow | null) ?? null;
    }
    if (!log) {
      // No log row (sent before provider ids were stored, or another
      // sender on the same Resend account): acknowledge without
      // guessing a workspace.
      console.error(
        `Resend webhook: no email_logs row for provider_id ${providerId ?? "(none)"} ` +
        `(${body.type}); event acknowledged, nothing written.`);
      return NextResponse.json({ received: true, matched: false });
    }

    if (decision.logStatus &&
        statusShouldAdvance("email_log", log.status, decision.logStatus)) {
      // Pre-migration the widened status check may reject
      // delivered/opened/etc.; that failure is logged, not fatal —
      // campaign member + suppression writes below still land.
      const { error } = await svc.from("email_logs")
        .update({ status: decision.logStatus }).eq("id", log.id)
        .then((r) => r, () => ({ error: { message: "update failed" } }));
      if (error)
        console.error(
          `Resend webhook: email_logs status update failed (${error.message}); ` +
          "apply migration 20261223220000_p0_growth_forms.sql.");
    }

    if (decision.memberStatus && log.related_type === "campaign" && log.related_id) {
      type Member = { id: string; status: string };
      let member: Member | null = null;
      if (providerId) {
        const { data: row } = await svc.from("campaign_members")
          .select("id, status").eq("campaign_id", log.related_id)
          .eq("provider_id", providerId).limit(1).maybeSingle()
          .then((r) => r, () => ({ data: null }));
        member = (row as Member | null) ?? null;
      }
      if (!member) {
        // Members sent before provider_id existed: campaign +
        // recipient email is the match (one member row per lead).
        const { data: row } = await svc.from("campaign_members")
          .select("id, status").eq("campaign_id", log.related_id)
          .ilike("email", recipient ?? log.to_email).limit(1).maybeSingle()
          .then((r) => r, () => ({ data: null }));
        member = (row as Member | null) ?? null;
      }
      if (member &&
          statusShouldAdvance("campaign_member", member.status, decision.memberStatus)) {
        const { error } = await svc.from("campaign_members")
          .update({ status: decision.memberStatus }).eq("id", member.id)
          .then((r) => r, () => ({ error: { message: "update failed" } }));
        if (error)
          console.error(
            `Resend webhook: campaign_members status update failed (${error.message}); ` +
            "apply migration 20261223220000_p0_growth_forms.sql.");
      }
    }

    if (decision.suppressionReason) {
      const email = (recipient ?? log.to_email).toLowerCase();
      const { error } = await svc.from("email_suppressions").upsert(
        { org_id: log.org_id, email, reason: decision.suppressionReason },
        { onConflict: "org_id,email" },
      ).then((r) => r, () => ({ error: { message: "upsert failed" } }));
      if (error)
        console.error(`Resend webhook: suppression upsert failed: ${error.message}`);
    }
  } catch (err) {
    // Acknowledge anyway so Resend does not retry-storm; the failure
    // is in server logs. Signature was already verified above.
    console.error("Resend webhook processing failed:", err);
  }
  return NextResponse.json({ received: true, matched: true });
}
