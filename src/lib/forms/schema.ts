/**
 * Form schema settings: endings, CRM mapping, conditional visibility,
 * calculations, URL prefill and answer recall (Phase 3 Forms slice).
 *
 * The field registry itself stays in src/lib/form-fields.ts (40 types,
 * no duplicate registry). This module adds the typed settings that ride
 * in web_forms.settings / draft_settings jsonb and are snapshotted into
 * form_versions at publish time. Pure functions — unit-tested, and used
 * identically by the public renderer and the server submission path so
 * client and server can never disagree about logic.
 */
import type { FormField } from "../form-fields.ts";
import { isPublicHttpsUrl } from "../hardening.ts";

export const DISPLAY_ONLY_TYPES = [
  "heading", "description", "divider", "page_break", "unique_id",
] as const;
export const isDisplayOnly = (type: string) =>
  (DISPLAY_ONLY_TYPES as readonly string[]).includes(type);

export type FormStatus = "draft" | "published" | "archived";

/** A thank-you outcome; conditional endings win over the default. */
export interface FormEnding {
  id: string;
  title: string;
  message: string;
  /** Show only when this field's answer matches (blank = any answer). */
  whenField?: string;
  whenEquals?: string;
  /** Optional https redirect instead of the thank-you screen. */
  redirectUrl?: string;
}

/**
 * Explicit form-to-CRM mapping (spec §34.6). Field-level targets stay on
 * each field's `mapTo`; this records the destination, the duplicate
 * rule and the consent rule so they are reviewable before publish
 * instead of being implicit in the submission code.
 */
/** Where a submission lands (Phase 4 extends Phase 3's lead-only). */
export type MappingTarget =
  | "lead" | "contact" | "ticket" | "subscriber" | "booking";
export const MAPPING_TARGETS: MappingTarget[] = [
  "lead", "contact", "ticket", "subscriber", "booking",
];
export const MAPPING_TARGET_LABEL: Record<MappingTarget, string> = {
  lead: "CRM Lead",
  contact: "CRM Contact",
  ticket: "Desk ticket",
  subscriber: "Campaign subscriber (contact + consent)",
  booking: "Booking (appointment)",
};

export interface CrmMapping {
  target: MappingTarget;
  dedupeBy: ("email" | "phone")[];
  /** update = reuse + fill blanks; create = always new (email unique
   *  index may still reuse); review = store submission, create no lead. */
  onDuplicate: "update" | "create" | "review";
  /** When true, a submission without consent creates no lead. */
  requireConsent: boolean;
  /** Consent field id; null = first consent/terms field, if any. */
  consentFieldId: string | null;
}

export interface FormSettings {
  endings: FormEnding[];
  crmMapping: CrmMapping;
  /** Draft display mode, copied to web_forms.display_mode at publish. */
  displayMode?: "classic" | "card";
}

export function defaultCrmMapping(fields: FormField[] = []): CrmMapping {
  const consent = fields.find((f) => f.type === "consent" || f.type === "terms");
  return {
    target: "lead",
    dedupeBy: ["email", "phone"],
    onDuplicate: "update",
    requireConsent: false,
    consentFieldId: consent?.id ?? null,
  };
}

export function defaultSettings(fields: FormField[] = []): FormSettings {
  return { endings: [], crmMapping: defaultCrmMapping(fields) };
}

/** Coerce untrusted jsonb (DB row, AI output) into typed settings. */
export function normalizeSettings(
  raw: unknown,
  fields: FormField[] = []
): FormSettings {
  const base = defaultSettings(fields);
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Record<string, unknown>;
  const endings: FormEnding[] = Array.isArray(r.endings)
    ? (r.endings as Record<string, unknown>[])
        .filter((e) => e && typeof e === "object")
        .slice(0, 10)
        .map((e, i) => ({
          id: String(e.id ?? `ending_${i + 1}`).slice(0, 60),
          title: String(e.title ?? "Thank you!").slice(0, 120),
          message: String(e.message ?? "").slice(0, 500),
          whenField: e.whenField ? String(e.whenField).slice(0, 80) : undefined,
          whenEquals:
            e.whenEquals != null && String(e.whenEquals) !== ""
              ? String(e.whenEquals).slice(0, 200)
              : undefined,
          redirectUrl:
            typeof e.redirectUrl === "string" &&
            isPublicHttpsUrl(e.redirectUrl)
              ? e.redirectUrl.slice(0, 500)
              : undefined,
        }))
    : [];
  const m = (r.crmMapping ?? {}) as Record<string, unknown>;
  const dedupeBy = (Array.isArray(m.dedupeBy) ? m.dedupeBy : base.crmMapping.dedupeBy)
    .filter((d): d is "email" | "phone" => d === "email" || d === "phone");
  return {
    endings,
    displayMode:
      r.displayMode === "card" || r.displayMode === "classic"
        ? r.displayMode
        : undefined,
    crmMapping: {
      target: (MAPPING_TARGETS as string[]).includes(String(m.target))
        ? (m.target as MappingTarget)
        : "lead",
      dedupeBy: dedupeBy.length ? [...new Set(dedupeBy)] : ["email"],
      onDuplicate:
        m.onDuplicate === "create" || m.onDuplicate === "review"
          ? m.onDuplicate
          : "update",
      requireConsent: m.requireConsent === true,
      consentFieldId:
        typeof m.consentFieldId === "string" && m.consentFieldId
          ? m.consentFieldId
          : base.crmMapping.consentFieldId,
    },
  };
}

