# Cross-App Integrations — Phase 4 (2026-12-19)

Spec: Master Prompt v2 §4–5, §11–12, §18.11–13. One event/outbox
layer + one typed tool registry over the existing apps — no duplicate
workflow engine, webhook system, or quote→invoice logic.

## 1. Event / outbox layer

Migration `20261219160000_cross_app_events.sql` (additive, idempotent,
Postgres-verified: 147 tables / 530 policies, RLS tenant check run):

| Table | Purpose |
|---|---|
| `domain_events` | Immutable event record: id, `org_id`, `event_type`, `schema_version`, aggregate type/id, actor, `correlation_id`, `causation_id`, `idempotency_key` (unique per org), minimal payload |
| `event_outbox` | One row per (event, consumer): `pending → processing → done`, `failed` + exponential backoff (1m→1h), `dead` after 5 attempts (dead-letter, stays visible) |
| `event_consumer_runs` | Append-only run log per delivery attempt |
| `tool_runs` | Approval-bound tool proposals (see §2) |
| `form_submissions.mapped_*` | Provenance for non-Lead form targets |

Vocabulary + consumer routing: `src/lib/integration/events-core.ts`
(pure, tested). DB shell: `src/lib/integration/events.ts`.

Consumers (all idempotent; delivery is at-least-once):

- **workflows** — reuses the existing Automation engine
  (`fireWorkflows`); the record is re-fetched org-scoped, payload is
  never trusted as the record.
- **outbound_webhooks** — reuses existing signed webhooks; payload
  gains `event_id` + `correlation_id` so receivers can dedupe.
- **timeline** — writes a Customer-360 activity with an
  `[event:<id>]` marker; re-delivery checks the marker first.

Processing: inline right after emit (low latency) + the existing
`/api/cron/daily` sweeps due/failed rows (bounded 100/run) — retries
and dead-lettering are real without new infrastructure. Claiming is
a guarded status flip, so overlapping processors can't double-run a
row; stale `processing` locks (>10 min) are reclaimable.

Payloads are minimised (`minimizePayload`): secret-looking keys
stripped at any depth, strings capped — events reach webhook
receivers and run logs, so they carry ids + small facts only.

Pre-migration behaviour: `emitEvent` returns null and callers fall
back to their previous inline path (form webhook fires exactly once
either way). Tool approvals refuse with a clear migration message
instead of writing unapproved.

Emitters wired now: form submission (`form.submitted` + mapped
record's created event), tool executions (`deal.created`,
`lead.qualified`, `quote.created/accepted`, `invoice.created`,
`task.created`), quote accept + quote→invoice legacy actions —
and since Dec 21–22, domain events from every app door
(`2ff4f4f`), page-flow events, page/manual/API/import events
(Phase 3), custom-record events (Phase 2) and cron overdue
producers (Phase 4). Only the 23 `WORKFLOW_TRIGGERS` have
workflow consumers; the rest are timeline/webhook/audit.

## 2. Typed tool registry

`src/lib/integration/tools.ts` (pure definitions) +
`tool-service.ts` (handlers). Allowlisted only — no tool exists for
placeholder features, payroll runs, payment collection or deletes.
Phase 6 added 18 tools (Books/Inventory/POS/Desk/WhatsApp/Campaigns/
Projects/People/Analytics) incl. consent-gated, approval-bound sends;
the registry is now 25 allowlisted tools after the Dec 21–22
sweeps — `docs/INTEGRATION_MATRIX.md` is the current per-app
truth, `docs/URBIS_DO_INSIGHTS.md` the Dec 19 table. Phase 7 added rate
limits + daily quota on plan/execute and `audit_events` entries.

| Tool | App(s) | Risk | Effect |
|---|---|---|---|
| `crm.customer_360` | crm (+sections gated) | read | Cross-app profile + timeline with source links |
| `crm.search_customers` | crm | read | Leads/contacts/accounts search |
| `crm.qualify_lead` | crm | write | Deal + follow-up Task, lead → qualified (idempotent per lead) |
| `quotes.create_draft` | quotes+crm | write | Draft quote from a deal (idempotent per deal) |
| `quotes.mark_accepted` | quotes | write | Human confirms customer said yes |
| `books.invoice_draft_from_quote` | books+quotes | write | Invoice **draft** from accepted quote, existing GST/discount logic |
| `crm.create_task` | crm | write | Follow-up task |

