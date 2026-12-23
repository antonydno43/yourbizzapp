import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import crypto from "node:crypto";
import {
  apiKeyScopeAllows, cronAuthDecision, formUploadDecision,
  FORM_UPLOAD_MAX_BYTES, isWhatsAppOptOutKeyword, resendEventDecision,
  scheduledMessageConsent, statusShouldAdvance, verifyResendWebhook,
  whatsappStatusDecision,
} from "../src/lib/engagement.ts";

/**
 * P0-B regression suite (master audit §2 items 7, 8, 12):
 * campaign/WhatsApp engagement is really written (Resend webhook +
 * Meta statuses), WhatsApp consent defaults off with STOP opt-out,
 * scheduled messages obey consent, form file upload really stores
 * (payment field honestly does not collect), cron fails closed,
 * API keys never travel in a URL and read-only scope binds leads.
 */

const src = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

/* ---------- Resend webhook signature (Svix) ---------- */

function svixSign(secretB64: string, id: string, ts: number, body: string) {
  const sig = crypto.createHmac("sha256", Buffer.from(secretB64, "base64"))
    .update(`${id}.${ts}.${body}`).digest("base64");
  return `v1,${sig}`;
}

test("Resend webhook: valid Svix signature verifies, tampering fails", () => {
  const secretB64 = Buffer.from("test-signing-key-0123456789").toString("base64");
  const body = JSON.stringify({ type: "email.opened", data: { email_id: "e1" } });
  const ts = 1_700_000_000;
  const base = {
    secret: `whsec_${secretB64}`, id: "msg_1", timestamp: String(ts),
    rawBody: body, nowSeconds: ts,
  };
  assert.equal(verifyResendWebhook({
    ...base, signature: svixSign(secretB64, "msg_1", ts, body),
  }), true);
  // Multiple signatures (key rotation): any v1 match passes.
  assert.equal(verifyResendWebhook({
    ...base, signature: `v1,${Buffer.alloc(32).toString("base64")} ${svixSign(secretB64, "msg_1", ts, body)}`,
  }), true);
  // Tampered body / wrong secret / missing parts / stale replay.
  assert.equal(verifyResendWebhook({
    ...base, rawBody: body.replace("opened", "clicked"),
    signature: svixSign(secretB64, "msg_1", ts, body),
  }), false);
  assert.equal(verifyResendWebhook({
    ...base, secret: "whsec_" + Buffer.from("other").toString("base64"),
    signature: svixSign(secretB64, "msg_1", ts, body),
  }), false);
  assert.equal(verifyResendWebhook({ ...base, signature: null }), false);
  assert.equal(verifyResendWebhook({ ...base, secret: undefined, signature: "v1,x" }), false);
  assert.equal(verifyResendWebhook({
    ...base, nowSeconds: ts + 3600,
    signature: svixSign(secretB64, "msg_1", ts, body),
  }), false);
});

/* ---------- Resend event mapping + monotonic writes ---------- */

test("Resend events map to honest member/log/suppression writes", () => {
  assert.deepEqual(resendEventDecision("email.opened"),
    { memberStatus: "opened", logStatus: "opened", suppressionReason: null });
  assert.deepEqual(resendEventDecision("email.clicked"),
    { memberStatus: "clicked", logStatus: "clicked", suppressionReason: null });
  assert.deepEqual(resendEventDecision("email.bounced"),
    { memberStatus: "bounced", logStatus: "bounced", suppressionReason: "bounced" });
  assert.deepEqual(resendEventDecision("email.complained"),
    { memberStatus: "complained", logStatus: "complained", suppressionReason: "complained" });
  assert.equal(resendEventDecision("email.delivered")?.memberStatus, "delivered");
  // Delayed is not bounced; unknown events write nothing.
  assert.equal(resendEventDecision("email.delivery_delayed")?.memberStatus, null);
  assert.equal(resendEventDecision("email.something_new"), null);
  assert.equal(resendEventDecision(undefined), null);
});