/** Human-readable mapping summary for review screens (never hardcoded). */
export function mappingSummary(
  fields: FormField[],
  mapping: CrmMapping
): string[] {
  const lines: string[] = [];
  const targetLabel = MAPPING_TARGET_LABEL[mapping.target];
  lines.push(`Submissions create/update: ${targetLabel}`);
  for (const slot of ["name", "email", "phone", "company", "message"] as const) {
    const f = fields.find((x) => x.mapTo === slot);
    lines.push(
      f
        ? `“${f.label}” → ${targetLabel} ${slot}`
        : `${targetLabel} ${slot}: not mapped${slot === "name" ? " (falls back to “Form respondent”)" : ""}`
    );
  }
  if (mapping.target === "subscriber")
    lines.push("Subscriber: email + explicit consent are always required; an earlier unsubscribe is cleared only with that consent.");
  if (mapping.target === "booking")
    lines.push("Booking: the first date/time answer becomes the appointment start; without one, no booking is created.");
  if (mapping.target === "ticket")
    lines.push("Ticket: every submission opens a Desk ticket (duplicates are new tickets, linked to a matching contact when found).");
  if (["lead", "contact", "subscriber"].includes(mapping.target)) lines.push(
    `Duplicates matched by ${mapping.dedupeBy.join(" or ")} → ${
      mapping.onDuplicate === "update"
        ? "update the existing record (fill blanks, keep history)"
        : mapping.onDuplicate === "review"
          ? "hold for review (nothing created)"
          : "create a new record"
    }`
  );
  const consent = fields.find((f) => f.id === mapping.consentFieldId);
  lines.push(
    consent
      ? `Consent from “${consent.label}”${mapping.requireConsent || mapping.target === "subscriber" ? " — required before anything is created" : " — recorded; WhatsApp opt-in follows it"}`
      : "No consent field — add one before sending marketing/WhatsApp follow-ups"
  );
  return lines;
}

/** Conditional visibility: single-condition show/hide (existing schema). */
export function isFieldVisible(
  field: FormField,
  answers: Record<string, string>
): boolean {
  if (!field.whenField) return true;
  const other = (answers[field.whenField] ?? "").trim();
  if (!field.whenEquals) return other.length > 0;
  // Multi-choice answers are comma-joined; match any chosen option.
  return other
    .split(",")
    .some((part) => part.trim().toLowerCase() === field.whenEquals!.toLowerCase());
}

export const visibleFields = (
  fields: FormField[],
  answers: Record<string, string>
) => fields.filter((f) => isFieldVisible(f, answers));

/** Calculation: sum of numeric answers × factor (server re-computes). */
export function computeCalculation(
  field: FormField,
  answers: Record<string, string>
): number {
  const sum = (field.calcFields ?? []).reduce(
    (s, id) => s + (Number(answers[id]) || 0),
    0
  );
  return Math.round(sum * (field.calcFactor ?? 1) * 100) / 100;
}

/** First matching conditional ending, else the unconditional one. */
export function chooseEnding(
  endings: FormEnding[],
  answers: Record<string, string>
): FormEnding | null {
  const conditional = endings.find(
    (e) =>
      e.whenField &&
      isFieldVisible(
        { id: e.id, type: "text", label: e.title, whenField: e.whenField, whenEquals: e.whenEquals },
        answers
      )
  );
  return conditional ?? endings.find((e) => !e.whenField) ?? null;
}

/**
 * URL prefill: ?prefill_<fieldId>=value or ?<fieldId>=value for fields
 * that exist. Display-only and signature/file fields are never
 * prefilled. Values are capped; they are untrusted respondent input.
 */
export function parsePrefill(
  params: Record<string, string | string[] | undefined>,
  fields: FormField[]
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of fields) {
    if (isDisplayOnly(field.type) || field.type === "signature" || field.type === "file")
      continue;
    const raw = params[`prefill_${field.id}`] ?? params[field.id];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value === "string" && value.trim())
      out[field.id] = value.trim().slice(0, 500);
  }
  return out;
}

/** Answer recall: {{fieldId}} or {{Field label}} in copy → the answer. */
export function recall(
  text: string,
  answers: Record<string, string>,
  fields: FormField[]
): string {
  return text.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_m, key: string) => {
    const field =
      fields.find((f) => f.id === key) ??
      fields.find((f) => f.label.toLowerCase() === key.toLowerCase());
    return field ? (answers[field.id] ?? "") : "";
  });
}

/** Views/starts/completions funnel; rates only where instrumented. */
export function formAnalytics(input: {
  views: number;
  starts: number;
  completions: number;
}) {
  const pct = (n: number, d: number) =>
    d > 0 ? Math.round((n / d) * 1000) / 10 : null;
  return {
    ...input,
    startRate: pct(input.starts, input.views),
    completionRate: pct(input.completions, input.starts),
    conversionRate: pct(input.completions, input.views),
  };
}
