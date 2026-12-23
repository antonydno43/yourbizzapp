# YourBizz — Master Programme Report

Date: 2026-12-23 · Branch: `master-programme` · Source audit:
[MASTER_AUDIT.md](MASTER_AUDIT.md) (Phase 0+1, commit `375cb3e`) and
`docs/audit/*.md`.

> **Status honesty.** "Committed" below means the commit exists on this
> branch; it does **not** mean pushed, deployed, migrated in
> production, or live-proven by ram's retest. No live database,
> browser, staging, or provider was exercised for this report.
> Final test/build counts are **to be filled by the coordinator**
> after the full suite runs on the final tree — this report names
> the test files, it does not invent totals. Phases 5/6/7 were
> present in the working tree (uncommitted) when this report was
> written; the coordinator confirms their final commit.

Programme order executed: **P0 → Phase 2 → Phase 8 → Phase 3 →
Phase 4 → Phase 6 → Phase 5 (own-engine) → Phase 7 → Phase 9.**
Phase 5 was built own-engine only (no external LLM, no API key),
per ram's standing rule; the audit's provider decision was not
taken, and the misleading provider label was removed instead (P0).

| Phase | Status at writing | Commit / state |
|---|---|---|
| P0 defect fixes | Implemented | `9ac7080` (64 files, +3,291/−318) |
| Phase 2 CRM lifecycle + depth | Implemented | `7174575` (with Phase 8; 59 files, +6,553/−909) |
| Phase 8 registry + dedupe | Implemented (core; see limits) | `7174575` |
| Phase 3 app completeness | Implemented (headline slices) | `edaf60c` (with Phase 4; 70 files, +6,960/−719) |
| Phase 4 integration hardening | Implemented | `edaf60c` |
| Phase 6 continuation/editing | Implemented in working tree | Uncommitted at writing |
| Phase 5 Pages AI (own-engine) | Implemented in working tree | Uncommitted at writing |
| Phase 7 custom apps | Implemented in working tree | Uncommitted at writing |
| Phase 9 QA | **Not done in this programme slice** | See §Phase 9 |

---

## P0 — Defect fixes (`9ac7080`)

Features (audit §2 items 1–12):

- Customer-portal ticket list scoped to the portal customer, not the
  whole workspace (privacy leak closed).
- `partially_paid` invoice status added by migration; part-payments
  no longer half-apply.
- IGST place-of-supply: inter-state invoices use IGST instead of
  always CGST/SGST; e-invoice JSON follows the same split.
- Tally XML / e-invoice JSON / HSN exports wired into `/api/export`
  (previously 400 / non-existent columns).
- Payroll finalize locks the month; re-running cannot overwrite
  finalized payslips back to draft.
- Self-approval blocked in Approvals and expense claims.
- Engagement honesty: Resend webhook route
  (`/api/webhooks/resend`, signature-verified, fail-closed without
  `RESEND_WEBHOOK_SECRET`) writes open/click/bounce; WhatsApp Meta
  `statuses` processed; `whatsapp_opt_in` defaults **false** for new
  leads/contacts; STOP opt-out honoured; scheduled sends pass the
  same consent gate.
- Form file-upload stores the real file (private bucket + path), not
  just the filename; payment field no longer presented as collecting
  money it does not collect.
- Quote integrity: one canonical quote→invoice path
  (`src/lib/integration/quote-invoice.ts`), totals derived from line
  items, sales order no longer ₹0, paid invoice → deal-won link.
- Own-engine honesty: `URBIS_LLM_*` env vars no longer flip the UI
  label to "External LLM" while the local engine does the work
  (`src/lib/studio/provider.ts`); the vars are deliberately ignored.
- Plan limits enforced (workflow limit, per-plan app gating, record
  limit beyond CSV import); subscription GST + tax invoice, with
  seller name/GSTIN from `YOURBIZZ_LEGAL_NAME` / `YOURBIZZ_GSTIN`.
- Cron fail-closed in production without `CRON_SECRET`; API-key
  plaintext no longer returned in a redirect URL; leads API honours
  read-only scope.

Key files: `src/app/portal/[token]/page.tsx`, `src/lib/gst.ts`,
`src/lib/engagement.ts`, `src/app/api/webhooks/resend/route.ts`,
`src/lib/plan-limits.ts`, `src/lib/plans.ts`, `src/lib/billing-core.ts`,
`src/lib/api-auth.ts`, `src/lib/integration/quote-invoice.ts`,
`src/lib/integration/quote-totals.ts`, `src/lib/integration/paid-deal-won.ts`,
`src/app/dashboard/billing/invoice/[id]/page.tsx`, `.env.example`,
`next.config.ts`, `src/proxy.ts`.

