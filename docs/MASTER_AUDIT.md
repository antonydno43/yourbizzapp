# YourBizz — Master Product Completeness Audit (Phase 0 + 1)

Date: 2026-12-23 · Branch: `feature-audit` (docs only, not pushed/merged)
Programme: Master Product Completeness, Competitive Benchmark & AI Builder Transformation
Scope of this document: **Phase 0 (repository discovery/baseline) + Phase 1 (competitive benchmark) only. No code was rewritten and no feature implemented.**

## How this audit was done

- 6 role auditors (CRM/sales, finance/ops, service/work, growth/automation, Pages/AI/custom-apps, platform/integration/QA) + coordinator synthesis. True count: **7 agents**, not 500.
- Every claim verified against code (routes, server actions, lib functions, migrations, tests) by grep/read — not docs alone. Detail files carry per-feature evidence (file paths, function names, tables, test files):
  - [audit/crm-sales.md](audit/crm-sales.md) — 312 lines, 81-feature CRM matrix
  - [audit/finance-ops.md](audit/finance-ops.md) — 354 lines
  - [audit/service-work.md](audit/service-work.md) — 282 lines
  - [audit/growth-automation.md](audit/growth-automation.md) — 328 lines
  - [audit/pages-ai-builder.md](audit/pages-ai-builder.md) — 638 lines
  - [audit/platform-integration.md](audit/platform-integration.md) — 473 lines
- Status vocabulary (exactly one per feature): `IMPLEMENTED AND VERIFIED` / `IMPLEMENTED BUT PARTIAL` / `UI ONLY` / `MISSING` / `DUPLICATED` / `BLOCKED BY INTEGRATION OR DATABASE` / `REQUIRES EXTERNAL PROVIDER`. A button or page existing never counts as implemented.
- Honesty cap: **no live database, browser, staging, or provider was exercised.** "Verified" means code-traced and/or automated-test-verified, never live-proven. Production migration-application state is unconfirmed, so DB-dependent capabilities are capped at PARTIAL/BLOCKED where that matters.

## Baseline (actually executed by coordinator, 2026-12-23)

| Check | Result |
|---|---|
| `npm test` | **4267/4267 pass, 0 fail** (~55s). Note: 65 of 66 test files are wired into `npm test`; `tests/cross-app-embeds.test.ts` is not run by test/CI. |
| `npm run typecheck` | Clean, exit 0 |
| `npm run build` | Green, exit 0, zero warnings |
| Repository size | 358 `src/` files, 36 migrations, ~150 tables, 162 literal RLS policies + loop-generated policies/grants, ~1,601 table call sites, 117 service-role references |
| Test character | 24/66 test files assert on source strings (regex pins); no Playwright, no Postgres integration test, no browser test anywhere; RLS/grants have zero executable coverage |

## 1. Complete application inventory (summary; detail in cluster files)

