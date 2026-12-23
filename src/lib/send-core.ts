/**
 * Shared send core (Phase 8 dedupe) — the ONE consent / dispatch /
 * logging implementation behind the four send engines:
 *
 *   - Campaigns   (src/lib/campaign-send.ts, bulk audience + claim)
 *   - Sequences   (cron §1, per-enrollee drip)
 *   - Automation  (src/lib/workflows.ts send_email / send_whatsapp)
 *   - Scheduled   (cron §11, one-off scheduled_messages)
 *
 * Before this module each engine re-implemented suppression +
 * do-not-contact + WhatsApp opt-in checks and email_logs /
 * whatsapp_messages inserts, and the rules had already diverged
 * (scheduled messages once bypassed consent entirely). Engines keep
 * only what is genuinely theirs: audience selection, claim/dedupe,
 * step advancement, merge tags and result wording. Consent,
 * provider dispatch and the log row are decided here, once.
 *
 * Consent rule (identical on every engine):
 *   email    — not on email_suppressions, not do-not-contact.
 *   whatsapp — not do-not-contact, and a recorded opt-in: the
 *              trigger record's own whatsapp_opt_in when present
 *              (false is a hard no), else a lead/contact in the
 *              workspace matching the phone (last 10 digits) with
 *              whatsapp_opt_in = true. A raw number is not consent.
 *
 * Relative ".ts" imports so node --test can import this module
 * directly (same pattern as engagement.ts / custom-apps/plan.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendEmail, type SenderIdentity } from "./email.ts";
import { normalizePhone, sendWhatsApp } from "./whatsapp.ts";
import { isDoNotContact } from "./do-not-contact.ts";
import { escapeHtml } from "./security.ts";
import { unsubscribeUrl } from "./unsubscribe.ts";

export type SendChannel = "email" | "whatsapp";

export type ConsentCode =
  | "ok" | "suppressed" | "do_not_contact" | "no_whatsapp_opt_in"
  | "unsupported_channel";

export interface SendConsentFacts {
  channel: string;
  /** Recipient is on email_suppressions (email channel). */
  suppressed: boolean;
  /** Matching lead/contact (or the trigger record) is do-not-contact. */
  doNotContact: boolean;
  /** A lead/contact matching the phone recorded whatsapp_opt_in. */
  whatsappOptedIn: boolean;
  /**
   * The trigger record's own whatsapp_opt_in when it carries one
   * (automation). true allows, false is a hard no even if another
   * record with the same phone opted in; null/undefined = look up.
   */
  recordOptIn?: boolean | null;
}

export interface SendConsentDecision {
  allowed: boolean;
  code: ConsentCode;
  reason: string;
}

/** The one pure consent decision every send engine runs. */
export function sendConsentDecision(
  facts: SendConsentFacts,
): SendConsentDecision {
  if (facts.doNotContact)
    return {
      allowed: false, code: "do_not_contact",
      reason: "recipient is marked do-not-contact",
    };
  if (facts.channel === "email") {
    if (facts.suppressed)
      return {
        allowed: false, code: "suppressed",
        reason: "recipient unsubscribed / bounced (suppression list)",
      };
    return { allowed: true, code: "ok", reason: "email consent ok" };
  }
  if (facts.channel === "whatsapp") {
    if (facts.recordOptIn === false)
      return {
        allowed: false, code: "no_whatsapp_opt_in",
        reason: "no recorded WhatsApp opt-in for this number",
      };
    if (facts.recordOptIn !== true && !facts.whatsappOptedIn)
      return {
        allowed: false, code: "no_whatsapp_opt_in",
        reason: "no recorded WhatsApp opt-in for this number",
      };
    return { allowed: true, code: "ok", reason: "whatsapp opt-in recorded" };
  }
  return {
    allowed: false, code: "unsupported_channel",
    reason: `channel ${facts.channel} has no provider wired`,
  };
}

/**
 * Back-compat name: scheduled messages were the engine whose
 * consent gate was specified first (P0); it is the same decision.
 */
export const scheduledMessageConsent = sendConsentDecision;

/* ---------------- consent fact loading (DB) ---------------- */

export const phoneTail = (phone: string | null | undefined): string =>
  (phone ?? "").replace(/\D/g, "").slice(-10);

