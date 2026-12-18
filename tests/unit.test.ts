import test from "node:test";
import assert from "node:assert/strict";
import { safeRedirectPath } from "../src/lib/redirect.ts";
import { hashInviteToken, generateInviteToken, inviteIsUsable } from "../src/lib/invite-token.ts";

// Pure-function unit tests for the Phase 1 security slice.
// Run with: npm test   (node --test, Node 24 type-stripping; no test framework dependency)

test("safeRedirectPath allows internal paths, blocks external redirects", () => {
  assert.equal(safeRedirectPath("/dashboard"), "/dashboard");
  assert.equal(safeRedirectPath("/invite/abc"), "/invite/abc");
  assert.equal(safeRedirectPath("https://evil.example/phish"), "/dashboard");
  assert.equal(safeRedirectPath("//evil.example/phish"), "/dashboard");
  assert.equal(safeRedirectPath("/\\evil.example"), "/dashboard");
  assert.equal(safeRedirectPath("javascript:alert(1)"), "/dashboard");
  assert.equal(safeRedirectPath(null), "/dashboard");
  assert.equal(safeRedirectPath(undefined), "/dashboard");
});

test("invite token hashing is deterministic and does not leak the token", () => {
  const token = generateInviteToken();
  const hash = hashInviteToken(token);
  assert.equal(hash, hashInviteToken(token));
  assert.notEqual(hash, token);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.notEqual(hashInviteToken(token + "x"), hash);
});

test("invite usability rejects accepted, revoked and expired invites", () => {
  const base = {
    id: "1", org_id: "o", email: "a@b.co", role: "rep",
    accepted_at: null, expires_at: new Date(Date.now() + 3600_000).toISOString(),
  };
  assert.equal(inviteIsUsable(base), true);
  assert.equal(inviteIsUsable({ ...base, accepted_at: new Date().toISOString() }), false);
  assert.equal(inviteIsUsable({ ...base, revoked_at: new Date().toISOString() }), false);
  assert.equal(
    inviteIsUsable({ ...base, expires_at: new Date(Date.now() - 1000).toISOString() }),
    false,
  );
  assert.equal(inviteIsUsable(null), false);
});

import {
  isHoneypotTripped,
  submittedTooFast,
  looksLikeBot,
  validatePassword,
  isValidEmail,
  escapeHtml,
} from "../src/lib/security.ts";
import { effectivePlanId, planById, isPaidPlanId } from "../src/lib/plans.ts";

test("honeypot: filled hidden field means bot, empty means human", () => {
  assert.equal(isHoneypotTripped("https://spam.example"), true);
  assert.equal(isHoneypotTripped(""), false);
  assert.equal(isHoneypotTripped(null), false);
  assert.equal(isHoneypotTripped(undefined), false);
});

test("timing: sub-second submissions are bots, normal fills are not", () => {
  const now = 1_000_000;
  assert.equal(submittedTooFast(String(now - 200), now), true);
  assert.equal(submittedTooFast(String(now - 5000), now), false);
  assert.equal(submittedTooFast("", now), false);
  assert.equal(looksLikeBot({ honeypot: "x", startedAt: String(now - 9000), now }), true);
  assert.equal(looksLikeBot({ honeypot: "", startedAt: String(now - 9000), now }), false);
});

test("password policy: 10+ chars with letter and number", () => {
  assert.match(validatePassword("short1") ?? "", /at least 10/);
  assert.match(validatePassword("onlyletters") ?? "", /number/);
  assert.match(validatePassword("1234567890") ?? "", /letter/);
  assert.equal(validatePassword("correct horse 9"), null);
});