DB: `20261223210000_p0_finance_portal.sql`,
`20261223220000_p0_growth_forms.sql` (additive, idempotent; code
degrades pre-migration — e.g. webhook status writes best-effort).

Tests: `tests/p0-finance-portal.test.ts`,
`tests/p0-growth-forms.test.ts`, `tests/p0-quote-plan-ai.test.ts`
(+ updates to `qa-billing`, `studio-projects`).

Limits/risks: engagement stats stay zero until ram enables Resend
tracking + webhook (manual step below) — now honestly zero, not
fabricated. Money path (quote→invoice→paid→deal-won) is
test-verified on a fake DB only; live Razorpay remains deferred by
ram. E-invoice is still JSON only, no IRN/GSP (external provider).

## Phase 2 — CRM lifecycle + depth (`7174575`, with Phase 8)

Features:

- Canonical customer FKs: `deals.lead_id` (retiring the
  `deals.source='lead:<id>'` convention) and missing FK columns
  across quotes/invoices/cases/appointments, with backfill/trigger
  linking and a resolver in `src/lib/crm-lifecycle.ts` that degrades
  pre-migration.
- Lead→deal trace (`src/components/lifecycle-trace.tsx`), record
  timeline, contact/account detail depth.
- Cadence stop-on-reply, enrollment FK, no advance on failed send.
- Duplicate merge (`src/lib/crm-merge.ts`,
  `src/components/crm-dedupe-panel.tsx`) with confirm-before-merge.
- Saved views (`src/components/saved-views-bar.tsx`), bulk actions,
  field-level permissions (`src/lib/crm-permissions.ts`,
  `crm_field_permissions`: per-role hidden/readonly/edit),
  assignment rules (`src/lib/assignment.ts`), scoring weights +
  score history (`src/lib/crm-depth.ts`).

DB: `20261223230000_crm_depth_phase2.sql`,
`20261223231000_phase2_crm_lifecycle.sql` (470 lines; additive,
idempotent, graceful pre-migration fallback).

Tests: `tests/phase2-crm-depth.test.ts`,
`tests/phase2-crm-lifecycle.test.ts`.

Limits/risks: field permissions are app-layer over workspace-wide
RLS (a direct PostgREST reader in the workspace can still read
hidden CRM fields — same class of limit as custom modules).
Legacy records without FK links stay unlinked until backfill runs;
nothing guesses identity by email string. No calling, calendar
sync, meeting scheduler, layout designer, or enrichment — still
missing vs Zoho/HubSpot, by scope.

## Phase 8 — Feature registry + dedupe (`7174575`)

Features:

- Canonical owners declared in `docs/FEATURE_REGISTRY.md` +
  `src/lib/feature-registry.ts` (34 features; every migration table
  owned exactly once, test-asserted).
- One send core: `src/lib/send-core.ts` is the single consent
  (suppression + do-not-contact + WhatsApp opt-in), dispatch,
  `email_logs`/`whatsapp_messages` logging, unsubscribe footer and
  delay-scheduling implementation for campaigns, sequences,
  automation and scheduled messages. Engines keep only
  audience/claim/step logic.
- Search ×1: `src/lib/search-service.ts` behind `/api/search`,
  `/dashboard/search` and Urbis search tools, one permission rule
  including custom roles (search-page leak closed).
- API-key auth ×1: `guardApiRequest` (`src/lib/api-auth.ts`) on
  every `/api/v1` route.
- Dead code retired: `createWorkflow`, `toggleWorkflow`,
  `installAutomationPreset` + `PRESETS` (verified no UI references).

DB: none (registry/dedupe only).

Tests: `tests/phase8-registry.test.ts`.

Limits/risks (open, registered): one-off transactional sends
(invoice/form/page-flow/desk mail, broadcasts) still call provider
adapters directly, outside `send-core`. Expense-claims queue vs
Approvals and Verticals vs Custom Modules remain duplicates —
product/data-migration decisions, not code dedupe. Saved segments
and email templates are still write-only. Urbis surface/confirm/
generation consolidation was Phase 5/6 territory, not Phase 8.

## Phase 3 — App completeness (`edaf60c`, with Phase 4)

Features (headline slices per app; detail in `docs/audit/*.md`):

