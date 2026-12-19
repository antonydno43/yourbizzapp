/**
 * Pure validation shared by the public flow forms (client) and their
 * server actions, so both sides enforce identical rules. No Node or
 * browser imports — safe in either bundle.
 */

import { isValidEmail } from "@/lib/security";

export { isValidEmail };

/** Indian mobile: optional +91 / 91 / 0 prefix, then 10 digits 6-9… */
export function normalizeIndianPhone(raw: string): string | null {
  const digits = String(raw ?? "").replace(/[^\d]/g, "");
  const local =
    digits.length === 12 && digits.startsWith("91") ? digits.slice(2)
    : digits.length === 11 && digits.startsWith("0") ? digits.slice(1)
    : digits;
  return /^[6-9]\d{9}$/.test(local) ? `+91${local}` : null;
}

export const isValidIndianPhone = (raw: string) =>
  normalizeIndianPhone(raw) !== null;

/** GSTIN: 2-digit state + PAN + entity + Z + checksum char. */
export function isValidGstin(raw: string): boolean {
  return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(
    String(raw ?? "").trim().toUpperCase()
  );
}

export const clean = (v: unknown, max = 300) =>
  String(v ?? "").trim().slice(0, max);

export interface ContactFields {
  name: string;
  phone: string;
  email: string;
}

/**
 * Common contact validation. Returns a visitor-facing error string or
 * null. `phoneRequired`/`emailRequired` vary per flow (order and
 * reservation need a reachable phone; newsletter needs email).
 */
export function contactError(
  f: ContactFields,
  opts: { phoneRequired?: boolean; emailRequired?: boolean; nameRequired?: boolean } = {}
): string | null {
  if (opts.nameRequired !== false && f.name.trim().length < 2)
    return "Please add your name.";
  if (opts.phoneRequired && !isValidIndianPhone(f.phone))
    return "Please add a valid 10-digit mobile number (with +91 if outside India).";
  if (!opts.phoneRequired && f.phone.trim() && !isValidIndianPhone(f.phone))
    return "That phone number doesn't look right — please check it.";
  if (opts.emailRequired && !isValidEmail(f.email.trim()))
    return "Please add a valid email address.";
  if (!opts.emailRequired && f.email.trim() && !isValidEmail(f.email.trim()))
    return "That email address doesn't look right — please check it.";
  return null;
}

/** YYYY-MM-DD that is today or later (local date of the visitor). */
export function isFutureOrTodayDate(value: string, now = new Date()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return value >= today;
}

export function guestsError(raw: string, max = 500): string | null {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max)
    return `Please add the number of guests (1–${max}).`;
  return null;
}

export const UTM_KEYS = [
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
] as const;

/** Pick UTM params out of a query string / FormData-ish record. */
export function pickUtm(
  get: (key: string) => string | null | undefined
): Record<string, string> {
  const utm: Record<string, string> = {};
  for (const k of UTM_KEYS) {
    const v = clean(get(k) ?? "", 120);
    if (v) utm[k] = v;
  }
  return utm;
}

export const inr = (n: number) =>
  `₹${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
