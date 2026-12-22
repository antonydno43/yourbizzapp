# Implementation Status — Dec 22 six-phase program (2026-12-22)

Honest status as of the Phase 5 docs/proof step. Phases 0–4 are
**committed in code** (hashes below); that is not a live claim.
Nothing in this program is proven in ram's hands until the four
Dec 22 migrations are applied and the retest checklist at the
bottom passes in the test workspace. Baseline before the program:
1045/1045 tests (`docs/ERROR_HUNT.md`). Phase 5 proof landed:
trial harness expanded to 926 cases + 134 combination cases
(1060 trial cases, 1062/1062 harness tests pass after fixing 18
routing/generation failures found); full suite 1704/1704 pass,
typecheck clean, production build zero warnings. Manual code
walkthrough of 8 flows found 3 P1s (Urbis workflow live-immediately,
store-only form creating lead, custom-app/Studio divergence) —
all fixed with regression tests.

## Six-phase program status

| Phase | State | Commit | What landed |
|---|---|---|---|
| 0 Every-corner error hunt | Code committed, live-unproven | `3bf05cb` | `docs/ERROR_HUNT.md` (5 role agents: Pages, Urbis per-app, 20+ apps CRUD/redirects, Automation/custom-apps substrate, Wix/Youform/Zoho Zia/Power Apps/Power Automate research) + P0 fixes: Pages theme picker/0-row false-success saves/duplicate copies draft/enquiry workspace verification; Urbis do-router hijacks of create/generate briefs; apps false-success deletes/cancel/approvals; automation trigger consent/idempotency guards |
| 1 Customised questioning | Code committed, live-unproven | `5f00385` | Slot schemas per request type (only missing high-impact slots asked), sequential Next/Back UI with typed fields + recommended option + "just build" escape, answers wired into the build (page/form/module/workflow, campaign/sequence/invoice) |
| 2 Power Apps-style builder | Code committed, live-unproven | `3c9d597` | Expression/computed/visibility engine (declarative, allowlisted), visual schema editor + screens/dashboard, roles/validation, custom-record created/updated/deleted events |
| 3 Pages + Automation | Code committed, live-unproven | `17be006` | Conditions v2, merge tags, new actions, approval pause (both branches), dry-run test, unified builder + recipes; page/manual/API/import events feed workflows |
| 4 All-apps integration sweep | Code committed, live-unproven | `c459915` | `docs/INTEGRATION_MATRIX.md` (every app × create/search/report/action/events/landing/questions); Urbis send-invoice, record payment, credit note, stock set/delta, wiki page, leave + attendance; POS settle deducts stock + writes Books; overdue event producers (cron); core CRUD edit/delete |
| 5 Expanded trial-and-error proof | **In progress — not done** | — | This docs update is the logical-thinker part. Trial-harness expansion/results and ram's live retest are the proof; until both are recorded, Phases 0–4 stay "code committed, unproven", however green any test count looks |

Prior context: Dec 21 fixes `019abec` (pages_theme_check guided
build + build briefs hijacked by funnel report), `a210bea`
(highlight just-created records), `2ff4f4f` (domain events from
every door, dead triggers removed from the offered set, page-flow
events). The Dec 19 seven-phase Urbis rebuild and its §18
acceptance table are superseded as current status by this file;
the per-area docs remain as design records, corrected Dec 22
where they claimed a separate Studio surface, dead triggers, or
old POS limits.

**One AI rule (unchanged):** there is exactly one Urbis prompt
surface. "Studio" was merged into Urbis AI Build projects on
Dec 19 (`c7bdd69`, copy renamed in `e25d7ad`); `builder_*` tables
and `src/lib/studio/` are internal substrate names, not a second
AI. A prompt creates what was asked, in its destination app,
from any surface, after confirm/edit/cancel.

## Operational vs partial vs pending-migration

### Operational in code now (no Dec 22 migration needed; still live-unproven)

- Urbis routing/confirm/undo, direct landing in the destination
  app + build project, duplicate picker, junk-input refusal,
  clarifies instead of silent ₹0/tomorrow defaults.
- Customised questioning (Phase 1) and Pages generation/preview/
  publish flow, theme picker fix, draft-copy duplicate.
- Custom-app expression/computed/visibility, visual schema
  editor, screens/dashboard, roles/validation (Phase 2).
- Automation conditions v2/merge tags/new actions/dry-run,
  unified builder + recipes, page/manual/API/import events
  (Phase 3) — except the trigger/approval items below.
- Urbis send-invoice/record-payment/credit-note/stock/wiki/
  leave/attendance, POS settle → stock + Books, core CRUD
  edit/delete (Phase 4). Email delivery itself needs Resend
  configured (it is, per live health check Dec 18–22);
  WhatsApp needs Meta keys and is queued/refused honestly
  without them.