- **Finance/ops**: balanced journal lines (`journal_id`), TDS on
  ex-GST base with section/PAN/amount stored, HSN code on invoice
  items for GSTR-1 HSN summary (`src/lib/finance-ops.ts`,
  Books/Inventory/POS depth components).
- **Service/work**: Desk email-to-ticket threading + business-hours
  SLA; Projects deal link, members, comments; People manager +
  self-service link; Calendar duration/assignee/recurrence;
  Approvals one-engine source links; Wiki hierarchy/tags/versions
  (`src/lib/service-work.ts`, `src/lib/desk-ticket.ts`).
- **Growth**: campaign audience includes subscribers (recorded
  email opt-in), chunked send queue with resume; WhatsApp
  unknown-sender lead capture (unambiguous workspace resolution
  only); automation schedule triggers + branching; import column
  mapping + error file; forms funnel exact counts
  (`src/lib/campaign-send.ts`, `src/lib/import-mapping.ts`,
  `src/lib/csv.ts`, `src/lib/analytics-range.ts`).
- **Analytics**: query-level date range, CSV export of the same
  range, truncation caps labelled, never silent.

DB: `20261223235000_phase3_finance_ops.sql`,
`20261223243000_phase3_service_work.sql`,
`20261223250000_phase3_growth_integration.sql` (additive,
idempotent, graceful pre-migration; campaign chunk-resume needs
`…23250000` for the queued status, else legacy sequential send).

Tests: `tests/phase3-finance-ops.test.ts`,
`tests/phase3-service-work.test.ts`,
`tests/phase3-growth-integration.test.ts`.

Limits/risks: still no double-entry GL/chart of accounts (journal
is balanced-lines-lite), no bank feeds, GSTR exports improved but
not filing-proven, no IRN/GSP, no Form 16/bank file, Desk still no
live chat, Projects Gantt still view-only, Calendar still no
external sync/conflict engine. Depth is headline-slice, not
leader-equal per app.

## Phase 4 — Integration hardening (`edaf60c`)

Features:

- Customer 360 assembled by **FK only** (no email-string matching);
  legacy unlinked records show empty sections by design.
- Cross-app journeys documented and test-walked in
  `docs/audit/cross-app-test-matrix.md` (17 rows: enquiry→CRM→
  task→ticket→automation, schedule triggers, branching/delayed
  automation, campaign audience/queue, subscriber consent, WhatsApp
  inbound/template params, import/export, analytics, audit
  idempotency, forms funnel), each with idempotency mechanism.
- `/api/cron/tick` added: `processDueDelayedRuns` shared with the
  daily cron, fail-closed without `CRON_SECRET`; sub-daily delay/
  schedule firing when tick is pinged externally or Vercel Cron is
  upgraded (daily by default — `vercel.json` 03:30 UTC).
- Idempotent audit (`logAudit` key, unique per org), import-error
  and reports-export endpoints, CSV formula-injection escaping.

DB: covered by `20261223250000_phase3_growth_integration.sql`
(schedule triggers, import error files, idempotent audit).

Tests: `tests/phase3-growth-integration.test.ts` (chain tests on a
fake DB), `tests/error-hunt-automation.test.ts`,
`tests/qa-residuals.test.ts`.

Limits/risks: **no Postgres integration tests** — RLS/grants still
have zero executable coverage; service-role remains the integration
bus. Delay/schedule cadence is the cron interval, not real-time.
Outbox consumers audited via matrix, not live-proven.

## Phase 6 — Continuation / editing (working tree at writing)

Features:

- One edit path for Studio chat and Pages editor chat:
  `src/lib/studio/continuation.ts` (`applyContinuationEdit`)
  delegates to the existing `applyPagePrompt` with unified options
  (pageTitle/phone/email/formSlug/pageSlugs/customModules) — closing
  the audit §8 seam where Studio dropped rename/phone/modules and
  never split multi-clause instructions.
- Structured before/after change proposals (section
  added/removed/modified/moved with before/after lines); a prompt
  that changes nothing is reported **not applied** — never fake
  success; clarification/no-op paths honest.
- Continuation context actually wired (brief + rolling summary +
  turns) for requirement retention across follow-ups.
- Optimistic concurrency: `pages.draft_version` increments on every
  guarded draft write (canvas autosave, chat proposal apply,
  rollback); writers update `where draft_version = <based-on>`;
  0 rows = honest conflict, no silent last-write-wins. Draft
  fingerprint (blocks+title+theme) carried on proposals/saves.