Lifecycle (§5/§18.12): `planTool` permission-checks (role + custom
role per app, `permissions.ts`), validates args, previews affected
records from org-scoped reads, and for writes persists a proposal in
`tool_runs` bound to the exact payload (SHA-256 of canonical JSON),
user, workspace, 15-minute expiry and single use. `executeTool`
reloads the proposal **in the session workspace**, re-checks
approval + permissions, claims it (`proposed → executing`), runs the
handler, verifies the persisted row, stores the result and emits
domain events. Re-confirming an executed proposal returns the stored
result — no duplicate writes. Handlers are themselves idempotent
(source/notes markers, quote→invoice uniqueness), so even a fresh
proposal for the same journey step reuses existing records.

Quote→invoice pricing/tax was extracted verbatim into
`src/lib/integration/quote-invoice.ts`; the legacy one-click action
(status `sent`) and the tool (status `draft`, accepted-quote only)
share it. Nothing in the tool path sends mail, charges, or publishes.

Tenant isolation (§18.13): workspace/user come only from the session.
Validators strip identity keys (`org_id`, `user_id`, `role`, …) from
arguments, every query is `.eq("org_id", ctx.orgId)`, and RLS backs
it up — a record id or proposal id from workspace B is "not found"
in workspace A, however the prompt is phrased. Tested in
`tests/cross-app.test.ts` (injection args, cross-workspace/user/
tampered/expired approval) and in Postgres (RLS select/insert).

## 3. Full journey (§18.12)

Lead page → **Cross-app journey** card
(`src/components/journey-card.tsx`): 1) qualify → Deal + Task,
2) Quote draft from deal, 3) mark accepted (only when the customer
said yes), 4) Books invoice draft. Each step previews → confirm →
execute → verify with result links. Sending the quote/invoice stays
a human action in Quotes/Books.

## 4. Customer 360 + global search (§18.11)

`fetchCustomer360` + pure `assembleCustomer360`: identity, deals,
quotes, invoices, tickets, tasks, form submissions, activities,
notes — merged timeline, every entry linking to its source record,
totals (open deals, invoiced, outstanding, open tickets/tasks).
Sections are permission-gated per app (no Books view → no invoices).
Shown on lead + contact detail pages; also the `crm.customer_360`
read tool. Lead linkage uses the journey source marker + converted
contact/account + email matching where no FK exists.

Global search (`/api/search`) now covers leads, contacts, accounts,
deals, invoices, quotes, tickets, tasks, products and forms, filtered
by the same per-app permissions.

## 5. Form mappings extended

`crmMapping.target`: `lead` (Phase 3, unchanged) | `contact` |
`ticket` | `subscriber` | `booking`. Builder UI select + review
summary name the real target and its rules; publish/versioning carry
it in settings snapshots as before.

- **contact** — email/phone dedupe, update-fill-blanks, review mode.
- **ticket** — every submission opens a Desk case (linked to a
  matching contact when found); duplicates are new tickets.
- **subscriber** — contact + explicit consent always required;
  consent clears a prior `email_suppressions` opt-out, no consent =
  nothing created (submission still stored).
- **booking** — appointment from the first date/datetime answer;
  no parseable start = no booking (never an invented time).

Provenance lands in `form_submissions.mapped_target/record_id/action`
(pre-migration inserts degrade by dropping the columns).

## 6. Honest limits

- Events are emitted from the wired paths above, the Phase 6
  emitters (POS settle/sale, low-stock crossing, invoice
  payment/paid, ticket assign/status, campaign sent, WhatsApp
  sent) and the Dec 21–22 every-door/page-flow/manual/API/
  import/overdue emitters. Wiki pages and attendance still emit
  no domain event (none defined yet).
- Workflow consumer re-delivery: fixed in code Dec 22
  (run-claim + `workflow_runs.event_id` unique index) but only
  live once ram applies
  `20261222100000_workflow_triggers_widen.sql`; before that,
  re-delivery after a crash can re-run a workflow. Timeline and
  webhook consumers are dedupe-safe either way.
- Invoice numbering is count-based (pre-existing); two simultaneous
  conversions of *different* quotes could collide on the unique
  number and one would error — unchanged from before, not worsened.
- Customer 360 lead→quote/invoice linkage depends on converted
  contact/account or email match; an unconverted lead with no email
  shows deals/tasks/submissions only.
- Urbis chat routes Do/Insights prompts to this registry since
  Phase 6 (`docs/URBIS_DO_INSIGHTS.md`); the journey UI remains for
  quote line items.
- Live behaviour depends on ram applying
  `20261219160000_cross_app_events.sql` (after 140000 + 150000)
  and the Dec 22 migrations; applied status is unconfirmed in
  docs — see `docs/IMPLEMENTATION_STATUS.md`.
