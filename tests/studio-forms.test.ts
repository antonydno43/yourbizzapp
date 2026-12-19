import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAiFormDraft, parseConditionalBranches } from "../src/lib/forms/generate-draft.ts";
import { validateFormSchema, formErrors } from "../src/lib/forms/validate.ts";
import {
  chooseEnding, formAnalytics, isFieldVisible, mappingSummary,
  normalizeSettings, parsePrefill, recall,
} from "../src/lib/forms/schema.ts";
import {
  buildVersionSnapshot, findDuplicateLead, leadDecision,
  normalizePhone, processSubmission,
} from "../src/lib/forms/submission.ts";
import { applyFormEditIntent } from "../src/lib/forms/edit-intents.ts";
import type { FormField } from "../src/lib/form-fields.ts";

/**
 * Phase 3 Forms slice acceptance (spec §18.8–9, §34):
 * 8. conditional form created → previewed (draft) → published → valid
 *    submission stored against the published version.
 * 9. submission creates/updates a CRM Lead via explicit mapping +
 *    dedupe rule, with consent enforced.
 * DB writes are covered by the publish/submission services; here the
 * deterministic core they call is tested end to end.
 */

const SPEC_PROMPT =
  "Build a client onboarding form for a digital marketing agency. Collect contact details, company size, website, services required, monthly budget, target locations, goals, timeline, file attachments and consent. If the client selects SEO, ask about current search traffic. If they select paid ads, ask about ad budget. Send qualified submissions to CRM as leads and notify the sales team.";

/* ---------------- §18.8: conditional form draft ---------------- */

test("AI draft from the spec prompt: conditional branches, consent, mapping, valid schema", () => {
  const draft = buildAiFormDraft(SPEC_PROMPT);
  assert.equal(formErrors(draft.issues).length, 0, JSON.stringify(draft.issues));

  const branches = parseConditionalBranches(SPEC_PROMPT);
  assert.deepEqual(branches.map((b) => b.option.toLowerCase()), ["seo", "paid ads"]);

  const traffic = draft.fields.find((f) => /search traffic/i.test(f.label));
  const adBudget = draft.fields.find((f) => /ad budget/i.test(f.label));
  assert.ok(traffic?.whenField && traffic.whenEquals === "SEO", JSON.stringify(traffic));
  assert.ok(adBudget?.whenField && adBudget.whenEquals === "Paid Ads");
  assert.equal(adBudget.type, "currency");

  const choice = draft.fields.find((f) => f.id === traffic.whenField);
  assert.ok(choice?.options?.some((o) => o.toLowerCase() === "seo"));
  assert.ok(choice?.options?.some((o) => o.toLowerCase() === "paid ads"));

  for (const label of [/company/i, /website/i, /budget/i, /target locations/i, /goals/i, /timeline/i, /attachment/i, /consent/i])
    assert.ok(draft.fields.some((f) => label.test(f.label)), `missing ${label}`);
  assert.ok(draft.fields.some((f) => f.mapTo === "name"));
  assert.ok(draft.fields.some((f) => f.mapTo === "phone" || f.mapTo === "email"));

  // Explicit mapping is reviewable and consent is wired.
  const summary = mappingSummary(draft.fields, draft.settings.crmMapping).join("\n");
  assert.match(summary, /Duplicates matched by email or phone/);
  assert.match(summary, /Consent from/);
  assert.equal(draft.settings.crmMapping.target, "lead");
  assert.ok(draft.assumptions.some((a) => /Conditional/.test(a)));
});

test("draft generation never implies publish: settings carry endings + mapping for review", () => {
  const draft = buildAiFormDraft("Create a salon booking form with consent");
  assert.equal(formErrors(validateFormSchema(draft.fields, draft.settings)).length, 0);
  assert.equal(draft.settings.endings[0].id, "default");
  assert.ok(draft.settings.crmMapping.consentFieldId);
});

test("conditional visibility: hidden required field does not block, hidden answers dropped", () => {
  const fields: FormField[] = [
    { id: "name", type: "name", label: "Your name", required: true, mapTo: "name" },
    { id: "service", type: "checkboxes", label: "Services", options: ["SEO", "Paid Ads"] },
    { id: "traffic", type: "text", label: "Current search traffic", required: true, whenField: "service", whenEquals: "SEO" },
  ];
  const settings = normalizeSettings({}, fields);
  const noSeo = processSubmission({ fields, settings, raw: { name: "Asha", service: "Paid Ads", traffic: "stale" } });
  assert.deepEqual(noSeo.missingRequired, []);
  assert.equal(noSeo.answers.traffic, undefined);
  const seo = processSubmission({ fields, settings, raw: { name: "Asha", service: "SEO, Paid Ads" } });
  assert.deepEqual(seo.missingRequired, ["Current search traffic"]);
  assert.equal(isFieldVisible(fields[2], { service: "seo" }), true);
});