Key files: `src/lib/studio/continuation.ts`,
`src/lib/studio/projects.ts`, `src/lib/studio/types.ts`,
`src/app/dashboard/studio/actions.ts`,
`src/app/dashboard/studio/build-actions.ts`,
`src/app/dashboard/pages/actions.ts`,
`src/app/dashboard/pages/editor-actions.ts`,
`src/components/page-builder.tsx`.

DB: `20261223262000_phase6_continuation.sql` (additive, idempotent).

Tests: `tests/phase6-continuation.test.ts` (salon + cafe projects,
10 follow-up modifications each, preservation + versioning;
honest-failure, concurrency, retention, wiring assertions).

Limits/risks: multi-turn retention is test-verified on scripted
scenarios, not proven against ram's live prompts. Canvas-only edits
now version via the guarded write path, but undo/rollback coverage
across every surface still needs live retest. Pre-migration, the
version guard degrades (fingerprint check still applies in code).

## Phase 5 — Pages AI, own-engine (working tree at writing)

Decision taken: **own-engine depth, no external LLM** (ram's
standing no-API-key rule). Urbis remains a deterministic
compositional engine and must never be described as an LLM.

Features:

- Prompt → structured project spec → sitemap/data-model/components
  before anything is built (`src/lib/urbis/project-spec.ts`).
  `classifyProjectPrompt()` scores nine functional types — restaurant
  ordering/reservations, real-estate searchable listings, school
  portal, SaaS landing+dashboard, e-commerce, booking platform,
  CRM-style app, portfolio/membership, internal portal — requiring a
  functional signal (a plain "website for a coffee shop" stays a
  business website on the existing engine).
- Per type: sitemap with audiences (public/customers/members/staff),
  components that are existing Pages block types only, data model
  mapped to real app tables (Inventory products, orders/invoices,
  CRM leads/deals/contacts, Desk cases, appointments, form
  submissions) or a draft custom module, wiring copied from the
  `APP_INTEGRATIONS` registry (never invented), max 3 essential
  clarifying questions (suppressed when already answered), stated
  assumptions, per-type honest limits.
- Prompt-stated features toggle components (ordering vs
  reservations-only, rent-only listings, admissions on/off, paid vs
  free membership, leave requests). `validateProjectSpec()` gates
  sitemap integrity, allowlisted blocks, registry-true wiring,
  entity/field/facet integrity, type must-haves.
  `materializeSpecPageBlocks()` emits the existing `pages.blocks`
  shape with required bindings and no invented records (live
  menu/products/listings render real records or an honest empty
  state).
- Integration: `buildSitePlan()` attaches `plan.projectSpec`; spec
  sitemap drives the plan unless the brief itself dictated structure
  (long/structured brief, explicit sections/nav/page list always
  wins). Lifecycle unchanged: plan review → approve & build draft →
  edit in Pages → publish; nothing auto-publishes.

Key files: `src/lib/urbis/project-spec.ts`,
`src/lib/urbis/site-plan.ts`, `src/lib/urbis/validate-site.ts`,
`docs/URBIS_ENGINE.md` (Phase 5 section),
`docs/STUDIO_WEBSITE_BUILDER.md`.

DB: none new (spec is code; data lands in existing tables / draft
custom modules).

Tests: `tests/phase5-pages-spec.test.ts` (24 prompts across all nine
types + generic fallback).

Limits/risks: blueprints are finite — unseen project types fall back
to business-website; copy is composed from finite pools, not
invented (variety ceiling unchanged); custom-module entities are
empty until created/published; booking is a request/lead flow, not
real-time calendar locking; paid checkout/membership/fees need
Razorpay setup; portal audience is a spec/role gate, not a new auth
system; no map search, courier rates, attendance/marks, SSO or
payouts. Live proof still requires ram's retest with his own
prompts — test counts are not proof.

## Phase 7 — Custom apps depth (working tree at writing)

Features (detail: `docs/CUSTOM_APP_BUILDER.md` Phase 7 section):

- **File fields**: real uploads to the private `org-files` bucket
  (`<org>/custom/<module>/<uuid>-<name>`), extension allowlist +
  per-field accept/size cap (≤25 MB), signed-URL download,
  replaced/deleted files removed; crafted paths never validate.
- **Many-to-many**: `custom_record_links` junction (RLS + integrity
  guard: same workspace, live never links test/sample), reverse
  related lists, sample links test→test only.
