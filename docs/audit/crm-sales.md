# CRM & Sales Audit — Leads, Contacts, Accounts, Deals/Pipelines, Quotes, Sequences/Cadences, Calendar/Activities/Tasks

- **Branch audited:** `feature-audit` (code as checked out 2026-12-23)
- **Scope:** CRM cluster only. Books/Inventory/Desk/Campaigns/Automation/Pages are referenced only where the lead-to-payment chain crosses into them.
- **Benchmarks:** Zoho CRM, HubSpot Sales Hub, Salesforce Sales Cloud — used as a feature checklist, **not** as a build order. YourBizz targets small companies; enterprise-only depth is called out as such in §7.
- **Method:** every status below was checked against routes, server actions, `src/lib/*`, migrations in `supabase/migrations/`, and `tests/*.ts` — not against README/docs claims. A page or button existing was never treated as proof.
- **No live verification:** this audit did not run the app against a live Supabase workspace, and did not confirm which migrations are applied in production. Several features are schema-gated with pre-migration fallbacks in code, so "implemented" here means "implemented in code + migration", and live behaviour still depends on the pending migrations being applied (notably `20261216170000_crm_depth.sql` for pipelines/territories/cadence step kinds).

## Status definitions (exactly one per feature)

| Status | Meaning in this audit |
|---|---|
| IMPLEMENTED AND VERIFIED | End-to-end code path (route → action → DB table) with checked writes, **and** a test in `tests/` that pins the contract. Tests here are mostly source-contract tests (regex over source), not live DB integration tests — see §8. |
| IMPLEMENTED BUT PARTIAL | Real code path exists and works for the core case, but a material part of the benchmark feature is absent, unenforced, or broken in an edge that matters. |
| UI ONLY | Screen/field/column exists but nothing behind it enforces or uses it. |
| MISSING | No route, action, lib function, or table for it. |
| DUPLICATED | Two or more competing implementations/fields/paths for the same thing, so data or behaviour can diverge. |
| BLOCKED BY INTEGRATION OR DATABASE | Code exists but cannot work until a migration, cron, or internal integration gap is closed. |
| REQUIRES EXTERNAL PROVIDER | Cannot be completed in-house; needs a third-party service/account/keys (telephony, enrichment data, calendar sync, e-signature, email-event webhooks). |

## Executive verdict

The CRM core is real, not a mockup: leads/contacts/accounts/deals/quotes have org-scoped CRUD with checked writes (0-row update = error banner, never false success), lead conversion with customer dedupe and rollback, multiple pipelines with stage gating, a drag kanban, forecast categories, multi-channel cadences driven by a daily cron, and a quote → invoice → Razorpay payment-link chain. That is a credible SMB CRM spine, closer to Zoho/HubSpot starter tiers than to a toy.

The weaknesses are depth and coherence, not absence of the spine:

1. **No email engagement tracking at all** (opens/clicks/replies) — the single biggest HubSpot/Zoho gap for sales reps. `email_logs` records sent/failed only; there is no Resend event webhook.
2. **No calling, no calendar sync, no meeting scheduler** — calendar is an internal month view over tasks/appointments/activities; the page itself tells users to connect Google Calendar elsewhere (and nothing syncs back).
3. **Field-level permissions and record-level sharing do not exist for core CRM objects.** RLS is workspace-wide read; any member can read every lead/contact/deal. Custom-role per-app none/view/edit and custom-module field visibility exist, but they are app-layer, and core objects have neither.
4. **Several "depth" columns are dead schema** (`parent_account_id`, `collaborators`, `stage_changed_at`, `recurrence`, `credit_limit_paise`, …) — added by batch migrations, referenced by no UI or action. They read as features in a schema dump and are not.
5. **Quote-to-invoice has three competing paths** with different totals/tax/item handling, and the acceptance-link total is typed in by hand separately from the quote line items, so the customer-facing total can diverge from the quote.
6. **Win/loss and competitor reporting is wired to columns nothing writes** (`deals.competitor` singular vs the `competitors` plural the UI writes; `lost_reason`/`won_reason` have no input anywhere), so those report sections will always show "not recorded".
7. **Cadences are not connected to CRM records**: enrollment is by free-typed email, `lead_id`/`contact_id` are never set, there is no reply-stop, no per-enrollee pause/unenroll, and a failed send still advances the enrollee to the next step.
8. **Lead scoring is deterministic and explainable (good) but static**: stored score is computed with `activityCount: 0, lastActivityDaysAgo: null` on create/update, so engagement never moves the stored score/rating; only the detail-page breakdown recomputes with real activity, and the two numbers can disagree on the same screen.

---

## 1. App inventory (CRM cluster)

Routes are Next.js App Router pages under `src/app/dashboard/` unless noted. "Actions" are server actions; most CRM actions live in a few large shared files (`actions.ts`, `crm-actions.ts`, `growth-actions.ts`, `phase-actions.ts`, `phase2-actions.ts`, `batch*-actions.ts`), not per-module files.