### Pending ram's migrations (code degrades/refuses honestly until applied)

The four Dec 22 migrations, in order (additive, idempotent,
safe to re-run; no RLS/grant changes):

1. `20261222100000_workflow_triggers_widen.sql` — widens the
   `workflows.trigger_event` check so the 7 previously
   un-insertable triggers can actually be created
   (`pos.order_created`, `pos.order_settled`,
   `inventory.low_stock`, `invoice.payment_recorded`,
   `case.assigned`, `case.status_changed`, `campaign.sent`;
   also `booking.created`/`subscriber.subscribed`), keeping every
   previously-allowed value. Adds workflow-consumer idempotency:
   `workflow_runs.event_id` + partial unique index (outbox
   re-delivery cannot re-send/re-create), `processing` claim
   status, and claimed delayed runs (no double-execute, stranded
   runs reclaimable). Safe even if `20261219160000` was skipped.
2. `20261222110000_custom_record_deleted_trigger.sql` — widens
   the trigger check by `custom_record.deleted` so a workflow
   can fire when a custom-app record is deleted (Phase 2).
3. `20261222120000_workflow_run_waiting.sql` — adds `waiting`
   to `workflow_runs.status` so approval-pause runs (Phase 3)
   can park and resume instead of failing.
4. `20261222130000_overdue_triggers.sql` — widens the trigger
   check by `invoice.overdue`; the daily cron produces
   `task.overdue`/`invoice.overdue` (once per record per IST
   day) and `leave.requested` (once per request) events.
   Note: overdue workflows fire on the daily cron, not instantly.

Earlier migrations whose applied status is **unconfirmed** in
docs (ram applies manually; do not treat dependent code as live
until he confirms): Dec 19 `20261219140000`–`20261219200000`
(builder projects, forms versions, cross-app events, custom
apps, do/insights, page flows) and Dec 21
`20261221200000_pages_theme_widen.sql` (not blocking; guided
builds work before it). If any Dec 19 file was skipped, apply
in timestamp order before/with the Dec 22 four.

### Partial / honest limits (built, but not leader-depth or not by prompt)

- Guided questions surface only for page/form/module/workflow
  builds and campaign/sequence/invoice creates; ticket/task
  slots exist but are not asked yet (panel gate).
- No prompt writes (honest redirect to the app): pipeline/stage
  setup, templates, approval decisions, vertical records, team
  invites/roles, plan/billing, payroll run, WhatsApp
  broadcast/templates, page publish, form/module/workflow field
  editing, wiki body editing. Deletes of invoices, products,
  campaigns, employees, projects are app-only by design.
- Books: vendor bills/TDS/GSTR/recurring invoices/payment links
  app-only; record payment = customer invoices; credit note =
  named invoice only. Razorpay money-live deferred by ram.
- POS: table/KOT/split-bill/khata detail app-only; a prompt sale
  is one `pos_sales` row. **No offline mode, no Swiggy/Zomato
  aggregator integration.** POS sales and sales orders have no
  owner column, so "my orders/sales" cannot be own-scoped
  (labelled honestly; fixing needs a migration).
- Events: wiki pages and attendance emit no domain event yet;
  approvals/templates/verticals/pipelines have none. Only the
  23 `WORKFLOW_TRIGGERS` have workflow consumers.
- Search is name/number/email/slug over the newest 300 rows per
  entity (no full-text/pagination); report lists cap and show
  first links. Analytics is read-only insights, not full BI.
- Urbis is a deterministic own engine, not an LLM: no paid API
  key, optional provider adapter off/refusing. It composes from
  prompt analysis + knowledge base; it does not invent novel
  copy like ChatGPT/Wix AI. Images are verified licence-safe
  external URLs + attribution, not a copied asset library —
  a dead source URL can break an image. Live image search is
  unproven end-to-end in production (curated fallback).
- Rate limits are in-memory per instance; daily quotas are the
  durable bound and fail open pre-migration. DNS-rebinding
  residual and a11y-basics-only as in
  `docs/SECURITY_AND_PERMISSIONS.md`.

## Retest checklist for ram (exact prompts/flows)

Use the test workspace only. Apply the four Dec 22 migrations
first (order above), then run each row; expected result is the
pass bar — anything else (silent success, wrong app, same
design, error banner) is a fail to report with the exact prompt.

### A. Pages + questioning (Phases 0–1)

- [ ] In Pages, prompt: `create a website for a coffee shop in
  Chennai with online ordering, table reservation, gallery,
  map and contact form` → tailored questions appear (name/city/
  goal/style/sections), Next/Back works, typed name accepted,
  "just build" escape works; build opens the project in Pages,
  no `pages_theme_check` error.
- [ ] Run the **same prompt 3 times** → 3 visibly different
  designs (layout/theme/copy), all honouring the brief
  (ordering, reservation, gallery, map, contact fields present).