- **Formulas**: arithmetic + `IF`/`COALESCE`, text, date,
  comparison, `LOOKUP`, `SUM/COUNT/AVG/MIN/MAX_RELATED` rollups and
  `*_LINKED` aggregates; org/environment-scoped context, blank
  (never guessed) without context; text/date/boolean results.
- **Conditional rules**: `visibleIf`, `requiredIf`, per-field
  `editableRoles`; DB trigger refuses authenticated writes to fields
  the role may not see/edit; `custom_records_visible()` RPC returns
  rows with restricted keys stripped.
- **Approvals**: record create/update approval requests
  (`custom_app_approvals`, nobody self-approves except owner/admin),
  decision writes status back + fires `custom_record.updated`;
  schema-change approval carries the diff, never auto-publishes.
- **Reports/charts**: count/group_by/sum/avg/min/max/monthly,
  bar/line/pie/number over live records, CSV shaping.
- **Workflows**: config specs validated against the existing
  Automation engine, installed inactive.
- **API/webhooks**: `GET/POST /api/v1/custom-records` (API-key,
  published modules, live only, checked write path);
  `custom_record.created/updated/deleted` outbound-webhook events
  via the existing outbox/signer.
- **Versioning**: publish snapshots schema into
  `custom_schema_versions`; Design tab lists/restores into draft,
  publish gate reapplies. Sample isolation verified
  (`verifySampleIsolation`), samples excluded from
  reports/analytics/search.

Key files: `src/lib/custom-apps/phase7.ts`,
`src/lib/custom-apps/service.ts`, `plan.ts`, `screens.ts`,
`expressions.ts`, `src/app/api/v1/custom-records/route.ts`,
`src/app/dashboard/modules/actions.ts`,
`src/app/dashboard/modules/[slug]/page.tsx`,
`src/components/custom-app-editor.tsx`,
`src/lib/integration/events-core.ts`, `src/lib/outbound-webhooks.ts`.

DB: `20261223261000_phase7_custom_apps.sql` (452 lines; junction/
approvals/versions tables with RLS + grants, field guard,
stripped-values RPC, webhook event widening, `notify pgrst`).
Apply after `20261223170000_custom_apps_rls_hardening.sql`.
Pre-migration, many-to-many/approval saves fail honestly naming the
migration; other record saves keep working.

Tests: `tests/phase7-custom-apps.test.ts`.

Limits/risks: raw PostgREST `SELECT values` can still read
restricted field keys for a role allowed to view the record (RLS
cannot strip JSONB keys; RPC + write guard are the DB-enforced
paths — closing the raw read needs column revoke + migrating every
authenticated reader). Storage policies are workspace-member scoped,
so a member who learns a file path could fetch it outside the
field-visibility check. Related rollups read at most 500 child
records. Schema approval does not replace the explicit publish
tick. Reports render over the module page's fetched record window.

## Phase 9 — QA (not done in this slice)

Not implemented here; remains the audit §9 recommendation:

- No Playwright/browser smoke suite exists (auth,
  lead→payment, enquiry→CRM→task→ticket→automation→analytics,
  20-prompt + 10-follow-up builder scenarios).
- No Postgres integration suite: RLS/grants have zero executable
  coverage; many tests assert on source strings.
- Baseline audit noted `tests/cross-app-embeds.test.ts` not wired
  into `npm test` — coordinator to confirm current wiring and fill
  final counts.
- Until Phase 9 lands, proof standard stays: automated tests +
  ram's live retest of his exact prompts/flows after migrations.

---

## Migrations — apply in this order (one paste)

All programme migrations are additive and idempotent (safe to
re-run); existing migrations are never modified. Code degrades
gracefully before each is applied, but features named above are
only fully live after their migration. **Apply in filename order**
(note: Phase 7's file `…23261000` sorts before Phase 6's
`…23262000` — filename order is the correct order regardless of
phase number):

1. `20261223210000_p0_finance_portal.sql` (P0)
2. `20261223220000_p0_growth_forms.sql` (P0)
3. `20261223230000_crm_depth_phase2.sql` (Phase 2)
4. `20261223231000_phase2_crm_lifecycle.sql` (Phase 2)
5. `20261223235000_phase3_finance_ops.sql` (Phase 3)
6. `20261223243000_phase3_service_work.sql` (Phase 3)
7. `20261223250000_phase3_growth_integration.sql` (Phase 3+4)
8. `20261223261000_phase7_custom_apps.sql` (Phase 7)
9. `20261223262000_phase6_continuation.sql` (Phase 6)

One-paste instructions for ram:

