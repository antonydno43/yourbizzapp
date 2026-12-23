import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  EVENT_DEFS, WORKFLOW_TRIGGERS, buildOutboxRows, isClaimable,
} from "../src/lib/integration/events-core.ts";
import { isPublicHttpsUrl } from "../src/lib/hardening.ts";
import { inferWorkflow } from "../src/lib/urbis/generate.ts";

/**
 * Error-hunt P0 automation fixes (docs/ERROR_HUNT.md #18–22):
 * trigger constraint vs UI list, custom_record.updated producer,
 * workflow send consent + recipient fallbacks, set_lead_status org
 * scope, webhook_post SSRF guard, consumer idempotency / delayed
 * claim / stale reclaim, inferWorkflow action keys, and
 * booking/subscriber workflow consumers. DB behaviour is
 * Postgres-verified via the migration; these pin the contracts.
 */

const read = (p: string) =>
  readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("migration trigger check covers every UI trigger + booking/subscriber", () => {
  const sql = read("supabase/migrations/20261222100000_workflow_triggers_widen.sql")
    + read("supabase/migrations/20261222110000_custom_record_deleted_trigger.sql")
    + read("supabase/migrations/20261222130000_overdue_triggers.sql")
    + read("supabase/migrations/20261223250000_phase3_growth_integration.sql");
  const checks = [...sql.matchAll(
    /add constraint workflows_trigger_event_check\s+check \(trigger_event in \(([\s\S]*?)\)\)/g)];
  const check = checks[checks.length - 1];
  assert.ok(check, "workflows trigger check present in migration");
  const allowed = new Set(
    [...check[1].matchAll(/'([a-z_.]+)'/g)].map((m) => m[1]));
  for (const trigger of WORKFLOW_TRIGGERS)
    assert.ok(allowed.has(trigger), `UI trigger ${trigger} insertable`);
  for (const trigger of ["booking.created", "subscriber.subscribed"])
    assert.ok(allowed.has(trigger), `${trigger} insertable`);
  // Previously-allowed values stay valid (existing rows never break).
  for (const trigger of ["task.overdue", "leave.requested", "form.submitted"])
    assert.ok(allowed.has(trigger), `legacy ${trigger} kept`);
  assert.match(sql, /notify pgrst, 'reload schema'/);
  // Idempotency substrate ships in the same additive migration.
  assert.match(sql, /add column if not exists event_id uuid/);
  assert.match(sql, /create unique index if not exists workflow_runs_event_workflow_uidx/);
  assert.match(sql, /add column if not exists claimed_at timestamptz/);
});

test("booking/subscriber events route to the workflows consumer", () => {
  for (const type of ["booking.created", "subscriber.subscribed"]) {
    assert.equal(EVENT_DEFS[type].workflowEvent, type);
    assert.ok(EVENT_DEFS[type].consumers.includes("workflows"), type);
    const rows = buildOutboxRows({ id: "e1", org_id: "o1", event_type: type });
    assert.ok(rows.some((r) => r.consumer === "workflows"), type);
    assert.ok((WORKFLOW_TRIGGERS as readonly string[]).includes(type), type);
  }
});

test("custom_record.updated is emitted on live record edit only", () => {
  const src = read("src/lib/custom-apps/service.ts");
  assert.match(src, /"custom_record\.updated"/);
  assert.match(src, /emitCustomRecordEvent/);
  assert.match(src, /fireWorkflows\(svc, actor\.orgId/);
});

test("workflow sends are consent-gated with customer_* recipient fallback", () => {
  const src = read("src/lib/workflows.ts");
  assert.match(src, /record\.customer_email/);
  assert.match(src, /record\.customer_phone/);
  // Phase 8: consent facts/decision live in the shared send core;
  // workflows only translate the decision into step wording.
  assert.match(src, /checkSendConsent/);
  assert.match(src, /dispatchEmail/);
  assert.match(src, /dispatchWhatsApp/);
  assert.match(src, /unsubscribeFooter\(orgId, to\)/);
  assert.match(src, /whatsapp_opt_in/);
  assert.match(src, /skipped: recipient has not opted in to WhatsApp/);
  assert.match(src, /skipped: recipient unsubscribed/);
  const core = read("src/lib/send-core.ts");
  assert.match(core, /email_suppressions/);
  assert.match(core, /isDoNotContact/);
});

test("set_lead_status is org-scoped and webhook_post is SSRF-guarded", () => {
  const src = read("src/lib/workflows.ts");
  const lead = src.slice(src.indexOf('case "set_lead_status"'),
    src.indexOf('case "log_activity"'));
  assert.match(lead, /\.eq\("org_id", orgId\)/);
  assert.match(lead, /lead not found in this workspace/);
  const hook = src.slice(src.indexOf('case "webhook_post"'),
    src.indexOf('case "update_deal_stage"'));
  assert.match(hook, /isPublicHttpsUrl\(url\)/);
  assert.doesNotMatch(hook, /record \}/); // never POST the full record
  for (const bad of [
    "https://localhost/hook", "https://127.0.0.1/hook",
    "https://169.254.169.254/latest/meta-data", "https://10.0.0.5/hook",
    "https://192.168.1.1/hook", "https://[::1]/hook",
    "http://example.com/hook", "https://user:pass@example.com/hook",
  ]) assert.equal(isPublicHttpsUrl(bad), false, bad);
  assert.equal(isPublicHttpsUrl("https://hooks.example.com/abc"), true);
});