/** Escape LIKE wildcards so an address matches itself, not a pattern. */
const likeLiteral = (value: string): string =>
  value.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Case-insensitive suppression lookup for one address. */
export async function isEmailSuppressed(
  client: SupabaseClient, orgId: string, email: string,
): Promise<boolean> {
  const { data } = await client.from("email_suppressions")
    .select("id").eq("org_id", orgId)
    .ilike("email", likeLiteral(email.trim()))
    .limit(1).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  return !!data;
}

/**
 * True when a lead/contact in this workspace matching the phone
 * (last 10 digits, so +91/0 prefixes don't matter) recorded
 * whatsapp_opt_in = true. Degrades to false pre-migration.
 */
export async function hasWhatsAppOptIn(
  client: SupabaseClient, orgId: string, phone: string,
): Promise<boolean> {
  const tail = phoneTail(phone);
  if (tail.length !== 10) return false;
  for (const table of ["leads", "contacts"]) {
    const { data } = await client.from(table).select("phone")
      .eq("org_id", orgId).eq("whatsapp_opt_in", true)
      .not("phone", "is", null).limit(2000)
      .then((r) => r, () => ({ data: null }));
    if (((data ?? []) as { phone: string | null }[]).some(
      (r) => phoneTail(r.phone) === tail)) return true;
  }
  return false;
}

export interface SendConsentInput {
  orgId: string;
  channel: string;
  email?: string | null;
  phone?: string | null;
  /** Trigger record id, for do-not-contact matching by record. */
  relatedId?: string | null;
  recordOptIn?: boolean | null;
  /** Trigger record itself flagged do_not_contact. */
  recordDoNotContact?: boolean;
}

/** Load the consent facts for one recipient and decide. */
export async function checkSendConsent(
  client: SupabaseClient, input: SendConsentInput,
): Promise<SendConsentDecision> {
  const email = (input.email ?? "").trim();
  const phone = (input.phone ?? "").trim();
  const [suppressed, dnc, optedIn] = await Promise.all([
    input.channel === "email" && email
      ? isEmailSuppressed(client, input.orgId, email)
      : Promise.resolve(false),
    input.recordDoNotContact === true
      ? Promise.resolve(true)
      : isDoNotContact(client as never, input.orgId, {
          email: email || null,
          phone: phone || null,
          relatedId: input.relatedId ?? null,
        }),
    input.channel === "whatsapp" && phone && input.recordOptIn == null
      ? hasWhatsAppOptIn(client, input.orgId, phone)
      : Promise.resolve(false),
  ]);
  return sendConsentDecision({
    channel: input.channel,
    suppressed,
    doNotContact: dnc,
    whatsappOptedIn: optedIn,
    recordOptIn: input.recordOptIn ?? null,
  });
}

/**
 * Bulk email exclusions for audience-style sends (campaigns):
 * every suppressed address and every do-not-contact lead/contact
 * address in the workspace, lower-cased for set matching.
 */
export async function loadEmailExclusions(
  client: SupabaseClient, orgId: string,
): Promise<{
  suppressedEmails: string[];
  doNotContactEmails: string[];
  suppressedCount: number;
  doNotContactCount: number;
}> {
  const rows = async (
    table: string, build: (q: never) => unknown,
  ): Promise<Record<string, unknown>[]> => {
    const q = client.from(table).select("email").eq("org_id", orgId);
    const { data } = await (build(q as never) as typeof q)
      .then((r) => r, () => ({ data: null }));
    return (data ?? []) as unknown as Record<string, unknown>[];
  };
  const limit = (n: number) => (q: never) =>
    (q as { limit: (n: number) => unknown }).limit(n);
  const dncRows = (table: string) => rows(table, (q) =>
    (q as {
      eq: (c: string, v: boolean) => {
        not: (c: string, op: string, v: null) => {
          limit: (n: number) => unknown;
        };
      };
    }).eq("do_not_contact", true).not("email", "is", null).limit(5000));
  const [suppressed, dncLeads, dncContacts] = await Promise.all([
    rows("email_suppressions", limit(5000)),
    dncRows("leads"),
    dncRows("contacts"),
  ]);
  const emails = (list: Record<string, unknown>[]) =>
    list.map((r) => String(r.email ?? "").trim().toLowerCase())
      .filter(Boolean);
  const doNotContactEmails = [...emails(dncLeads), ...emails(dncContacts)];
  return {
    suppressedEmails: emails(suppressed),
    doNotContactEmails,
    suppressedCount: suppressed.length,
    doNotContactCount: doNotContactEmails.length,
  };
}

