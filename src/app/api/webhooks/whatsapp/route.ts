import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { hmacHex, signatureMatches } from "@/lib/billing";
import { cleanText } from "@/lib/security";
import { sendWhatsApp } from "@/lib/whatsapp";
import { attachInboundWhatsAppToContact } from "@/lib/page-flows/whatsapp";
import {
  isWhatsAppOptOutKeyword, statusShouldAdvance, whatsappStatusDecision,
} from "@/lib/engagement";
import { stopCadencesOnReply } from "@/lib/crm-lifecycle";

/**
 * Meta WhatsApp webhook.
 * GET: verification handshake (hub.verify_token must equal
 *      WHATSAPP_VERIFY_TOKEN).
 * POST: inbound messages → stored + logged on matching records;
 *      Meta `statuses` → delivered/read/failed written onto the
 *      outbound whatsapp_messages row (matched by provider_message_id);
 *      a whole-message STOP-family keyword opts the sender out
 *      (whatsapp_opt_in = false on their lead/contact rows).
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
              messages?: { from: string; type?: string; text?: { body: string }; id: string; button?: { text?: string }; interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } }; image?: { caption?: string }; document?: { caption?: string; filename?: string } }[];
              contacts?: { wa_id?: string; profile?: { name?: string } }[];
              statuses?: { id: string; status: string; recipient_id?: string }[];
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
        // Delivery receipts: Meta reports sent/delivered/read/failed
        // for outbound messages. Match by provider_message_id (stored
        // at send time) and advance monotonically — a late "sent"
        // must never erase a "read". Unknown ids are acknowledged
        // and dropped; no workspace is ever guessed.
        for (const st of change.value?.statuses ?? []) {
          if (processed >= 50) break;
          const next = whatsappStatusDecision(st.status);
          const providerId = cleanText(st.id, 120);
          if (!next || !providerId) continue;
          processed += 1;
          const { data: row } = await svc.from("whatsapp_messages")
            .select("id, status").eq("provider_message_id", providerId)
            .eq("direction", "outbound").limit(1).maybeSingle()
            .then((r) => r, () => ({ data: null }));
          const existing = row as { id: string; status: string } | null;
          if (!existing) {
            console.error(
              `WhatsApp webhook: status ${st.status} for unknown ` +
              `provider_message_id ${providerId}; dropped.`);
            continue;
          }
          if (statusShouldAdvance("whatsapp", existing.status, next)) {
            const { error } = await svc.from("whatsapp_messages")
              .update({ status: next }).eq("id", existing.id)
              .then((r) => r, () => ({ error: { message: "update failed" } }));
            if (error)
              console.error(
                `WhatsApp webhook: status update failed for ${providerId}: ${error.message}`);
          }
        }
        for (const msg of change.value?.messages ?? []) {
          if (processed >= 50) break;
          processed += 1;
          const from = cleanText(msg.from, 20);
          // Non-text inbound (image/document/button/interactive) is
          // stored with an honest placeholder, never an empty body.
          const text = cleanText(
            msg.text?.body ?? msg.button?.text ??
            msg.interactive?.button_reply?.title ??
            msg.interactive?.list_reply?.title ??
            msg.image?.caption ?? msg.document?.caption ??
            (msg.type && msg.type !== "text"
              ? `[${msg.type} message${msg.document?.filename ? `: ${msg.document.filename}` : ""}]`
              : ""), 2000);
          const profileName = cleanText(
            (change.value?.contacts ?? [])
              .find((c) => c.wa_id === msg.from)?.profile?.name, 80);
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
          // STOP on the shared global number opts the sender out in
          // EVERY workspace where they exist — even when the message
          // itself cannot be routed to one workspace below. Consent
          // withdrawal must never be dropped as "ambiguous".
          if (isWhatsAppOptOutKeyword(text)) {
            for (const [table, rows] of
              [["leads", leadRows], ["contacts", contactRows]] as const) {
              if (!rows.length) continue;
              const { error } = await svc.from(table)
                .update({ whatsapp_opt_in: false })
                .in("id", rows.map((r) => r.id))
                .then((r) => r, () => ({ error: { message: "update failed" } }));
              if (error)
                console.error(
                  `WhatsApp webhook: STOP opt-out on ${table} failed: ${error.message}`);
            }
          }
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
          // Unknown sender, workspace resolved (keyword rule): capture
          // a lead instead of losing a new customer. They messaged us
          // first, so WhatsApp opt-in is recorded; STOP never captures.
          if (!lead && !contact && !isWhatsAppOptOutKeyword(text)) {
            const nameParts = (profileName || "WhatsApp").split(/\s+/);
            const capture = {
              org_id: orgId,
              first_name: nameParts[0] || "WhatsApp",
              last_name: nameParts.slice(1).join(" ") || "customer",
              phone: from, status: "new", whatsapp_opt_in: true,
            };
            let { data: created } = await svc.from("leads")
              .insert({ ...capture, source: "whatsapp" })
              .select("org_id, id, phone").maybeSingle()
              .then((r) => r, () => ({ data: null }));
            if (!created) // pre-migration source check has no 'whatsapp'
              ({ data: created } = await svc.from("leads")
                .insert({ ...capture, source: "other" })
                .select("org_id, id, phone").maybeSingle()
                .then((r) => r, () => ({ data: null })));
            if (created) {
              lead = created as Match;
              console.log(
                `WhatsApp webhook: captured unknown sender ${from} as lead ${lead.id} in workspace ${orgId}.`);
            }
          }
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
          // STOP-family opt-out: withdraw WhatsApp consent on every
          // matching lead/contact in this workspace, and never answer
          // an opt-out with a keyword auto-reply.
          const optedOut = isWhatsAppOptOutKeyword(text);
          if (optedOut) {
            for (const table of ["leads", "contacts"] as const) {
              const { error } = await svc.from(table)
                .update({ whatsapp_opt_in: false })
                .eq("org_id", orgId).in("phone", variants)
                .then((r) => r, () => ({ error: { message: "update failed" } }));
              if (error)
                console.error(
                  `WhatsApp webhook: STOP opt-out update on ${table} failed: ${error.message}`);
            }
            console.log(
              `WhatsApp webhook: ${from} opted out (STOP) in workspace ${orgId}.`);
          }
          // Keyword auto-reply (chatbot-lite).
          if (keyword && !optedOut) {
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
                provider_message_id: sent.providerId ?? null,
                related_type: relatedType, related_id: relatedId,
              });
            }
          }
          // Stop-on-reply (audit S4): any inbound WhatsApp from a
          // matched lead/contact ends their live cadences in this
          // workspace — they answered, the sequence must not nag.
          if (lead || contact) {
            const stopped = await stopCadencesOnReply(svc, {
              orgId, channel: "whatsapp",
              leadId: lead?.id ?? null,
              contactId: contact?.id ?? null,
            }).catch(() => 0);
            if (stopped > 0)
              console.log(
                `WhatsApp webhook: reply from ${from} stopped ` +
                `${stopped} cadence enrollment(s) in workspace ${orgId}.`);
          }
          await svc.from("activities").insert({
            org_id: orgId,
            kind: "whatsapp",
            subject: optedOut ? "WhatsApp opt-out (STOP)" : "WhatsApp received",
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