| App | Routes (dashboard) | Benchmark | Overall verdict |
|---|---|---|---|
| CRM — Leads/Contacts/Accounts/Deals | `leads, contacts, accounts, deals, activities, tasks` | Zoho CRM / HubSpot / Salesforce | Spine real; 1 verified, 54 partial, 7 UI-only, 11 missing of 81 |
| Quotes | `quotes` + public `/quote/[token]` | Zoho Books/CRM quotes | Partial — 3 competing quote→invoice paths |
| Sequences/Cadences | `sequences` | HubSpot sequences / Zoho Cadences | Partial — no stop-on-reply, day-granular cron |
| Books | `books` | Zoho Books / QuickBooks | Partial — no GL/COA, IGST wrong, exports broken (P0s below) |
| Inventory | `inventory, products` (redirect) | Zoho Inventory | Partial — no cost price/COGS, valuation at selling price |
| POS | `pos` | Square / Lightspeed / Zoho POS | Partial — GST inconsistent, no receipt/returns/offline |
| Desk | `cases` + public KB/rate | Zoho Desk / Freshdesk | Deepest service app; no email-to-ticket/live chat |
| Projects | `projects` | Zoho Projects / Asana | Partial — no deal/account link in UI, Gantt UI-only |
| People | `people` | Zoho People / BambooHR | Partial — payroll real but no filings/self-service |
| Calendar | `calendar` | Google Calendar | UI-heavy — appointment register, no sync/conflicts |
| Approvals | `approvals` | Zoho Approvals | Partial — self-approval allowed, not one engine |
| Team Wiki | (in dashboard) | Notion / Confluence | Plain-text CRUD only |
| Verticals | `verticals` | — (playbooks) | Weakest — generic register, duplicates Custom Modules |
| Forms | `forms` + public `/f/[slug]` | Zoho Forms / Jotform / Typeform | Strong mapping/dedupe; upload/payment fields fake-depth |
| Campaigns | `campaigns` | Zoho Campaigns / Mailchimp | Partial — open/click stats displayed, never written |
| WhatsApp | `whatsapp` | WhatsApp Business / Interakt | Partial — one global number, opt-in nominal |
| Automation | `automation` | Zoho Flow / Zapier / Make | Strong engine (23 triggers/16 actions); no connectors/branching |
| Analytics/Reports | `reports` | Zoho Analytics / Power BI | Partial — no date range/builder/export, silent truncation |
| Pages | `pages` + public `/p/[org]/[page]` | Zoho Sites / Wix / Webflow | Compositional generator; see §7 |
| Urbis AI | `ai` + compact panels + editor chat | Zoho Zia / Wix AI | Deterministic engine, not an LLM; see §7 |
| Custom Modules/Apps | `modules, studio` | Zoho Creator / Power Apps | Partial — app-layer permissions, single-FK relations |
| Templates | `templates` | — | Packs seed real records; saved templates write-only |
| Import/Export | `import`, `/api/export` | — | 4-entity import; export truncates, some entities 400 |
| Team & Billing | `team, billing, settings, setup, apps, search, notifications, help-internal` | Zoho Billing | Billing strongest; plan limits partly unenforced |

## 2. P0 defects found by code trace (fix before/with Phase 2, in priority order)

1. **Customer portal privacy leak** — portal ticket list filters by `org_id` only, not customer email: any portal customer sees the workspace's 20 latest ticket subjects/statuses (`src/app/portal/[token]/page.tsx`).
2. **`partially_paid` status not in invoices check constraint** — no migration widens it, but `recordInvoicePayment` writes it: manual part-payments half-apply (payment row saved, invoice update fails).
3. **IGST claimed, not implemented** — invoices always split CGST/SGST regardless of `customer_state`; inter-state invoices are tax-wrong; e-invoice JSON hard-codes CGST/SGST.
4. **Tally XML + e-invoice JSON exports unreachable** — Books links them, handler exists, but entities missing from `EXPORTS` map → `/api/export` 400. `hsn` export queries non-existent columns.
5. **Payroll finalize doesn't lock** — re-running a finalized month overwrites payslips and resets to draft.
6. **Self-approval** — Approvals (and expense claims) allow approving your own request; no policies/thresholds.
7. **Campaign/WhatsApp engagement stats are fiction** — open/click/bounce and delivered/read displayed but nothing writes those statuses (no Resend webhook route; Meta `statuses` ignored). `whatsapp_opt_in` defaults `true`; no STOP opt-out; scheduled messages bypass consent.
8. **Form file-upload stores only the filename; payment field collects no money** — presented as working fields.
9. **Quote integrity** — acceptance total hand-typed separately from line items; three quote→invoice paths with different totals/items/events; sales order from a normal quote is ₹0; paid→deal-won link does not exist.
10. **AI provider trust trap** — setting `URBIS_LLM_PROVIDER`+key flips the AI-page label to "External LLM" while `externalProvider.generate()` throws and the local engine does all work (§7).
11. **Plan limits advertised, not enforced** — workflow limit and per-plan app gating unenforced; record limit only on CSV import; subscriptions charge no GST despite "+GST" label, no subscription tax invoice.
12. **Cron unauthenticated if `CRON_SECRET` unset; API-key plaintext returned in redirect URL; leads API copy ignores read-only scope.**

