import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  EVENT_DEFS, IMPORT_EVENT_CAP, WORKFLOW_TRIGGERS,
  attributionPayload, createdIdempotencyKey, dealStageEventType,
  minimizePayload, planImportEvents,
} from "../src/lib/integration/events-core.ts";
import { inferWorkflow } from "../src/lib/urbis/generate.ts";

/**
 * Phase 3 page events + emit coverage: every door that creates a
 * lead/contact/deal/subscriber (legacy page blocks, manual CRM,
 * API v1, inbound webhooks, CSV import) emits the same domain
 * event via the outbox, so Automation/webhooks/timeline fire
 * identically — and never twice (inline fire is fallback only).
 */

const src = (p: string) =>
  readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

/* ---------- pure helpers ---------- */

test("attribution payload: flat page/form/submission/UTM, empties omitted", () => {
  assert.deepEqual(
    attributionPayload({
      pageId: "page-1", formId: "form-1", submissionId: "sub-1",
      utm: { utm_source: "google", utm_medium: "", utm_campaign: "diwali" },
    }),
    {
      page_id: "page-1", form_id: "form-1", submission_id: "sub-1",
      utm_source: "google", utm_campaign: "diwali",
    });
  assert.deepEqual(attributionPayload({}), {});
  assert.deepEqual(attributionPayload({ pageId: "  ", utm: null }), {});
  // Attribution survives payload minimisation (no secret-looking keys).
  const kept = minimizePayload({
    ...attributionPayload({ pageId: "p", utm: { utm_source: "x" } }),
    email: "a@b.in",
  });
  assert.equal(kept.page_id, "p");
  assert.equal(kept.utm_source, "x");
});

test("created idempotency keys match the flow convention", () => {
  assert.equal(createdIdempotencyKey("lead.created", "L1"), "lead-created:L1");
  // Same key the newsletter confirm flow uses — legacy + confirm dedupe.
  assert.equal(
    createdIdempotencyKey("subscriber.subscribed", "C1"),
    "subscriber-subscribed:C1");
});

test("deal stage event: flags win, name is only a no-stage-row fallback", () => {
  assert.equal(dealStageEventType({ stage: "Closed Won", isClosedWon: true }), "deal.won");
  assert.equal(dealStageEventType({ stage: "Closed Lost", isClosedLost: true }), "deal.lost");
  assert.equal(dealStageEventType({ stage: "Negotiation", isClosedWon: false, isClosedLost: false }), "deal.stage_changed");
  // Custom stage literally named Won but not closed-won: not a win.
  assert.equal(dealStageEventType({ stage: "Won", isClosedWon: false, isClosedLost: false }), "deal.stage_changed");
  // No stage row at all: name fallback.
  assert.equal(dealStageEventType({ stage: "Won" }), "deal.won");
  assert.equal(dealStageEventType({ stage: "closed lost" }), "deal.lost");
  assert.equal(dealStageEventType({ stage: "Qualification" }), "deal.stage_changed");
});

test("CSV import events are capped and the cap is countable", () => {
  const rows = Array.from({ length: 250 }, (_, i) => i);
  const plan = planImportEvents(rows);
  assert.equal(plan.emit.length, IMPORT_EVENT_CAP);
  assert.equal(plan.cappedCount, 250 - IMPORT_EVENT_CAP);
  assert.deepEqual(planImportEvents([1, 2]), { emit: [1, 2], cappedCount: 0 });
});

test("every event this phase emits exists and maps to a live trigger", () => {
  for (const t of [
    "lead.created", "lead.updated", "contact.created", "contact.updated",
    "deal.created", "deal.stage_changed", "deal.won", "deal.lost",
    "subscriber.subscribed", "account.created", "product.created",
  ]) assert.ok(EVENT_DEFS[t], `${t} must be a known domain event`);
  for (const t of ["lead.created", "deal.created", "deal.won", "deal.lost",
    "deal.stage_changed", "subscriber.subscribed"])
    assert.ok((WORKFLOW_TRIGGERS as readonly string[]).includes(t),
      `${t} must be an offerable workflow trigger`);
});

/* ---------- Urbis workflow recipes (read-only check) ---------- */

test("inferWorkflow: page enquiry + WhatsApp recipe", () => {
  const w = inferWorkflow("when enquiry comes on my page send whatsapp to me");
  assert.equal(w.trigger, "lead.created");
  assert.deepEqual(w.actions.map((a) => a.type), ["notify_team"]); // "to me" = owner alert, not visitor WhatsApp
});

