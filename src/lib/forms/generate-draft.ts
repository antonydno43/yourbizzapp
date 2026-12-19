/**
 * AI form draft generation (Phase 3, spec §34.1): prompt → reviewable
 * draft (fields, conditional branches, endings, CRM mapping) built on
 * the existing Urbis purpose engine (generateFormDraft) — no duplicate
 * generator. The draft is NEVER published by generation; callers save
 * it as a draft form/version and a human approves → publish.
 *
 * Prompt extras beyond the purpose templates are deterministic and
 * visible in `assumptions`: consent, attachments, company/website/
 * budget/timeline/goals mentions, "if they select X, ask about Y"
 * conditional branches, and one-question-at-a-time (card) mode.
 */
import { generateFormDraft } from "../urbis/generate.ts";
import type { FormField } from "../form-fields.ts";
import {
  defaultCrmMapping, type FormSettings,
} from "./schema.ts";
import { validateFormSchema, type FormIssue } from "./validate.ts";

export interface AiFormDraft {
  name: string;
  headline: string;
  description: string;
  purpose: string;
  fields: FormField[];
  theme: Record<string, unknown>;
  successMessage: string;
  settings: FormSettings;
  assumptions: string[];
  issues: FormIssue[];
}

const slugId = (label: string) =>
  label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "field";

function uniqueId(base: string, fields: FormField[]): string {
  let id = base;
  let n = 2;
  while (fields.some((f) => f.id === id)) id = `${base}_${n++}`;
  return id;
}