test("email validation and HTML escaping", () => {
  assert.equal(isValidEmail("priya@company.com"), true);
  assert.equal(isValidEmail("not-an-email"), false);
  assert.equal(escapeHtml('<script>alert("x")</script>'),
    "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
});

test("plans: trial gives Growth limits, paid plan always wins", () => {
  const future = new Date(Date.now() + 86400000).toISOString();
  const past = new Date(Date.now() - 86400000).toISOString();
  assert.equal(effectivePlanId("free", future), "growth");
  assert.equal(effectivePlanId("free", past), "free");
  assert.equal(effectivePlanId("starter", future), "starter");
  assert.equal(effectivePlanId("nonsense", null), "free");
  assert.equal(planById("growth").pricePaise, 99900);
  assert.equal(isPaidPlanId("scale"), true);
  assert.equal(isPaidPlanId("free"), false);
  assert.equal(isPaidPlanId("business"), false);
});

import { parseCsv, toCsv, normalizeHeader } from "../src/lib/csv.ts";
import { unsubscribeToken, verifyUnsubscribeToken } from "../src/lib/unsubscribe.ts";

test("csv: quoted commas, quotes and newlines round-trip", () => {
  const rows = parseCsv('Name,Email,Note\r\n"Sharma, Priya",priya@acme.com,"said ""hi""\nthen left"\r\nAmit,amit@x.com,plain');
  assert.equal(rows.length, 3);
  assert.equal(rows[1][0], "Sharma, Priya");
  assert.equal(rows[1][2], 'said "hi"\nthen left');
  assert.equal(normalizeHeader("First Name"), "firstname");
  const out = toCsv(["a", "b"], [["x,y", 'q"z']]);
  assert.equal(parseCsv(out)[1][0], "x,y");
  assert.equal(parseCsv(out)[1][1], 'q"z');
});

test("unsubscribe tokens verify and cannot be forged for another email", () => {
  const token = unsubscribeToken("org-1", "Priya@Acme.com");
  assert.equal(verifyUnsubscribeToken("org-1", "priya@acme.com", token), true);
  assert.equal(verifyUnsubscribeToken("org-1", "other@acme.com", token), false);
  assert.equal(verifyUnsubscribeToken("org-2", "priya@acme.com", token), false);
});

import { annualPricePaise } from "../src/lib/plans.ts";
import { formatMoney } from "../src/lib/utils.ts";

test("annual billing is 10x monthly (2 months free)", () => {
  assert.equal(annualPricePaise(planById("growth")), 99900 * 10);
  assert.equal(annualPricePaise(planById("free")), 0);
});

test("formatMoney handles INR and other currencies", () => {
  assert.match(formatMoney(100000, "INR"), /1,000/);
  assert.match(formatMoney(100000, "USD"), /\$1,000/);
  assert.match(formatMoney(500, "XXX"), /XXX|5/);
});

import { parsePrompt, extractAmount, extractDate } from "../src/lib/urbis/parser.ts";

test("Urbis parses Indian-English lead creation", () => {
  const p = parsePrompt("Add lead Ramesh Kumar phone 9876543210 from Chennai");
  assert.equal(p.kind, "create"); assert.equal(p.entity, "lead");
  assert.equal(p.fields.phone, "9876543210"); assert.equal(p.fields.city, "Chennai");
  assert.match(String(p.fields.name), /Ramesh/);
});
test("Urbis amounts: lakh, k, rupees", () => {
  assert.equal(extractAmount("deal 1.5 lakh"), 150000);
  assert.equal(extractAmount("price 50k"), 50000);
  assert.equal(extractAmount("invoice ₹75,000 plus GST"), 75000);
});
test("Urbis invoice with GST and deal stage", () => {
  const inv = parsePrompt("Create invoice for Sri Corp 50000 plus GST");
  assert.equal(inv.entity, "invoice"); assert.equal(inv.fields.amount, 50000); assert.equal(inv.fields.gst, 18);
  const deal = parsePrompt("Move Sri Corp deal to Negotiation");
  assert.equal(deal.kind, "update"); assert.equal(deal.fields.stage, "Negotiation");
});
test("Urbis dates and delete/report/generate intents", () => {
  const now = new Date("2026-12-18T10:00:00+05:30");
  assert.equal(extractDate("tomorrow", now), "2026-12-19");
  assert.equal(parsePrompt("Delete lead Ramesh").kind, "delete");
  assert.equal(parsePrompt("Show overdue invoices").kind, "report");
  const page = parsePrompt("Create a page for my salon with services and prices");
  assert.equal(page.kind, "generate"); assert.equal(page.entity, "page");
  const wf = parsePrompt("When lead created send whatsapp and create task");
  assert.equal(wf.entity, "workflow");
});
