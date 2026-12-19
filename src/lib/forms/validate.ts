/**
 * Field-registry validation for form schemas (Phase 3). Every AI draft,
 * builder save and publish passes through here: unknown field types,
 * duplicate ids, broken conditional/calculation references, unreachable
 * branches and required-but-hidden conflicts are caught before a form
 * can go live. Errors block publish; warnings are shown for review.
 */
import { FIELD_TYPES, fieldDef, type FormField } from "../form-fields.ts";
import { isDisplayOnly, type FormSettings } from "./schema.ts";
import { isPublicHttpsUrl } from "../hardening.ts";

export interface FormIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
  fieldId?: string;
}

const NUMERIC_TYPES = ["number", "decimal", "currency", "payment", "calculation", "rating", "scale", "nps", "slider"];
const MAP_SLOTS = ["name", "email", "phone", "company", "message"];

export function validateFormSchema(
  fields: FormField[],
  settings?: FormSettings
): FormIssue[] {
  const issues: FormIssue[] = [];
  const err = (code: string, message: string, fieldId?: string) =>
    issues.push({ severity: "error", code, message, fieldId });
  const warn = (code: string, message: string, fieldId?: string) =>
    issues.push({ severity: "warning", code, message, fieldId });

  if (!Array.isArray(fields) || fields.length === 0) {
    err("no_fields", "The form has no fields yet — add at least one question.");
    return issues;
  }
  if (fields.length > 200)
    err("too_many_fields", `Too many fields (${fields.length}); the limit is 200.`);

  const known = new Set(FIELD_TYPES.map((f) => f.type));
  const byId = new Map<string, FormField>();
  for (const field of fields) {
    if (!field.id || typeof field.id !== "string")
      err("missing_id", `Field “${field.label ?? "?"}” has no id.`);
    else if (byId.has(field.id))
      err("duplicate_id", `Duplicate field id “${field.id}” — answers would collide.`, field.id);
    else byId.set(field.id, field);

    if (!known.has(field.type))
      err("unknown_type", `“${field.label}” uses unknown field type “${field.type}”.`, field.id);
    if (!isDisplayOnly(field.type) && !String(field.label ?? "").trim())
      err("missing_label", "A field has an empty label.", field.id);

    const def = fieldDef(field.type);
    if (def.hasOptions) {
      const options = (field.options ?? []).filter((o) => String(o).trim());
      if (options.length < 2)
        err("missing_options", `“${field.label}” needs at least two options.`, field.id);
      if (new Set(options.map((o) => o.toLowerCase())).size !== options.length)
        warn("duplicate_options", `“${field.label}” repeats an option.`, field.id);
    }
    if (field.type === "matrix" && !(field.rows ?? []).some((r) => String(r).trim()))
      err("missing_rows", `Matrix “${field.label}” needs at least one row.`, field.id);
    if (def.hasRange && field.min != null && field.max != null && field.min >= field.max)
      err("bad_range", `“${field.label}” has min ≥ max.`, field.id);
    if (field.type === "hidden" && field.required)
      err("required_hidden", `Hidden field “${field.label}” cannot be required — respondents cannot fill it.`, field.id);
    if (isDisplayOnly(field.type) && field.required)
      warn("required_display", `Display element “${field.label}” is marked required; it will be ignored.`, field.id);
    if (field.mapTo && !MAP_SLOTS.includes(field.mapTo))
      err("bad_mapping", `“${field.label}” maps to unknown lead slot “${field.mapTo}”.`, field.id);
    if (field.correctOption) {
      const options = field.options ?? [];
      if (options.length && !options.some((o) => o.toLowerCase() === field.correctOption!.toLowerCase()))
        err("bad_quiz_answer", `Quiz answer for “${field.label}” is not one of its options.`, field.id);
    }
  }

  // One field per lead slot, or the mapping is ambiguous.
  for (const slot of MAP_SLOTS) {
    const mapped = fields.filter((f) => f.mapTo === slot);
    if (mapped.length > 1)
      err("duplicate_mapping", `${mapped.length} fields map to Lead ${slot} (${mapped.map((f) => `“${f.label}”`).join(", ")}); keep one.`);
  }
  if (!fields.some((f) => f.mapTo === "email" || f.type === "email") &&
      !fields.some((f) => f.mapTo === "phone" || f.type === "phone"))
    warn("no_contact_field", "No email or phone field — submissions cannot become reachable CRM leads or be deduplicated.");

  // Conditional logic: references, reachability, cycles, required traps.
  for (const field of fields) {
    if (field.whenField) {
      const target = byId.get(field.whenField);
      if (!target)
        err("broken_condition", `“${field.label}” shows based on a field that no longer exists.`, field.id);
      else if (field.whenField === field.id)
        err("self_condition", `“${field.label}” depends on itself.`, field.id);
      else {
        if (isDisplayOnly(target.type))
          err("condition_on_display", `“${field.label}” depends on display element “${target.label}”, which has no answer.`, field.id);
        if (field.whenEquals && (target.options ?? []).length &&
            !target.options!.some((o) => o.toLowerCase() === field.whenEquals!.toLowerCase()) &&
            !["Yes", "No"].includes(field.whenEquals))
          err("unreachable_branch", `“${field.label}” can never show: “${target.label}” has no option “${field.whenEquals}”.`, field.id);
        if (fields.indexOf(target) > fields.indexOf(field))
          warn("condition_after", `“${field.label}” depends on “${target.label}”, which appears after it — respondents may never trigger it in card mode.`, field.id);
      }
    }
    if (field.type === "calculation") {
      const refs = field.calcFields ?? [];
      if (!refs.length)
        warn("empty_calculation", `Calculation “${field.label}” sums no fields, so it always shows 0.`, field.id);
      for (const ref of refs) {
        const target = byId.get(ref);
        if (!target)
          err("broken_calculation", `Calculation “${field.label}” references a deleted field.`, field.id);
        else if (!NUMERIC_TYPES.includes(target.type))
          err("non_numeric_calculation", `Calculation “${field.label}” sums “${target.label}”, which is not numeric.`, field.id);
        else if (ref === field.id)
          err("self_calculation", `Calculation “${field.label}” sums itself.`, field.id);
      }
      if (field.calcFactor != null && (!Number.isFinite(field.calcFactor) || field.calcFactor === 0))
        err("bad_calc_factor", `Calculation “${field.label}” has an invalid factor.`, field.id);
    }
  }
  // Cycle detection over whenField chains.
  for (const field of fields) {
    const seen = new Set<string>([field.id]);
    let cur: FormField | undefined = field;
    while (cur?.whenField) {
      if (seen.has(cur.whenField)) {
        err("condition_cycle", `Conditional logic loops back to “${field.label}”.`, field.id);
        break;
      }
      seen.add(cur.whenField);
      cur = byId.get(cur.whenField);
    }
  }

  if (settings) {
    for (const ending of settings.endings) {
      if (!ending.message.trim() && !ending.redirectUrl)
        warn("empty_ending", `Ending “${ending.title}” has no message or redirect.`);
      if (ending.whenField && !byId.has(ending.whenField))
        err("broken_ending", `Ending “${ending.title}” depends on a deleted field.`);
      if (ending.redirectUrl && !isPublicHttpsUrl(ending.redirectUrl))
        err("bad_ending_redirect", `Ending “${ending.title}” redirect must be an https URL on a public host.`);
    }
    const consentId = settings.crmMapping.consentFieldId;
    if (consentId && !byId.has(consentId))
      err("broken_consent", "The CRM mapping points at a consent field that no longer exists.");
    if (settings.crmMapping.requireConsent && consentId) {
      const consentField = byId.get(consentId);
      if (consentField && !consentField.required)
        warn("consent_not_required_field", "Consent is required before lead creation but the consent checkbox itself is optional — respondents who skip it will be asked to tick it.");
    }
    if (settings.crmMapping.requireConsent && !consentId)
      err("consent_required_missing", "Consent is required before lead creation, but the form has no consent field — no submission could ever create a lead.");
  }

  return issues;
}

export const formErrors = (issues: FormIssue[]) =>
  issues.filter((i) => i.severity === "error");
