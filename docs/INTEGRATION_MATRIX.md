# Integration Matrix — every app × Urbis (Phase 4, 2026-12-22)

Evidence-based sweep of what a prompt can actually do in each app.
Sources: parser entities + named actions (`src/lib/urbis/parser.ts`),
Do-router → typed tools (`src/lib/urbis/do-route.ts`,
`src/lib/integration/tools.ts`, 25 allowlisted tools), destinations
(`src/lib/urbis/route.ts` `ENTITY_DESTINATIONS`), guided slots
(`src/lib/urbis/questions.ts` + the panel's `QUESTIONED` gate),
events (`src/lib/integration/events-core.ts` `EVENT_DEFS` /
`WORKFLOW_TRIGGERS`, `src/lib/integration/urbis-events.ts`), and the
execute layer (`src/app/dashboard/urbis-actions.ts`).

Legend: **✓** real, confirm-card + picker where a record is named ·
**◐** partial, or honest answer + deep link into the owning app ·
**✗** not available by prompt (named in Honest remaining gaps).
Every write re-parses server-side, checks app permission + role,
and lands the user in the destination app (Direct landing column).
Search/report answers link each row to its record. Report prompts
accept date/status filters (today/tomorrow/this month/last month/
this week, won/lost/overdue/pending/open/paid/published/draft/
active/inactive) and own-scope ("my …") where ownership exists.

Finance gate: aggregate workspace figures (totals, revenue,
outstanding, sums) are manager+; a named lookup ("find invoice
Acme") or own-records list ("my deals won", "my expenses this
month") follows the app's view permission, filtered to the asker
where an owner column exists. Sales orders have no owner column,
so "my orders" is labelled as the workspace list, never faked.

## Matrix

| App | Create | Search | Report | Action | Events emitted | Direct landing | Guided questions |
|---|---|---|---|---|---|---|---|
| CRM — Leads | ✓ lead (phone/email/company/source) | ✓ named + hot-lead count | ✓ hot/total | ✓ qualify lead (tool: deal + follow-up), rename/phone/email, delete | `lead.created/updated/qualified`, `record.deleted` | `/dashboard/leads/<id>` | — confirm card |
| CRM — Contacts | ✓ contact | ✓ named, customer search + 360 (tools) | ◐ list/count | ✓ rename/phone/email, delete | `contact.created/updated`, `record.deleted` | `/dashboard/contacts/<id>` | — |
| CRM — Accounts | ✓ account (city/phone) | ✓ named, customer 360 | ◐ list/count | ✓ rename/phone, delete | `account.created/updated`, `record.deleted` | `/dashboard/accounts/<id>` | — |
| CRM — Deals | ✓ deal in default pipeline (amount required) | ✓ named | ✓ won/lost/open + period + own scope + value | ✓ stage move, amount, close date, rename, delete; linked follow-up task (tool) | `deal.created/updated/stage_changed/won/lost`, `task.created` | `/dashboard/deals/<id>` | — |
| CRM — Pipelines | ◐ honest redirect to CRM (stages stay consistent) | ✓ list pipelines + default | ◐ list | ✗ create/rename/delete stages in CRM only | — (deal events above) | `/dashboard/deals` | — |
| CRM — Tasks | ✓ task (+ linked to lead/contact/account/deal/ticket, tool) | ✓ named | ✓ overdue / due today/tomorrow/period / open / mine | ✓ complete/reopen, priority, due date, rename, delete | `task.created/updated/completed`, cron `task.overdue` | `/dashboard/tasks?highlight=<id>` | ◐ due-date slot exists, panel gate excludes it |
| Quotes | ✓ draft quote (+ line item; for-deal tool) | ✓ named | ◐ list/status | ✓ mark accepted (tool), status (sent/rejected/expired), amount (single-item), invoice draft from accepted quote (tool), delete | `quote.created/updated/accepted`, `invoice.created` | `/dashboard/quotes/<id>` | — |
| Forms | ✓ generate form draft (fields, destination, notify) | ✓ named + active/inactive list | ✓ count/list by status | ✓ rename, activate/deactivate, delete; fields/design in builder (honest link) | `form.created`, `form.submitted` (on submit), `record.deleted` | `/dashboard/forms/<id>/builder` + build project | ✓ purpose → destination → notify |
| Books — Invoices | ✓ draft invoice (items/GST/due guided; amount required) | ✓ named by customer/number/email | ✓ open/overdue/outstanding, paid, due period | ✓ **send invoice by email** (draft→sent after real send), **record payment** (partial/full, method), **credit note** (real row, balance capped), mark paid, reminder draft (tool), delete refused (Books only) | `invoice.created/updated/payment_recorded/paid`, cron `invoice.overdue` | `/dashboard/books/<id>` | ✓ items → GST → due date |
| Books — Expenses | ✓ expense (category inferred, amount required) | ✓ named/list | ✓ sum + period, own-scoped for non-managers | ✓ rename, delete | `expense.created/updated` | `/dashboard/books?highlight=<id>` | — |
| Inventory — Products/Stock | ✓ product (price required) | ✓ named, stock lookup + low-stock (tools) | ✓ low-stock list | ✓ **stock set/delta** (manager-only, adjustment logged, never <0), rename, reprice, delete refused (Inventory only) | `product.created/updated`, `inventory.low_stock` | `/dashboard/inventory?highlight=<id>&q=<name>` | — |
| Inventory — Orders/Suppliers | ✓ sales order (amount required), supplier; purchase-order **draft** (tool, low-stock or named product) | ✓ named/list ("my orders" honestly unscoped — no owner column) | ◐ list/status | ✓ order status (fulfilled/invoiced/cancelled), supplier phone/email, delete | `order.created/updated`, `supplier.created/updated`, `inventory.po_draft_created` | `/dashboard/inventory?highlight=<id>` | — |
| POS | ✓ **counter sale** (`pos_sales`, item/qty/payment mode; amount required) — distinct from sales order | ◐ list recent sales | ✓ day summary / Z-report figures (tool, date-aware) | ◐ delete a sale (picker, manager delete gate); **settle in app deducts stock + writes Books** (Phase 4); table/KOT/split-bill detail in POS app; no offline mode, no Swiggy/Zomato aggregator | `pos.order_settled` (+ `pos.order_created` from app doors) | `/dashboard/pos` | — |
| Desk | ✓ ticket (priority, assignee; tool + generic) | ✓ named | ✓ open count | ✓ assign (tool), close/resolve/reopen/status (tool + generic), priority, rename, delete | `case.created/assigned/status_changed`, `record.deleted` | `/dashboard/cases/<id>` | ◐ priority/assignee slots exist, panel gate excludes them |
| WhatsApp | ✗ templates/broadcasts in app (honest redirect/unavailable) | ◐ via customer search | ◐ campaign audience stats | ✓ one consent-checked message to a named person (tool); bulk/broadcast refused honestly | `whatsapp.message_sent` | `/dashboard/whatsapp` | — |
| Campaigns | ✓ campaign (planned, channel/audience guided, not sent) | ✓ named | ✓ audience/subscriber/segment stats (tool) | ✓ send existing campaign (tool, consent-checked, approval), status/budget/start date, rename, delete refused (Campaigns only) | `campaign.created/updated/sent`, `subscriber.subscribed` | `/dashboard/campaigns/<id>` | ✓ channel → audience |
| Pages | ✓ generate page draft (varied design, live images, page links) | ✓ named + published/draft list | ✓ count/list by status | ✓ rename, unpublish, delete; publish + content/design in builder (honest link, never blank-publish by prompt) | `page.created`, page-flow events on submit/order/booking | `/dashboard/pages/<id>` + build project | ✓ business name → city → goal → style → sections |
| Automation | ✓ generate workflow (live triggers only; dead triggers refused) | ✓ named + active/inactive list | ✓ count/list by status | ✓ pause/resume, rename, delete; trigger/action editing in builder (honest link) | `workflow.created`; consumes `WORKFLOW_TRIGGERS` (23 live triggers) | `/dashboard/automation/<id>` + build project | ✓ trigger → condition → action → approver (when asked) |
| Projects | ✓ project (budget/due), task + milestone in a named project (tools) | ✓ named | ✓ project summary / all-projects (tool) | ✓ status, budget, due date, rename, delete refused (Projects only) | `project.created/updated`, `project.task_created`, `project.milestone_created` | `/dashboard/projects/<id>` | — |
| Analytics | ✗ no dashboard/KPI creation by prompt | — | ✓ revenue/pipeline/funnel/business insights from real rows (tool) | — | — (reads events/data) | `/dashboard/reports` (links per app) | — |
| Verticals | ◐ honest redirect to Verticals (vertical/kind picked explicitly) | ✓ list vertical records | ◐ list/count | ✗ edit in app | — | `/dashboard/verticals` | — |
| People — Employees | ✓ employee (phone/email) | ✓ named/list | ✓ headcount + leave summary (tool) | ✓ rename/phone/email, delete refused (People only) | `employee.created/updated` | `/dashboard/people?highlight=<id>` | — |
| People — Leave/Attendance | ✓ **leave request** for named employee (picker, pending approval); ✓ **attendance mark** present/absent/half-day (picker, same-day re-mark updates) | ✓ leave list; attendance by day/status | ✓ pending leave, on-leave period, present/absent counts | ◐ approve/reject leave in Approvals/People (honest redirect) | cron `leave.requested`; attendance emits no event yet | `/dashboard/people` | — date/status on confirm card |
| People — Payroll | ✗ run/pay payroll refused honestly | — | ✓ payroll summary aggregate, owner/admin-gated (tool) | ✗ payslips/Form 16 in People | — | `/dashboard/people` | — |
| Team Wiki | ✓ **wiki page** (title; body written in Wiki) — never a Pages website | ✓ named/list | ✓ count/list | ✓ rename, delete; body edit in Wiki | — no wiki event defined yet | `/dashboard/help-internal` | — |
| Calendar | ✓ appointment (date required, time on card) | ✓ named | ✓ appointments today/tomorrow/period | ✓ reschedule, status (done/no-show/cancelled), rename, delete | `booking.created`, `appointment.updated` | `/dashboard/calendar?highlight=<id>` | — |
| Approvals | ◐ requests originate in apps (expense/discount/leave) | ✓ pending queue list | ✓ pending count/list with amounts | ◐ approve/reject honest redirect to Approvals (decider sees request + amount) | — | `/dashboard/approvals` | — |
| Templates | ◐ honest redirect to Templates (wording/variables reviewed there) | ✓ email + WhatsApp template counts | ◐ counts | ✗ edit/send-test in app | — | `/dashboard/templates` | — |
| Cadences (Sequences) | ✓ sequence/cadence (guided steps/channel → real steps, starts paused) | ✓ named/list | ◐ list/status | ✓ pause/resume (status), rename, delete | `sequence.created/updated` | `/dashboard/sequences?highlight=<id>` | ✓ steps → channel |
| Custom modules | ✓ generate module draft (users/records/status guided); ✓ record in published module (tool, `key=value`) | ✓ module named/list; records search (tool, by module slug) | ✓ module count/list | ✓ rename, delete module (records cascade warned); fields/screens in Custom modules (honest link) | `module.created`, `custom_record.created/updated/deleted` | `/dashboard/modules/<slug>` + build project | ✓ who uses it → records → status flow |
| Team & Billing | ◐ invite user honest redirect (role + seat limit in Team; no invite sent by prompt) | ◐ employees list (members/roles in Team) | ◐ plan/billing honest redirect | ✗ role/seat/plan/billing changes in app only | — | `/dashboard/team`, `/dashboard/billing` | — |

## Cross-app behaviour (all rows)

- **One prompt surface.** Intent comes from the prompt only — a
  ticket asked inside Pages creates a ticket in Desk, a wiki page
  asked anywhere lands in Team Wiki, a form asked anywhere opens
  in Forms. Build briefs are never hijacked by tool keywords
  inside their flows.
- **Confirm before write.** Creates show the exact draft/fields;
  updates/deletes/sends/payments show a record picker (duplicates
  are never guessed) and the exact change. Amount/date/name
  clarifies instead of silent ₹0/tomorrow/junk defaults.
- **Pending migrations.** Saving workflows on
  `pos.order_created/settled`, `inventory.low_stock`,
  `invoice.payment_recorded`, `case.assigned/status_changed`,
  `campaign.sent`, `booking.created`, `subscriber.subscribed`,
  `custom_record.deleted` and `invoice.overdue`, approval-pause
  `waiting` runs, and consumer idempotency need ram to apply
  `20261222100000`–`20261222130000` (see
  `docs/IMPLEMENTATION_STATUS.md`). Code refuses/degrades
  honestly until then.
- **Events.** Generic Urbis CRUD emits the same domain events as
  the app doors (`urbis-events.ts`), so workflows, outbound
  webhooks and timeline fire identically. Only the 23
  `WORKFLOW_TRIGGERS` have workflow consumers; other events are
  timeline/webhook/audit per `EVENT_DEFS`.
- **Undo.** Creates, updates, payments, credit notes, stock
  changes and deletes record undo payloads (payment/credit rows
  removed on undo; deleted rows restorable).
- **Permissions.** Custom-role app access is checked at preview
  and execute; viewers cannot write; deletes and stock
  adjustments are manager+; payroll/finance aggregates are
  role-gated as described above.

## Honest remaining gaps

- **Guided questions** only surface for page/form/module/workflow
  builds and campaign/sequence/invoice creates (panel
  `QUESTIONED` gate). Ticket/task slots exist in
  `questions.ts` but are not asked; other creates rely on the
  confirm card + clarifies. Widening the gate is a panel change.
- **No prompt writes** (honest redirect instead): pipeline/stage
  setup, templates, approval decisions, vertical records, team
  invites/roles, plan/billing, payroll run, WhatsApp
  broadcast/templates, page publish, form/module/workflow field
  editing, wiki body editing.
- **Books depth**: vendor bills/payables, TDS, GSTR, recurring
  invoices and payment-link creation are app-only; record
  payment covers customer invoices only (vendor payment prompts
  say so). Credit notes apply to a named invoice only.
- **POS depth**: table/KOT/split-bill/khata-ledger detail is
  app-only; a prompt sale is one `pos_sales` row with items,
  total and payment mode. POS sales have no owner column.
- **Sales orders** have no owner column, so own-scope order
  reports cannot be filtered (labelled honestly). Adding
  `owner_id` needs a migration (ram applies manually).
- **Events**: wiki pages and attendance marks emit no domain
  event (none defined in `events-core.ts`); approvals,
  templates, verticals and pipelines have no events. Adding
  them belongs with the events substrate, not this sweep.
- **Analytics** is read-only insights; no saved dashboard,
  target or pivot creation by prompt.
- **Search** is name/number/email/slug matching over the newest
  300 rows per entity (no full-text, no pagination); report
  lists cap at 100–500 rows and show the first 8 links.
- **Delete refusals** stay deliberate: invoices, products,
  campaigns, employees and projects cannot be deleted by prompt
  (app-only), even though other records can.
- One pre-existing test now intentionally disagrees:
  `tests/urbis-do-insights.test.ts` "untested capabilities are
  honestly unavailable" expects stock adjustment to be
  unavailable; it is implemented (manager-gated) in this sweep,
  so that assertion needs updating by whoever owns that file.