| App / surface | Routes | Server actions (file : functions) | DB tables (migration) | Tests touching it |
|---|---|---|---|---|
| Leads | `/dashboard/leads`, `/leads/new`, `/leads/[id]` | `actions.ts`: `createLead`, `updateLead`, `deleteLead`, `convertLead`; `phase-actions.ts`: `bulkLeadAction`, `mergeDuplicateLeads`; `phase3-actions.ts`: `inlineLeadStatus`; `batch4-actions.ts`: `toggleLeadVip`, `toggleDoNotContact`; `batch3-actions.ts`: `logCallOutcome`, `saveMeetingNotes` | `leads` (core `20261215000000`), +`custom_values`, `territory`, `is_vip`, `do_not_contact`, `utm_*`, `archived_at` (later batches) | `tests/core-crud.test.ts` (convert dedupe contract); `tests/page-enquiry.test.ts` (lead creation from pages) |
| Contacts | `/dashboard/contacts`, `/contacts/new`, `/contacts/[id]` | `actions.ts`: `createContact`, `updateContact`, `deleteContact`; `batch-actions.ts`: `bulkContactAction`; `batch2-actions.ts`: `startChurnPlaybook` | `contacts` (core), +`custom_values`, `whatsapp_opt_in`, `do_not_contact`, `birthday/anniversary`, dead `credit_*`/`contact_role` | `tests/core-crud.test.ts` (update contract) |
| Accounts | `/dashboard/accounts`, `/accounts/new`, `/accounts/[id]` | `actions.ts`: `createAccount`, `updateAccount`, `deleteAccount` | `accounts` (core), +`custom_values`, `territory`, dead `parent_account_id` | `tests/core-crud.test.ts` (update contract) |
| Deals & pipelines | `/dashboard/deals` (kanban `board.tsx`), `/deals/new`, `/deals/[id]`, `/deals/pipelines` | `actions.ts`: `createDeal`, `moveDealStage`, `updateDeal`, `deleteDeal`, `refreshDealProbability`; `crm-actions.ts`: `createPipeline`, `deletePipeline`, `addStage`, `updateStageSettings`, `deleteStage`, `togglePlaybookItem`, `updateDealCrmFields`, `createTerritory`, `deleteTerritory`; `phase2-actions.ts`: `addDealItem`, `deleteDealItem` | `deals`, `deal_stages` (core); `pipelines`, stage `required_fields`/`requires_note`/`forecast_category`/`playbook`, deal `pipeline_id`/`next_step`/`decision_maker`/`competitors`/`territory`/`playbook_done` (`20261216170000_crm_depth.sql`); `deal_items`, `territories` | No dedicated pipeline/stage-gate test found; `tests/core-crud.test.ts` (deal update only) |
| Quotes | `/dashboard/quotes`, `/quotes/new` (+`form.tsx`), `/quotes/[id]`, public `/quote/[token]` | `actions.ts`: `createQuote`, `updateQuoteStatus`, `deleteQuote`; `batch-actions.ts`: `createQuoteAcceptLink`; `batch3-actions.ts`: `reviseQuote`, `requestDiscountApproval`; `suite-actions.ts`: `convertQuoteToInvoice` → `src/lib/integration/quote-invoice.ts:createInvoiceFromQuote`; `batch2-actions.ts`: `createSalesOrder`, `invoiceSalesOrder` | `quotes`, `quote_items` (core), +`accept_token_hash`/`accepted_at`/`customer_name`/`customer_email`/`total_paise`, `version`, `discount_percent`; `sales_orders` | `tests/core-crud.test.ts` (delete contract); `tests/cross-app.test.ts` / `integration-fixes.test.ts` (quote→invoice events, source-level) |
| Sequences / cadences | `/dashboard/sequences` (single page: create + enroll + edit + stats) | `growth-actions.ts`: `createSequence`, `enrollInSequence`, `toggleSequence`, `updateSequence`; sender: `src/app/api/cron/daily/route.ts` §1 (daily 03:30 UTC per `vercel.json`) | `sequences`, `sequence_steps` (+`step_kind` in crm_depth), `sequence_enrollments`, `email_suppressions` | `tests/core-crud.test.ts` (toggle/update contracts). No cron-sender test found |
| Calendar | `/dashboard/calendar` (month view) | `batch5-actions.ts`: `createAppointment`; `actions.ts`: `updateAppointment`, `cancelAppointment` | `appointments`; reads `tasks`, `activities` | `tests/core-crud.test.ts` (appointment update/cancel contracts) |
| Activities / timeline | `/dashboard/activities`; timeline cards on lead/contact/deal detail | `actions.ts`: `logActivity`, `addNote`, `sendRecordEmail`, `sendWhatsAppMessage` | `activities`, `notes`, `email_logs`, `whatsapp_messages` | None dedicated |
| Tasks | `/dashboard/tasks` (+ visit log, dependencies) | `actions.ts`: `createTask`, `toggleTask`; `batch-actions.ts`: `bulkTaskAction`; `batch2-actions.ts`: `setTaskBlocker`; `batch5-actions.ts`: `snoozeTask`; `batch4-actions.ts`: `addVisitLog` | `tasks` (+`blocked_by`, dead `recurrence`/`parent_task_id`/`estimate_hours`), `visit_logs` | None dedicated |
| Custom fields | Settings (create/delete); `src/components/custom-fields-card.tsx` on lead/contact/account/deal detail | `growth-actions.ts`: `createCustomField`, `deleteCustomField`, `saveCustomValues` | `custom_fields` (+`is_required`, `validation` jsonb), `custom_values` jsonb on the four core tables | None dedicated |
| Custom modules (Zoho custom module / HubSpot custom object analogue) | `/dashboard/modules`, `/modules/[slug]` (list/detail/new/design screens) | `crm-actions.ts`: `createCustomModule`, `deleteCustomModule`, `createCustomRecord`, `deleteCustomRecord`, `publishCustomModule`; `modules/actions.ts`: `updateCustomRecord`, `deleteCustomRecordFromModule`, `saveModulePermissionsAction`; engine in `src/lib/custom-apps/*` | `custom_modules`, `custom_records` (crm_depth + `20261219170000_custom_apps.sql`) | `tests/custom-apps.test.ts`, `tests/qa-custom-security.test.ts`, `tests/powerapps-*.test.ts` |
| Import / export | `/dashboard/import`; `GET /api/export?entity=…`, `/api/export-all` | `growth-actions.ts`: `importRecords` (leads/contacts/accounts/products, ≤2,000 rows); `src/app/api/export/route.ts` | writes the four tables above; export columns are a fixed subset | None dedicated |
| Lead capture | Forms (`/f/[slug]`), Pages enquiry, `POST /api/inbound/lead`, `POST /api/v1/leads` | `src/app/f/actions.ts`, `src/lib/page-flows/enquiry.ts`, `src/lib/assignment.ts:pickAssignee` | `leads`, `form_submissions`, `assignment_rules` | `tests/page-enquiry.test.ts`, `tests/studio-forms.test.ts` |
| Email-in to record | `POST /api/inbound/email` (shared-secret webhook) | route handler only; matches contact/lead by sender email | `notes`, `activities` | None dedicated |
| Public API | `GET/POST /api/v1/leads`, `/api/v1/contacts`, `/api/v1/deals` (+ invoices) | API-key auth (`src/lib/api-auth.ts`), `phase-actions.ts`: `createApiKey`, `revokeApiKey`, `createOutboundWebhook` | `api_keys`, `outbound_webhooks`, `webhook_deliveries` | None dedicated |
| Reports / forecast | `/dashboard/reports`, `/dashboard/ai`, forecast strip on `/dashboard/deals` | read-only pages; `batch3-actions.ts`: `setSalesTarget` | reads `deals/leads/activities/…`; `sales_targets` | None dedicated |
| Approvals (discount) | `/dashboard/approvals` | `phase2-actions.ts`: `requestApproval`, `decideApproval` | `approvals` | None dedicated |
| Files on records | `src/components/record-files.tsx` (lead detail; generic component) | `phase2-actions.ts`: `uploadRecordFile`, `deleteRecordFile` | `record_files` + Supabase Storage | None dedicated |
| Global search | `/dashboard/search`, `GET /api/search` | two parallel query implementations | reads leads/contacts/accounts/deals/quotes/tasks/custom_records… | None dedicated |

**Shared lib:** `src/lib/crm.ts` (forecast categories, required-field options, pipeline colours — constants only), `src/lib/ai-engine.ts` (`scoreLead`, `winProbability`, `nextBestActions`, `forecastPipeline`, duplicate-similarity helpers), `src/lib/assignment.ts` (round-robin), `src/lib/org.ts` (roles `owner|admin|manager|rep|viewer`, `canManage`, `canDelete`), `src/lib/integration/permissions.ts` (`appAccess` — per-app none/view/edit), `src/lib/do-not-contact.ts`, `src/lib/pipeline-heal.ts` (`ensureDefaultPipeline`).


---

## 2. Feature matrix

Benchmark key: **Z** = Zoho CRM, **H** = HubSpot Sales Hub, **S** = Salesforce Sales Cloud. Evidence cites the strongest proof found; "—" means no code found after grep across `src/`, migrations, and tests.

### 2.1 Leads

