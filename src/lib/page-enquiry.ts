import { isValidEmail } from "./security.ts";

/**
 * Pure helpers for the public page enquiry form (/p/[orgSlug]/[pageSlug]).
 * Kept dependency-light so they can be unit-tested without Next/Supabase.
 */

export type EnquiryErrorCode = "rate" | "fields" | "unavailable";

/** Generous human limit: 20 enquiries per hour per page per IP. */
export const ENQUIRY_RATE_LIMIT = 20;
export const ENQUIRY_RATE_WINDOW_MS = 60 * 60 * 1000;

/**
 * Rate-limit action key scoped to one page. rateLimitRequest appends the
 * client IP, so the effective bucket is per page + per IP — one busy page
 * (or one abusive visitor) never blocks enquiries on other pages.
 */
export function enquiryRateKey(pageId: string): string {
  return `page-enquiry:${pageId}`;
}

/** Name plus a phone or a valid email is required; anything else is "fields". */
export function validateEnquiry(fields: {
  name: string;
  phone: string;
  email: string;
}): EnquiryErrorCode | null {
  if (!fields.name.trim()) return "fields";
  if (!fields.phone.trim() && !isValidEmail(fields.email.trim())) return "fields";
  return null;
}

/** Banner copy per error code. Unknown codes show no banner. */
export function enquiryErrorMessage(code: string | undefined | null): string | null {
  switch (code) {
    case "rate":
      return "You've sent a few enquiries already — please wait a little while before sending another, or contact us directly.";
    case "fields":
      return "Please add your name and a phone or valid email.";
    case "unavailable":
      return "Sorry, we couldn't send your enquiry just now. Please try again in a moment, or contact us directly.";
    default:
      return null;
  }
}

/** Post-submit redirect back to the page, anchored at the enquiry form. */
export function enquiryRedirectPath(
  back: string,
  outcome: "sent" | EnquiryErrorCode
): string {
  return outcome === "sent"
    ? `${back}?sent=1#enquire`
    : `${back}?error=${outcome}#enquire`;
}

export interface LeadInsertError {
  code?: string | null;
  message?: string | null;
  details?: string | null;
  hint?: string | null;
}

export type LeadInsertErrorKind = "duplicate" | "missing-page-id" | "other";

/**
 * Classify a failed leads insert:
 * - "duplicate": unique (org_id, lower(email)) index hit — the business
 *   already has this lead, so the enquiry counts as received.
 * - "missing-page-id": leads.page_id column not migrated yet (PostgREST
 *   PGRST204 schema-cache miss, or Postgres 42703 undefined column) —
 *   retry the insert without page_id instead of losing the enquiry.
 * - "other": a real failure; surface "unavailable".
 */
export function classifyLeadInsertError(
  error: LeadInsertError | null | undefined
): LeadInsertErrorKind | null {
  if (!error) return null;
  const text = `${error.message ?? ""} ${error.details ?? ""} ${error.hint ?? ""}`;
  if (
    error.code === "PGRST204" ||
    error.code === "42703" ||
    (/page_id/.test(text) && /column|schema cache/i.test(text))
  ) {
    return "missing-page-id";
  }
  if (error.code === "23505" || /duplicate key|unique/i.test(text)) {
    return "duplicate";
  }
  return "other";
}