test("calculation is recomputed server-side, quiz scored, ending chosen", () => {
  const fields: FormField[] = [
    { id: "qty", type: "number", label: "Quantity" },
    { id: "price", type: "currency", label: "Price" },
    { id: "total", type: "calculation", label: "Total incl GST", calcFields: ["qty", "price"], calcFactor: 1.18 },
    { id: "q1", type: "radio", label: "2+2?", options: ["3", "4"], correctOption: "4", points: 5 },
    { id: "budget", type: "dropdown", label: "Budget", options: ["Under ₹10k", "Above ₹1 lakh"] },
  ];
  const settings = normalizeSettings({
    endings: [
      { id: "vip", title: "Priority", message: "Sales will call today.", whenField: "budget", whenEquals: "Above ₹1 lakh" },
      { id: "default", title: "Thanks", message: "Received." },
    ],
  }, fields);
  const out = processSubmission({
    fields, settings,
    raw: { qty: "2", price: "100", total: "999999", q1: "4", budget: "Above ₹1 lakh" },
  });
  assert.equal(out.answers.total, "120.36"); // (2+100)*1.18, client value ignored
  assert.equal(out.score, 5);
  assert.equal(out.ending?.id, "vip");
  assert.equal(chooseEnding(settings.endings, { budget: "Under ₹10k" })?.id, "default");
});

test("prefill + hidden fields + answer recall", () => {
  const fields: FormField[] = [
    { id: "name", type: "name", label: "Your name" },
    { id: "utm", type: "hidden", label: "Campaign", help: "website" },
    { id: "sig", type: "signature", label: "Signature" },
  ];
  const prefill = parsePrefill(
    { prefill_name: "Priya", utm: "instagram", sig: "x", unknown: "y" }, fields);
  assert.deepEqual(prefill, { name: "Priya", utm: "instagram" });
  assert.equal(
    recall("Thanks {{name}}, we noted {{Your name}}", { name: "Priya" }, fields),
    "Thanks Priya, we noted Priya");
});

test("field registry validation catches broken schemas", () => {
  const bad: FormField[] = [
    { id: "a", type: "dropdown", label: "Pick", options: ["One"] },
    { id: "a", type: "text", label: "Dupe id" },
    { id: "b", type: "nope_type", label: "Mystery" },
    { id: "c", type: "text", label: "Never shows", whenField: "a", whenEquals: "Missing option" },
    { id: "d", type: "calculation", label: "Total", calcFields: ["gone"] },
    { id: "e", type: "hidden", label: "Secret", required: true },
    { id: "f", type: "email", label: "Email 1", mapTo: "email" },
    { id: "g", type: "email", label: "Email 2", mapTo: "email" },
  ];
  const codes = formErrors(validateFormSchema(bad)).map((i) => i.code);
  for (const code of ["missing_options", "duplicate_id", "unknown_type",
    "unreachable_branch", "broken_calculation", "required_hidden", "duplicate_mapping"])
    assert.ok(codes.includes(code), `expected ${code} in ${codes}`);
  assert.ok(formErrors(validateFormSchema([])).some((i) => i.code === "no_fields"));
});

test("version snapshot freezes fields/settings for submission provenance", () => {
  const draft = buildAiFormDraft("Create a gym trial form");
  const snap = buildVersionSnapshot({
    name: draft.name, headline: draft.headline, fields: draft.fields,
    theme: draft.theme, displayMode: "classic",
    successMessage: draft.successMessage, settings: draft.settings,
  });
  assert.equal(snap.fields.length, draft.fields.length);
  assert.equal(snap.settings.crmMapping.target, "lead");
  assert.equal(snap.schema_version, "1.0");
});

/* ---------------- §18.9: CRM mapping, dedupe, consent ---------------- */

