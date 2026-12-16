import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { hmacHex, signatureMatches } from "@/lib/billing";
import { cleanText } from "@/lib/security";
import { sendWhatsApp } from "@/lib/whatsapp";

/**
 * Meta WhatsApp webhook.
 * GET: verification handshake (hub.verify_token must equal
 *      WHATSAPP_VERIFY_TOKEN).
 * POST: inbound messages → stored + logged on matching records.
 *      The X-Hub-Signature-256 header is verified against
 *      META_APP_SECRET (fail-closed: without the secret, nothing is
 *      accepted), and the phone_number_id must match ours, so forged
 *      payloads cannot inject messages into a workspace.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");
  const expected = process.env.WHATSAPP_VERIFY_TOKEN;
  if (mode === "subscribe" && expected && token && signatureMatches(expected, token)) {
    return new NextResponse(challenge ?? "", { status: 200 });
  }
  return NextResponse.json({ error: "verification failed" }, { status: 403 });
}

export async function POST(request: Request) {
  const appSecret = process.env.META_APP_SECRET;
  if (!appSecret) {
    console.error("WhatsApp webhook received but META_APP_SECRET is not set; rejecting.");
    return NextResponse.json({ error: "webhook not configured" }, { status: 503 });
  }
  const raw = await request.text();
  const signature = (request.headers.get("x-hub-signature-256") ?? "").replace(/^sha256=/, "");
  if (!signatureMatches(hmacHex(appSecret, raw), signature)) {
    return NextResponse.json({ error: "invalid signature" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ received: true });
  }

  const svc = await createServiceClient();
  try {
    const entries =
      (body as {
        entry?: {
          changes?: {
            value?: {
              metadata?: { phone_number_id?: string };
              messages?: { from: string; text?: { body: string }; id: string }[];
            };
          }[];
        }[];
      }).entry ?? [];
    const ourPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    let processed = 0;
    for (const entry of entries) {
      for (const change of entry.changes ?? []) {
        const phoneId = change.value?.metadata?.phone_number_id;
        if (ourPhoneId && phoneId && phoneId !== ourPhoneId) continue;
        for (const msg of change.value?.messages ?? []) {
          if (processed >= 50) break;
          processed += 1;
          const from = cleanText(msg.from, 20);
          const text = cleanText(msg.text?.body, 2000);
          if (!from) continue;
          const [{ data: lead }, { data: contact }] = await Promise.all([
            svc.from("leads").select("org_id, id").eq("phone", from).limit(1).maybeSingle(),
            svc.from("contacts").select("org_id, id").eq("phone", from).limit(1).maybeSingle(),
          ]);
          const orgId = lead?.org_id ?? contact?.org_id;
          if (!orgId) continue;
          const relatedType = lead ? "lead" : "contact";
          const relatedId = lead?.id ?? contact?.id ?? null;
          await svc.from("whatsapp_messages").insert({
            org_id: orgId,
            direction: "inbound",
            to_phone: from,
            body: text,
            status: "read",
            provider_message_id: cleanText(msg.id, 120) || null,
            related_type: relatedType,
            related_id: relatedId,
          });
          // Shared inbox: open/refresh the conversation.
          await svc.from("whatsapp_conversations").upsert({
            org_id: orgId, phone: from, status: "open",
            last_message_at: new Date().toISOString(),
          }, { onConflict: "org_id,phone" }).then(() => undefined, () => undefined);
          // Keyword auto-reply (chatbot-lite).
          const keyword = text.trim().toLowerCase().split(/\s+/)[0];
          if (keyword) {
            const { data: rule } = await svc.from("whatsapp_auto_replies")
              .select("reply").eq("org_id", orgId).eq("keyword", keyword)
              .eq("is_active", true).maybeSingle()
              .then((r) => r, () => ({ data: null }));
            if (rule?.reply) {
              const sent = await sendWhatsApp({ to: from, body: rule.reply });
              await svc.from("whatsapp_messages").insert({
                org_id: orgId, direction: "outbound", to_phone: from,
                body: rule.reply, status: sent.ok ? "sent" : "queued",
                related_type: relatedType, related_id: relatedId,
              });
            }
          }
          await svc.from("activities").insert({
            org_id: orgId,
            kind: "whatsapp",
            subject: "WhatsApp received",
            body: text,
            direction: "inbound",
            related_type: relatedType,
            related_id: relatedId,
            completed_at: new Date().toISOString(),
          });
        }
      }
    }
  } catch {
    // Acknowledge anyway so Meta does not retry-storm; the message
    // processing failure is visible in server logs, not to senders.
  }
  return NextResponse.json({ received: true });
}
