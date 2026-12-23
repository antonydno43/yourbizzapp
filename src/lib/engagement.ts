/**
 * Engagement + consent + platform-auth decisions (P0-B, master audit
 * §2 items 7/8/12). Pure and dependency-light so every rule the
 * webhook routes, cron and public form run is regression-testable
 * without a database or provider:
 *
 * - Resend webhook (Svix) signature verification + event → status
 *   mapping for campaign_members / email_logs / email_suppressions.
 * - Meta WhatsApp `statuses` → whatsapp_messages status mapping.
 * - STOP-family opt-out keyword detection.
 * - Scheduled-message consent gate (the fourth send engine now runs
 *   the same suppression / do-not-contact / opt-in rules as the rest).
 * - Cron auth: fail closed in production when CRON_SECRET is unset.
 * - API-key scope: a read key may only GET, on every v1 route.
 * - Public-form upload limits (real storage, honest size cap).
 *
 * Status writes are monotonic: a late "delivered"/"opened" webhook
 * must never downgrade a member/message that already clicked/read,
 * and a bounce/complaint is terminal for that send.
 */
import crypto from "crypto";
import { uploadCheck } from "./hardening.ts";

/* ---------------- Resend webhook (Svix signing) ---------------- */

/**
 * Resend signs webhooks with Svix: headers svix-id, svix-timestamp,
 * svix-signature ("v1,<base64>" possibly several space-separated),
 * secret "whsec_<base64>". Signed content is
 * `${id}.${timestamp}.${rawBody}` HMAC-SHA256 keyed by the decoded
 * secret. Fail closed on any missing/malformed part and on stale
 * timestamps (replay window 5 minutes, Svix's own default).
 */
export function verifyResendWebhook(input: {
  secret: string | null | undefined;
  id: string | null | undefined;
  timestamp: string | null | undefined;
  signature: string | null | undefined;
  rawBody: string;
  nowSeconds?: number;
}): boolean {
  const { secret, id, timestamp, signature, rawBody } = input;
  if (!secret || !id || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return false;
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > 5 * 60) return false;
  const keyB64 = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  let key: Buffer;
  try {
    key = Buffer.from(keyB64, "base64");
  } catch {
    return false;
  }
  if (key.length === 0) return false;
  const expected = crypto
    .createHmac("sha256", key)
    .update(`${id}.${timestamp}.${rawBody}`)
    .digest();
  for (const part of signature.split(/\s+/)) {
    const [version, value] = part.split(",", 2);
    if (version !== "v1" || !value) continue;
    let given: Buffer;
    try {
      given = Buffer.from(value, "base64");
    } catch {
      continue;
    }
    if (given.length === expected.length &&
        crypto.timingSafeEqual(given, expected)) return true;
  }
  return false;
}

export interface ResendEventDecision {
  /** campaign_members.status to write, or null to leave it. */
  memberStatus: string | null;
  /** email_logs.status to write, or null to leave it. */
  logStatus: string | null;
  /** email_suppressions.reason to upsert, or null. */
  suppressionReason: "bounced" | "complained" | null;
}

/** Resend event type → honest status writes. Unknown types: null. */
export function resendEventDecision(
  type: string | null | undefined,
): ResendEventDecision | null {
  switch (type) {
    case "email.sent":
      return { memberStatus: "sent", logStatus: "sent", suppressionReason: null };
    case "email.delivered":
      return { memberStatus: "delivered", logStatus: "delivered", suppressionReason: null };
    case "email.opened":
      return { memberStatus: "opened", logStatus: "opened", suppressionReason: null };
    case "email.clicked":
      return { memberStatus: "clicked", logStatus: "clicked", suppressionReason: null };
    case "email.bounced":
      return { memberStatus: "bounced", logStatus: "bounced", suppressionReason: "bounced" };
    case "email.complained":
      return { memberStatus: "complained", logStatus: "complained", suppressionReason: "complained" };
    case "email.delivery_delayed":
      // Still in flight — recording it as bounced/failed would lie.
      return { memberStatus: null, logStatus: null, suppressionReason: null };
    default:
      return null;
  }
}

/* ---------------- Monotonic status advancement ---------------- */

const MEMBER_RANK: Record<string, number> = {
  sent: 1, delivered: 2, opened: 3, clicked: 4, responded: 5,
  bounced: 6, complained: 6,
};
const LOG_RANK: Record<string, number> = {
  queued: 0, failed: 1, sent: 2, delivered: 3, opened: 4, clicked: 5,
  bounced: 6, complained: 6,
};
const WHATSAPP_RANK: Record<string, number> = {
  queued: 0, failed: 1, sent: 2, delivered: 3, read: 4,
};

/**
 * True when `next` may replace `current`. Equal ranks never rewrite
 * (idempotent webhook retries); a terminal bounce/complaint/failure
 * is never downgraded by a late delivered/opened, and a click/read
 * is never erased by an out-of-order earlier event. A WhatsApp
 * "failed" arriving after delivered/read is ignored the same way.
 */