test("submission maps explicitly onto lead slots", () => {
  const draft = buildAiFormDraft(SPEC_PROMPT);
  const raw: Record<string, string> = {};
  for (const f of draft.fields) {
    if (f.mapTo === "name") raw[f.id] = "Meera Nair";
    if (f.mapTo === "email") raw[f.id] = "Meera@Example.com";
    if (f.mapTo === "phone") raw[f.id] = "+91 98765 43210";
    if (f.type === "consent") raw[f.id] = "agreed";
  }
  const out = processSubmission({ fields: draft.fields, settings: draft.settings, raw });
  assert.equal(out.mapped.name, "Meera Nair");
  assert.equal(out.consent, true);
});

test("dedupe by email or phone (Indian formats), per mapping rule", () => {
  const leads = [
    { id: "1", email: "asha@example.com", phone: "9811111111" },
    { id: "2", email: null, phone: "+91 98765 43210" },
  ];
  assert.equal(normalizePhone("+91 98765-43210"), "9876543210");
  assert.equal(normalizePhone("09876543210"), "9876543210");
  assert.equal(
    findDuplicateLead(leads, { email: "ASHA@example.com" }, ["email", "phone"])?.lead.id, "1");
  const byPhone = findDuplicateLead(leads, { phone: "9876543210" }, ["email", "phone"]);
  assert.equal(byPhone?.lead.id, "2");
  assert.equal(byPhone?.matchedBy, "phone");
  // Mapping restricted to email must not match on phone.
  assert.equal(findDuplicateLead(leads, { phone: "9876543210" }, ["email"]), null);
  assert.equal(findDuplicateLead(leads, { email: "new@example.com", phone: "9000000000" }, ["email", "phone"]), null);
});

test("lead decision: consent gate, duplicate update/review/create", () => {
  const base = normalizeSettings({}, []).crmMapping;
  assert.equal(leadDecision({ mapping: base, consent: null, duplicate: null }).action, "created");
  assert.equal(leadDecision({ mapping: base, consent: true, duplicate: { matchedBy: "phone" } }).action, "updated");
  assert.equal(
    leadDecision({ mapping: { ...base, onDuplicate: "review" }, consent: true, duplicate: { matchedBy: "email" } }).action,
    "review");
  assert.equal(
    leadDecision({ mapping: { ...base, requireConsent: true }, consent: false, duplicate: null }).action,
    "none");
  assert.equal(
    leadDecision({ mapping: { ...base, requireConsent: true }, consent: true, duplicate: null }).action,
    "created");
});

test("consent read from mapped field; unchecked consent is false, not missing", () => {
  const fields: FormField[] = [
    { id: "name", type: "name", label: "Name", mapTo: "name" },
    { id: "ok", type: "consent", label: "Consent", help: "Contact me" },
  ];
  const settings = normalizeSettings({ crmMapping: { consentFieldId: "ok", requireConsent: true } }, fields);
  assert.equal(processSubmission({ fields, settings, raw: { name: "A" } }).consent, false);
  assert.equal(processSubmission({ fields, settings, raw: { name: "A", ok: "agreed" } }).consent, true);
});

/* ---------------- analytics + studio chat edits ---------------- */

test("analytics funnel rates only where instrumented", () => {
  assert.deepEqual(formAnalytics({ views: 200, starts: 50, completions: 25 }), {
    views: 200, starts: 50, completions: 25,
    startRate: 25, completionRate: 50, conversionRate: 12.5,
  });
  assert.equal(formAnalytics({ views: 0, starts: 0, completions: 0 }).conversionRate, null);
});

test("studio chat form edits are proposals: add/remove/require/rename", () => {
  const draft = buildAiFormDraft("Create a clinic appointment form");
  const added = applyFormEditIntent(draft.fields, "add a budget field");
  assert.equal(added.summary.length, 1);
  assert.ok(added.fields.some((f) => /budget/i.test(f.label)));
  assert.equal(draft.fields.some((f) => /budget/i.test(f.label)), false); // original untouched

  const target = added.fields.find((f) => /budget/i.test(f.label))!;
  const required = applyFormEditIntent(added.fields, `make ${target.label} required`);
  assert.equal(required.fields.find((f) => f.id === target.id)?.required, true);

  const removed = applyFormEditIntent(added.fields, `remove the ${target.label} field`);
  assert.equal(removed.fields.some((f) => f.id === target.id), false);

  const renamed = applyFormEditIntent(draft.fields, `rename ${draft.fields[0].label} to Full legal name`);
  assert.equal(renamed.fields[0].label, "Full legal name");

  const unclear = applyFormEditIntent(draft.fields, "make it pop more");
  assert.equal(unclear.summary.length, 0);
});