- [ ] Draft Preview works in-screen on desktop/tablet/mobile
  (no 404); publish, then open the public page on a phone;
  nav links go to the linked pages.
- [ ] Change the theme in the editor (and ask Urbis
  `change the theme to dark`) → design actually changes.
- [ ] Duplicate a page with unpublished draft edits → copy
  contains the draft, not the old live version.
- [ ] Submit the public enquiry/contact form → a real lead is
  created in CRM (check Leads), owner notified; submit again
  with the same details → no duplicate lead explosion.
- [ ] Prompt `s` → creates nothing, asks to clarify.

### B. One AI, direct routing (Phases 0, 4)

- [ ] Inside Pages, prompt: `create a support ticket for Priya
  about a broken grinder` → confirm card, then lands on the
  ticket in Desk (not a page).
- [ ] Inside Pages, prompt: `create a feedback form with name,
  phone and rating` → lands in Forms builder as a draft.
- [ ] Prompt: `create a workflow when an invoice is paid send a
  WhatsApp message` → creates a workflow in Automation, sends
  no WhatsApp message.
- [ ] Prompt: `TASK build a coffee shop website with menu and
  ordering` → builds/asks website questions, does **not**
  create a task or a funnel report.
- [ ] Prompt: `find lead Priya` (use a real test lead name) →
  named result with link, not just counts. Create two leads
  with the same name, then `delete lead <that name>` → picker
  asks which one; nothing deleted until you pick + confirm.

### C. Books / Inventory / People / Wiki by prompt (Phase 4)

- [ ] `create invoice for Acme Traders for 5000 plus GST due
  next week` → guided items/GST/due questions or confirm card
  with exact figures; lands on the invoice in Books. Then
  `send invoice to Acme Traders` → real email sent, status
  becomes sent only after the send.
- [ ] `record payment of 2000 for invoice <number>` → partial
  payment recorded, balance reduces; undo removes it.
- [ ] `create credit note of 500 for invoice <number>` → real
  credit-note row, balance capped at invoice total.
- [ ] `set stock of <product> to 25` (manager+) → stock updates,
  adjustment logged; as viewer/rep → refused honestly.
- [ ] `create a wiki page titled Refund Policy` → lands in Team
  Wiki (not Pages). `mark <employee> present today` and
  `apply leave for <employee> tomorrow` → attendance/leave rows
  in People, leave pending approval.

### D. Automation + POS + custom apps (Phases 2–4, after migrations)

- [ ] Create a workflow with trigger `pos.order_settled`
  (previously impossible to save) → saves; settle a POS order
  → workflow runs once, POS stock deducts and a Books entry
  appears; re-settling/re-delivery does not double-run.
- [ ] POS prompt: `record a counter sale of 2 masala dosa for
  240 paid by UPI` → sale in POS, distinct from a sales order;
  `POS summary today` → day figures match.
- [ ] Workflow with an approval step → run parks as waiting,
  approve → continues, reject → takes the reject branch.
  Dry-run/test a workflow → shows what would happen, sends
  nothing real.
- [ ] Custom app: build a small module by prompt, add a
  computed/visibility rule in the visual editor, create + edit
  + delete a record → `custom_record.created/updated/deleted`
  workflow (if set) fires for each.
- [ ] Overdue: leave a task/invoice overdue overnight (or check
  after the daily cron) → `task.overdue`/`invoice.overdue`
  workflow fires once that day, not repeatedly.
- [ ] Viewer role: try saving/publishing a page → honest
  refusal, never "Draft saved/Published" on a blocked write.
- [ ] Second workspace: search/prompt for a record that exists
  only in the other workspace → not found, nothing leaked.

## Ram's exact next steps

1. Supabase SQL Editor, in order: `20261222100000`,
   `20261222110000`, `20261222120000`, `20261222130000`
   (full filenames above; additive/idempotent, safe to re-run).
   Confirm any skipped Dec 19/21 migrations from the
   pending list while there.
2. Run the retest checklist in the test workspace; report fails
   by exact prompt + screenshot.
3. Env vars unchanged by this program (names only): required
   `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_SUPABASE_URL`,
   `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`,
   `RESEND_API_KEY`, `RESEND_FROM_EMAIL`; deferred Razorpay trio;
   WhatsApp `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`,
   `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_API_VERSION`,
   `META_APP_SECRET`; optional `CRON_SECRET`,
   `UNSUBSCRIBE_SECRET`, `INBOUND_LEAD_SECRET`,
   `INBOUND_EMAIL_SECRET`, `URBIS_LLM_PROVIDER`,
   `URBIS_LLM_API_KEY` (off by default). Supabase Auth custom
   SMTP via Resend + redirect URLs still ram's to set.

Next implementation step: push + ram applies migrations + retest
verdict; fix live findings before new scope. Do not claim
Phases 0–4 proven until then.