test("workflow consumer dedupes on (event_id, workflow_id) claim-first", () => {
  const wf = read("src/lib/workflows.ts");
  assert.match(wf, /event_id: opts\.eventId/);
  assert.match(wf, /duplicate\|unique/);
  const events = read("src/lib/integration/events.ts");
  // The outbox consumer passes the event id for the claim AND
  // throwOnError, so a lookup/claim failure retries through the
  // outbox instead of being marked done as "no workflows".
  assert.match(events, /\{ eventId: event\.id, throwOnError: true \}/);
  assert.match(wf, /if \(opts\.throwOnError\)\s*\n\s*throw new Error\(`workflow lookup failed:/);
  assert.match(wf, /claimError && opts\.throwOnError/);
  // Stale processing outbox rows are reclaimable via isClaimable.
  assert.match(events, /isClaimable\(row, now\)/);
  const now = new Date("2026-12-22T10:00:00Z");
  assert.equal(isClaimable(
    { status: "processing", next_attempt_at: now.toISOString(),
      locked_at: "2026-12-22T09:30:00Z" }, now), true);
  assert.equal(isClaimable(
    { status: "processing", next_attempt_at: now.toISOString(),
      locked_at: "2026-12-22T09:59:00Z" }, now), false);
});

test("delayed workflow runs are claimed atomically in cron", () => {
  // Phase 3-C: the claim logic lives in the shared
  // processDueDelayedRuns (workflows.ts) used by daily cron + tick;
  // the daily route delegates to it.
  const cron = read("src/lib/workflows.ts");
  assert.match(read("src/app/api/cron/daily/route.ts"),
    /processDueDelayedRuns\(svc, 100, now\)/);
  assert.match(read("src/app/api/cron/tick/route.ts"),
    /processDueDelayedRuns/);
  // Fresh per-run claim stamp (not the shared cron `now`): it is
  // this holder's token, and the guarded finish must match it, so a
  // run reclaimed after the stale window cannot be regressed or
  // double-logged by the original holder's late write.
  assert.match(cron, /const claimStamp = new Date\(\)\.toISOString\(\);/);
  assert.match(cron, /status: "processing", claimed_at: claimStamp/);
  assert.doesNotMatch(cron,
    /status: "processing", claimed_at: now\.toISOString\(\)/);
  // Claim matches the exact prior stamp (or its absence), so two
  // reclaimers of a stale/unstamped row cannot both win.
  assert.match(cron, /claimQuery\.eq\("claimed_at", run\.claimed_at\)/);
  assert.match(cron, /claimQuery\.is\("claimed_at", null\)/);
  // Guarded finish: only the holder of this claim writes the outcome.
  assert.match(cron,
    /finishQuery\.eq\("status", "processing"\)\.eq\("claimed_at", claimStamp\)/);
  assert.match(cron, /if \(!finished\) continue;/);
  assert.match(cron, /claimed_at\.lt\./); // stale reclaim
  assert.match(cron, /processDueDelayedRuns/);
});

test("inferWorkflow uses body/title keys the runner actually reads", () => {
  const wa = inferWorkflow("when a new lead comes send whatsapp and notify team");
  const send = wa.actions.find((a) => a.type === "send_whatsapp");
  assert.ok(send && typeof send.body === "string" && send.body.length > 0);
  assert.equal(send.message, undefined);
  const notify = wa.actions.find((a) => a.type === "notify_team");
  assert.ok(notify && typeof notify.title === "string");
  assert.ok(notify && typeof notify.body === "string");
  assert.equal(notify.message, undefined);
});