| # | Benchmark feature | Status | Evidence / honest note |
|---|---|---|---|
| L1 | Lead CRUD + list search/filter/sort/pagination (Z/H/S) | IMPLEMENTED BUT PARTIAL | `leads/page.tsx` (q/status/sort, `Pagination`), `actions.ts:createLead/updateLead/deleteLead`. Partial: fixed status set `new/contacted/qualified/unqualified/converted` in DB check constraint — no custom lead statuses; list filters are only q + status (no owner/source/score/date filters). |
| L2 | Lead conversion → contact + account + optional deal, dedupe, no duplicates on retry (Z/S) | IMPLEMENTED AND VERIFIED | `actions.ts:convertLead` — reuses existing contact by email then phone-suffix, reuses account by name, rolls back created rows on failure, conditional final update guards double-submit; contract pinned in `tests/core-crud.test.ts` ("lead convert dedupes customer by email, then phone"). Caveat: notes/activities/tasks on the lead are **not** carried to the contact/deal (see §5). |
| L3 | Duplicate prevention on create (Z/H/S) | IMPLEMENTED BUT PARTIAL | `createLead` redirects to existing lead on same email/phone; DB unique index `leads_org_email_uidx`. Partial: phone match is exact-string, no normalisation; contact-vs-lead duplicates are only resolved at conversion. |
| L4 | Duplicate merge (Z/H/S) | IMPLEMENTED BUT PARTIAL | `phase-actions.ts:mergeDuplicateLeads` keeps earliest, **deletes** the rest without repointing notes/activities/tasks/enrollments — history on deleted dupes is lost/orphaned. Also near-dead code: the unique email index means same-email dupes normally cannot exist. No merge for contacts/accounts/deals at all. |
| L5 | Lead scoring (Z Zia / H predictive / S Einstein) | IMPLEMENTED BUT PARTIAL | `src/lib/ai-engine.ts:scoreLead` — deterministic, explainable, zero external AI. Partial: stored score computed with zero activity signals in `createLead`/`updateLead`; engagement only affects the detail-page recompute (`leads/[id]/page.tsx:breakdown`), which can disagree with the stored badge on the same page. No configurable scoring rules, no decay job, no score history. |
| L6 | Lead assignment rules / round-robin (Z/H/S) | IMPLEMENTED BUT PARTIAL | `src/lib/assignment.ts:pickAssignee` (source match or `any`, least-recently-assigned) wired into form submissions, page enquiry, `/api/inbound/lead`, `/api/v1/leads`. Partial: source-only criteria (no territory/value/company rules), no working-hours/capacity, manual `createLead` always self-assigns, no reassignment UI except bulk "assign to me". |
| L7 | Web-to-lead forms + UTM capture (Z/H/S) | IMPLEMENTED BUT PARTIAL | Forms app + `src/app/f/actions.ts`, `leads.utm_source/medium/campaign`; page enquiry in `src/lib/page-flows/enquiry.ts`. Partial: UTM columns exist but lead list/detail do not surface them; no lead-source ROI tie to campaign spend (`source_cost_paise` column is dead — no writer/reader in `src/`). |
| L8 | Lead lifecycle / nurture status, unqualified reasons (H/Z) | IMPLEMENTED BUT PARTIAL | Status set exists incl. `unqualified`; no unqualified/disqualification reason field or reporting; `archived_at` + `phase3-actions.ts:archiveOldRecords` exist but archive is not a first-class lead action in the list UI. |
| L9 | Bulk actions on leads (Z/H/S) | IMPLEMENTED BUT PARTIAL | `bulkLeadAction`: status, assign-to-me, set territory, set source, delete (≤200). Partial: no bulk assign-to-teammate, bulk email/sequence-enroll, or bulk export of selection. Note bulk `set_source` writes free text into a column with a check constraint (`website/referral/…`) — invalid values will fail at the DB. |
| L10 | Lead enrichment (company/person data append) (H/Z/S) | REQUIRES EXTERNAL PROVIDER | — No enrichment code, provider, or fields. Would need a data provider (e.g. Clearbit/Apollo-style) and per-record cost; see §7 before buying. |

### 2.2 Contacts & Accounts

| # | Benchmark feature | Status | Evidence / honest note |
|---|---|---|---|
| C1 | Contact CRUD, lifecycle stage, account link (Z/H/S) | IMPLEMENTED BUT PARTIAL | `actions.ts:createContact/updateContact/deleteContact`; lifecycle `lead/mql/sql/customer/churned`. Partial: thin profile (name/email/phone/title only — no address, social, secondary email/phone); lifecycle is manual, nothing auto-advances it (conversion sets `customer`; deal won does not). |
| C2 | Account CRUD + related contacts/deals (Z/H/S) | IMPLEMENTED BUT PARTIAL | `actions.ts:createAccount/updateAccount/deleteAccount`; `accounts/[id]/page.tsx` lists contacts + deals + notes. Partial: no related quotes/invoices/tickets on the account page, no account health/rollup totals, no account team. |
| C3 | Account hierarchy (parent/child companies) (Z/S) | UI ONLY | `accounts.parent_account_id` added in `20261215230000_groups_500.sql`; zero references in `src/`. Schema only — no picker, no tree, no rollup. |
| C4 | Contact roles on deals / buying committee (S/Z) | MISSING | Deals have a single `contact_id` plus free-text `decision_maker`; `contacts.contact_role` column is dead. No multi-contact deal roles. |
| C5 | 360° customer view (Z/H/S) | IMPLEMENTED BUT PARTIAL | Detail pages show deals/notes/activities; `src/lib/integration/customer360.ts` aggregates deals/quotes/invoices/tickets/tasks for Urbis. Partial: the human-facing contact/account pages do not show quotes, invoices, payments, tickets, or form submissions — the 360 exists for the AI tool layer more than for the rep. |
| C6 | Tags / segmentation on CRM records (Z/H) | MISSING | No tags column/UI on leads/contacts/accounts/deals (tags exist on Desk cases and campaign segments only). Segmentation today = status/source/score filters in campaign send. |
| C7 | Do-not-contact / consent flags (Z/H) | IMPLEMENTED BUT PARTIAL | `do_not_contact` on leads/contacts, enforced via `src/lib/do-not-contact.ts` in record email, WhatsApp, sequence enroll + cron, broadcasts; `email_suppressions` for unsubscribe. Partial: contact-side DNC has no toggle UI found (lead detail has `toggleDoNotContact`); consent source/date not recorded. |
| C8 | Bulk actions on contacts (Z/H) | IMPLEMENTED BUT PARTIAL | `batch-actions.ts:bulkContactAction` (lifecycle, WhatsApp opt-out, delete). No bulk assign/enroll/email; no bulk actions at all for accounts or deals. |

### 2.3 Deals & Pipelines

