/**
 * Studio chat edits for a form draft (Phase 3): add/remove/require/
 * rename a field as a preview proposal. Nothing is written until the
 * user applies the proposal, and applying only changes the draft —
 * publishing stays a separate explicit step.
 */
import { newField, type FormField } from "../form-fields.ts";

export interface FormEditResult {
  fields: FormField[];
  summary: string[];
  needsClarification?: string;
}

const TYPE_HINTS: [RegExp, string, string][] = [
  [/\bphone|whatsapp|mobile\b/, "phone", "Phone / WhatsApp"],
  [/\bemail\b/, "email", "Email"],
  [/\bbudget|price|amount\b/, "currency", "Your budget (₹)"],
  [/\bdate\b/, "date", "Preferred date"],
  [/\btime|slot\b/, "appointment", "Preferred time"],
  [/\baddress|location|city|area\b/, "text", "Your city / area"],
  [/\bcompany|business name\b/, "text", "Company"],
  [/\bwebsite\b/, "website", "Website"],
  [/\bconsent|terms|agree\b/, "consent", "Consent"],
  [/\bfile|upload|resume|attachment\b/, "file", "Attachment"],
  [/\brating|feedback|stars?\b/, "rating", "Your rating"],
  [/\bmessage|notes?|details?\b/, "textarea", "Anything else?"],
  [/\bname\b/, "name", "Your name"],
];

const findField = (fields: FormField[], phrase: string) => {
  const p = phrase.toLowerCase().trim();
  return (
    fields.find((f) => f.label.toLowerCase() === p) ??
    fields.find((f) => f.label.toLowerCase().includes(p) || p.includes(f.label.toLowerCase())) ??
    fields.find((f) => p.split(/\s+/).some((w) => w.length > 3 && f.label.toLowerCase().includes(w)))
  );
};

export function applyFormEditIntent(
  fields: FormField[],
  prompt: string
): FormEditResult {
  const t = prompt.trim();
  const lower = t.toLowerCase();

  const rename = t.match(/rename\s+(?:the\s+)?["“']?(.+?)["”']?\s+(?:field\s+)?to\s+["“']?(.+?)["”']?$/i);
  if (rename) {
    const field = findField(fields, rename[1]);
    if (!field)
      return { fields, summary: [], needsClarification: `I could not find a field matching “${rename[1]}”. Fields: ${fields.map((f) => f.label).join(", ")}.` };
    const label = rename[2].trim().slice(0, 120);
    return {
      fields: fields.map((f) => (f.id === field.id ? { ...f, label } : f)),
      summary: [`Renamed “${field.label}” to “${label}”`],
    };
  }

  const remove = t.match(/\b(?:remove|delete|drop)\s+(?:the\s+)?(.+?)(?:\s+field|\s+question)?$/i);
  if (remove && !/\badd\b/.test(lower)) {
    const field = findField(fields, remove[1]);
    if (!field)
      return { fields, summary: [], needsClarification: `I could not find a field matching “${remove[1]}” to remove.` };
    return {
      fields: fields.filter((f) => f.id !== field.id),
      summary: [`Removed “${field.label}”`],
    };
  }

  const required = t.match(/\bmake\s+(?:the\s+)?(.+?)(?:\s+field)?\s+(required|optional)\b/i);
  if (required) {
    const field = findField(fields, required[1]);
    if (!field)
      return { fields, summary: [], needsClarification: `I could not find a field matching “${required[1]}”.` };
    const isRequired = required[2].toLowerCase() === "required";
    return {
      fields: fields.map((f) => (f.id === field.id ? { ...f, required: isRequired } : f)),
      summary: [`“${field.label}” is now ${isRequired ? "required" : "optional"}`],
    };
  }

  if (/\badd\b/.test(lower)) {
    const hint = TYPE_HINTS.find(([re]) => re.test(lower));
    const labelMatch = t.match(/add\s+(?:a|an|the)?\s*(.+?)\s+(?:field|question)\b/i);
    if (!hint && !labelMatch)
      return { fields, summary: [], needsClarification: "Which field should I add? Try “add a phone field” or “add a budget field”." };
    const type = hint?.[1] ?? "text";
    const label = labelMatch && !/^(a|an|the)$/i.test(labelMatch[1])
      ? labelMatch[1].trim().replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 120)
      : hint![2];
    if (fields.some((f) => f.label.toLowerCase() === label.toLowerCase()))
      return { fields, summary: [], needsClarification: `“${label}” is already on the form.` };
    const field: FormField = { ...newField(type), label };
    if (type === "consent")
      field.help = "I agree to be contacted about my enquiry and accept the privacy policy.";
    const idx = fields.findIndex((f) => f.mapTo === "message");
    const next = [...fields];
    if (idx === -1) next.push(field);
    else next.splice(idx, 0, field);
    return { fields: next, summary: [`Added “${label}” (${type})`] };
  }

  return { fields, summary: [] };
}