/* ---------------- scheduling ---------------- */

/** When a step/message delayed by whole days becomes due. */
export function nextSendAt(from: Date, delayDays: number): string {
  const days = Number.isFinite(delayDays) ? Math.max(0, delayDays) : 0;
  return new Date(from.getTime() + days * 86400000).toISOString();
}

/* ---------------- dispatch + logging ---------------- */

export interface DispatchResult {
  ok: boolean;
  providerId?: string;
  error?: string;
}

/** Signed unsubscribe footer appended by every marketing-style send. */
export function unsubscribeFooter(orgId: string, email: string): string {
  return `<p style="margin-top:24px;font-size:12px;color:#94a3b8">` +
    `<a href="${escapeHtml(unsubscribeUrl(orgId, email))}">Unsubscribe</a></p>`;
}

/**
 * Send one email via Resend and write its email_logs row (status +
 * provider id, so the Resend webhook can match engagement back).
 * The log insert is best-effort: a logging failure never turns a
 * delivered mail into a reported failure. `send` is injectable for
 * tests; production callers omit it.
 */
export async function dispatchEmail(
  client: SupabaseClient,
  input: {
    orgId: string;
    to: string;
    subject: string;
    html: string;
    sender?: SenderIdentity | null;
    relatedType: string;
    relatedId?: string | null;
    /**
     * Claim-row pattern (cron sendOnce): a queued email_logs row
     * was already inserted as the dedupe marker — update that row
     * with the outcome instead of inserting a second log row.
     */
    existingLogId?: string;
    send?: typeof sendEmail;
  },
): Promise<DispatchResult> {
  const res = await (input.send ?? sendEmail)({
    to: input.to, subject: input.subject, html: input.html,
    sender: input.sender,
  });
  if (input.existingLogId) {
    await client.from("email_logs")
      .update({
        status: res.ok ? "sent" : "failed",
        provider_id: res.providerId ?? null,
      })
      .eq("id", input.existingLogId)
      .then(() => undefined, () => undefined);
  } else {
    await client.from("email_logs").insert({
      org_id: input.orgId, to_email: input.to, subject: input.subject,
      status: res.ok ? "sent" : "failed",
      provider_id: res.providerId ?? null,
      related_type: input.relatedType,
      related_id: input.relatedId ?? null,
    }).then(() => undefined, () => undefined);
  }
  return res;
}

const WHATSAPP_RELATED_TYPES = new Set(["lead", "contact", "account", "deal"]);

/**
 * Send one WhatsApp message and write its whatsapp_messages row.
 * related_type is only written when it satisfies the table check
 * constraint (lead/contact/account/deal) — engine names like
 * "workflow" would fail the insert and lose the log row.
 */
export async function dispatchWhatsApp(
  client: SupabaseClient,
  input: {
    orgId: string;
    to: string;
    body: string;
    templateName?: string;
    templateParams?: string[];
    templateLanguage?: string;
    relatedType?: string | null;
    relatedId?: string | null;
    send?: typeof sendWhatsApp;
  },
): Promise<DispatchResult> {
  const to = normalizePhone(input.to);
  const res = await (input.send ?? sendWhatsApp)({
    to, body: input.body, templateName: input.templateName,
    templateParams: input.templateParams,
    templateLanguage: input.templateLanguage,
  });
  await client.from("whatsapp_messages").insert({
    org_id: input.orgId,
    direction: "outbound",
    to_phone: to,
    body: input.body,
    template_name: input.templateName ?? null,
    status: res.ok ? "sent" : "failed",
    provider_message_id: res.providerId ?? null,
    ...(input.relatedType && WHATSAPP_RELATED_TYPES.has(input.relatedType)
      ? { related_type: input.relatedType }
      : {}),
    related_id: input.relatedId ?? null,
  }).then(() => undefined, () => undefined);
  return res;
}
