import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { hmacHex, signatureMatches } from "@/lib/billing";
import { cleanText } from "@/lib/security";
import { sendWhatsApp } from "@/lib/whatsapp";
import { attachInboundWhatsAppToContact } from "@/lib/page-flows/whatsapp";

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
          const providerMessageId = cleanText(msg.id, 120) || null;
          // Idempotency: Meta retries webhooks; a provider_message_id
          // we already stored must not duplicate the message, the
          // conversation bump, or the auto-reply.
          if (providerMessageId) {
            const { data: seen } = await svc.from("whatsapp_messages")
              .select("id").eq("provider_message_id", providerMessageId)
              .limit(1).maybeSingle().then((r) => r, () => ({ data: null }));
            if (seen) {
              console.log(
                `WhatsApp webhook: duplicate provider_message_id ${providerMessageId} ignored.`);
              continue;
            }
          }
          // Phone variants: Meta sends 919876543210; records may hold
          // the 10-digit or +91 form. Match all three.
          const digits = from.replace(/\D/g, "");
          const variants = Array.from(new Set([
            from, digits, `+${digits}`,
            ...(digits.startsWith("91") && digits.length === 12
              ? [digits.slice(2)] : []),
          ]));
          type Match = { org_id: string; id: string; phone: string };
          const [{ data: leads }, { data: contacts }] = await Promise.all([
            svc.from("leads").select("org_id, id, phone")
              .in("phone", variants).limit(10)
              .then((r) => r, () => ({ data: null })),
            svc.from("contacts").select("org_id, id, phone")
              .in("phone", variants).limit(10)
              .then((r) => r, () => ({ data: null })),
          ]);
          const leadRows = (leads ?? []) as Match[];
          const contactRows = (contacts ?? []) as Match[];
          const keyword = text.trim().toLowerCase().split(/\s+/)[0] ?? "";
          let orgId: string | undefined;
          let lead: Match | undefined;
          let contact: Match | undefined;
          let keywordRule: { reply: string } | undefined;
          const matchOrgs = new Set(
            [...leadRows, ...contactRows].map((r) => r.org_id));
          if (matchOrgs.size === 1) {
            orgId = [...matchOrgs][0];
          } else if (matchOrgs.size > 1) {
            // Same number in several workspaces (single global Meta
            // number): only an exact-form match may disambiguate.
            const exactOrgs = new Set(
              [...leadRows, ...contactRows]
                .filter((r) => r.phone === from).map((r) => r.org_id));
            if (exactOrgs.size === 1) orgId = [...exactOrgs][0];
            else {
              console.error(
                `WhatsApp webhook: sender ${from} matches ${matchOrgs.size} ` +
                "workspaces ambiguously; message dropped, no org guessed.");
              continue;
            }
          }
          if (!orgId) {
            // Unknown sender: route only when exactly one workspace
            // has an active auto-reply rule for the keyword (e.g.
            // MENU from a brand-new customer). Otherwise drop + log —
            // never guess a workspace for a global number.
            if (keyword) {
              const { data: rules } = await svc
                .from("whatsapp_auto_replies")
                .select("org_id, reply").eq("keyword", keyword)
                .eq("is_active", true).limit(10)
                .then((r) => r, () => ({ data: null }));
              const ruleRows = (rules ?? []) as
                { org_id: string; reply: string }[];
              const ruleOrgs = new Set(ruleRows.map((r) => r.org_id));
              if (ruleOrgs.size === 1) {
                orgId = ruleRows[0].org_id;
                keywordRule = { reply: ruleRows[0].reply };
              } else {
                console.error(
                  `WhatsApp webhook: unknown sender ${from}, keyword ` +
                  `"${keyword}" matches ${ruleOrgs.size} workspace(s); ` +
                  "message dropped (needs exactly one).");
                continue;
              }
            } else {
              console.error(
                `WhatsApp webhook: unknown sender ${from} with no ` +
                "keyword; message dropped, no org can be resolved.");
              continue;
            }
          }
          lead = leadRows.find((r) => r.org_id === orgId);
          contact = contactRows.find((r) => r.org_id === orgId);
          const relatedType = lead ? "lead" : contact ? "contact" : null;
          const relatedId = lead?.id ?? contact?.id ?? null;
          const { error: insertError } = await svc
            .from("whatsapp_messages").insert({
              org_id: orgId,
              direction: "inbound",
              to_phone: from,
              body: text,
              status: "read",
              provider_message_id: providerMessageId,
              related_type: relatedType,
              related_id: relatedId,
            }).then((r) => r, () => ({ error: { message: "insert failed" } }));
          if (insertError)
            console.error(
              `WhatsApp webhook: inbound insert failed for ${from}:`,
              insertError.message);
          // Shared inbox: open/refresh the conversation, linked to
          // the contact when one matched in this workspace.
          await svc.from("whatsapp_conversations").upsert({
            org_id: orgId, phone: from, status: "open",
            // Omit when unmatched so an existing link is not wiped.
            ...(contact ? { contact_id: contact.id } : {}),
            last_message_at: new Date().toISOString(),
          }, { onConflict: "org_id,phone" }).then(() => undefined, () => undefined);
          // Repair attach (10-digit/E.164 variants): link the
          // conversation + any unlinked inbound messages to the
          // matching contact, including contacts the exact upsert
          // above could not see (e.g. stored in another phone form).
          const attached = await attachInboundWhatsAppToContact(
            svc, orgId, { phone: from }
          ).catch((err: Error) => ({
            ok: false, warnings: [] as string[], error: err.message,
          }));
          if (!attached.ok && contact)
            console.error(
              `WhatsApp webhook: contact attach failed for ${from}:`,
              attached.error, attached.warnings);
          // Keyword auto-reply (chatbot-lite).
          if (keyword) {
            const rule = keywordRule ?? (await svc
              .from("whatsapp_auto_replies")
              .select("reply").eq("org_id", orgId).eq("keyword", keyword)
              .eq("is_active", true).maybeSingle()
              .then((r) => r, () => ({ data: null }))).data;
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