| # | Benchmark feature | Status | Evidence / honest note |
|---|---|---|---|
| D1 | Multiple pipelines with own stages (Z/H/S) | IMPLEMENTED BUT PARTIAL | `crm-actions.ts:createPipeline/deletePipeline/addStage/deleteStage`, templates (sales/renewals/partners), `pipelines` + `deal_stages.pipeline_id` (`20261216170000`), pipeline switcher on `deals/page.tsx`, `pipeline-heal.ts:ensureDefaultPipeline`. Partial: no rename/reorder stages or pipelines (position only set at creation), no per-pipeline permissions, deals in other pipelines are invisible except a count banner; board hard-caps at 500 deals (`limit(500)`) with no pagination. |
| D2 | Kanban board with drag stage move (Z/H/S) | IMPLEMENTED BUT PARTIAL | `deals/board.tsx` HTML5 drag → `actions.ts:moveDealStage`, optimistic update with rollback on gate failure. Partial: kanban is the **only** deal view (no list/table view, no inline edit, no saved views for deals despite `saved_views` supporting the entity); touch drag on mobile is not handled by HTML5 drag events. |
| D3 | Stage gating / required fields (Z Blueprint / H required properties / S validation) | IMPLEMENTED BUT PARTIAL | `deal_stages.required_fields` (7 fixed keys in `src/lib/crm.ts:REQUIRED_FIELD_OPTIONS`) + `requires_note`, enforced server-side in `moveDealStage` for every caller. Partial vs Blueprint: no transitions/approvals/field-locking, required set is from a fixed list (custom fields cannot be required per stage), gate is checked on move only — a deal can be created directly in a late stage bypassing earlier gates (`createDeal` takes any stage). |
| D4 | Stage playbooks / checklists (H playbooks) | IMPLEMENTED BUT PARTIAL | `deal_stages.playbook` jsonb + `deals.playbook_done`, `crm-actions.ts:togglePlaybookItem`, shown on deal detail. Partial: checklist is advisory — completing it is not required to move stage; no playbook templates/library, no per-item owner/due date. |
| D5 | Forecast categories + weighted forecast (H/S/Z) | IMPLEMENTED BUT PARTIAL | `FORECAST_CATEGORIES` in `src/lib/crm.ts`, stage→category mapping, rollup + `ai-engine.ts:forecastPipeline` on `deals/page.tsx`. Partial: category follows the stage (rep cannot override per deal in UI — `deals.forecast_category` is written only by `moveDealStage` from the stage, and only for 4 of 6 categories); no forecast by rep/team/period, no quota attainment view wired to `sales_targets` (target can be set via `setSalesTarget`, no attainment report found). |
| D6 | Win probability (H/S/Z) | IMPLEMENTED BUT PARTIAL | Stage default probability + `refreshDealProbability`/`winProbability` heuristic. Partial: three competing writers of `deals.probability` (stage default on move, manual edit in `updateDeal`, AI refresh) silently overwrite each other; no probability history. See duplicates §4. |
| D7 | Deal line items → amount sync (Z/H/S) | IMPLEMENTED BUT PARTIAL | `phase2-actions.ts:addDealItem/deleteDealItem` recompute `amount_paise` from `deal_items`. Partial: items are free-text name/qty/price (no product picker, discount, tax); manual amount edit in `updateDeal` can then diverge from item total until the next item change. |
| D8 | Won/lost reasons + win/loss analysis (Z/H/S) | UI ONLY | `deals.lost_reason` (core), `won_reason` (batch) and a Reports win/loss section exist, but **no action or form writes either column** — moving to Closed Lost never asks why. Reports will always bucket as "not recorded". |
| D9 | Competitor tracking (Z/S) | DUPLICATED | UI writes `deals.competitors` (crm_depth, `updateDealCrmFields`); Reports reads `deals.competitor` (singular, groups batch) which nothing writes. Competitor report is therefore always empty. See §4. |
| D10 | Territories / territory management (Z/S) | UI ONLY | `territories` table + create/delete in `crm-actions.ts` + admin UI on pipelines page, but records carry free-text `territory` strings (lead/deal) with no FK, no assignment rule, no filtering/reporting by territory, no access control by territory. It is a label, not territory management. |
| D11 | Deal rotting / stale alerts (H/Z) | IMPLEMENTED BUT PARTIAL | "days untouched" badge on leads; reports slip-risk; overdue-task cron. Partial: no per-stage rotting threshold, no automated stale-deal notification to owner/manager found; `deals.stage_changed_at` column is dead (never written), so time-in-stage cannot be computed. |
| D12 | Multi-currency deals (Z/H/S) | UI ONLY | `deals.currency` column (default INR) with no UI, no FX conversion, amounts always ₹ paise. Fine for India-only SMBs; do not claim multi-currency. |
| D13 | Deal collaborators / deal team (H/S) | UI ONLY | `deals.collaborators` text column, zero references in `src/`. |
| D14 | Sales targets / quotas (Z/H/S) | IMPLEMENTED BUT PARTIAL | `batch3-actions.ts:setSalesTarget` → `sales_targets` (per rep per month, member-validated). Partial: no attainment/leaderboard report consuming it found in `reports/page.tsx`. |

### 2.4 Quotes / CPQ-lite

| # | Benchmark feature | Status | Evidence / honest note |
|---|---|---|---|
| Q1 | Quote with line items linked to deal/account/contact (Z/H/S) | IMPLEMENTED BUT PARTIAL | `actions.ts:createQuote` + `quotes/new/form.tsx` (product picker fills price), `quotes`/`quote_items`. Partial: no edit-quote action (only status change, revise-to-draft, delete — line items cannot be changed after creation); qty is integer in DB; no per-line discount/tax; GST is not shown on the quote itself. |
| Q2 | Quote acceptance link (customer accepts online) (H quotes / Z) | IMPLEMENTED BUT PARTIAL | `batch-actions.ts:createQuoteAcceptLink` (hashed token, shown once) + public `/quote/[token]` accept → auto-invoice. Partial, and important: the link total is **typed manually** (`total_rupees`) into `quotes.total_paise`, independent of `quote_items` + `discount_percent` — customer can be shown/accept a different total from the quote record. Public page shows total only, no line items/terms. No view tracking, no decline/comment, no e-signature. |
| Q3 | Discount approval workflow (Z/S CPQ) | IMPLEMENTED BUT PARTIAL | `batch3-actions.ts:requestDiscountApproval` (>10% → `approvals`), `phase2-actions.ts:decideApproval` applies/clears `discount_percent`. Partial: threshold is hardcoded 10%, approver is any manager (no hierarchy/amount tiers), discount applies to whole quote only. |
| Q4 | Quote versioning / revision (Z/S) | IMPLEMENTED BUT PARTIAL | `reviseQuote` bumps `version`, returns to draft. Partial: previous version's items/total are not snapshotted — revision destroys the prior state; accepted quote can be revised back to draft with no guard found. |
| Q5 | Quote → invoice conversion (Z/H) | DUPLICATED | Three paths with different math: (a) `quote-invoice.ts:createInvoiceFromQuote` (items, discount, +18% GST, idempotent, carries account/contact); (b) public accept in `quote/[token]/page.tsx` (manual total, tax backed out at 18/118, **no invoice items, no account/contact link**); (c) sales-order path `batch2-actions.ts:invoiceSalesOrder` (manual total, no items, no `quote_id` on invoice). See §4/§5. |
| Q6 | Sales order from quote + delivery tracking (Z) | IMPLEMENTED BUT PARTIAL | `createSalesOrder` + `updateOrderDelivery` + quotes-page cards. Partial: despite the comment, `createSalesOrder` does not check the quote is accepted, and copies `quotes.total_paise` — which is 0 unless an acceptance link was created, so a normal accepted quote produces a ₹0 sales order. No stock reservation/deduction on order. |
| Q7 | Price books / price tiers / bundles in quoting (S CPQ / Z) | UI ONLY | `price_tiers` + `createPriceTier`, `bundle_items`/`createBundle` exist in Inventory/Products surface; neither quote form nor deal items consult them — pricing is product list price or free-typed. |
| Q8 | Quote PDF / branded proposal document (Z/H) | MISSING | No PDF generation for quotes found (public accept page is a total + button). Reps cannot send a proper proposal document from the CRM. |
| Q9 | E-signature on quotes/contracts (H/Z/S) | REQUIRES EXTERNAL PROVIDER | — Acceptance is a button click with no identity verification, signature, or audit certificate. Legally-binding e-sign needs a provider (or a deliberate decision that click-accept is enough for the segment). |
| Q10 | Quote expiry reminders (Z/H) | IMPLEMENTED BUT PARTIAL | Expiry badges (`list-enhance.ts:expiryState`) + `quoteReminders` in daily cron. Partial: reminder goes to the customer by email only if configured; no rep task/notification on expiry found. |

### 2.5 Sequences / Cadences & sales engagement

