# Urbis Do/Insights — Phase 6 (2026-12-19; corrected 2026-12-22)

> Dec 21–22 sweeps grew the registry to 25 allowlisted tools
> and added send-invoice, record payment, credit note, stock
> adjustment, wiki, leave/attendance (Phase 4). Current per-app
> truth: `docs/INTEGRATION_MATRIX.md`. The Dec 19 table below
> is the original slice, not the full current set.

Spec: Master Prompt v2 §11–12, §16 Phase 6. Urbis chat now routes
Do/Insights prompts to the Phase-4 typed tool registry — no second
execution path, no duplicate send logic. Only integration-tested
capabilities are enabled; the rest answer honestly unavailable.

## How chat routing works

`src/lib/urbis/do-route.ts` (pure, tested) maps a prompt to an
allowlisted tool + arguments, or returns null so the existing
parser keeps handling pages/forms/CRUD. Named records ("WhatsApp
Priya: …", "send campaign Diwali Offer") are resolved org-scoped in
`urbis-actions.ts`: one exact match wins, several plausible matches
open the duplicate picker, and nothing runs until the user picks
and confirms the exact preview. Reads answer immediately with
source links; writes/sends go through the Phase-4 lifecycle —
preview → approval-bound proposal (`tool_runs`, payload hash +
user + workspace + 15-min expiry + single use) → Confirm executes
that proposal id → handler verifies the persisted row → domain
events emit via the outbox. Permissions and consent are rechecked
at execute time, not just preview.

## Tools enabled (18 new + Phase 4/5 tools now chat-reachable)

| Tool | Risk | Gate | Notes |
|---|---|---|---|
| `books.invoice_status` | read | manager+ | open/overdue/paid, customer/number filter |
| `books.reminder_draft` | write | manager+ | draft task with reminder text; nothing emailed, human sends from Books |
| `inventory.stock_lookup` | read | view | name/SKU |
| `inventory.low_stock` | read | view | at/below reorder level |
| `inventory.po_draft` | write | manager+ | PO **draft** (never ordered); needs migration `20261219180000` |
| `pos.day_summary` | read | manager+ | sales, payment-mode split, open orders |
| `desk.create_ticket` | write | edit | shared Desk core, SLA policy applied |
| `desk.assign_ticket` | write | edit | assignee must be a workspace member |
| `desk.update_ticket_status` | write | edit | customer WhatsApp only if opted in + not DNC (disclosed in preview) |
| `whatsapp.send_message` | external | edit | one message, explicit opt-in + not DNC, rechecked at execute; unconfigured = queued honestly |
| `campaigns.audience_stats` | read | view | consented audience, exclusions, segments, per-campaign sent/bounced |
| `campaigns.send` | external | manager+ | existing A/B send core; suppressed/DNC excluded; already-sent refused |
| `projects.create_task` / `create_milestone` / `summary` | write/read | edit/view | real tasks/milestones |
| `people.headcount` | read | manager+ | headcount + leave; no salary figures |
| `people.payroll_summary` | read | **owner/admin only** | aggregate totals only; never individual salaries, never lower roles |
| `analytics.insights` | read | manager+ | revenue/pipeline/funnel from real rows + source links |
| `crm.qualify_lead`, `crm.customer_360`, `crm.search_customers` | Phase 4 | — | now reachable by chat |

Extra-strict gates (`permissions.ts` `minRole`): payroll is
owner/admin only and finance figures need manager+, on top of
per-app custom-role access. A custom role can only narrow — it can
never widen payroll/finance access. Denial is tested per tool.

Consent: WhatsApp requires a matched lead/contact with
`whatsapp_opt_in = true`, not do-not-contact (including a DNC flag
on another record with the same phone), and a usable number.
Campaign audience uses one shared filter
(`insights.campaignAudience`) for stats, preview and the real send,
so stats can never promise a bigger audience than the send mails.
The campaign send core (`src/lib/campaign-send.ts`) and Desk ticket
core (`src/lib/desk-ticket.ts`) are the single implementations
behind both the app UI buttons and the Urbis tools.

## Honestly unavailable (no tool, no pretending)

Still unavailable by prompt: running/paying payroll, refunds/
charging cards, deleting Books/Inventory/Campaigns/People/
Projects records (app-only by design), bulk WhatsApp
broadcasts, bulk email outside a campaign, page publish,
template/pipeline/team/billing changes. Urbis says so and
points at the app where it is done deliberately.

**No longer unavailable (Dec 22 Phase 4):** adjusting stock
quantities (manager-only set/delta, adjustment logged, never
below 0), recording a customer-invoice payment (partial/full),
sending an invoice by email, and issuing a credit note against
a named invoice — all confirm-card + picker + undo.

## Event emitters extended (Phase-4 outbox)

New event types with workflow consumers (also added to the
Automation trigger list; note 7 of them could not actually be
saved as workflows until the DB check widening in
`20261222100000_workflow_triggers_widen.sql` — pending ram
applying it, see `docs/IMPLEMENTATION_STATUS.md`): `pos.order_settled` (POS settle + counter
sale), `inventory.low_stock` (only on crossing into low territory
in `adjustStock`), `invoice.payment_recorded` + `invoice.paid`
(record payment, mark paid, Razorpay payment-link webhook —
idempotency-key deduped, outbound `invoice.paid` webhook),
`case.created` (Desk UI now emits via outbox with legacy inline
workflow fallback pre-migration — never both), `case.assigned`,
`case.status_changed` (Desk UI + tools), `campaign.sent` (UI +
tool, claim-then-send), `whatsapp.message_sent`,
`inventory.po_draft_created`, `project.task_created`,
`project.milestone_created`. Campaign signup already emitted
`subscriber.subscribed` from the Phase-4 form target. Payloads stay
minimal; timeline subjects added for payment/ticket/WhatsApp.

## Migration

`20261219180000_urbis_do_insights.sql` (additive, idempotent,
Postgres-verified with the full chain: 147 tables / 530 policies,
RLS + grants intact, draft accepted after, bogus status rejected,
pre-existing ordered POs untouched): widens
`purchase_orders.status` to include `draft` and adds
`purchase_orders.source` provenance (Setup page probes it). Only PO
drafts need it — pre-migration the tool refuses with the migration
name and creates nothing. All other Do tools work on existing
schema (tool approvals still need `20261219160000`).

## Verification

18 new tests (`tests/urbis-do-insights.test.ts`): registry
risk/approval/min-role shape, validator rejection + identity-key
stripping, permission denial per tool (payroll, finance, custom
none/view, viewer), WhatsApp + campaign consent, every insight
summariser from fixture rows, NL routing per tool + fallthrough +
unavailable, event vocabulary/consumers. Full suite 359/359,
typecheck clean, build zero warnings.

## Honest limits

- Handler DB paths are logic-tested via the pure cores
  (consent/insights/routing/permissions) and Postgres-verified
  schema; live end-to-end behaviour still depends on ram applying
  migrations `20261219140000`–`20261219180000` and retesting —
  especially WhatsApp/campaign sends, which need Meta/Resend keys
  to deliver (queued/refused honestly without them).
- Analytics/POS/audience reads cap at 1,000 rows per app and say
  so when capped; they are summaries, not full BI.
- WhatsApp opt-in defaults to true on existing records (legacy
  column default); Urbis still requires the flag true + not DNC,
  but workspaces should audit opt-ins before relying on it.
- Reminder drafts land as tasks (there is no email-draft store);
  sending stays a human Books action by design.
- Quote drafting by chat still needs line items, so it stays in
  the Lead journey card rather than guessing prices from a prompt.