export function statusShouldAdvance(
  kind: "campaign_member" | "email_log" | "whatsapp",
  current: string | null | undefined,
  next: string,
): boolean {
  const ranks = kind === "campaign_member" ? MEMBER_RANK
    : kind === "email_log" ? LOG_RANK : WHATSAPP_RANK;
  const nextRank = ranks[next];
  if (nextRank == null) return false;
  const currentRank = ranks[current ?? ""] ?? -1;
  // A bounce/complaint after a recorded open/click/response is a
  // contradiction (the mail demonstrably arrived) — never let it
  // erase real engagement.
  if ((next === "bounced" || next === "complained") &&
      currentRank > (ranks.delivered ?? 2)) return false;
  // WhatsApp "failed" is terminal from queued/sent, but a failure
  // arriving after delivered/read is a contradiction — ignore it.
  if (kind === "whatsapp" && next === "failed")
    return current === "queued" || current === "sent" || current == null;
  return nextRank > currentRank;
}

/* ---------------- Meta WhatsApp statuses ---------------- */

/** Meta status string → whatsapp_messages.status, or null to ignore. */
export function whatsappStatusDecision(
  status: string | null | undefined,
): string | null {
  switch ((status ?? "").toLowerCase()) {
    case "sent": return "sent";
    case "delivered": return "delivered";
    case "read": return "read";
    case "failed": return "failed";
    default: return null; // e.g. "deleted" — nothing honest to write
  }
}

/* ---------------- STOP opt-out ---------------- */

const OPT_OUT_KEYWORDS = new Set([
  "stop", "unsubscribe", "opt out", "opt-out", "optout",
  "stop all", "remove me", "end",
]);

/**
 * Whole-message opt-out keyword only: "STOP" / "opt out." opt the
 * sender out; "please stop my order" / "cancel" do not (that is a
 * support conversation, not a consent withdrawal).
 */
export function isWhatsAppOptOutKeyword(
  text: string | null | undefined,
): boolean {
  const normalized = String(text ?? "")
    .trim().toLowerCase().replace(/[.!]+$/g, "").replace(/\s+/g, " ");
  return OPT_OUT_KEYWORDS.has(normalized);
}

/* ---------------- Send consent (shared core) ---------------- */

/**
 * The consent decision lives in src/lib/send-core.ts — the one
 * implementation campaigns / sequences / automation / scheduled
 * messages all run (Phase 8 dedupe). Re-exported here under its
 * original name so existing importers keep working; do not add a
 * second copy of the rule in this file.
 */
export {
  scheduledMessageConsent, sendConsentDecision,
  type SendConsentFacts as ScheduledConsentFacts,
  type SendConsentDecision,
} from "./send-core.ts";

/* ---------------- Cron auth (fail closed) ---------------- */

/**
 * CRON_SECRET set → exact Bearer match required. Unset → allowed
 * only outside production (local dev convenience); in production an
 * unset secret means the endpoint refuses everyone instead of being
 * world-triggerable.
 */
export function cronAuthDecision(input: {
  secret: string | null | undefined;
  authorization: string | null | undefined;
  nodeEnv?: string | null;
  vercelEnv?: string | null;
}): { allowed: boolean; reason: string } {
  const secret = input.secret ?? "";
  if (secret) {
    const ok = (input.authorization ?? "") === `Bearer ${secret}`;
    return ok
      ? { allowed: true, reason: "cron secret matched" }
      : { allowed: false, reason: "invalid cron secret" };
  }
  const production =
    input.nodeEnv === "production" || input.vercelEnv === "production";
  return production
    ? { allowed: false, reason: "CRON_SECRET is not set — refusing in production (fail closed)" }
    : { allowed: true, reason: "CRON_SECRET unset outside production (local dev)" };
}

/* ---------------- API-key scope ---------------- */

/** Read-only keys may only GET — enforced identically on every route. */
export function apiKeyScopeAllows(
  scope: string | null | undefined,
  method: string,
): boolean {
  if ((scope ?? "write") === "read") return method.toUpperCase() === "GET";
  return true;
}

/* ---------------- Public-form file upload ---------------- */

/**
 * Honest public-form cap: the file rides the server-action request
 * body, and the hosting platform rejects bodies over ~4.5 MB, so a
 * 10 MB promise would fail in production. 4 MB actually works.
 * Type allowlist is the shared uploadCheck (no HTML/SVG/scripts).
 */
export const FORM_UPLOAD_MAX_BYTES = 4 * 1024 * 1024;

export function formUploadDecision(input: {
  name: string;
  size: number;
}): { ok: true; contentType: string; extension: string } | { ok: false; error: string } {
  if (input.size > FORM_UPLOAD_MAX_BYTES)
    return { ok: false, error: "Files on this form must be 4 MB or smaller." };
  return uploadCheck(input);
}