const titleCase = (s: string) =>
  s.trim().replace(/\s+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/** "If the client selects SEO, ask about current search traffic." */
export function parseConditionalBranches(prompt: string): { option: string; ask: string }[] {
  const out: { option: string; ask: string }[] = [];
  const re = /\bif\s+(?:the\s+\w+\s+|they\s+|you\s+|a\s+\w+\s+)?(?:selects?|chooses?|picks?|answers?)\s+["“']?([a-z][a-z0-9 /&-]{1,30}?)["”']?\s*,\s*ask\s+(?:about\s+|for\s+)?([^.;]+)/gi;
  for (const m of prompt.matchAll(re)) {
    const option = m[1].trim();
    const ask = m[2].trim().replace(/\s+and\s+(?:send|notify).*$/i, "");
    if (option && ask && out.length < 6) out.push({ option, ask });
  }
  return out;
}

export function buildAiFormDraft(prompt: string): AiFormDraft {
  const base = generateFormDraft(prompt);
  const assumptions: string[] = [
    `Purpose detected: ${base.purpose} (fields from the existing Urbis form engine)`,
  ];
  const fields: FormField[] = base.fields.map((f) => ({
    id: f.id,
    type: f.type,
    label: f.label,
    required: f.required,
    options: f.options ? [...f.options] : undefined,
    placeholder: f.placeholder,
    help: f.help,
    width: f.width,
    mapTo: f.mapTo,
  }));
  const has = (re: RegExp) =>
    fields.some((f) => re.test(f.id) || re.test(f.label.toLowerCase()));
  const insertBeforeMessage = (field: FormField) => {
    const idx = fields.findIndex((f) => f.mapTo === "message");
    if (idx === -1) fields.push(field);
    else fields.splice(idx, 0, field);
  };
  const t = prompt.toLowerCase();

  // Explicit collect-list mentions the purpose template may miss.
  const extras: { when: RegExp; field: () => FormField; note: string }[] = [
    { when: /\bcompany (size|name)\b/, note: "Added company field from the brief",
      field: () => ({ id: "company", type: "text", label: "Company", mapTo: "company", width: "half" }) },
    { when: /\bwebsite\b/, note: "Added website field from the brief",
      field: () => ({ id: "website", type: "website", label: "Website", width: "half" }) },
    { when: /\b(monthly )?budget\b/, note: "Added budget field from the brief",
      field: () => ({ id: "budget", type: "currency", label: "Monthly budget (₹)", width: "half" }) },
    { when: /\btimeline\b/, note: "Added timeline field from the brief",
      field: () => ({ id: "timeline", type: "dropdown", label: "Timeline", width: "half",
        options: ["Immediately", "Within 1 month", "1–3 months", "Just exploring"] }) },
    { when: /\bgoals?\b/, note: "Added goals field from the brief",
      field: () => ({ id: "goals", type: "textarea", label: "Your goals" }) },
    { when: /\b(attach|attachment|upload|resume|cv|document)s?\b/, note: "Added file upload from the brief",
      field: () => ({ id: "attachment", type: "file", label: "Attachment" }) },
    { when: /\btarget locations?\b|\bcities\b/, note: "Added target locations from the brief",
      field: () => ({ id: "target_locations", type: "text", label: "Target locations" }) },
  ];
  for (const extra of extras) {
    if (!extra.when.test(t)) continue;
    const field = extra.field();
    if (has(new RegExp(`^${field.id}$`)) || fields.some((f) => f.id === field.id)) continue;
    field.id = uniqueId(field.id, fields);
    insertBeforeMessage(field);
    assumptions.push(extra.note);
  }

  // Conditional branches: ensure a choice field carries each option,
  // then add the follow-up question shown only for that option.
  const branches = parseConditionalBranches(prompt);
  if (branches.length) {
    const choiceCandidates = fields.filter(
      (f) => (f.type === "dropdown" || f.type === "radio" || f.type === "checkboxes") &&
        /service|interest|need|looking|plan/i.test(`${f.id} ${f.label}`)
    );
    let choice =
      choiceCandidates.find((f) => /service/i.test(`${f.id} ${f.label}`)) ??
      choiceCandidates[0];
    if (!choice) {
      choice = {
        id: uniqueId("services_required", fields),
        type: "checkboxes",
        label: "Services required",
        options: [],
      };
      insertBeforeMessage(choice);
      assumptions.push("Added “Services required” choice field for the conditional branches");
    }
    choice.options = choice.options ?? [];
    for (const branch of branches) {
      const option = titleCase(branch.option);
      if (!choice.options.some((o) => o.toLowerCase() === option.toLowerCase()))
        choice.options.push(option);
      const label = titleCase(branch.ask.replace(/^(their|your|the)\s+/i, ""));
      const field: FormField = {
        id: uniqueId(slugId(label), fields),
        type: /budget|spend|cost|price|amount/i.test(label) ? "currency" : "text",
        label,
        whenField: choice.id,
        whenEquals: option,
      };
      insertBeforeMessage(field);
      assumptions.push(`Conditional: “${label}” shows only when ${choice.label} includes ${option}`);
    }
    if (!choice.options.some((o) => o.toLowerCase() === "other"))
      choice.options.push("Other");
  }

  // Consent: explicit in the brief, or whenever follow-up marketing is
  // implied. Required only when the brief says so.
  let consentField: FormField | undefined;
  if (/\bconsent\b|\bagree to\b|\bterms\b/.test(t) &&
      !fields.some((f) => f.type === "consent" || f.type === "terms")) {
    consentField = {
      id: uniqueId("consent", fields),
      type: "consent",
      label: "Consent",
      help: "I agree to be contacted about my enquiry and accept the privacy policy.",
      required: /\bconsent\b/.test(t),
    };
    fields.push(consentField);
    assumptions.push("Added consent checkbox; lead creation records it and WhatsApp opt-in follows it");
  }

  const cardMode = /\bone (question|field) at a time\b|\bconversational\b|\btypeform\b|\bcard mode\b/.test(t);
  const multiStep = /\bmulti[- ]?step\b|\bpage breaks?\b|\bsections?\b/.test(t);
  if (multiStep && !cardMode && fields.length > 6 &&
      !fields.some((f) => f.type === "page_break")) {
    const mid = Math.floor(fields.length / 2);
    fields.splice(mid, 0, {
      id: uniqueId("page_break_1", fields), type: "page_break", label: "Page break",
    });
    assumptions.push("Multi-step: added a page break midway (classic mode)");
  }
  if (cardMode) assumptions.push("One-question-at-a-time (card) mode from the brief");

  const mapping = defaultCrmMapping(fields);
  if (consentField) mapping.consentFieldId = consentField.id;
  if (/\bqualified\b.*\b(crm|lead)\b|\bsend qualified\b/.test(t))
    assumptions.push("Qualified submissions go to CRM as leads via the explicit mapping; review the duplicate/consent rules before publish");

  const settings: FormSettings = {
    endings: [{
      id: "default",
      title: "Thank you!",
      message: base.successMessage,
    }],
    crmMapping: mapping,
    displayMode: cardMode ? "card" : "classic",
  };

  return {
    name: base.name,
    headline: base.headline,
    description: base.description,
    purpose: base.purpose,
    fields,
    theme: { ...base.theme, purpose: base.purpose },
    successMessage: base.successMessage,
    settings,
    assumptions,
    issues: validateFormSchema(fields, settings),
  };
}