## 3. Missing / partial register (headline; full P0–P3 registers in cluster files)

- **CRM**: no email open/click tracking (no Resend webhook), no calling/calendar sync/meeting scheduler, no field-level permissions or record privacy for core CRM (RLS workspace-wide; field visibility only custom modules, app-layer), no layout/Canvas designer, no enrichment; cadences don't stop on reply and advance on failed send; competitor/win-loss reports read columns nothing writes; dead schema (`parent_account_id`, `collaborators`, `stage_changed_at`, `credit_*`…) presented as depth.
- **Books/Inventory/POS**: no chart of accounts/double-entry GL (journal single free-text account, unbalanced allowed; balance sheet/trial balance UI-only snapshots that don't balance); P&L capped 50 invoices/30 expenses, cash-basis; GSTR-1 not filing-grade, GSTR-3B current-month card only; e-invoice incomplete JSON, no IRN/GSP (`REQUIRES EXTERNAL PROVIDER`); TDS % on GST-inclusive bill, no section/PAN/challan/26Q; no bank feeds — paste-CSV reconcile matches any number in any cell and flips *all* same-amount invoices paid with no ledger row; inventory no cost/COGS, warehouse vs total stock diverge, barcode labels unscannable CSS; POS quick-sale 0% GST vs table flat 5% ignoring product rate, split bill message-only, no khata ledger.
- **Desk/Projects/People/Calendar**: Desk no email-to-ticket, WhatsApp-to-ticket, attachments, bulk actions; SLA wall-clock only. Projects no assignees/members/comments/files, free-text client. People flat PT, TDS estimate, no Form 16/bank file/self-service; holidays feed nothing; onboarding checklist workspace-global; org chart flat list (UI ONLY). Calendar no duration/conflicts/recurrence/sync.
- **Growth**: campaign audience leads-only ≤1,000 (form/newsletter subscribers can't be emailed); send sequential in-request (timeout = stranded partial send); forms funnel counts only latest 20 submissions; WhatsApp single global number, self-declared template approval, no template parameters, unknown inbound senders dropped; automation no connectors/branching/schedule trigger, day-granular delays; reports no date range/builder/export, silent truncation; import 4 entities, no mapping UI/error file/undo; export lacks CSV formula-injection escaping.
- **Platform**: no canonical customer (identity split leads/contacts/accounts + name/email copies on invoices/quotes/cases/POS/appointments; Customer 360 stitches by FK else email-string + `deals.source='lead:<id>'` convention); search duplicated ×3 with divergent permission filtering (search page ignores custom roles); session timeout/IP allowlist/custom domain UI ONLY (honestly labelled); Go-live setup probes only 23/36 migrations with core step hardcoded green; export-everything truncates at 16 tables/5,000 rows.

## 4. Duplicate register (headline; 50+ items across cluster files)

Status update (Phase 8 registry/dedupe, 2026-12-23, branch
`master-programme`, uncommitted at time of writing): canonical
owners are now declared in `docs/FEATURE_REGISTRY.md` +
`src/lib/feature-registry.ts` (34 features; every migration
table owned exactly once, test-asserted).

- **Four send engines** — campaigns / sequences / automation / scheduled messages with divergent consent, scheduling, reporting.
  - **RESOLVED (core)**: `src/lib/send-core.ts` is the one consent
    (suppression + do-not-contact + WhatsApp opt-in), dispatch,
    `email_logs`/`whatsapp_messages` logging, unsubscribe-footer
    and delay-scheduling implementation for all four engines.
    Engines keep only audience/claim/step logic. Not consolidated:
    one-off transactional sends (invoice/form/page-flow/desk mail,
    broadcasts) still call the provider adapters directly.
- **Three quote→invoice paths**; expense-claims queue duplicating Approvals without posting to Books; Verticals duplicating Custom Modules.
  - Quote→invoice: **RESOLVED** earlier (P0/Phase 2,
    `integration/quote-invoice.ts` canonical). Expense-claims vs
    Approvals and Verticals vs Custom Modules: **OPEN** (product
    decision / data migration, not code dedupe).
- **Five Urbis surfaces / three confirm stacks / three generation paths / fragmented chat stores**; custom-apps triple core (`plan/service/screens`); two AI engines (parser vs Studio).
  - **OPEN / partially addressed elsewhere** (one Urbis surface
    since Dec 19; generation/confirm consolidation is Phase 5/6
    territory, not Phase 8). Registered under `urbis-ai`.
- **Search ×3, API-key auth ×2** (divergent scope handling); saved segments and email templates write-only; dead code (`createWorkflow`, `toggleWorkflow`, `installAutomationPreset`, unreachable export branches).
  - Search: **RESOLVED** — `src/lib/search-service.ts` behind
    `/api/search`, `/dashboard/search` and the Urbis search tools,
    one permission rule incl. custom roles (search-page leak closed).
  - API-key auth: **RESOLVED** — `guardApiRequest`
    (`src/lib/api-auth.ts`) on every `/api/v1` route (leads copy
    retired in P0; rate-limit copies retired in Phase 8).
  - Dead code: **RESOLVED** for `createWorkflow`, `toggleWorkflow`,
    `installAutomationPreset` + `PRESETS` (verified no UI
    references; builder/recipes canonical). Unreachable export
    branches were fixed in P0 (exports map).
  - Saved segments / email templates write-only: **OPEN** feature
    wiring, registered under `campaigns` owner.
- Products page already merged into Inventory (Dec 18) — the model for how duplicates should be retired.

## 5. Cross-app data ownership (canonical vs actual)

```mermaid
flowchart LR
  CRM["CRM owns: leads, contacts, accounts, deals"] --> Q["Quotes"]
  Q --> BOOKS["Books owns: invoices, expenses, payments"]
  INV["Inventory owns: products, stock"] --> POS["POS: orders"]
  POS --> BOOKS
  POS --> INV
  DESK["Desk owns: tickets/cases"] --> CRM
  PEOPLE["People owns: employees, payroll"] --> BOOKS
  PROJ["Projects owns: projects, tasks"] -. "no UI link" .-> CRM
  FORMS["Forms: submissions"] --> CRM
  PAGES["Pages: enquiries/orders"] --> CRM
  PAGES --> POS
  PAGES --> DESK
  AUTO["Automation owns: workflows, runs"] --> CRM
  AUTO --> DESK
  AUTO --> BOOKS
  CUSTOM["Custom modules: user records"] -. "app-layer scope" .-> CRM
```

Actual state: ownership is *mostly* respected in tables, but customer identity is copied (name/email) onto invoices/quotes/cases/POS/appointments instead of always referencing the canonical contact/account, and Projects→CRM and paid→deal-won links are missing. Full ownership map: platform-integration.md §(a).

## 6. Integration dependency diagram (summary)

```mermaid
flowchart TD
  EV["Domain events → outbox (claim, retry, backoff, dead-letter)"] --> WF["Workflow engine"]
  EV --> WH["Outbound webhooks (retry/DLQ)"]
  EV --> NOTIF["Notifications / email via Resend"]
  CRON["Daily cron (cadences, reminders, SLA, dunning, delays)"] --> WF
  HOOK["Inbound: Razorpay / WhatsApp / workflow catch-hooks / form + page flows"] --> EV
  URBIS["Urbis tools (approval-bound)"] --> EV
```

Strength: outbox core is genuinely well built (claim-first dedupe, concurrency-tested with fake DB). Weakness: service-role is the real integration bus (117 references), so RLS is not the enforcement layer for integrations — and RLS/grants have zero executable tests. 20-row source→event→consumer table with idempotency/failure handling: platform-integration.md §(b).

## 7. Pages / AI builder architecture audit (honest)

- **Urbis is a deterministic compositional engine, not an LLM**: lexicon/semantics (`src/lib/urbis/semantics.ts`), industry KB copy banks (`knowledge.ts`), composition (`generate.ts`/`brief-spec.ts`/`site-plan.ts`), variety machinery (24 archetypes/themes, stratified sampling), live CC image search (Openverse/Wikimedia, licence-filtered, hotlink/rate-limit ceilings). Finite copy/design pools are the variety ceiling; it cannot understand arbitrary prompts or invent novel copy.
- **Provider interface is a stub**: `src/lib/studio/provider.ts` — `externalProvider.generate()` throws even with env vars set; `getProvider`/`localProvider` have no production caller; setting the env vars flips the label to "External LLM" while local engine does everything. This must be fixed (honest status) before any provider decision, and a real provider needs server-side secrets, timeouts, structured outputs, validation, retries, cost controls — plus ram's explicit decision to use a paid/free external model, which contradicts the current own-AI/no-API-key rule and needs his ruling.
- **Custom apps vs Creator/Power Apps**: 14 field types (no file field), single-FK relationships (no many-to-many), arithmetic-only formulas, expression-AST visibility/validation, app-layer permissions + RLS hardening with documented restricted-field leak via direct PostgREST and team-scope fail-closed, draft/publish destructive gate, sample/test isolation. Not a universal app builder yet; structure is validated config, which is the right foundation.

## 8. Continuation / editing failure analysis

- `loadContinuationContext` exists but **has no production caller**; rolling summary never folds in outcomes — project memory is thinner than the UI suggests.
- **Studio chat seam**: calls `applyEditIntent` with no options, so rename `pageTitle`/phone/modules are dropped and multi-clause instructions aren't split — editor chat does all of these. Concrete root of rename-class failures differing by surface.
- Proposal-apply/autosave overwrite whole `draft_blocks` with **no concurrency check** (last writer wins, silent loss possible).
- Canvas-only edits create **no durable version**; Studio snapshots are partial — undo/rollback coverage is uneven.
- Small edits mostly preserve unrelated sections in editor chat (did-you-mean, scoped edits verified in tests), but multi-turn requirement retention is not proven end-to-end.

## 9. Prioritised roadmap (Phases 2–9; effort = relative, risk noted)

| Order | Phase | First slices | Effort | Risk |
|---|---|---|---|---|
| 0 | P0 defect fixes (§2) | Portal leak, `partially_paid` constraint (additive migration), IGST place-of-supply, exports map, payroll lock, self-approval block, honest engagement stats or Resend webhook, provider label honesty | S–M each | Low; high trust payoff |
| 1 | Phase 2 CRM lifecycle | Canonical customer link (contact/account FK everywhere), one quote→invoice path, paid→deal-won, cadence stop-on-reply + enrollment FK, Resend webhook tracking, field/record permissions design | L | Medium — touches money path |
| 2 | Phase 8 registry + dedupe | Feature/capability registry doc + retire 4 send engines into one consent/scheduling core, search ×1, API-key auth ×1 | M | Medium |
| 3 | Phase 3 app completeness | Books GL-lite + filing-grade GST exports; Desk email-to-ticket; Projects CRM link + assignees; People self-service; Analytics date range/export | L per app | Medium |
| 4 | Phase 4 integration hardening | Postgres integration tests for RLS/grants, outbox consumers audit, Customer 360 on FKs only | M | Low–medium |
| 5 | Phase 6 continuation | Wire continuation context, unify edit-intent options across surfaces, version every edit, concurrency guard | M | Low |
| 6 | Phase 5 Pages AI | **Decision first**: own-engine depth vs external LLM provider (ram's ruling; cost/keys). Then prompt→spec→sitemap/data-model pipeline on chosen engine, honest status UI | XL | High — product-defining |
| 7 | Phase 7 custom apps | File fields, many-to-many, richer formulas, DB-enforced field visibility, reports/charts | L | Medium |
| 8 | Phase 9 QA | Playwright smoke (auth, lead→payment, enquiry→CRM→task→ticket→automation→analytics), DB integration suite, 20-prompt + 10-follow-up builder scenarios, wire orphan test file | M | Low |

CRM first, as specified. Do not start Phase 5's provider work before ram rules on external-model use; everything else can proceed under existing rules (additive migrations only, no duplicates, honest feedback).

## Decisions needed from ram before implementation

1. Approve roadmap order (P0 fixes → CRM lifecycle first)?
2. External LLM provider for Urbis: allow (which provider/key/cost cap) or stay own-engine only and deepen it?
3. Merge this audit branch to main (docs only) or keep on `feature-audit`?

## 10. Implementation status (programme execution, 2026-12-23)

Execution followed the §9 order on branch `master-programme`.
Full per-phase detail (features/files/DB/tests/limits/risks):
[MASTER_PROGRAMME_REPORT.md](MASTER_PROGRAMME_REPORT.md).
"Implemented" = code + automated tests on this branch; **not**
pushed/deployed/migrated/live-proven until ram applies the
migrations below and retests. Final test/build counts are filled
by the coordinator on the final tree — not stated here.

| Phase | Status | Evidence |
|---|---|---|
| P0 (§2 items 1–12) | Implemented | `9ac7080`; portal scoping, `partially_paid`, IGST place-of-supply, exports wired, payroll lock, self-approval block, Resend webhook + WhatsApp statuses/STOP/opt-in-default-false, real form uploads, one quote→invoice path + paid→deal-won, own-engine label honesty, plan-limit enforcement + subscription GST invoice, cron fail-closed + API-key hardening |
| Phase 2 CRM lifecycle + depth | Implemented | `7174575`; canonical FKs + backfill/resolver, lead→deal trace, cadence stop-on-reply, merge, saved views, bulk, field permissions (app-layer), assignment, scoring history |
| Phase 8 registry + dedupe | Implemented (core) | `7174575`; `FEATURE_REGISTRY.md` + `feature-registry.ts` (34 owners), one `send-core.ts`, search ×1, API-key auth ×1, dead code retired. Open: transactional sends outside send-core; expense-claims vs Approvals; Verticals vs Custom Modules; write-only segments/templates (§4) |
| Phase 3 app completeness | Implemented (headline slices) | `edaf60c`; balanced journal/TDS/HSN, Desk email-to-ticket + business-hours SLA, Projects deal link/members/comments, People self-service link, Calendar duration/recurrence, Approvals source links, Wiki versions, subscriber audiences + chunked campaign queue, WhatsApp unknown-sender capture, schedule triggers/branching, import mapping + error file, analytics date range/export |
| Phase 4 integration | Implemented | `edaf60c`; Customer 360 FK-only, `audit/cross-app-test-matrix.md` (17 journeys), `/api/cron/tick` shared delayed-run processing, idempotent audit, CSV formula escaping. No Postgres/RLS integration tests yet |
| Phase 6 continuation | Implemented in working tree at writing | One edit path (`studio/continuation.ts`) for Studio + editor chat with unified options, before/after proposals, honest no-op, continuation context wired, `pages.draft_version` optimistic concurrency. Coordinator confirms final commit |
| Phase 5 Pages AI | Implemented in working tree, **own-engine only** | `urbis/project-spec.ts`: prompt → structured spec (9 functional types) → sitemap/data-model/components from existing blocks + `APP_INTEGRATIONS` wiring, ≤3 clarifying questions, validation gate, brief-dictated structure wins. No external LLM/API key; not an LLM. Coordinator confirms final commit |
| Phase 7 custom apps | Implemented in working tree at writing | File fields, many-to-many junction, richer formulas/rollups, conditional rules + DB write guard + stripped-values RPC, record/schema approvals, reports/charts, workflow specs, `/api/v1/custom-records`, webhook events, schema versioning. Coordinator confirms final commit |
| Phase 9 QA | **Not done** | No Playwright/browser suite, no Postgres RLS/grants integration tests; remains §9 recommendation |

### Remaining limits (honest, post-programme)

- Urbis is still a deterministic compositional engine: finite
  blueprints/copy/design pools are the variety ceiling; unseen
  project types fall back to business-website; booking is a
  request/lead flow, not real-time calendar locking; paid
  checkout/membership/fees need Razorpay (deferred by ram).
- Field-level visibility (CRM + custom modules) is app-layer over
  workspace RLS; raw PostgREST reads can still see restricted keys
  (custom modules have a stripped-values RPC + DB write guard;
  closing the raw read needs column revoke + reader migration).
  Custom file storage policies are workspace-member scoped.
- No double-entry GL/COA, bank feeds, IRN/GSP e-invoice, Form 16,
  live chat, calendar sync, calling, layout designer, enrichment.
  GSTR exports improved, not filing-proven. Projects Gantt
  view-only. One website per workspace still.
- Automation delay/schedule cadence = cron interval (daily on
  Vercel by default; sub-daily only via externally pinged
  `/api/cron/tick` or upgraded Vercel Cron).
- Transactional sends still bypass `send-core`; duplicates in §4
  marked OPEN remain product decisions.
- Proof standard unchanged: automated tests + ram's live retest of
  his exact prompts/flows. Nothing above is live-proven yet.

### Migrations to apply (filename order, one paste)

Additive + idempotent, safe to re-run; existing migrations
untouched; code degrades gracefully pre-migration. Assumes all
earlier migrations in `supabase/migrations/` are already applied
(incl. `20261223170000_custom_apps_rls_hardening.sql`,
`20261223180000_billing_atomic_activation.sql`) — otherwise apply
the whole folder in filename order first. Note Phase 7's file
sorts before Phase 6's; filename order is correct.

1. `20261223210000_p0_finance_portal.sql`
2. `20261223220000_p0_growth_forms.sql`
3. `20261223230000_crm_depth_phase2.sql`
4. `20261223231000_phase2_crm_lifecycle.sql`
5. `20261223235000_phase3_finance_ops.sql`
6. `20261223243000_phase3_service_work.sql`
7. `20261223250000_phase3_growth_integration.sql`
8. `20261223261000_phase7_custom_apps.sql`
9. `20261223262000_phase6_continuation.sql`

One-paste: concatenate the nine files in this order into the
Supabase SQL editor and run once (re-running is safe). On any
error, stop and report the exact error + file; do not edit a
migration to force it through. Then check Dashboard → Setup
probes and retest portal tickets, part-payment + inter-state
invoices, cadence stop-on-reply, subscriber campaigns, editor
rename/follow-up edits, custom-module file/many-to-many fields.

### Deployment checklist

- [ ] Coordinator fills final test/typecheck/build results and
      confirms Phases 5/6/7 + docs committed.
- [ ] Merge/push only on ram's word; Vercel auto-deploys from the
      production branch.
- [ ] Migration one-paste applied before/with deploy.
- [ ] Env vars below set in Vercel + redeployed.
- [ ] `/api/health` green; deployment READY, zero runtime errors;
      check logs after first cron (03:30 UTC) and webhooks.
- [ ] Smoke: signup → workspace → invite → logged-out form submit
      → CRM lead → automation task/ticket → campaign → part-payment
      invoice → portal sees only own tickets.
- [ ] Ram retests his exact Urbis/Pages prompts before any
      "proven" claim.

### Ram's manual steps

1. **`CRON_SECRET`** (Vercel env): long random value. Without it,
   production cron + `/api/cron/tick` fail closed and cadences/
   reminders/SLA/dunning/delayed automation stop. Optional:
   external ping of `/api/cron/tick` with the same secret for
   sub-daily delays.
2. **`RESEND_WEBHOOK_SECRET` + tracking**: enable open/click
   tracking in Resend, add webhook →
   `https://<domain>/api/webhooks/resend` (sent/delivered/opened/
   clicked/bounced/complained), put its signing secret in Vercel
   as `RESEND_WEBHOOK_SECRET`, redeploy. Until then engagement
   stats stay honestly zero.
3. **`YOURBIZZ_GSTIN` + `YOURBIZZ_LEGAL_NAME`** (Vercel env): legal
   entity name + GSTIN for subscription tax invoices (input
   credit). Until set, invoices explicitly say seller GSTIN is not
   configured instead of inventing one.
4. Apply the migration one-paste and retest. Razorpay remains
   deferred per ram's ruling.