test("engagement statuses only advance, never downgrade", () => {
  assert.equal(statusShouldAdvance("campaign_member", "sent", "opened"), true);
  assert.equal(statusShouldAdvance("campaign_member", "opened", "clicked"), true);
  assert.equal(statusShouldAdvance("campaign_member", "clicked", "opened"), false);
  assert.equal(statusShouldAdvance("campaign_member", "clicked", "delivered"), false);
  assert.equal(statusShouldAdvance("campaign_member", "opened", "opened"), false);
  assert.equal(statusShouldAdvance("campaign_member", "sent", "bounced"), true);
  // A bounce after a real open/click must not erase engagement.
  assert.equal(statusShouldAdvance("campaign_member", "clicked", "bounced"), false);
  assert.equal(statusShouldAdvance("email_log", "queued", "delivered"), true);
  assert.equal(statusShouldAdvance("email_log", "bounced", "delivered"), false);
  assert.equal(statusShouldAdvance("whatsapp", "sent", "delivered"), true);
  assert.equal(statusShouldAdvance("whatsapp", "delivered", "read"), true);
  assert.equal(statusShouldAdvance("whatsapp", "read", "delivered"), false);
  assert.equal(statusShouldAdvance("whatsapp", "read", "failed"), false);
  assert.equal(statusShouldAdvance("whatsapp", "sent", "failed"), true);
});

/* ---------- Meta WhatsApp statuses + STOP ---------- */

test("Meta statuses map to whatsapp_messages statuses", () => {
  assert.equal(whatsappStatusDecision("delivered"), "delivered");
  assert.equal(whatsappStatusDecision("read"), "read");
  assert.equal(whatsappStatusDecision("failed"), "failed");
  assert.equal(whatsappStatusDecision("deleted"), null);
  assert.equal(whatsappStatusDecision(undefined), null);
});

test("STOP-family whole messages opt out; support text does not", () => {
  for (const t of ["STOP", "stop", " Stop. ", "unsubscribe", "OPT OUT", "opt-out", "remove me"])
    assert.equal(isWhatsAppOptOutKeyword(t), true, t);
  for (const t of ["please stop my order", "cancel", "stopwatch", "", "hello", "ENDLESS"])
    assert.equal(isWhatsAppOptOutKeyword(t), false, t);
});

/* ---------- Scheduled-message consent ---------- */

test("scheduled messages obey suppression, DNC and WhatsApp opt-in", () => {
  const ok = { suppressed: false, doNotContact: false, whatsappOptedIn: true };
  assert.equal(scheduledMessageConsent({ channel: "email", ...ok }).allowed, true);
  assert.equal(scheduledMessageConsent(
    { channel: "email", ...ok, suppressed: true }).allowed, false);
  assert.equal(scheduledMessageConsent(
    { channel: "email", ...ok, doNotContact: true }).allowed, false);
  assert.equal(scheduledMessageConsent({ channel: "whatsapp", ...ok }).allowed, true);
  // A raw number with no recorded opt-in is not consent.
  assert.equal(scheduledMessageConsent(
    { channel: "whatsapp", ...ok, whatsappOptedIn: false }).allowed, false);
  assert.equal(scheduledMessageConsent(
    { channel: "whatsapp", ...ok, doNotContact: true }).allowed, false);
  assert.equal(scheduledMessageConsent({ channel: "sms", ...ok }).allowed, false);
});

/* ---------- Cron auth + API-key scope ---------- */

test("cron fails closed in production without CRON_SECRET", () => {
  assert.equal(cronAuthDecision({
    secret: undefined, authorization: null,
    nodeEnv: "production", vercelEnv: "production",
  }).allowed, false);
  assert.equal(cronAuthDecision({
    secret: "", authorization: "Bearer anything", nodeEnv: "production",
  }).allowed, false);
  // Local dev convenience is preserved outside production.
  assert.equal(cronAuthDecision({
    secret: undefined, authorization: null, nodeEnv: "development",
  }).allowed, true);
  assert.equal(cronAuthDecision({
    secret: "s3cret", authorization: "Bearer s3cret", nodeEnv: "production",
  }).allowed, true);
  assert.equal(cronAuthDecision({
    secret: "s3cret", authorization: "Bearer wrong", nodeEnv: "production",
  }).allowed, false);
  assert.equal(cronAuthDecision({
    secret: "s3cret", authorization: null, nodeEnv: "development",
  }).allowed, false);
});

test("read-only API keys may only GET, on every route incl. leads", () => {
  assert.equal(apiKeyScopeAllows("read", "GET"), true);
  assert.equal(apiKeyScopeAllows("read", "POST"), false);
  assert.equal(apiKeyScopeAllows("read", "DELETE"), false);
  assert.equal(apiKeyScopeAllows("write", "POST"), true);
  assert.equal(apiKeyScopeAllows(undefined, "POST"), true);
});

/* ---------- Form upload limits ---------- */

