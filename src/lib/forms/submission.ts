/**
 * Pure submission processing (Phase 3): raw answers → validated,
 * logic-aware answers + explicit CRM mapping + dedupe/consent decision.
 * The public server action (src/app/f/actions.ts) is a thin shell over
 * this, so acceptance §18.8–9 is testable without a database.
 *
 * Server rules that differ from the old inline code, by design:
 * - required checks only apply to fields visible under the submitted
 *   answers (a required field hidden by logic no longer deadlocks);
 * - answers for hidden-by-logic fields are dropped, not stored;
 * - calculations are recomputed server-side, never trusted;
 * - consent is read from the mapped consent field and enforced when
 *   the mapping requires it.
 */
import type { FormField } from "../form-fields.ts";
import {
  chooseEnding, computeCalculation, isDisplayOnly, isFieldVisible,
  type CrmMapping, type FormEnding, type FormSettings,
} from "./schema.ts";

export interface ProcessedSubmission {
  answers: Record<string, string>;
  mapped: Partial<Record<"name" | "email" | "phone" | "company" | "message", string>>;
  score: number | null;
  /** true/false when a consent field exists, else null. */
  consent: boolean | null;
  ending: FormEnding | null;
  /** Labels of visible required fields left blank. */
  missingRequired: string[];
  visibleFieldIds: string[];
}

const AGREED = new Set(["agreed", "yes", "true", "on", "1"]);

export function processSubmission(input: {
  fields: FormField[];
  raw: Record<string, string>;
  settings: FormSettings;
}): ProcessedSubmission {
  const { fields, raw, settings } = input;

  // Visibility is judged on the raw answers (what the respondent saw),
  // then hidden answers are dropped before anything is stored/mapped.
  const visible = fields.filter((f) => isFieldVisible(f, raw));
  const answers: Record<string, string> = {};
  for (const field of visible) {
    if (isDisplayOnly(field.type)) continue;
    let value = (raw[field.id] ?? "").trim();
    if (field.type === "calculation")
      value = String(computeCalculation(field, raw));
    if (value) answers[field.id] = value;
  }

  const missingRequired = visible
    .filter((f) => f.required && !isDisplayOnly(f.type) && f.type !== "hidden" && !answers[f.id])
    .map((f) => f.label);

  const mapped: ProcessedSubmission["mapped"] = {};
  for (const field of visible) {
    if (field.mapTo && answers[field.id] && !mapped[field.mapTo])
      mapped[field.mapTo] = answers[field.id];
  }

  let score: number | null = null;
  for (const field of visible) {
    if (field.correctOption) {
      score = (score ?? 0) +
        ((answers[field.id] ?? "").toLowerCase() === field.correctOption.toLowerCase()
          ? (field.points ?? 1) : 0);
    }
  }

  const consentField =
    fields.find((f) => f.id === settings.crmMapping.consentFieldId) ??
    fields.find((f) => f.type === "consent" || f.type === "terms");
  const consent = consentField
    ? AGREED.has((answers[consentField.id] ?? "").toLowerCase())
    : null;

  return {
    answers,
    mapped,
    score,
    consent,
    ending: chooseEnding(settings.endings, answers),
    missingRequired,
    visibleFieldIds: visible.map((f) => f.id),
  };
}

/** Indian-first phone normalisation: digits, last 10 (drops +91/0). */
export function normalizePhone(raw: string | null | undefined): string {
  const digits = String(raw ?? "").replace(/\D/g, "");
  return digits.length > 10 ? digits.slice(-10) : digits;
}

export const normalizeEmail = (raw: string | null | undefined) =>
  String(raw ?? "").trim().toLowerCase();

export interface LeadLike {
  id: string;
  email?: string | null;
  phone?: string | null;
  [key: string]: unknown;
}

/** Duplicate detection over candidate leads, per the mapping rule. */
export function findDuplicateLead<T extends LeadLike>(
  candidates: T[],
  contact: { email?: string | null; phone?: string | null },
  dedupeBy: CrmMapping["dedupeBy"]
): { lead: T; matchedBy: "email" | "phone" } | null {
  const email = normalizeEmail(contact.email);
  const phone = normalizePhone(contact.phone);
  if (dedupeBy.includes("email") && email) {
    const hit = candidates.find((l) => normalizeEmail(l.email) === email);
    if (hit) return { lead: hit, matchedBy: "email" };
  }
  if (dedupeBy.includes("phone") && phone.length >= 7) {
    const hit = candidates.find((l) => normalizePhone(l.phone) === phone);
    if (hit) return { lead: hit, matchedBy: "phone" };
  }
  return null;
}

export type LeadAction = "created" | "updated" | "review" | "none";

/**
 * "Just store the responses in Forms" (guided formDestination=
 * store_only). The schema's MappingTarget does not carry store_only
 * yet, so the guided draft stores it as crmMapping.target=
 * "store_only" plus theme.formDestination="store_only" (theme
 * survives publish, which normalises settings and would otherwise
 * coerce the target back to "lead"). Every decision path checks
 * this FIRST: a store-only submission creates no CRM lead, contact,
 * ticket, subscriber or booking — duplicate or not. (The old
 * onDuplicate:"review" encoding still created a lead whenever
 * there was no duplicate.)
 */
export const isStoreOnlyTarget = (target: unknown): boolean =>
  target === "store_only";

