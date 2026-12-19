/**
 * Page flow 9 — WhatsApp click-to-chat + MENU auto-reply state.
 *
 * Server-only helpers; honest configured/unconfigured states, never a
 * fake "auto-reply is on".
 *
 * Existing pieces reused:
 *  - src/lib/whatsapp.ts isWhatsAppConfigured()/normalizePhone()
 *    (WHATSAPP_TOKEN + WHATSAPP_PHONE_NUMBER_ID env — one global Meta
 *    number for the whole deployment, not per-workspace).
 *  - whatsapp_auto_replies keyword rules, already executed by the
 *    existing webhook src/app/api/webhooks/whatsapp/route.ts.
 *  - whatsapp_conversations / whatsapp_messages shared inbox.
 *
 * Business display number: there is NO org-level WhatsApp number in
 * the schema or env (WHATSAPP_PHONE_NUMBER_ID is Meta's internal id,
 * not dialable). Public pages carry the number in the page's
 * WhatsApp block (src/app/p/[orgSlug]/[pageSlug]/page.tsx builds
 * https://wa.me/<block phone>). So buildWhatsAppChatUrl takes the
 * phone from the caller (page block / org settings) and validates it;
 * with no phone it returns ok:false instead of inventing a number.
 *
 * Inbound attach — VERIFIED in the existing webhook (read, not
 * changed): POST verifies META_APP_SECRET signature + phone_number_id,
 * finds lead/contact by EXACT phone match across ALL orgs (first
 * match wins — consequence of the single global number), stores
 * whatsapp_messages (related_type lead/contact), upserts
 * whatsapp_conversations (org_id, phone), runs keyword auto-reply on
 * the first word, and logs an activity. GAPS found:
 *  1. The conversation upsert does NOT set contact_id, so the shared
 *     inbox row is not linked to the contact even when one matched.
 *     attachInboundWhatsAppToContact() below repairs that for a
 *     phone; coordinator can call it from the webhook after upsert.
 *  2. Exact phone match only: a contact stored as 9876543210 will not
 *     match Meta's 919876543210 sender id. The helper tries both
 *     forms; the webhook itself does not.
 *  3. Unknown sender (no lead/contact anywhere) is dropped silently —
 *     no org can be resolved for a global number, so no record is
 *     created. MENU from a brand-new customer therefore gets no reply
 *     until they exist as a lead/contact in some workspace.
 *  4. A MENU rule must pre-exist per org (ensureMenuAutoReply) and
 *     WhatsApp must be configured, or nothing is sent (the webhook
 *     queues the outbound row as "queued" when unconfigured).
 *
 * NOTE: page-flows/common.ts did not exist when this was written.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { cleanText } from "@/lib/security";
import { isWhatsAppConfigured, normalizePhone } from "@/lib/whatsapp";

type Svc = SupabaseClient;
type Row = Record<string, unknown>;

/** Pure click-to-chat URL builder with a prefilled message. */
export function buildWhatsAppChatUrl(input: {
  /** Business number from the page block / org settings. */
  phone?: string | null;
  message?: string;
}): { ok: boolean; url?: string; phone?: string; error?: string } {
  const phone = normalizePhone(cleanText(input.phone, 24));
  if (phone.length < 10 || phone.length > 15)
    return {
      ok: false,
      error: "No valid WhatsApp business number available (add one to the page's WhatsApp block); chat link not generated.",
    };
  const message = cleanText(input.message, 500);
  return {
    ok: true, phone,
    url: `https://wa.me/${phone}${message ? `?text=${encodeURIComponent(message)}` : ""}`,
  };
}

export interface WhatsAppFlowState {
  ok: boolean;
  /** Meta Cloud API credentials present (can actually send). */
  configured: boolean;
  chatUrl: string | null;
  menuAutoReply: { present: boolean; reply: string | null };
  warnings: string[];
  error?: string;
}

/** Honest state for rendering the WhatsApp section / setup checklist. */
export async function getWhatsAppFlowState(
  svc: Svc, orgId: string,
  input: { phone?: string | null; message?: string } = {}
): Promise<WhatsAppFlowState> {
  const warnings: string[] = [];
  const configured = isWhatsAppConfigured();
  if (!configured)
    warnings.push("WhatsApp Cloud API is not configured (WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID missing): click-to-chat links still work, but keyword auto-replies cannot be sent.");
  const chat = buildWhatsAppChatUrl({ phone: input.phone, message: input.message });
  if (!chat.ok && chat.error) warnings.push(chat.error);

  const { data: rule, error } = await svc.from("whatsapp_auto_replies")
    .select("reply, is_active").eq("org_id", orgId).eq("keyword", "menu")
    .maybeSingle().then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
  if (error) warnings.push(`MENU auto-reply rule could not be read (${error.message}).`);
  const present = Boolean(rule) && (rule as Row).is_active === true;
  if (configured && !present)
    warnings.push("WhatsApp is configured but no active MENU auto-reply rule exists for this workspace; call ensureMenuAutoReply with the menu link.");
  return {
    ok: true, configured,
    chatUrl: chat.ok ? (chat.url ?? null) : null,
    menuAutoReply: {
      present,
      reply: present ? cleanText((rule as Row).reply, 1000) : null,
    },
    warnings,
  };
}