test("form upload: type allowlist + honest 4 MB cap", () => {
  assert.equal(formUploadDecision({ name: "resume.pdf", size: 1024 }).ok, true);
  assert.equal(formUploadDecision({ name: "photo.JPG", size: 1024 }).ok, true);
  assert.equal(formUploadDecision({ name: "evil.html", size: 1024 }).ok, false);
  assert.equal(formUploadDecision({ name: "evil.svg", size: 1024 }).ok, false);
  assert.equal(formUploadDecision({ name: "run.exe", size: 1024 }).ok, false);
  assert.equal(formUploadDecision(
    { name: "big.pdf", size: FORM_UPLOAD_MAX_BYTES + 1 }).ok, false);
  assert.equal(formUploadDecision({ name: "empty.pdf", size: 0 }).ok, false);
});

/* ---------- Wiring pins (the producers actually exist) ---------- */

test("Resend webhook route exists, verifies and writes all three tables", () => {
  const route = src("src/app/api/webhooks/resend/route.ts");
  assert.match(route, /RESEND_WEBHOOK_SECRET/);
  assert.match(route, /verifyResendWebhook/);
  assert.match(route, /from\("email_logs"\)/);
  assert.match(route, /from\("campaign_members"\)/);
  assert.match(route, /from\("email_suppressions"\)\.upsert/);
  // Campaign send stores the provider id the webhook matches on.
  assert.match(src("src/lib/campaign-send.ts"), /provider_id: res\.providerId/);
});

test("WhatsApp webhook handles statuses and STOP opt-out", () => {
  const route = src("src/app/api/webhooks/whatsapp/route.ts");
  assert.match(route, /change\.value\?\.statuses/);
  assert.match(route, /whatsappStatusDecision/);
  assert.match(route, /isWhatsAppOptOutKeyword/);
  assert.match(route, /whatsapp_opt_in: false/);
  // Broadcast/catalogue must not fall back to messaging everyone.
  assert.doesNotMatch(src("src/app/dashboard/growth-actions.ts"),
    /falls back gracefully before migration/);
  assert.doesNotMatch(src("src/app/dashboard/batch2-actions.ts"),
    /peopleError\) \{\s*\(\{ data: people \}/);
});

test("cron uses fail-closed auth + scheduled consent gate + logs", () => {
  const cron = src("src/app/api/cron/daily/route.ts");
  assert.match(cron, /cronAuthDecision/);
  // Phase 8: scheduled consent is the shared send-core check.
  assert.match(cron, /checkSendConsent/);
  assert.match(cron, /dispatchWhatsApp/);
  assert.match(cron, /blocked_reason/);
  assert.match(cron, /relatedType: "scheduled_message"/);
  assert.doesNotMatch(cron, /Protected by CRON_SECRET when set/);
});

test("leads API uses shared scope-aware auth; no key in any URL", () => {
  const leads = src("src/app/api/v1/leads/route.ts");
  assert.match(leads, /guardApiRequest/);
  assert.doesNotMatch(leads, /async function authenticate\(/);
  assert.match(src("src/lib/api-auth.ts"), /apiKeyScopeAllows/);
  // Plaintext API key must never be put in a redirect/search param.
  for (const file of [
    "src/app/dashboard/phase-actions.ts",
    "src/app/dashboard/settings/page.tsx",
  ]) assert.doesNotMatch(src(file), /api_key=\$\{|params\.api_key/, file);
  const actions = src("src/app/dashboard/phase-actions.ts");
  assert.match(actions, /yourbizz_new_api_key/);
  assert.match(actions, /httpOnly: true/);
  assert.match(actions, /scope/);
});

test("form file field posts the file; payment field does not claim collection", () => {
  const fields = src("src/components/dynamic-form-fields.tsx");
  assert.match(fields, /name=\{`file_\$\{field\.id\}`\}/);
  assert.match(fields, /no payment is taken on this/);
  const action = src("src/app/f/actions.ts");
  assert.match(action, /formUploadDecision/);
  assert.match(action, /storage\.from\("org-files"\)/);
  assert.match(action, /from\("record_files"\)\.insert/);
  assert.match(src("src/lib/form-fields.ts"), /not collected/);
});

test("migration is additive: opt-in default false, provider id, widened checks", () => {
  const path = "supabase/migrations/20261223220000_p0_growth_forms.sql";
  assert.equal(existsSync(new URL(`../${path}`, import.meta.url)), true);
  const sql = src(path);
  assert.match(sql, /alter column whatsapp_opt_in set default false/);
  assert.match(sql, /campaign_members[\s\S]*add column if not exists provider_id/);
  assert.match(sql, /'delivered', 'opened', 'clicked', 'responded'/);
  assert.match(sql, /'form_submission'/);
  assert.match(sql, /blocked_reason/);
  assert.match(sql, /notify pgrst, 'reload schema'/);
  // Existing rows' recorded consent is not rewritten wholesale.
  assert.doesNotMatch(sql, /update public\.(leads|contacts) set whatsapp_opt_in/);
});