| # | Benchmark feature | Status | Evidence / honest note |
|---|---|---|---|
| S1 | Multi-step email sequences with delays (H sequences / Z Cadences / S) | IMPLEMENTED BUT PARTIAL | `growth-actions.ts:createSequence` (≤5 steps in action, **3 in UI**), `enrollInSequence`, `toggleSequence`, `updateSequence`; sender in `api/cron/daily/route.ts` with suppression + DNC checks and unsubscribe link. Partial: daily cron only (03:30 UTC) so "after 1 day" means next cron run, no send-window/timezone, `{{name}}`/`{{company}}` are the only merge fields, failed send still advances the enrollee, editing cannot add/remove steps. |
| S2 | Multi-channel cadence steps (call/WhatsApp/task) (Z Cadences / S) | IMPLEMENTED BUT PARTIAL | `sequence_steps.step_kind` (`email/call/whatsapp/task`); non-email steps create a high-priority task in cron. Partial: task is assigned to the **workspace owner**, not the enrolling rep; WhatsApp step does not send WhatsApp (it creates a task); related record is null because enrollment never sets `lead_id`/`contact_id` (S3). |
| S3 | Enroll from lead/contact record; enrollment tied to record (H/Z) | MISSING | Enrollment is free-typed name+email on `/sequences`; `sequence_enrollments.lead_id/contact_id` columns exist and cron reads them, but no code path sets them. No "enroll" button on lead/contact detail, no enrollment status on the record timeline. |
| S4 | Reply detection → auto-stop sequence (H/Z/S) | MISSING | Inbound email (`api/inbound/email`) writes a note/activity but does not pause/stop enrollments; a prospect who replies keeps receiving steps until unsubscribe/completion. This is table-stakes cadence behaviour. |
| S5 | Per-enrollee pause/unenroll, sequence analytics (H/Z) | IMPLEMENTED BUT PARTIAL | Whole-sequence pause/resume exists (`toggleSequence`). Partial: no per-person pause/remove UI; "performance" card counts only the **latest 20 enrollments** fetched for the recent list, matched by sequence *name* — numbers are wrong beyond 20 enrollments or duplicate names. No open/click/reply rates (see S7). |
| S6 | One-to-one tracked sales email from record (H/Z/S) | IMPLEMENTED BUT PARTIAL | `actions.ts:sendRecordEmail` via Resend with signature, DNC check, `email_logs` + activity timeline entry. Partial: no templates/snippets in the composer (email templates live in Campaigns and are not offered here), no scheduling, no attachments, no CC/BCC, plain-text body only. |
| S7 | Email open/click tracking + notifications (H/Z/S) | REQUIRES EXTERNAL PROVIDER | — No tracking pixel, no link rewriting, no Resend webhook route; `email_logs.status` is only sent/failed (campaign members have a `bounced` status set at send-failure time, not from provider events). Needs Resend webhook configuration + handler + storage; the provider account is the blocker, the handler is buildable in-house once events are enabled. |
| S8 | Email-in / BCC-to-CRM logging (H/Z/S) | IMPLEMENTED BUT PARTIAL | `POST /api/inbound/email` matches sender to contact/lead and logs note+activity. Partial: requires an external inbound provider + `INBOUND_EMAIL_SECRET` (fails closed 503 without it); matching is by bare email across **all workspaces** (`ilike email limit 1`, no org scoping in payload) — same customer email in two workspaces can log to the wrong tenant; unmatched senders create nothing; no thread/message-id dedupe unless provider sends an id. |
| S9 | WhatsApp from record (Z; India-critical) | IMPLEMENTED BUT PARTIAL | `actions.ts:sendWhatsAppMessage`, DNC check, `whatsapp_messages` + activity log; templates/broadcast in WhatsApp app. Partial: free-text send depends on WhatsApp Business API config (`WHATSAPP_TOKEN`/`WHATSAPP_PHONE_NUMBER_ID`); no conversation thread on the lead/contact page itself. |
| S10 | Calling / click-to-call / call recording (H/Z/S) | REQUIRES EXTERNAL PROVIDER | — Only manual call-outcome logging (`logCallOutcome`). No telephony integration (Exotel/Knowlarity/Twilio-class provider needed), no dialer, no recording/transcription. For Indian SMB sales teams this is often more valuable than email tracking — but it is a provider + per-minute cost decision. |
| S11 | Meeting scheduler / booking link (H meetings / Z) | MISSING | Appointments are internal records (`createAppointment`); no public booking page, availability, or round-robin meeting assignment in the CRM cluster. (Pages/Forms can capture enquiries, but that is not a scheduler.) |

### 2.6 Calendar, activities, tasks

| # | Benchmark feature | Status | Evidence / honest note |
|---|---|---|---|
| T1 | Tasks with due date/priority/related record, bulk complete (Z/H/S) | IMPLEMENTED BUT PARTIAL | `actions.ts:createTask/toggleTask`, `bulkTaskAction`, related lead/contact/account/deal/case. Partial: assignee is always the creator in UI (no assign-to-teammate picker; bulk "assign to me" only), no reminders/notifications on due/overdue to the owner beyond cron counters, no task list views/filters beyond search. |
| T2 | Recurring tasks (Z/H/S) | UI ONLY | `tasks.recurrence` column exists; zero references in `src/`. No recurrence creation or next-occurrence generation. |
| T3 | Task dependencies / subtasks (S/Z) | IMPLEMENTED BUT PARTIAL | `setTaskBlocker` (`blocked_by`) + tasks-page card. Partial: blocker is recorded but completing a blocked task is not prevented anywhere found; `parent_task_id` subtasks are dead schema. |
| T4 | Activity timeline on records (Z/H/S) | IMPLEMENTED BUT PARTIAL | Notes + activities merged on lead/contact/deal detail; email/WhatsApp sends auto-log. Partial: account page shows notes only (no activities); stage changes, field edits, quote/invoice events do not appear on the record timeline (audit events exist in `audit_events` but are not rendered per-record); timeline capped at latest 20. |
| T5 | Calendar month view of tasks/appointments/activities (Z/H/S) | IMPLEMENTED BUT PARTIAL | `calendar/page.tsx` aggregates the three tables by month, appointment CRUD inline. Partial: month only (no week/day/agenda), appointments are customer-name records not linked to lead/contact/deal, no invitees, no reminders. |
| T6 | Google/Outlook calendar sync (Z/H/S) | REQUIRES EXTERNAL PROVIDER | — No OAuth, CalDAV, or iCal code. The calendar page tip ("connect Google Calendar from your Google account settings") is advice, not sync; nothing flows either way. |
| T7 | Notes with @mentions (H/Z) | IMPLEMENTED BUT PARTIAL | `actions.ts:addNote` parses `@email` mentions → in-app notifications. Partial: mention must be a full email address (no teammate picker/autocomplete); notes cannot be edited/deleted/pinned. |
| T8 | Files/attachments on records (Z/H/S) | IMPLEMENTED BUT PARTIAL | `record-files.tsx` + `uploadRecordFile/deleteRecordFile` → `record_files` + storage. Partial: wired on lead detail; contact/account/deal/quote detail pages do not render it (component is generic, so this is wiring, not engine). |


### 2.7 Customisation, permissions, data management

