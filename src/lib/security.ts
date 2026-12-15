/**
 * Pure, dependency-free security helpers shared by client forms and
 * server actions. No Node imports here — this file is bundled into
 * the browser too.
 *
 * Anti-bot model for every public form (signup, login, web-to-lead):
 *  1. Honeypot — a field humans never see or fill. Bots that fill
 *     every field trip it and get a silent fake-success.
 *  2. Timing — a human needs a couple of seconds to fill a form.
 *     Submissions faster than that are treated as bots.
 *  3. Server-side rate limiting (see lib/rate-limit.ts) and, in
 *     Supabase Auth settings, optional CAPTCHA for signup/login.
 */

export const HONEYPOT_FIELD = "company_website";
export const STARTED_AT_FIELD = "form_started_at";
export const MIN_FILL_MS = 1500;

/** True when the honeypot field carries any value (a bot filled it). */
export function isHoneypotTripped(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/** True when the form was submitted implausibly fast for a human. */
export function submittedTooFast(
  startedAt: unknown,
  now: number = Date.now(),
  minMs: number = MIN_FILL_MS
): boolean {
  const start = typeof startedAt === "string" ? Number(startedAt) : NaN;
  if (!Number.isFinite(start) || start <= 0) return false;
  return now - start < minMs;
}

/** Combined bot check for a submitted public form. */
export function looksLikeBot(input: {
  honeypot: unknown;
  startedAt: unknown;
  now?: number;
}): boolean {
  return (
    isHoneypotTripped(input.honeypot) ||
    submittedTooFast(input.startedAt, input.now)
  );
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isValidEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_RE.test(value.trim());
}

/**
 * Password policy: at least 10 characters with a letter and a number.
 * Mirrors what the Supabase Auth settings should enforce server-side
 * (Authentication → Policies), so client and server agree.
 */
export function validatePassword(password: string): string | null {
  if (password.length < 10) return "Password must be at least 10 characters.";
  if (password.length > 128) return "Password must be 128 characters or fewer.";
  if (!/[a-zA-Z]/.test(password)) return "Password must contain a letter.";
  if (!/[0-9]/.test(password)) return "Password must contain a number.";
  return null;
}

/** Trim and length-cap free text before it reaches the database. */
export function cleanText(value: unknown, maxLength: number): string {
  return String(value ?? "").trim().slice(0, maxLength);
}

/** Escape user text before interpolating it into HTML email. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