1. If any earlier migration in `supabase/migrations/` has not been
   applied yet, apply the whole folder in filename order first —
   this list assumes everything before `20261223210000` is in
   (including `20261223170000_custom_apps_rls_hardening.sql` and
   `20261223180000_billing_atomic_activation.sql`).
2. Concatenate the nine files above in the listed order into one
   paste (or run them one by one in order) in the Supabase SQL
   editor and run once. Re-running the same paste is safe.
3. Expect no errors; if one occurs, stop and report the exact error
   and which file it came from — do not edit the migration to force
   it through.
4. After applying, open Dashboard → Setup (Go-live) and confirm the
   probes pass, then retest: portal tickets, part-payment invoice,
   inter-state invoice, cadence stop-on-reply, campaign to
   subscribers, editor rename + follow-up edits, custom-module
   file/many-to-many fields.

## Deployment checklist

- [ ] Coordinator fills final `npm test` / typecheck / build results
      on the final tree (this report deliberately does not state
      them) and confirms Phases 5/6/7 + this report are committed.
- [ ] Branch merged/pushed only on ram's word; Vercel auto-deploys
      from the production branch — do not deploy `master-programme`
      directly without that decision.
- [ ] Migrations applied (one paste above) **before or with** the
      deploy; code tolerates pre-migration state, but do not leave
      production unmigrated.
- [ ] Env vars set in Vercel (manual steps below) and redeployed —
      env changes need a new deployment to take effect.
- [ ] `GET /api/health` green (`supabase`, `supabaseSecretKey`,
      `resend`, `appUrl`; `razorpay` only once billing configured).
- [ ] Vercel deployment READY with zero runtime errors; check logs
      after first cron run (03:30 UTC) and first webhook deliveries.
- [ ] Smoke: sign up → confirm email → workspace → invite → form
      submit logged-out → enquiry appears in CRM → ticket/task via
      automation → campaign send → invoice part-payment → portal
      login sees only own tickets.
- [ ] Ram retests his exact Urbis/Pages prompts (rename, follow-up
      edits, functional briefs) — programme is not "proven" until
      then.

## Ram's manual steps (only ram can do these)

1. **`CRON_SECRET`** — set a long random value in Vercel env vars.
   Required in production: without it the daily cron and
   `/api/cron/tick` refuse to run (fail closed), so cadences,
   reminders, SLA, dunning, delayed automation and schedule
   triggers silently stop. Vercel Cron sends it automatically as a
   Bearer token once set. (Optional: ping `/api/cron/tick` from an
   external scheduler with the same secret for sub-daily automation
   delays.)
2. **`RESEND_WEBHOOK_SECRET` + tracking** — in Resend: enable
   open/click tracking on the sending domain, add a webhook pointing
   to `https://<your-domain>/api/webhooks/resend` subscribed to the
   email events (sent/delivered/opened/clicked/bounced/complained),
   copy its signing secret into Vercel as `RESEND_WEBHOOK_SECRET`,
   redeploy. Until then campaign open/click/bounce stats stay
   honestly zero; without the secret the webhook route rejects
   deliveries. (Resend API key/from-address and Supabase Auth custom
   SMTP via Resend remain as previously set up.)
3. **`YOURBIZZ_GSTIN` + `YOURBIZZ_LEGAL_NAME`** — set in Vercel to
   the legal entity name and its GSTIN so subscription tax invoices
   carry the seller identity for customers' input credit. Until set,
   invoices show "YourBizz" and an explicit "Seller GSTIN not
   configured yet" note instead of inventing one.
4. Apply the migration one-paste above in Supabase, then retest
   (checklist in the migration section). Razorpay keys/webhooks
   remain deferred by ram's earlier ruling — nothing in this
   programme changes that.

## Coordinator final verification (2026-12-23)
- Branch `master-programme`, commits: `9ac7080` P0, `7174575` Phase 2+8, `edaf60c` Phase 3+4, plus Phase 5/6/7/9 commit (this commit).
- `npm test`: **4478/4478 pass** (baseline 4267). Typecheck clean. Production build green, zero warnings.
- Migrations Postgres-verified (all applied + last re-applied idempotent): 162 tables / 578 policies.
- Playwright: NOT RUN (no harness/browsers) — plan in docs/QA_PLAYWRIGHT_PLAN.md.
- Not pushed/merged. Ram: merge decision + migration one-paste + env vars (CRON_SECRET, RESEND_WEBHOOK_SECRET, YOURBIZZ_GSTIN, YOURBIZZ_LEGAL_NAME) + live retest.