| # | Benchmark feature | Status | Evidence / honest note |
|---|---|---|---|
| X1 | Custom fields on core objects (Z/H/S) | IMPLEMENTED BUT PARTIAL | `growth-actions.ts:createCustomField/deleteCustomField/saveCustomValues`; types text/number/select/date/checkbox, required + regex/min/max validation, values in `custom_values` jsonb, rendered by `custom-fields-card.tsx` on all four detail pages. Partial: values are not searchable/filterable/sortable in lists, not in import/export, not usable in stage gating or workflow conditions (core-field conditions only), no lookup/formula/multi-select types for core objects (those exist only in custom modules). |
| X2 | Custom modules / custom objects (Z/H/S) | IMPLEMENTED BUT PARTIAL | `custom_modules`/`custom_records`, design screens, lookup/computed/multi-select/datetime/user field types (`src/lib/custom-apps/plan.ts`, `expressions.ts`), publish flow with destructive-change gate. Partial: this is the deepest customisation surface in the product, but it is a parallel universe — custom records link only to contact/account, not to deals/quotes; core CRM objects cannot be extended with its field types. |
| X3 | Page layouts / record-page customisation (Z/S Canvas) | MISSING | No layout designer for lead/contact/account/deal pages; field order/sections are hardcoded JSX. ("Canvas" in this codebase is the Pages website editor and form builder, not CRM record layouts.) Custom-module screens are configurable, core CRM is not. |
| X4 | Roles & profiles (Z/H/S) | IMPLEMENTED BUT PARTIAL | Workspace roles owner/admin/manager/rep/viewer (`src/lib/org.ts`) + custom roles with per-app none/view/edit (`phase2-actions.ts:createCustomRole/assignCustomRole`, `integration/permissions.ts:appAccess`). Partial: custom role can only narrow, owner/admin bypass it; per-app granularity is 8 keys (quotes→crm, sequences→marketing aliases); enforcement is app-layer in actions/nav — RLS underneath is role-based only (`can_edit_org` or owner), so a custom-role "none" is not a database guarantee. |
| X5 | Field-level permissions on core CRM (Z/S; H limited) | MISSING | No field visibility/edit rules for leads/contacts/accounts/deals/quotes. Field-level visibility exists **only** for custom modules (`custom-apps/service.ts:visibleFieldsForRole`, enforced at render; values still sit in one `values` jsonb readable by any workspace member at RLS level). |
| X6 | Record-level sharing / private records / hierarchy visibility (S/Z) | MISSING | Core RLS select policy is `is_org_member(org_id)` — every member reads every CRM record. Update is `can_edit_org or owner`. There is no private/team/territory visibility, no sharing rules, no role hierarchy. Acceptable for a 3-person SMB, a blocker for larger sales teams with competing reps. |
| X7 | Validation rules (Z/S) | IMPLEMENTED BUT PARTIAL | Custom-field validation (X1) + hardcoded checks in actions (email format, status enums, stage gates). Partial: no admin-defined validation rules on core fields, no cross-field rules. |
| X8 | Workflow automation on CRM events (Z/H/S) | IMPLEMENTED BUT PARTIAL | Domain-event outbox + Automation app; triggers incl. `lead.created`, `deal.created/stage_changed/won/lost`, `quote.accepted`, `invoice.paid` (`src/lib/workflows.ts`, `integration/events-core.ts`); actions send email/WhatsApp, create task, etc. Partial: trigger set is fixed (no "field changed to X" generic trigger for arbitrary fields, no email-received trigger — inbound email reuses `lead.updated`), conditions are a fixed operator set; sequences/campaigns/workflows are three overlapping outreach engines (§4). |
| X9 | Approval processes (Z/S) | IMPLEMENTED BUT PARTIAL | Generic `approvals` (discount/expense/leave/other) with claim-then-decide race guard; discount approval actually applies to the quote. Partial: single-step, any-manager approves, no amount-based routing, no approval on deal stage/quote send. |
| X10 | CSV import with dedupe (Z/H/S) | IMPLEMENTED BUT PARTIAL | `importRecords`: leads/contacts/accounts/products, header aliasing, email/name dedupe-skip, plan-limit check, capped automation events. Partial: no field-mapping UI (auto-alias only), no update-existing mode, no deals/quotes/tasks import, custom fields not imported, 2,000-row cap, errors are skip-counts not a row-level error file. |
| X11 | Export (Z/H/S) | IMPLEMENTED BUT PARTIAL | `/api/export` CSV for leads/contacts/accounts/products (+ Books formats). Partial: fixed column subset — no owner, custom values, territory, UTM, converted IDs; **no deals or quotes export at all**; no filtered/view export. A departing customer cannot extract their pipeline. |
| X12 | Saved list views (Z/H/S) | IMPLEMENTED BUT PARTIAL | `saved_views` + `saveView/deleteView`, wired on Leads only. Partial: contacts/accounts/deals have no view UI despite the table/action supporting them; views store the raw query string (q/status/sort only — no column choice, no sharing with team, personal only). |
| X13 | Global search (Z/H/S) | DUPLICATED | `/dashboard/search` page and `/api/search` route implement overlapping per-entity `ilike` queries separately (different entity sets — API includes quotes/tasks/products/custom records, page does not). No full-text index, custom values not searched. |
| X14 | Audit trail / field history (Z/S) | IMPLEMENTED BUT PARTIAL | `audit_events` via `afterMutation` on major mutations, exportable. Partial: best-effort (skipped silently if service key missing), no per-record history UI, no old→new field values, several actions (bulk, sequence, quote link) do not audit consistently. |
| X15 | Recycle bin / restore deleted (Z/H/S) | MISSING | Deletes are hard deletes (checked, role-gated, two-step confirm in UI). No soft-delete/restore for CRM records; lead archive exists but is not a recycle bin. |
| X16 | API + webhooks (Z/H/S) | IMPLEMENTED BUT PARTIAL | API keys, `GET/POST /api/v1/{leads,contacts,deals}`, outbound webhooks on domain events. Partial: no PATCH/DELETE, no accounts/quotes/tasks endpoints, no pagination/filter contract documented in code, no per-key scopes. |
| X17 | Reports & dashboards (Z/H/S) | IMPLEMENTED BUT PARTIAL | `reports/page.tsx`: deals by stage/source, leads by status, source ROI, velocity/slip, win/loss, cohorts; forecast on deals page; `ai/page.tsx` intelligence view. Partial: fixed report set (no report builder, no custom-field grouping, no scheduled report email for CRM), several sections fed by dead columns (D8/D9), activities capped at 1,000 rows in one query. |
| X18 | AI insights / next best action (Z Zia/H Breeze/S Einstein) | IMPLEMENTED BUT PARTIAL | Deterministic `ai-engine.ts` (score, win probability, next-best-actions, duplicate similarity) + Urbis tool layer. Partial: heuristics, not learned models — honest in code comments; next-best-actions surface is thin; no email drafting, call summarisation, or deal-risk model beyond the heuristic. Do not market as equivalent to Zia/Einstein. |
| X19 | Mobile app / offline (Z/H/S) | MISSING | Web app only (explicit product decision). Responsive web is the mobile story; no offline mode, no native dialer/WhatsApp deep-link workflow beyond browser. |
| X20 | Data enrichment / duplicate AI suggestions (H/Z) | IMPLEMENTED BUT PARTIAL | Duplicate *suggestions* via `stringSimilarity`/`normalizeContactKey` on the AI page. Enrichment itself is L10 (provider). Partial: suggestions are view-only — acting on them still means the destructive merge in L4 or manual delete. |

**Matrix tally (81 features):** IMPLEMENTED AND VERIFIED 1 · IMPLEMENTED BUT PARTIAL 54 · UI ONLY 7 · MISSING 11 · DUPLICATED 3 · BLOCKED BY INTEGRATION OR DATABASE 0 · REQUIRES EXTERNAL PROVIDER 5. The honest headline: one fully verified, a broad partial core, and the gaps concentrated in engagement tracking, telephony/calendar, permissions depth, and quote coherence. (No feature landed in BLOCKED BY INTEGRATION OR DATABASE as its primary status — schema-gated features degrade via code fallbacks rather than hard-blocking, and provider gaps are counted under REQUIRES EXTERNAL PROVIDER.)

---

## 3. Missing / partial register (what to fix, in plain terms)

Priority key: **P0** = breaks trust/data or blocks daily selling · **P1** = reps feel it weekly · **P2** = depth/enterprise, defer consciously.