/**
 * Create/update the MENU keyword rule → menu link. Refuses when
 * WhatsApp is not configured (a rule that can never send would be a
 * fake "on" state); the caller should show the unconfigured warning.
 */
export async function ensureMenuAutoReply(
  svc: Svc, orgId: string,
  input: { menuUrl: string; businessName?: string }
): Promise<{ ok: boolean; ruleId?: string; reply?: string;
             warnings: string[]; error?: string }> {
  const warnings: string[] = [];
  if (!isWhatsAppConfigured())
    return {
      ok: false, warnings,
      error: "whatsapp_not_configured: set WHATSAPP_TOKEN + WHATSAPP_PHONE_NUMBER_ID before enabling the MENU auto-reply; no rule was created.",
    };
  const menuUrl = cleanText(input.menuUrl, 500);
  if (!/^https:\/\//.test(menuUrl))
    return { ok: false, warnings, error: "menuUrl must be an absolute https URL." };
  const business = cleanText(input.businessName, 120);
  const reply = `${business ? `Hi from ${business}! ` : "Hi! "}Here is our menu: ${menuUrl}\nReply with your order or any question and we will help.`;

  const { data: existing } = await svc.from("whatsapp_auto_replies")
    .select("id").eq("org_id", orgId).eq("keyword", "menu").maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (existing) {
    const { error } = await svc.from("whatsapp_auto_replies")
      .update({ reply, is_active: true })
      .eq("org_id", orgId).eq("id", (existing as Row).id as string)
      .then((r) => r, () => ({ error: { message: "update failed" } }));
    if (error) return { ok: false, warnings, error: error.message };
    return { ok: true, ruleId: (existing as Row).id as string, reply, warnings };
  }
  const { data, error } = await svc.from("whatsapp_auto_replies").insert({
    org_id: orgId, keyword: "menu", reply, is_active: true,
  }).select("id").single().then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
  if (error || !data)
    return { ok: false, warnings, error: error?.message ?? "MENU rule could not be created." };
  warnings.push("MENU replies only reach senders who already exist as a lead/contact (existing webhook resolves the workspace by phone match; unknown senders are dropped).");
  return { ok: true, ruleId: (data as Row).id as string, reply, warnings };
}

/**
 * Repair/complete inbound attach for one phone: link the shared-inbox
 * conversation (and any unlinked inbound messages) to the matching
 * contact. Tries E.164 and 10-digit forms (webhook matches exact
 * only). Safe to call repeatedly; coordinator can wire it into the
 * webhook after its conversation upsert.
 */
export async function attachInboundWhatsAppToContact(
  svc: Svc, orgId: string, input: { phone: string }
): Promise<{ ok: boolean; contactId?: string; conversationUpdated?: boolean;
             messagesUpdated?: number; warnings: string[]; error?: string }> {
  const warnings: string[] = [];
  const normalized = normalizePhone(cleanText(input.phone, 24));
  if (normalized.length < 10)
    return { ok: false, warnings, error: "A valid phone number is required." };
  const variants = Array.from(new Set([
    normalized,
    normalized.startsWith("91") && normalized.length === 12
      ? normalized.slice(2) : normalized,
    `+${normalized}`,
  ]));

  let contactId: string | undefined;
  for (const variant of variants) {
    const { data } = await svc.from("contacts").select("id")
      .eq("org_id", orgId).eq("phone", variant).limit(1).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (data) { contactId = (data as Row).id as string; break; }
  }
  if (!contactId)
    return {
      ok: false, warnings,
      error: "No contact in this workspace matches that phone (tried E.164 and 10-digit forms); nothing attached.",
    };

  const { data: conversations, error: convError } = await svc
    .from("whatsapp_conversations")
    .update({ contact_id: contactId })
    .eq("org_id", orgId).in("phone", variants)
    .select("id").then((r) => r, () => ({ data: null, error: { message: "update failed" } }));
  if (convError) warnings.push(`Conversation link failed (${convError.message}).`);

  const { data: messages, error: msgError } = await svc
    .from("whatsapp_messages")
    .update({ related_type: "contact", related_id: contactId })
    .eq("org_id", orgId).in("to_phone", variants).is("related_id", null)
    .select("id").then((r) => r, () => ({ data: null, error: { message: "update failed" } }));
  if (msgError) warnings.push(`Message link failed (${msgError.message}).`);

  return {
    ok: true, contactId,
    conversationUpdated: ((conversations ?? []) as Row[]).length > 0,
    messagesUpdated: ((messages ?? []) as Row[]).length,
    warnings,
  };
}