test("inferWorkflow: form/deal-won/ticket/lead recipes", () => {
  assert.equal(inferWorkflow("when a form is submitted send email").trigger,
    "form.submitted");
  const won = inferWorkflow("when deal is won send whatsapp");
  assert.equal(won.trigger, "deal.won");
  assert.deepEqual(won.actions.map((a) => a.type), ["send_whatsapp"]);
  const ticket = inferWorkflow("when ticket created notify team");
  assert.equal(ticket.trigger, "case.created");
  assert.ok(ticket.actions.some((a) => a.type === "notify_team"));
  assert.equal(inferWorkflow("when new lead comes create task").trigger,
    "lead.created");
});

/* ---------- source coverage: each door emits, never double-fires ---------- */

test("legacy page enquiry emits lead.created / lead.updated with attribution", () => {
  const s = src("src/app/p/actions.ts");
  assert.match(s, /const attribution = legacyAttribution\(pageId, fd\);[\s\S]{0,500}eventType: "lead\.created"/);
  assert.match(s, /eventType: "lead\.updated"[\s\S]{0,400}returning_enquirer/);
  assert.match(s, /createdIdempotencyKey\("lead\.created"/);
});

test("legacy newsletter emits subscriber.subscribed only for new contacts", () => {
  const s = src("src/app/p/actions.ts");
  assert.match(s, /if \(newContactId\) \{[\s\S]{0,600}subscriber\.subscribed/);
  assert.match(s, /createdIdempotencyKey\("subscriber\.subscribed", newContactId\)/);
});

test("manual lead/deal/stage emit via outbox; afterMutation is audit-only", () => {
  const s = src("src/app/dashboard/actions.ts");
  // No afterMutationSafe call may also pass `event:` for these
  // mutations — that was the inline double-fire path.
  for (const action of ["lead.created", "deal.created"]) {
    const blocks = s.split(`action: "${action}"`).slice(1);
    assert.ok(blocks.length >= 1, `${action} audit present`);
    for (const b of blocks)
      assert.doesNotMatch(b.slice(0, 220), /event:/,
        `${action} must not inline-fire via afterMutation`);
  }
  assert.match(s, /emitDomainOrFire\(supabase, org, \{\s*eventType: "lead\.created"/);
  assert.match(s, /emitDomainOrFire\(supabase, org, \{\s*eventType: "deal\.created"/);
  assert.match(s, /dealStageEventType\(/);
  // Same-stage move emits nothing (double-click cannot re-fire won).
  assert.match(s, /if \(previousStage !== stage\)/);
  // Fallback fires only when the outbox emit failed.
  assert.match(s, /const emitted = await emitSafe\(supabase, \{[\s\S]{0,200}if \(emitted\) return;/);
});

test("API v1 lead/contact/deal create emit; webhook is fallback-only", () => {
  const leads = src("src/app/api/v1/leads/route.ts");
  assert.match(leads, /emitAndProcess\(auth\.svc, \{[\s\S]{0,200}eventType: "lead\.created"/);
  assert.match(leads, /if \(!emitted\) \{[\s\S]{0,200}fireOutboundWebhooks/);
  assert.match(leads, /attributionPayload\(/);
  assert.match(src("src/app/api/v1/contacts/route.ts"),
    /eventType: "contact\.created"/);
  assert.match(src("src/app/api/v1/deals/route.ts"),
    /eventType: "deal\.created"/);
});

test("inbound lead webhook and inbound email emit", () => {
  const lead = src("src/app/api/inbound/lead/route.ts");
  assert.match(lead, /emitAndProcess\(svc, \{[\s\S]{0,200}eventType: "lead\.created"/);
  assert.match(lead, /via: "inbound_webhook"/);
  const email = src("src/app/api/inbound/email/route.ts");
  assert.match(email, /"contact\.updated" : "lead\.updated"/);
  assert.match(email, /inbound-email:\$\{messageId\}/);
});

test("CSV import emits capped created events with honest banner", () => {
  const s = src("src/app/dashboard/growth-actions.ts");
  assert.match(s, /leads: \["lead\.created", "lead"\]/);
  assert.match(s, /planImportEvents\(created\)/);
  assert.match(s, /cap \$\{IMPORT_EVENT_CAP\} per import/);
  assert.match(s, /imported without events/);
  // Only DB-returned rows count as imported / emit.
  assert.match(s, /inserted \+= created\?\.length \?\? 0/);
});