| ID | Gap | Pri | Evidence |
|---|---|---|---|
| R1 | Quote acceptance total typed separately from quote items; customer-facing total can differ from quote record; public invoice has no items/links | P0 | `batch-actions.ts:createQuoteAcceptLink` (`total_rupees` → `quotes.total_paise`); `quote/[token]/page.tsx:acceptQuote` inline invoice insert |
| R2 | Sales order from a normal quote is ₹0 (copies accept-link total); no accepted-status check | P0 | `batch2-actions.ts:createSalesOrder` |
| R3 | Competitor + win/loss reports read columns nothing writes (`competitor` vs `competitors`; `lost_reason`/`won_reason` no input) | P0 | `reports/page.tsx` select vs `crm-actions.ts:updateDealCrmFields`; grep shows no writer for reasons |
| R4 | Sequence keeps sending after prospect replies; failed send advances enrollee; enrollments not tied to lead/contact; stats count latest 20 by name | P0/P1 | `api/cron/daily/route.ts` §1; `growth-actions.ts:enrollInSequence`; `sequences/page.tsx` performance card |
| R5 | No email open/click/reply tracking anywhere | P1 | No Resend webhook; `email_logs` sent/failed only |
| R6 | Stored lead score ignores engagement; detail page shows two different scores | P1 | `actions.ts:createLead/updateLead` pass zero activity; `leads/[id]/page.tsx` badge vs breakdown |
| R7 | Lead conversion drops notes/activities/tasks history (stays on lead, invisible from contact/deal) | P1 | `convertLead` creates contact/account/deal, never repoints `related_type/related_id` rows |
| R8 | Merge duplicates deletes history; no contact/account merge | P1 | `phase-actions.ts:mergeDuplicateLeads` |
| R9 | No field-level permissions / record privacy for core CRM; all members read all records | P1 (P2 for tiny teams) | Core migration RLS `is_org_member` select; X5/X6 |
| R10 | Dead schema presented as depth: `parent_account_id`, `collaborators`, `stage_changed_at`, `recurrence`, `parent_task_id`, `estimate_hours`, `credit_*`, `contact_role`, `preferred_language`, `source_cost_paise`, `deals.currency` | P1 (credibility) | Columns in batch migrations, zero `src/` references |
| R11 | No quote edit, no quote PDF/proposal, revise destroys prior version | P1 | Q1/Q4/Q8 |
| R12 | Deals: kanban only, 500 cap, no list view/saved views/bulk; stage/pipeline rename+reorder missing | P1 | `deals/page.tsx`, `board.tsx`; `crm-actions.ts` has create/delete only |
| R13 | No calling, calendar sync, or meeting scheduler | P1 (provider decisions) | S10/S11/T6 |
| R14 | Inbound-email matching not org-scoped (cross-workspace mis-log risk) | P0 (correctness) | `api/inbound/email/route.ts` `ilike email limit 1` across tenants |
| R15 | Export has no deals/quotes and drops custom values/owner; import has no mapping/update mode | P1 | `api/export/route.ts` EXPORTS map; `importRecords` |
| R16 | Tasks cannot be assigned to a teammate in UI; cadence tasks go to workspace owner | P1 | `createTask` owner = creator; cron owner lookup |
| R17 | Custom-field values invisible to search/filter/import/export/automation | P2 | X1 |
| R18 | No tags, no contact roles on deals, no account hierarchy/360 on human pages | P2 | C3–C6 |
| R19 | Territory = free-text label, no rules/access/reporting | P2 | D10 |
| R20 | Hard deletes, no recycle bin; audit best-effort, no per-record history UI | P2 | X14/X15 |

---

## 4. Duplicates found

1. **Quote → invoice, three implementations** (Q5): `lib/integration/quote-invoice.ts:createInvoiceFromQuote` (the good one: items, discount, idempotent) vs inline insert in `src/app/quote/[token]/page.tsx:acceptQuote` (manual total, no items, no account/contact) vs `batch2-actions.ts:invoiceSalesOrder` (manual total, no items, no `quote_id`). Same business event, three different invoices. The public-accept path also bypasses the `quote.accepted` domain event that `updateQuoteStatus` emits, so automations on quote acceptance do not fire for link acceptances.
2. **`deals.competitor` vs `deals.competitors`** (D9): two columns, writer and reader use different ones.
3. **Invoice payment-link creation, two actions**: `growth-actions.ts:createInvoicePaymentLink` and `batch-actions.ts:emailInvoiceWithPaymentLink` both create Razorpay links (one also emails); plus `emailInvoice` as a third send path. All three are wired on the Books page.
4. **Outreach engines ×3**: Sequences (cadences), Campaigns (broadcast), Automation workflows (event-triggered send_email/send_whatsapp), plus `scheduled_messages`. Overlapping "send follow-up email" capability with different suppression/DNC handling per engine (sequences and workflows check both; verify campaigns each time).
5. **Notes vs activities**: `notes` table and `activities.kind='note'` both represent notes; `addNote` and `logActivity` are parallel doors. Similarly `activities.kind='task'` vs the `tasks` table, and appointments vs `activities.kind='meeting'`.
6. **Lead vs contact lifecycle duplication**: a person can be a lead *and* a contact with `lifecycle_stage='lead'` (HubSpot model) while conversion also exists (Zoho/Salesforce model). Both models at once means reporting ("how many leads?") has two answers.
7. **Forecast/probability writers ×3** (D6): stage default, manual probability, AI refresh — plus `forecast_category` on both stage and deal.
8. **Global search ×2** (X13): page and API route with diverging entity coverage.
9. **Custom-record CRUD split**: create/delete in `crm-actions.ts`, update/delete-again/permissions in `modules/actions.ts` (`deleteCustomRecord` vs `deleteCustomRecordFromModule`) — two delete doors for the same records.
10. **Urbis tool layer as a parallel CRUD door**: `src/lib/integration/tool-service.ts` inserts deals/contacts etc. directly rather than through the dashboard actions, so validation/dedupe/event behaviour must be maintained twice (it largely is, via shared services like `quote-invoice.ts` — that extraction is the pattern to continue).
11. **Territory ×2 representations**: `territories` table vs free-text `territory` columns (D10).

---

## 5. Lead-to-payment lifecycle traceability

Walked as a rep would: capture → qualify → convert → deal → quote → accept → invoice → payment → won/renewal.