/**
 * Detect a store-only form from the RAW stored settings/theme,
 * before normalizeSettings coerces an unknown target to "lead".
 * Legacy guided drafts encoded it as guidedDestination/
 * formDestination "store" + onDuplicate "review" (store/orders
 * drafts share "store" but keep onDuplicate "update", so the pair
 * is unambiguous). An explicit non-lead mapping target chosen in
 * the builder wins over a stale theme marker.
 */
export function isStoreOnlyForm(rawSettings: unknown, rawTheme?: unknown): boolean {
  const s = (rawSettings && typeof rawSettings === "object"
    ? rawSettings : {}) as Record<string, unknown>;
  const mapping = (s.crmMapping && typeof s.crmMapping === "object"
    ? s.crmMapping : {}) as Record<string, unknown>;
  const theme = (rawTheme && typeof rawTheme === "object"
    ? rawTheme : {}) as Record<string, unknown>;
  const target = typeof mapping.target === "string" ? mapping.target : null;
  if (isStoreOnlyTarget(target)) return true;
  if (target && target !== "lead") return false;
  if (isStoreOnlyTarget(s.guidedDestination) ||
      isStoreOnlyTarget(theme.formDestination)) return true;
  const legacyStore = s.guidedDestination === "store" ||
    theme.formDestination === "store";
  return legacyStore && mapping.onDuplicate === "review";
}

const STORE_ONLY_DECISION = {
  action: "none" as LeadAction,
  reason: "store-only form — responses stored in Forms, no CRM lead or ticket created",
};

/**
 * What a submission may do to CRM, before any DB write. Consent gate
 * first (never create a lead the mapping forbids), then duplicate rule.
 */
export function leadDecision(input: {
  mapping: CrmMapping;
  consent: boolean | null;
  duplicate: { matchedBy: "email" | "phone" } | null;
}): { action: LeadAction; reason: string } {
  const { mapping, consent, duplicate } = input;
  if (isStoreOnlyTarget(mapping.target)) return { ...STORE_ONLY_DECISION };
  if (mapping.requireConsent && consent !== true)
    return { action: "none", reason: "consent not given and the mapping requires it" };
  if (!duplicate) return { action: "created", reason: "no duplicate lead" };
  if (mapping.onDuplicate === "review")
    return { action: "review", reason: `duplicate by ${duplicate.matchedBy}, held for review` };
  if (mapping.onDuplicate === "create")
    return { action: "created", reason: `duplicate by ${duplicate.matchedBy}, mapping says create new` };
  return { action: "updated", reason: `duplicate by ${duplicate.matchedBy}, updating existing lead` };
}

/**
 * Phase 4: decision for every mapping target. Lead/contact/subscriber
 * dedupe like Phase 3; ticket/booking always create a new record
 * (a second support request or appointment is not a duplicate).
 * Subscriber always requires explicit consent + email (marketing);
 * booking requires a parseable start time from the answers.
 */
export function mappingDecision(input: {
  mapping: CrmMapping;
  consent: boolean | null;
  duplicate: { matchedBy: "email" | "phone" } | null;
  email?: string | null;
  bookingStartsAt?: string | null;
}): { action: LeadAction; reason: string } {
  const { mapping, consent, duplicate } = input;
  if (isStoreOnlyTarget(mapping.target)) return { ...STORE_ONLY_DECISION };
  if (mapping.target === "subscriber") {
    if (consent !== true)
      return { action: "none", reason: "subscriber needs explicit consent" };
    if (!normalizeEmail(input.email))
      return { action: "none", reason: "subscriber needs an email address" };
  } else if (mapping.requireConsent && consent !== true) {
    return { action: "none", reason: "consent not given and the mapping requires it" };
  }
  if (mapping.target === "ticket")
    return { action: "created", reason: "each submission opens a Desk ticket" };
  if (mapping.target === "booking") {
    return input.bookingStartsAt
      ? { action: "created", reason: "booking start time present" }
      : { action: "none", reason: "no date/time answer — no booking created" };
  }
  if (!duplicate) return { action: "created", reason: "no duplicate record" };
  if (mapping.onDuplicate === "review")
    return { action: "review", reason: `duplicate by ${duplicate.matchedBy}, held for review` };
  if (mapping.onDuplicate === "create" && mapping.target === "lead")
    return { action: "created", reason: `duplicate by ${duplicate.matchedBy}, mapping says create new` };
  // Contacts/subscribers have a unique email index — always update.
  return { action: "updated", reason: `duplicate by ${duplicate.matchedBy}, updating existing record` };
}

/** First parseable date/datetime answer → ISO start, else null. */
export function bookingStartFromAnswers(
  fields: { id: string; type: string }[],
  answers: Record<string, string>
): string | null {
  for (const field of fields) {
    if (!["date", "datetime", "appointment"].includes(field.type)) continue;
    const raw = answers[field.id];
    if (!raw) continue;
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return null;
}

/** Immutable snapshot stored in form_versions at publish time. */
export function buildVersionSnapshot(form: {
  name: string;
  headline?: string | null;
  fields: FormField[];
  theme?: unknown;
  displayMode?: string;
  submitLabel?: string | null;
  successMessage?: string | null;
  settings: FormSettings;
}) {
  return {
    schema_version: "1.0",
    name: form.name,
    headline: form.headline ?? null,
    fields: form.fields,
    theme: form.theme ?? {},
    display_mode: form.displayMode ?? "classic",
    submit_label: form.submitLabel ?? null,
    success_message: form.successMessage ?? null,
    settings: form.settings,
  };
}