| Step | Traceable? | What actually happens in code |
|---|---|---|
| Capture (form/page/API/manual/import) | ✅ Mostly | Lead created with source, score, owner (round-robin for inbound doors), `lead.created` domain event → workflows/webhooks. UTM stored but not surfaced. Import caps events at `IMPORT_EVENT_CAP` and says so in the banner (honest). |
| First response / SLA | ⚠️ Partial | `leads.first_response_at` column exists; no writer found in CRM actions (Desk cases use theirs). No lead SLA timer/escalation; "days untouched" badge is the only nudge. |
| Nurture (sequence) | ⚠️ Broken link | Enrollment is email-only, not tied to the lead (S3); replies don't stop it (S4); sequence emails don't appear on the lead timeline (`email_logs.related_type='sequence'`). |
| Qualify → convert | ✅ with history loss | Conversion is the strongest link (dedupe + rollback + events). But notes/activities/tasks stay attached to the lead; the new contact/deal starts with an empty timeline. Converted lead keeps `converted_contact_id/account_id`; deal created on conversion has no `lead_id` back-reference (no such column on deals). |
| Deal progression | ✅ | Stage moves gated, audited, event-emitted (`deal.stage_changed/won/lost`); playbook + next step + decision maker on record. Time-in-stage not recorded (`stage_changed_at` dead); lost reason never captured (D8). |
| Quote | ⚠️ | Quote links deal/account/contact and items. But acceptance-link total is manual (R1), quote cannot be edited, and quote status changes don't move the deal stage. |
| Accept → invoice | ⚠️ Three paths | Manual convert: idempotent, items + discount + GST, carries account/contact, sets quote accepted — but invoice has no `deal_id` (column doesn't exist on invoices), so deal→invoice trace is only via quote. Link accept: auto-invoice with no items/links and no `quote.accepted` event. Sales-order path: ₹0 risk (R2), invoice not linked to quote. |
| Invoice → payment | ✅ (provider-gated) | Razorpay payment link (`createInvoicePaymentLink`), webhook `payment_link.paid` records payment idempotently (`record_invoice_link_payment` RPC + fallback), partial payments handled, `invoice.paid` event; manual payment recording also exists (`recordInvoicePayment`). Requires Razorpay keys — currently deferred by product decision, so live collection is **not** proven. |
| Paid → deal won / customer success | ❌ Missing link | Nothing moves the deal to Closed Won on quote acceptance or invoice payment, and contact lifecycle is not updated on payment. The rep must manually close the loop; pipeline and Books can disagree indefinitely. |
| Renewal / repeat | ⚠️ Manual | Renewals pipeline template exists; recurring invoices exist in Books; no automatic renewal deal creation from a won deal/contract end date in the CRM cluster. |

**Verdict:** the chain is traceable by IDs from lead → contact/account → deal → quote → invoice (via `quotes.deal_id`, `invoices.quote_id`) **only on the manual-convert path**. The two automated paths (accept link, sales order) break item/link/event traceability, and the final paid→won link does not exist. Fixing R1/R2 and adding paid→won (or at least a prompt/task) would make this a genuinely closed loop — a differentiator vs Zoho+Books-style two-product setups, since YourBizz owns both sides.

---

## 6. What is genuinely good (keep, don't rebuild)

- Checked writes everywhere in core actions: org-scoped, role-gated, 0-row = honest error. This is above the bar of many SMB CRMs.
- Lead conversion dedupe + rollback + double-submit guard.
- Stage gating enforced server-side in `moveDealStage` for all callers (board, detail, future API), with a human-readable reason and board rollback.
- Deterministic, explainable scoring/probability with reasons shown — right call for SMB trust vs black-box AI claims; just fix the static-score issue (R6).
- DNC + suppression enforcement across record email, WhatsApp, sequences, broadcasts.
- Domain-event outbox with idempotency keys and capped import events — automation/webhooks won't double-fire or spam.
- Custom modules depth (field types, formulas, publish gate, field visibility) — deeper than Zoho's custom modules in some respects; the gap is core-object parity, not the engine.
- India fit: GST-aware quote→invoice, Razorpay links, WhatsApp as a first-class channel, ₹ paise handling.

---

## 7. Priority recommendations (SMB-fit, not enterprise cosplay)

### Fix first (correctness/trust — days, not quarters)
1. **One quote→invoice path.** Route public accept and sales-order invoicing through `createInvoiceFromQuote`; derive the acceptance total from items+discount+GST, never a typed total; emit `quote.accepted` on link acceptance; snapshot items on the public page. (R1, §4.1)
2. **Sales order**: require accepted quote, total from quote items. (R2)
3. **Win/loss capture**: prompt for reason on Closed Won/Lost move (reuse stage-gate machinery), write `lost_reason`/`won_reason`, unify on `competitors` and point Reports at it. (R3)
4. **Cadence safety**: stop on inbound reply, don't advance on failed send, set `lead_id`/`contact_id` at enrollment (enroll-from-record button), fix performance counts, assign cadence tasks to the enrolling rep. (R4)
5. **Inbound email org-scoping**: require workspace identification (per-workspace inbound address/secret) before matching. (R14)
6. **Lead score honesty**: recompute stored score with real activity on activity log, or drop the stored badge and always show the live breakdown. One number. (R6)
7. **Conversion carries history**: repoint notes/activities/open tasks to contact (and deal) on convert. (R7)
8. **Paid → won prompt**: on `invoice.paid` for a quote-linked invoice, offer/automate deal→Closed Won + contact lifecycle→customer. ( §5)

### Build next (weekly rep pain)
9. **Email tracking via Resend webhooks** (open/click/bounce/complaint → `email_logs` + timeline + sequence analytics). Provider already in place; this is a webhook handler + columns, not a new vendor. (R5/S7)
10. **Deals list view + saved views + bulk actions; stage/pipeline rename & reorder; remove/raise the 500 cap with pagination.** (R12)
11. **Quote edit + PDF/proposal** (branded, line items, terms) — SMBs still send PDFs on WhatsApp. (R11)
12. **Assign tasks/deals to teammates in UI; due-date reminders.** (R16)
13. **Export deals/quotes + custom values; import mapping + update-existing.** Data portability is a trust feature for SMBs burned by lock-in. (R15)
14. **Record-files + 360 sections on contact/account/deal pages** (component exists; wire it). (T8/C5)
15. **Merge that repoints history** for leads, then contacts. (R8)

### Decide, don't drift (provider/cost calls for the owner)
16. **Telephony** (Exotel/Knowlarity-class): click-to-call + recording is high-value for Indian SMB sales, but per-minute cost + compliance. Manual outcome logging is fine until a customer segment demands it. (S10)
17. **Calendar sync + meeting scheduler**: Google Calendar two-way sync is the expected HubSpot/Zoho behaviour; a public booking link is a smaller, high-visibility subset. Pick one deliberately. (T6/S11)
18. **Enrichment**: skip for now — cost per record, patchy India SMB data; duplicate suggestions already cover the cheap win. (L10)
19. **E-signature**: click-accept + audit trail is enough for most SMB quotes; add a provider only if contract values demand it. (Q9)

### Consciously defer (enterprise depth SMBs won't pay for yet)
- Field-level permissions, record sharing rules, territory access control (X5/X6/D10) — revisit when a workspace has >10 reps or competing territories; until then, per-app custom roles suffice. **But stop implying they exist.**
- Record-page layout designer / Canvas for core CRM (X3), CPQ price books/bundles (Q7), multi-currency (D12), account hierarchy (C3) — either build or remove the dead columns/UI hints (R10). Dead schema is the credibility risk, not the missing feature.
- Predictive AI parity claims (X18) — keep the explainable heuristic and say so.

---

## 8. Verification limits & caveats

- **Tests are source-contract tests.** `tests/core-crud.test.ts` and peers read source files and regex-assert patterns (checked write, org scope, banner). They catch regressions in wiring, not behaviour against a database. There is no CRM integration test that creates a lead in Postgres and converts it. "IMPLEMENTED AND VERIFIED" was therefore used once (L2); most of the spine would likely pass live, but this audit cannot claim it.
- **Migration application state unknown.** Code contains many pre-migration fallbacks (e.g. `createDeal`, `moveDealStage`, sequences `step_kind`), which means features degrade silently if `20261216170000_crm_depth.sql` and friends are not applied in a workspace. Live verification must start from the Setup page probes + a fresh workspace walk of §5.
- **Provider-gated paths unproven live:** Resend sending, WhatsApp Business API, Razorpay payment links/webhook, inbound-email provider. Code handles the not-configured case honestly (error, not fake success) in the paths checked.
- Benchmark feature lists are from product knowledge of Zoho CRM / HubSpot Sales Hub / Salesforce Sales Cloud current tiers; exact tier gating (e.g. HubSpot sequences on Sales Pro) was not re-verified online for this audit and does not affect the statuses, which are about YourBizz code.
