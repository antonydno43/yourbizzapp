# YourBizz — Platform / Integration / QA Audit (Phase 0+1)

Branch audited: `feature-audit`. Scope: platform layer only — auth,
workspaces, roles/permissions, shared customer identity, Customer 360,
shared search, domain events/outbox, webhooks/API keys/public API,
notifications, audit log, settings, Go-live setup, landing/onboarding,
plans/limits, security (RLS, grants, service-role), performance
architecture, and test-suite inventory/coverage. App-internal depth
(CRM/Books/Desk/Pages/Urbis feature completeness) is out of scope except
where it creates a platform/integration dependency.

## Method and evidence limits

- Verified against code + migrations + tests, not docs. Docs under
  `docs/` were not used as evidence for any status.
- Inventory by grep: 358 files under `src/`; 36 migration files in
  `supabase/migrations/`; 150 distinct `create table if not exists
  public.*` tables; 162 literal `create policy` statements plus many
  loop-generated policies inside `DO $$ … foreach … execute format(…)`
  blocks (29 `DO` blocks); 39 literal `enable row level security`
  statements, the rest loop-generated; ~1,601 `.from("<table>")` call
  sites in `src/`; 117 `createServiceClient` references across 41 files.
- Test run performed for this audit: `npm test` → **4,267 tests, 4,267
  pass, 0 fail** (~45 s), covering 65 of the 66 files in `tests/`
  (see §9). No live database, browser, Vercel, Supabase, Resend,
  Razorpay or WhatsApp check was performed; nothing here proves live
  behaviour. `IMPLEMENTED AND VERIFIED` therefore means "implemented
  and covered by a passing automated test of the actual logic (unit or
  fake-DB), not merely by a source-string assertion" — it never means
  live-verified.
- Statuses used, exactly one per capability in §2:
  `IMPLEMENTED AND VERIFIED` / `IMPLEMENTED BUT PARTIAL` / `UI ONLY` /
  `MISSING` / `DUPLICATED` / `BLOCKED BY INTEGRATION OR DATABASE` /
  `REQUIRES EXTERNAL PROVIDER`.

## 1. Executive summary

The platform is a real multi-tenant monolith, not a mock: one Next.js
app, one Postgres schema (150 tables), workspace (`organizations`) as
the tenant key on almost every table, RLS as the tenant boundary, a
genuine domain-event/outbox layer with idempotency, retries and
dead-lettering, and a large passing unit suite. The strongest parts
are the outbox core (`src/lib/integration/events-core.ts` +
`events.ts`), permission logic (`src/lib/integration/permissions.ts`),
and billing validation (`src/lib/billing-core.ts`).

The weaknesses are equally structural:

1. **No canonical customer.** "One shared customer record" (landing,
   `src/lib/apps.ts`) is not true in the schema: identity is split
   across `leads`, `contacts`, `accounts` plus denormalised
   `customer_name/customer_email/customer_phone` copies on invoices,
   quotes, cases, POS orders, appointments, sales orders, recurring
   invoices and page-flow submissions. Customer 360 stitches this
   together at read time, partly by email string matching.
2. **Service-role is the real integration bus.** 117 references; most
   cross-app writes, public surfaces and consumers bypass RLS and rely
   on hand-written `.eq("org_id", …)` discipline. That discipline is
   generally present, but there is no test that proves it against a
   real database.
3. **Duplication is systemic**: two global searches with different
   coverage and different permission behaviour, two API-key auth
   implementations (one ignores read-only scope), 15 copies of the
   `ctx()` helper, parallel audit/event/timeline/notification logs,
   and invoice-number generation in at least four places.
4. **Several settings are recorded-only** (session timeout, IP
   allowlist, support hours, retention, feature flags, custom domain)
   — honestly labelled in the UI, but still `UI ONLY`.
5. **Go-live setup under-reports**: it probes only 23 of 36 migrations,
   hardcodes the core step green, and cannot distinguish "table
   missing" from "grants/RLS broken".
6. **QA is unit/fake-DB only.** No Playwright/Cypress, no DB
   integration test, no RLS test, no browser test. 24 of 66 test files
   assert on source text via `readFileSync`. The suite proves pure
   logic well and proves almost nothing about Postgres, PostgREST,
   auth cookies, or rendering.

## 2. Capability register (one status each)

### 2.1 Auth, workspaces, roles, permissions

| Capability | Status | Evidence |
|---|---|---|
| Email/password signup + login | IMPLEMENTED BUT PARTIAL | `src/components/auth-form.tsx` (`signUp`/`signInWithPassword`), `src/app/login/page.tsx`, `src/app/signup/page.tsx`; honeypot/timing via `src/lib/security.ts:looksLikeBot`, password policy `validatePassword` (≥10, letter+number) client-side only — server policy depends on Supabase Auth settings, unverifiable from repo; no auth-flow test |
| Magic-link (OTP) login | REQUIRES EXTERNAL PROVIDER | `auth-form.tsx` `signInWithOtp`; delivery is Supabase Auth mail, which is Resend only if custom SMTP is configured outside the repo |
| Google OAuth | REQUIRES EXTERNAL PROVIDER | `auth-form.tsx:googleSignIn` → `/auth/callback`; needs Google provider enabled in Supabase; failure path is a generic message |
| Auth callback / open-redirect guard | IMPLEMENTED AND VERIFIED | `src/app/auth/callback/route.ts` + `src/lib/redirect.ts:safeRedirectPath`; covered in `tests/unit.test.ts` / `tests/security-hardening.test.ts` |
| Forgot/reset password | IMPLEMENTED BUT PARTIAL | `src/app/forgot-password/page.tsx`, `src/app/reset-password/page.tsx`; anti-enumeration messages; no test; mail provider external |
| Session refresh + route protection | IMPLEMENTED BUT PARTIAL | `src/proxy.ts` (Next 16 proxy): refreshes cookie, bounces signed-out `/dashboard`+`/onboarding` to `/login?next=`, signed-in away from login/signup; matcher excludes `api`, so API routes self-authenticate; no test |
| MFA (TOTP enrol/verify/disable) | REQUIRES EXTERNAL PROVIDER | `src/components/mfa-card.tsx` via Supabase `auth.mfa.*`; no step-up enforcement at login in app code — enrolment exists, challenge-on-login is Supabase-side; no test |
| Workspace creation (atomic RPC + fallback) | IMPLEMENTED BUT PARTIAL | `src/app/onboarding/actions.ts:createWorkspace` → `create_org_with_owner` RPC (core + `20261215140000` dedupe/advisory lock), fallback two inserts; duplicate-submit guard (same name ≤10 min); seeds pipeline/stages/welcome workflow/subscription best-effort and swallows seed failures |
| Multi-workspace membership + switcher | IMPLEMENTED BUT PARTIAL | `src/lib/org.ts:getOrgContext/getUserOrgs` (cookie `yourbizz_org_id` honoured only if membership exists), `src/components/org-switcher.tsx`, `switchWorkspace` in `src/app/dashboard/actions.ts`; membership ordered by `created_at desc`, so default workspace is the newest, not the owned one; no test |
| Team invites (hashed token, expiry, email match, strict roles) | IMPLEMENTED BUT PARTIAL | `inviteRoleError` in `src/lib/org.ts` (never owner; only owner invites admin), seat check + token hash in `src/app/dashboard/actions.ts`, accept in `src/app/invite/actions.ts:acceptInvite` (service client, email match, revoked/expired checks, audit); already-accepted token skips the email-match check (cookie set, but `getOrgContext` still requires membership, so no access is granted); invite email needs Resend |
| Standard roles owner/admin/manager/rep/viewer | IMPLEMENTED BUT PARTIAL | DB check constraint (core migration), `canManage`/`canDelete` in `src/lib/org.ts`, scattered `viewerBlocked` checks (e.g. `src/app/dashboard/actions.ts:91`); enforcement is per-action and inconsistent — e.g. `loadSampleData` (`growth-actions.ts`) has no viewer check and RLS insert on owned tables is member-wide, so a viewer can load sample data |
| Custom roles (per-app none/view/edit) | IMPLEMENTED BUT PARTIAL | `custom_roles` table (`20261215170000`), create/assign in `src/app/dashboard/phase2-actions.ts:230,249`, UI `src/app/dashboard/team/page.tsx`; only 8 stored keys (crm, books, inventory, desk, projects, people, marketing, analytics) aliased to finer apps in `permissions.ts:APP_PERMISSION_ALIASES`; owner/admin bypass; **app-layer only — RLS knows nothing about custom roles**, so direct PostgREST access ignores them (team page admits this) |
| App permission checks for tools/search/360 | IMPLEMENTED AND VERIFIED | `src/lib/integration/permissions.ts:appAccess/canAccess/permissionError/minRoleError` (viewer read-only, custom role only narrows, payroll owner/admin, finance manager+); tested in `tests/cross-app.test.ts`, `tests/qa-custom-security.test.ts` |
| Nav-level permission hiding | IMPLEMENTED BUT PARTIAL | `src/app/dashboard/layout.tsx` `APP_BY_HREF` map hides nav for custom-role `none`, billing owner/admin, team hidden for viewer; hiding is not enforcement — direct URL access depends on each page/action checking |
| Login history | IMPLEMENTED BUT PARTIAL | `login_events` (`20261215190000`), `src/app/api/login-event/route.ts`, `src/components/login-ping.tsx`, shown in Settings; best-effort ping, not a security audit source |

### 2.2 Shared customer identity, Customer 360, search

| Capability | Status | Evidence |
|---|---|---|
| Canonical shared customer identity | MISSING | No `customers` table. Identity = `leads` + `contacts` + `accounts` (core migration) with `leads.converted_contact_id/converted_account_id`, `contacts.account_id`; every other app either FKs to contact/account or stores its own name/email/phone copy (see §3) |
| Lead→contact/account conversion with dedupe | IMPLEMENTED BUT PARTIAL | `convertLead` in `src/app/dashboard/actions.ts:213` (email/phone match reuses contact, rollback of created rows on failure, emits `contact.created`/`deal.created`); non-transactional multi-insert with manual compensation; no DB test |
| Customer 360 profile | IMPLEMENTED BUT PARTIAL | Pure assembly `src/lib/integration/customer360.ts:assembleCustomer360` (tested, `tests/cross-app.test.ts`) + fetch `fetchCustomer360` in `src/lib/integration/tool-service.ts:61` (permission-filtered sections, org-scoped) + card `src/components/customer-360.tsx` on lead/contact pages only (not account page); linkage falls back to `customer_email ilike` matching for invoices/cases and `deals.source = 'lead:<id>'` string convention for lead deals; caps 20 rows/section, timeline 50; no payments, WhatsApp, campaigns, projects, POS or page-flow sections |
| Global search | DUPLICATED | Two implementations: command palette API `src/app/api/search/route.ts` (10 entity types + custom records, permission-filtered) vs page `src/app/dashboard/search/page.tsx` (8 types incl. projects/employees, **no custom-role permission filtering** — RLS only, so a custom-role `books=none` user still sees invoices here); plus a third, customer-only search `searchCustomers` in `tool-service.ts` for Urbis. All are `ilike '%q%'` fan-out queries, limit 5–8 per type, no ranking, no full-text index use |
| Record timeline (activities) | IMPLEMENTED BUT PARTIAL | `activities` table with polymorphic `related_type/related_id` (no FK), written by actions and by the outbox `timeline` consumer with `[event:<id>]` marker dedupe (`src/lib/integration/events.ts:runConsumer`); parallel `notes` table for the same related records |

### 2.3 Events, outbox, webhooks, API

| Capability | Status | Evidence |
|---|---|---|
| Domain event vocabulary + payload minimisation | IMPLEMENTED AND VERIFIED | `src/lib/integration/events-core.ts`: ~60 event types in `EVENT_DEFS`, `minimizePayload` strips secret-looking keys, caps keys/strings; `tests/cross-app.test.ts`, `tests/integration-matrix.test.ts`, `tests/qa-performance.test.ts` |
| Outbox delivery (claim, retry, backoff, dead-letter) | IMPLEMENTED AND VERIFIED | `src/lib/integration/events.ts:emitEvent/emitAndProcess/processOutbox`; atomic claim on (status, locked_at), stale-lock reclaim (10 min), backoff 1m→1h, max 5 attempts, `event_consumer_runs` log; fake-DB tests incl. query-count test (30 rows = 63 queries). Live Postgres behaviour untested |
| Event producers coverage | IMPLEMENTED BUT PARTIAL | `emitSafe` (`src/lib/integration/emit.ts`) called from ~38 sites; many mutations still emit nothing or only audit; ~35 event types have `consumers: []` (audit-row only); pre-migration/no-service-key fallback silently degrades to inline `fireWorkflows` or nothing |
| Workflow (Automation) consumer | IMPLEMENTED BUT PARTIAL | `fireWorkflows` in `src/lib/workflows.ts` (1,780 lines): conditions, delays, approvals, loop guard, claim-first dedupe on `(event_id, workflow_id)` (`20261222100000`); 23 live triggers in `WORKFLOW_TRIGGERS`; action failures surface as run-log strings, not user-visible errors |
| Outbound webhooks (signed, retried via outbox) | IMPLEMENTED BUT PARTIAL | `src/lib/outbound-webhooks.ts:fireOutboundWebhooks` — HMAC-SHA256 `X-YourBizz-Signature`, `X-YourBizz-Event-Id` dedupe, SSRF guard `isPublicHttpsUrl`, 5 s timeout, no redirect follow, `webhook_deliveries` log; only 4 subscribable events (`lead.created`, `form.submitted`, `deal.won`, `invoice.paid`); **the signing secret is generated server-side and never shown in Settings** (`phase-actions.ts:createOutboundWebhook`, settings list shows url/event only), so receivers cannot verify signatures |
| Public API v1 | IMPLEMENTED BUT PARTIAL | 4 resources only: `src/app/api/v1/{leads,contacts,deals,invoices}/route.ts` (GET list latest 100, no pagination/filter/get-by-id; POST leads/contacts/deals, no invoice write); docs page `src/app/docs/api/page.tsx` omits POST contacts/deals; in-memory rate limit 120/min/IP |
| API keys (hashed, revocable, scoped) | DUPLICATED | Shared `src/lib/api-auth.ts:authenticateApiKey` (scope-aware) used by contacts/deals/invoices, but `src/app/api/v1/leads/route.ts` carries its own copy that **ignores `scope`** — a read-only key can POST leads. Scope itself is unreachable: `createApiKey` (`phase-actions.ts:366`) never sets it and Settings has no scope selector, so every key is `write` (column default, `20261215210000`). Plaintext key is returned via redirect URL query param (`/dashboard/settings?api_key=…`) — leaks into browser history/logs |
| Inbound lead webhook | IMPLEMENTED BUT PARTIAL | `src/app/api/inbound/lead/route.ts`: single global `INBOUND_LEAD_SECRET` (timing-safe compare) + caller-supplied `org_id` in payload — one leaked secret writes into any workspace; emits `lead.created` with inline fallback; also writes the otherwise-unused `automation_runs` table |
| Inbound email-to-record | IMPLEMENTED BUT PARTIAL | `src/app/api/inbound/email/route.ts`: global secret, non-constant-time compare (`!==`), rate-limited, fails closed when unset |
| Workflow webhook trigger (inbound) | IMPLEMENTED BUT PARTIAL | `src/app/api/hooks/workflow/[id]/route.ts`: per-workflow secret hash + timing-safe compare, service client |
| Razorpay webhook | REQUIRES EXTERNAL PROVIDER | `src/app/api/webhooks/razorpay/route.ts`: HMAC verify, fail-closed 503 without secret, idempotent activation via `payments.razorpay_payment_id` unique + `20261223180000` RPCs; unproven live until keys/webhook configured |
| WhatsApp webhook + send | REQUIRES EXTERNAL PROVIDER | `src/app/api/webhooks/whatsapp/route.ts` (verify token + `META_APP_SECRET` HMAC, fail-closed), `src/lib/whatsapp.ts:sendWhatsApp` — one global Meta credential for all workspaces, no per-workspace number; unconfigured send returns `whatsapp_not_configured` and message stays queued |

### 2.4 Notifications, audit, settings, setup, landing, onboarding

| Capability | Status | Evidence |
|---|---|---|
| In-app notifications | IMPLEMENTED BUT PARTIAL | `notifications` table (own-rows RLS), page `src/app/dashboard/notifications/page.tsx` (latest 50, mark-all-read in `suite-actions.ts`), unread badge in layout; producers are ad-hoc inserts (forms, cron, workflows, page-flows) with no shared notify service, no per-user preferences, no realtime/push, clicking a notification does not mark it read |
| Transactional email | REQUIRES EXTERNAL PROVIDER | `src/lib/email.ts` (Resend), identity resolution `src/lib/email-identity.ts`, `email_logs` claim-before-send in cron; auth mail is Resend only if Supabase custom SMTP is set outside the repo |
| Audit log | IMPLEMENTED BUT PARTIAL | `audit_events` + `src/lib/audit.ts:logAudit` (redaction via `hardening.ts:redactAuditDetail`), service-role writes only, member read, Settings shows latest 200 + CSV export; coverage is selective (suite/growth/invite/tool paths; many batch/depth actions never audit), writes are best-effort and swallowed (`auditSafe`), so "append-only audit trail" (landing) overstates completeness; no update/delete policy for app users, but service role can do anything |
| Settings (workspace/profile/pipeline/custom fields/branding/assignment) | IMPLEMENTED BUT PARTIAL | `src/app/dashboard/settings/page.tsx` (689 lines, ~20 cards) backed by actions scattered across `actions.ts`, `suite-actions.ts`, `growth-actions.ts`, `phase-actions.ts`, `phase2/3-actions.ts`, `batch-actions.ts`…`batch4-actions.ts`; several cards visible to roles that cannot save them (error on submit rather than hidden) |
| Session timeout + IP allowlist | UI ONLY | Settings card + `updateSecuritySettings` (`batch2-actions.ts:288`) store values on `organizations`; UI and success message honestly say "recorded only — not enforced yet"; nothing reads them in `proxy.ts` or elsewhere |
| Platform controls (support hours, retention, feature flags) | UI ONLY | `updatePlatformSettings` (`batch3-actions.ts:401`); stored, never applied; labelled as such in UI |
| Custom domain | UI ONLY | `updateCustomDomain` stores `organizations.custom_domain`; no routing/hostname resolution in `proxy.ts`, no verification; instructions tell the user to configure Vercel manually |
| Data retention / archive old records | IMPLEMENTED BUT PARTIAL | `archiveOldRecords` in `phase3-actions.ts` (manual action from Settings); the retention-months setting above does not drive it automatically |
| Export everything (JSON) | IMPLEMENTED BUT PARTIAL | `src/app/api/export-all/route.ts`: owner/admin only, but only 16 of 150 tables, silent `limit(5000)` per table, per-table errors swallowed to `[]` — a truncated/failed export looks identical to a complete one; Settings claims "Export everything… never locked in" |
| CSV/accountant exports | IMPLEMENTED BUT PARTIAL | `src/app/api/export/route.ts`: 13 entities + Tally XML + e-invoice JSON, limit 10,000; `hsn` export queries `invoice_items` with `.eq("org_id", …)` and `.order("created_at")` — neither column exists on `invoice_items` (core + `20261215200000` add only `gst_rate`), so that export always errors |
| Go-live setup wizard | IMPLEMENTED BUT PARTIAL | `src/app/dashboard/setup/page.tsx`: real table/column probes + env checks, but core step hardcoded `ok: true`, only 23/36 migrations probed (missing incl. `20261219200000` page-flows, `20261222100000`–`22140000`, `20261223170000` RLS hardening, `20261223180000` billing), probe via member client cannot distinguish missing table vs missing grants vs RLS denial, no probe for service key/SMTP/redirect URLs |
| Landing page | IMPLEMENTED BUT PARTIAL | `src/app/page.tsx`: plans/apps from single sources (`src/lib/plans.ts`, `src/lib/apps.ts`), approved testimonials only; claims exceed platform reality — "one shared customer record", "every table carries RLS… only ever read its own rows" (anon-readable `pages`/`page_redirects`/`status_checks`/`roadmap_items` and `org_id is null` policies exist), "logins… written to an audit log" (login events are a separate best-effort table) |
| Onboarding (workspace naming → seeded dashboard) | IMPLEMENTED BUT PARTIAL | `src/app/onboarding/page.tsx` single-field form; dashboard checklist + sample data (`loadSampleData`, sample rows are real rows with `sample.example` emails, no sample-delete); no industry/template choice, no invite/import step in the flow itself |
| Health endpoint | IMPLEMENTED BUT PARTIAL | `src/app/api/health/route.ts`: env-presence booleans only, always `status:"ok"` even if Supabase is unreachable; public, no auth |
| Status page | IMPLEMENTED BUT PARTIAL | `src/app/status/page.tsx` + `status_checks`/`incidents`; cron inserts a heartbeat row; incidents are manually posted from Settings — not monitoring |

### 2.5 Plans, limits, billing

| Capability | Status | Evidence |
|---|---|---|
| Plan catalogue (single source of truth) | IMPLEMENTED AND VERIFIED | `src/lib/plans.ts:PLANS/effectivePlanId/trialDaysLeft/annualPricePaise`; landing, billing, checkout and limit checks all read it; unit-tested |
| 14-day Growth trial | IMPLEMENTED BUT PARTIAL | `organizations.trial_ends_at` default + `effectivePlanId` grants Growth limits to free workspaces in trial; downgrade on expiry handled in cron; trial is per-workspace-creation, so creating a new workspace restarts it |
| Seat limit | IMPLEMENTED BUT PARTIAL | Checked only at invite time (`actions.ts`, members + pending invites vs `plan.seats`); invite acceptance does not re-check; no check on workspace creation |
| Record limit (leads+contacts) | IMPLEMENTED BUT PARTIAL | Checked only on CSV import (`growth-actions.ts:158`); manual create, API create, form submission, Urbis create and lead conversion bypass it entirely |
| Form limit | IMPLEMENTED BUT PARTIAL | Checked in `createWebForm` (`suite-actions.ts:524`) and Pages embed (`pages/embed-actions.ts:144`); other form-creation paths (Urbis/Studio) must be checked individually — not a shared guard |
| Workflow limit | MISSING | `plans.ts` defines `workflows` per plan and landing/billing advertise it, but no creation path (`createWorkflow`, builder, recipes, Urbis) counts existing workflows against it |
| Urbis daily quota | IMPLEMENTED AND VERIFIED | `src/lib/hardening.ts:URBIS_DAILY_LIMITS/quotaDecision`, `src/lib/urbis-quota.ts`; `tests/qa-urbis-quota.test.ts` (18 tests) |
| Billing checkout + activation | REQUIRES EXTERNAL PROVIDER | `src/app/api/billing/{order,subscribe,verify}/route.ts`, `src/lib/billing-core.ts` (signature/amount/plan validation, atomic activation RPC `20261223180000`), `guard_organization_billing` trigger stops browser plan changes; `tests/qa-billing.test.ts` with fake DB; live money path needs Razorpay keys + webhook |
| Plan feature gating (apps per plan) | MISSING | Plans advertise app bundles ("Books…", "WhatsApp + automation") but no code gates app access by plan; only seats/records/forms/Urbis quota differ. A free workspace after trial keeps every app |

### 2.6 Security and performance architecture

| Capability | Status | Evidence |
|---|---|---|
| RLS tenant isolation | IMPLEMENTED BUT PARTIAL | Loop-generated policies in every migration; core pattern: owned tables select/insert member, update editor-or-owner, delete editor; managed tables editor-write; billing/security owner-admin read, service write; storage bucket `org-files` path-prefix policies. Weak spots: `org_id is null` select/insert clauses in `20261215210000`/`20261215220000` (inert where `org_id` is `NOT NULL`, live for nullable tables like `exit_surveys`/`incidents`); custom-role and custom-module field restrictions partly app-layer (hardening migration admits restricted `values` keys are readable via direct PostgREST); **no test runs against Postgres**, so policy correctness is unproven |
| Table grants | IMPLEMENTED BUT PARTIAL | Pattern `revoke anon / grant authenticated CRUD / grant service_role all` repeated per migration; history shows it being missed (`20261218200000_grants_fix.sql` for Dec-18 tables → PostgREST 42501); anon select granted on `pages`, `page_redirects`, `status_checks`, `roadmap_items`; no automated grant/RLS coverage check in CI |
| Service-role usage | IMPLEMENTED BUT PARTIAL | `createServiceClient` (`src/lib/supabase/server.ts`, throws with actionable message if key missing); 117 references incl. dashboard actions, public pages, landing testimonials, cron, webhooks; each call site must hand-scope `org_id` — generally done, never DB-tested; several public pages (`/p`, `/f`, `/portal`, `/quote`, `/rate`, `/kb`, `/widget`) depend on token/slug checks in app code |
| Security headers / CSP | IMPLEMENTED BUT PARTIAL | `next.config.ts`: CSP, HSTS, frame options, COOP, permissions policy; embed routes `/f/*`, `/widget/*` get `frame-ancestors *`; CSP still allows `unsafe-inline` scripts/styles and `img-src https:` |
| Rate limiting | IMPLEMENTED BUT PARTIAL | `src/lib/rate-limit.ts`: in-memory per-instance buckets (honestly documented), IP-keyed for public/API, actor-keyed for Urbis/tools (`hardening.ts:RATE_BUDGETS`); resets on cold start, not shared across Vercel instances, bucket map clears wholesale at 10k entries |
| SSRF / upload / secret-redaction guards | IMPLEMENTED AND VERIFIED | `src/lib/hardening.ts:isPublicHttpsUrl/unsafeUrlReason/uploadCheck/redactAuditDetail`; DNS-rebinding explicitly not excluded; `tests/security-hardening.test.ts` (22 tests) |
| Honeypot anti-bot | IMPLEMENTED AND VERIFIED | `src/lib/security.ts:looksLikeBot` + `src/components/honeypot.tsx` on auth/public forms; fake-success for bots; unit-tested |
| Cron daily engine | IMPLEMENTED BUT PARTIAL | `src/app/api/cron/daily/route.ts` (905 lines, `vercel.json` daily 03:30 UTC): outbox sweep, delayed workflows, sequences, reminders, SLA, downgrades, dunning, weekly reports, overdue events; `CRON_SECRET` optional — **if unset, the endpoint is unauthenticated**; bounded limits per section (50–2,000) mean large tenants silently get partial processing; send-once via `email_logs` claim rows |
| Performance architecture | IMPLEMENTED BUT PARTIAL | Server Components + `Promise.all` fan-out, React `cache()` on org context, head-count queries, list pagination components; counterweights: 138 `select("*")` sites, in-app aggregation over `limit(5000)` row sets (dashboard, reports, modules, pages), search = 10 parallel `ilike` scans, settings page = 17 queries, no `unstable_cache`/ISR for dashboard, perf budget is only total client JS ≤8 MB (`scripts/perf-budget.mjs`) |
| Observability / error reporting | IMPLEMENTED BUT PARTIAL | `src/components/error-reporter.tsx` + `src/app/api/client-error/route.ts`, `security_events` table; no APM/tracing/alerting integration in repo; outbox dead-letters and webhook failures have no operator UI |

## 3. (a) Canonical data ownership map

Tenant key: `organizations.id`, referenced as `org_id` on nearly every
table. `profiles` is the global user identity (1:1 `auth.users`);
`organization_members` is the only user↔workspace link, with role and
optional `custom_role_id`.

| Entity | Canonical owner (table / app) | Referenced by (FK) | Copies / parallel stores |
|---|---|---|---|
| User | `profiles` (Platform/Auth) | `organization_members`, `owner_id` everywhere, `employees.profile_id` (nullable) | `employees` duplicates name/email/phone for staff who may not be users; `login_events.email` |
| Workspace | `organizations` (Platform) | `org_id` on ~140 tables | `subscriptions.plan` duplicates `organizations.plan` (kept in sync by billing code/RPC); `organizations.settings` jsonb + many bolted-on columns (brand, domain, security, platform) |
| Customer (person) | **none** — split `leads` / `contacts` (CRM) | deals, quotes, invoices, cases, projects via contact; campaign/sequence members via lead or contact | `invoices.customer_name/email`, `quotes.customer_name/email` (`20261215190000`), `cases.customer_email`, `pos_orders.customer_name/phone/email` + `contact_id` (`20261219200000`), `appointments` name/phone/email + `contact_id`, `sales_orders`, `recurring_invoices`, `page_flow_submissions`, `form_submissions` name/email/phone + `lead_id` |
| Customer (company) | `accounts` (CRM) | `contacts.account_id`, deals/quotes/invoices/cases/projects `account_id` | `leads.company` free text; account name copied into invoice `customer_name` at creation (`quote-invoice.ts`) and never refreshed |
| Deal | `deals` (CRM) | `quotes.deal_id`, `deal_items.deal_id` | `deals.stage` is a name string, not FK to `deal_stages`; lead-origin deals encoded as `deals.source='lead:<id>'`; `pipelines` + `deal_stages.pipeline_id` added later (`20261216170000`) |
| Quote | `quotes` + `quote_items` (Quotes) | `invoices.quote_id`, `sales_orders.quote_id` | `quotes.total_paise` denormalised; accept token hash on quote |
| Invoice | `invoices` + `invoice_items` (Books) | `credit_notes`, `invoice_payments`, `instalments`, `pos_orders.invoice_id` | Totals denormalised on header; `recurring_invoices` is a template copy; invoice number generated by count+1 in ≥4 places (suite-actions, batch2, quote-invoice, page-flows/order) + timestamp variant in Urbis — race-prone, unique `(org_id, number)` is the only guard |
| Product / stock | `products` (Inventory) | quote/invoice/deal items `product_id` (nullable, description+price copied onto line), `warehouse_stock`, `stock_adjustments/transfers`, `price_tiers`, `bundle_items`, `serial_units` | `products.stock_quantity` denormalised vs `warehouse_stock` per-warehouse quantities — two stock truths; `price_history` and `loyalty_points` tables have no `from()` reference in `src/` |
| Ticket | `cases` + `case_messages` (Desk) | activities/notes polymorphic | `cases.customer_email` copy; satisfaction/tags on case |
| Employee | `employees` (People) | `leave_requests`, `attendance`, `payslips`, `shifts`, `assets`, `expense_claims` | Not linked to membership by default (`profile_id` nullable); payroll in `payroll_runs`/`payslips` |
| Project / task | `projects` / `tasks` (Projects/CRM) | `project_milestones/checklist`, `time_entries`, `tasks.project_id` | Tasks double as CRM follow-ups via polymorphic `related_type/related_id`; `builder_projects` is a different "project" (Pages/Urbis) sharing the word |
| Workflow | `workflows` + `workflow_runs` + `workflow_delayed_runs` (Automation) | runs FK workflow | `automation_runs` parallel log (written only by inbound-lead); `sequences`/`sequence_steps`/`sequence_enrollments` is a second, email-only automation engine; `scheduled_messages` a third send-later store |
| Form | `web_forms` + `form_versions` + `form_submissions` (Forms) | submissions FK form + lead | Page-embedded forms and page-flow forms (`page_flow_submissions`) are parallel submission stores; form definition also lives in Pages block JSON |
| Page / website | `pages` (Pages) | `builder_projects.page_id`, `page_flow_*`, `page_redirects` | Draft/published block JSON on `pages`; builder thread/message/version tables duplicate edit history; `ai_actions`/`ai_patterns` vs `tool_runs` vs `builder_runs` — three AI execution logs |
| Custom app data | `custom_modules` + `custom_records` (Custom apps/CRM) | records FK module, optional contact/account | `vertical_records` is a parallel generic-record store; custom record `values` jsonb has no schema-level typing |
| Campaign / audience | `campaigns` + `campaign_members` (Campaigns) | members FK lead/contact | `audience_segments`, `email_suppressions`, `do_not_contact` flags on leads/contacts — three suppression representations |
| Conversation | `whatsapp_conversations` + `whatsapp_messages` (WhatsApp) | conversation FK contact | `email_logs` is the email equivalent; neither joins Customer 360 |
| Money (platform) | `subscriptions` + `payments` (Billing) | org | Plan duplicated on `organizations`; `trial_coupons`, `affiliate_payouts`, `referrals` adjacent |
| Event / audit / notify | `domain_events`+`event_outbox`+`event_consumer_runs`; `audit_events`; `notifications`; `activities`; `email_logs`; `webhook_deliveries`; `workflow_runs` | — | Seven overlapping "what happened" logs with different writers, retention and visibility; no single timeline source |

Ownership verdict: FK discipline inside the core (CRM→Quotes→Books→
Desk→Projects) is good; identity and stock have two truths each;
generic-record, automation and AI-log concepts each have 2–3 parallel
stores. Any cross-app feature must decide which copy it reads.

## 4. (b) Integration dependency list (diagram-ready)

Notation: `Source → event/mechanism → Consumer`. "Idempotency" and
"Failure" describe what actually happens in code.

| # | Source → mechanism → Consumer | Idempotency | Failure handling |
|---|---|---|---|
| 1 | Any server action → `emitSafe` → `domain_events`+`event_outbox` → `processOutbox` (inline, limit 20) | Optional `idempotency_key` unique per org; duplicate emit reuses event, outbox upsert ignore-duplicates | Emit returns null pre-migration/no key; caller falls back to inline `fireWorkflows` or drops the event silently |
| 2 | Outbox → `workflows` consumer → `fireWorkflows` (Automation actions: task/email/WhatsApp/case/deal/invoice/project/notify/webhook_post/update_field/delay/approval) | Claim-first `(event_id, workflow_id)`; loop guard depth ≤3 | Throw → outbox retry/backoff/dead-letter (5 attempts); per-action failures logged as strings in run detail |
| 3 | Outbox → `outbound_webhooks` consumer → customer HTTPS endpoint (4 event types) | Receiver dedupes on `X-YourBizz-Event-Id`; HMAC signature (secret never disclosed to workspace — see §2.3) | Any failed delivery throws → whole consumer retries, already-delivered receivers get duplicates |
| 4 | Outbox → `timeline` consumer → `activities` note | `[event:<id>]` marker pre-check | Insert error → retry; target resolution by aggregate or `*_id` payload keys |
| 5 | Public form `/f/[slug]`, widget → service client → `form_submissions` + lead/contact + notifications + `form.submitted` event | Honeypot/timing/rate-limit; submission dedupe in form layer | Partial writes possible (submission stored, lead/email failed) — surfaced in form-flow code paths, not transactional |
| 6 | Pages public flows (`src/lib/page-flows/*`) → orders/reservations/enquiries/support → POS/appointments/cases/leads + email + notifications + domain events | `pos_orders.idempotency_key`, `appointments.idempotency_key` unique per org (`20261219200000`) | Best-effort email/notify; QA cleanup code exists in `page-flows/qa.ts` |
| 7 | Quote → `createInvoiceFromQuote` → invoice + items, quote marked accepted | Existing invoice by `quote_id` returned (check-then-insert, no unique constraint → race can duplicate) | Item insert and quote update errors swallowed — invoice can exist without items while caller reports success |
| 8 | Lead conversion → contact/account/deal + events | Converted-status guard + email/phone dedupe | Manual rollback of created rows on failure |
| 9 | CSV import → leads/contacts/accounts + capped events (`IMPORT_EVENT_CAP=100`) | Email dedupe within file + existing | Banner must disclose cap; record-limit check only here |
| 10 | Public API POST → leads/contacts/deals + `*.created` event | None (no client idempotency key); event key derived from new row id | Event failure → inline workflow fallback (leads/deals), none for contacts |
| 11 | Inbound lead/email webhooks → lead/activity + event | None | Global secret; org from payload (lead) |
| 12 | Razorpay checkout verify + webhook → `payments` ledger → plan activation RPC → `organizations.plan`/`subscriptions` | Unique `razorpay_payment_id`; atomic RPC `20261223180000` | Webhook 503 without secret so Razorpay retries; verify/webhook race converges on ledger |
| 13 | Razorpay payment-link → invoice paid → `invoice.paid` event | Classified in `billing-core.ts` | Emit best-effort after payment recorded |
| 14 | WhatsApp inbound webhook → conversation/message (+ auto-reply) | Provider message id stored | Fail-closed without `META_APP_SECRET`; single global number |
| 15 | Cron daily → sequences, reminders, SLA, downgrades, dunning, recurring invoices/expenses, scheduled messages, overdue/leave events, outbox sweep | `email_logs` claim rows (send-once), schedule event keys per record per IST day, atomic delayed-run claim | Per-section limits truncate silently; unauthenticated if `CRON_SECRET` unset; summary JSON only |
| 16 | Urbis tools → `tool_runs` proposal (hash+expiry+single-use) → handler → verify row → event + audit | Proposal claim `proposed→executing`; idempotency key on proposal | Permission re-checked at execute; pre-migration proposal insert fails closed with migration message |
| 17 | Customer 360 / search / insights → read fan-out across CRM/Books/Desk/Forms/custom | n/a (read) | Missing tables degrade to empty sections; email-string matching can merge strangers or miss matches |
| 18 | Export-all / CSV export → JSON/CSV download | n/a | Silent truncation at 5,000/10,000 rows; errors → empty table in bundle |
| 19 | Invite accept → membership + personal workspace + audit | Already-member and already-accepted short-circuits | Personal-workspace creation best-effort, swallowed |
| 20 | Storage `org-files` → record files / employee docs | Path prefix = org id, RLS on `storage.objects` | Upload allowlist app-side (`uploadCheck`); bucket policies only as good as core migration |

Diagram shape: producers (actions, public surfaces, API, webhooks,
cron, Urbis) → [service-role writes + optional outbox] → consumers
(workflows, outbound webhooks, timeline) and direct readers (360,
search, reports). The outbox is the only durable, retrying edge;
every other edge is synchronous best-effort.

## 5. (c) Duplicate implementations register

| # | Duplication | Evidence | Risk |
|---|---|---|---|
| D1 | Global search ×3 | `api/search/route.ts` vs `dashboard/search/page.tsx` vs `tool-service.ts:searchCustomers` | Different entity coverage and permission filtering; custom-role leak via search page |
| D2 | API-key auth ×2 | `lib/api-auth.ts` vs copy in `api/v1/leads/route.ts` | Read-only scope bypass on lead creation |
| D3 | `ctx()` org guard ×15 | Identical helper in 15 dashboard action files | Fixes (e.g. viewer/custom-role check) must be applied 15 times; they haven't been uniformly |
| D4 | Audit helpers ×3+ | `logAudit` direct, `auditSafe` in growth-actions, `auditSafe` in suite-actions, `afterMutationSafe` in actions | Inconsistent coverage and error swallowing |
| D5 | Event-or-inline fallback reimplemented per caller | `emitDomainOrFire` (actions), inline copies in api/v1, inbound, f/actions, p/actions, custom-apps/service | Double-fire or no-fire depends on each copy's correctness |
| D6 | Invoice numbering ×5 | count+1 in suite/batch2/quote-invoice/page-flows; timestamp in Urbis | Collisions under concurrency; non-sequential GST numbering |
| D7 | Automation engines ×3 | `workflows`, `sequences`, `scheduled_messages` (+ `automation_runs` log) | Same "send later / react" job in three places with different dedupe |
| D8 | AI execution logs ×3 | `ai_actions`, `tool_runs`, `builder_runs` (+ `builder_messages`) | Quota/audit must sum across stores (`urbis-quota.ts` does) |
| D9 | Generic records ×2 | `custom_records` vs `vertical_records` | Search/360/automation see only one |
| D10 | Suppression ×3 | `email_suppressions`, `do_not_contact` flags, unsubscribe tokens | A contact suppressed in one path may be mailed in another unless every sender checks all (`do-not-contact.ts` exists for this) |
| D11 | Stock truth ×2 | `products.stock_quantity` vs `warehouse_stock` | POS/inventory/page-flow reads can disagree |
| D12 | Plan truth ×2 | `organizations.plan` vs `subscriptions.plan` | Drift if any path updates one only; billing guard trigger covers browser, not service-role bugs |
| D13 | Nav permission map vs permission aliases | `layout.tsx:APP_BY_HREF` vs `permissions.ts:APP_PERMISSION_ALIASES` (comment says "mirrors") | Manual mirror; already different key sets |
| D14 | Settings actions scattered | Settings page imports from 9 action files (batch/phase/depth naming) | No single settings service; role checks vary per card |
| D15 | Customer copies | §3 customer row | Stale name/email on financial documents; 360 email matching |
| D16 | Search/list filtering | `list-enhance.ts` client filtering of already-fetched rows vs server `ilike` search | Counts/pagination semantics differ per screen |

## 6. (d) Hardcoded / mock / placeholder / misleading-success findings

Honest labelling exists in several places (recorded-only settings,
pre-migration messages, import event cap). The findings below are
where a user can still be misled:

1. **Export everything that isn't.** Settings: "Export everything…
   Your data is never locked in." Reality: 16/150 tables, 5,000-row
   silent cap, errors rendered as empty arrays
   (`src/app/api/export-all/route.ts`).
2. **Read-only API keys that cannot be created and wouldn't be
   honoured.** Settings text claims scope support; no UI to set it;
   leads endpoint ignores it (§2.3).
3. **Webhook signatures the receiver cannot verify.** Secret generated
   and stored, never displayed (§2.3). Docs tell receivers to verify.
4. **API key in URL.** `redirect('/dashboard/settings?api_key=…')`
   puts a live credential in history/logs/analytics
   (`phase-actions.ts:378`). Same pattern for portal token.
5. **Go-live green that isn't.** Core step hardcoded ok; 13 migrations
   unprobed incl. RLS-hardening and billing-atomic; probe cannot tell
   grants failure from absence (`setup/page.tsx`).
6. **Health always ok.** `/api/health` returns `status:"ok"` without
   touching Supabase/Resend/Razorpay (`api/health/route.ts`).
7. **Landing absolutes.** "One shared customer record", "every table
   RLS… only ever read its own rows", "logins… audit log app users
   cannot edit" — each qualified or contradicted in §2/§3.
8. **Plan advertising without gating.** Workflow limits and per-plan
   app bundles are sold but not enforced (§2.5).
9. **Sample data is real data.** `loadSampleData` inserts
   `sample.example` leads/contact/deal/task/case into the live
   workspace with no flag and no removal path; it also has no viewer
   check. (Names are prefixed "Sample:" — partial honesty.)
10. **Quote→invoice partial success.** Item-insert/quote-update
    failures swallowed; success returned (`quote-invoice.ts`).
11. **Cron partial processing.** Per-section limits (50–2,000) with no
    continuation; summary counts look like completion
    (`api/cron/daily/route.ts`).
12. **Search completeness.** Palette/page search silently cap at
    5–8 per type with no "more results" signal; page search omits
    quotes/tasks/products/forms/custom records that palette includes.
13. **Notification click doesn't mark read**; unread count only
    clears via mark-all (`notifications/page.tsx`).
14. **Custom domain / session / IP / flags** — `UI ONLY` but labelled;
    listed here so nobody re-claims them as features.
15. **Hardcoded tax/terms in shared service.** Quote→invoice hardcodes
    18% GST and 14-day due date regardless of product/workspace
    settings (`quote-invoice.ts:79-105`).
16. **Test-count theatre risk.** 4,267 passing tests include many
    source-string assertions and fake-DB tests; quoting the count as
    platform proof would mislead (see §9).

No mock/fake success was found in the outbox, billing validation, or
permission cores — those fail closed or report failure explicitly,
which is the right pattern and should be copied.

## 7. (e) Migration inventory and code-vs-schema expectations

36 files, additive/idempotent style (`if not exists`, `drop policy if
exists`), never-edit-existing convention stated in setup page and
migration headers. Totals: 150 tables; 162 literal policies + loop
policies; 17 `security definer` functions; storage bucket + policies
in core.

| Migration | Adds (tables) | Platform relevance |
|---|---|---|
| `20261215000000_yourbizz_core` | 36 (orgs, profiles, members, CRM, quotes, books, campaigns, cases, forms, people, workflows, audit, notifications, billing, invites) | Tenant model, RLS pattern, storage, billing guard trigger |
| `20261215130000_backfill_profiles` | — | Profile trigger fix |
| `20261215140000_workspace_dedupe` | — | `create_org_with_owner` advisory lock |
| `20261215150000_growth_batches` | 6 (saved views, sequences…) | Second automation engine |
| `20261215160000_phases` | 9 (api_keys, outbound_webhooks…) | Public API/webhooks foundation |
| `20261215170000_phases6_10` | 8 (custom_roles, approvals, portal_tokens…) + trigram indexes | Custom roles; search indexes exist but search doesn't use trigram |
| `20261215180000_phases11_15` | 2 (user_prefs, feedback) | Settings prefs |
| `20261215190000_batches_a_d` | 1 (login_events) + quote/case customer copies, custom_domain | Identity copies begin |
| `20261215200000_batches_e_n` | 7 (suppliers, sales_orders, status_checks, roadmap, trial_coupons) | Anon-readable tables; service-only coupons |
| `20261215210000_groups_1_10` | 17 + api_keys.scope | `org_id is null` policy pattern |
| `20261215220000_groups_200` | 12 (automation_runs, incidents…) | Parallel automation log |
| `20261215230000_groups_500` | 10 (appointments, pos_sales, vertical_records…) | Parallel generic records |
| `20261215240000_forms_depth` | — (columns) | — |
| `20261216170000_crm_depth` | 4 (pipelines, custom_modules/records, territories) | Custom apps foundation |
| `20261216190000_desk_depth` | 5 | Desk settings |
| `20261216210000_depth_batch2` | 8 | Warehouses (second stock truth) |
| `20261216230000_depth_batch3` | 8 (payroll, pos_orders, workflow_delayed_runs) | Delayed automation |
| `20261218150000_checklist_state` | 1 | Grants later fixed separately |
| `20261218180000_urbis_ai_pages` | 3 (ai_actions, ai_patterns, pages) | AI log #1 |
| `20261218190000_pages_pro` | — + `increment_page_view` anon execute | Public page counters |
| `20261218200000_grants_fix` | — | Proof grants get missed; setup page does not probe it |
| `20261218210000_pages_canvas` | — (columns) + anon pages select | Public rendering |
| `20261219140000_builder_projects` | 5 | AI log #2 / builder history |
| `20261219150000_forms_versions` | 1 | Form versioning |
| `20261219160000_cross_app_events` | 4 (domain_events, event_outbox, event_consumer_runs, tool_runs) | **Platform keystone**: outbox + tool proposals; code degrades to inline without it |
| `20261219170000_custom_apps` | — (columns/grants) | Custom app lifecycle |
| `20261219180000_urbis_do_insights` | — (columns) | PO drafts |
| `20261219200000_page_flows` | 2 + pos/appointment contact FKs + idempotency keys | Public-flow integration; **not probed by setup** |
| `20261221200000_pages_theme_widen` | — | Constraint widening |
| `20261222100000_workflow_triggers_widen` | — + workflow claim dedupe | Outbox workflow idempotency; not probed |
| `20261222110000_custom_record_deleted_trigger` | — | Not probed |
| `20261222120000_workflow_run_waiting` | — | Not probed |
| `20261222130000_overdue_triggers` | — | Cron event producers; not probed |
| `20261222140000_page_redirects` | 1 + anon select | Not probed |
| `20261223170000_custom_apps_rls_hardening` | — policies/functions/trigger | Security-critical; not probed; admits field-level leak via PostgREST |
| `20261223180000_billing_atomic_activation` | — RPCs | Money path; not probed |

Code-vs-schema posture: ~77 `pre-migration` degradation sites. The
pattern is consistent — try new column/table, fall back, never crash —
which keeps old databases usable but means **the same build behaves
differently per workspace depending on which pastes were run**, with
failures mostly silent (empty sections, inline fallbacks, skipped
audit). There is no schema-version table, no migration ledger, and no
startup check; Go-live setup is the only detector and it is
incomplete (§6.5). Capabilities that silently vanish without their
migration: outbox/webhook retry/timeline (191600), tool proposals
(191600), custom-role assignment (151700), page-flow idempotency
(192000), workflow claim dedupe (221000), custom-record RLS hardening
(231700), atomic billing (231800).

## 8. Performance architecture (detail)

- Rendering: Next 16 App Router, Server Components, `proxy.ts` session
  refresh on every page request (one Supabase auth call per request),
  dashboard layout adds org context (React-`cache()`d) + unread count
  + profile on every dashboard page.
- Data: PostgREST fan-out with `Promise.all`; head-counts for stats;
  but aggregation is done in Node over capped row sets
  (`limit(5000)` deals/reports/modules/pages, `limit(1000)`
  activities/team/projects) — results silently truncate at scale and
  cost grows linearly with tenant size.
- Search: 10 parallel `ilike '%q%'` queries per keystroke-driven
  palette call (no debounce visible in `command-palette.tsx`, no
  cache), plus a 300-row custom-record scan filtered in memory.
  Trigram indexes from `20261215170000` are not obviously matched to
  these predicates.
- Outbox: inline processing adds consumer latency (workflow actions,
  webhook HTTP up to 5 s each, concurrency 10) to the mutating
  request; cron sweep is daily, so a failed inline delivery can wait
  ~24 h for retry despite 1-minute backoff values.
- Cron: single 905-line daily function doing ~20 jobs sequentially
  with per-job limits; no queue, no per-tenant isolation — one slow
  tenant delays all.
- Client: perf budget = total `.next/static` JS ≤ 8 MB in CI; no
  route-level budgets, no Web Vitals collection in repo.
- Region: Vercel `bom1` pinned in `vercel.json`; Supabase region is
  external config — co-location unverified from repo.

## 9. (f) QA / test coverage map and gaps

Inventory: 66 files in `tests/`, all `node --test` (Node test runner,
TypeScript directly). `npm test` lists 65 explicitly;
`tests/cross-app-embeds.test.ts` exists but is **not run** by
`npm test` or CI. CI (`.github/workflows/ci.yml`, push to main + PR):
`npm ci` → typecheck → test → build → perf-budget. No other jobs.

Verified run for this audit: 4,267 pass / 0 fail.

| Area | Coverage | Nature |
|---|---|---|
| Urbis parsing/generation/variety/trials | Very deep (~30 files: urbis-*, trial-*, guided-*, studio-*, page-*) | Pure-function + harness; many generated cases |
| Events/outbox core | Good (`cross-app`, `integration-matrix`, `integration-fixes`, `page-automation-events`, `qa-performance`, `qa-automation`) | Pure core + fake-DB processor; query-count assertion |
| Permissions/custom security | Good (`qa-custom-security`, `security-hardening`, `cross-app`) | Pure logic |
| Billing | Good (`qa-billing`, 15 tests) | Pure validation + fake DB; no Razorpay sandbox |
| Customer 360 assembly | Thin (1 assembly test in `cross-app`) | Pure; `fetchCustomer360` DB shell untested |
| Search | Indirect only | No test calls `api/search` or search page; permission divergence D1 uncaught |
| Auth/workspaces/invites/roles | Source-string only (`core-crud`, `manual-fixes`, `ram-audit` read files) | No session, cookie, or RLS test |
| RLS/grants/migrations | **None** | No Postgres in CI; migration SQL never executed by tests |
| Public API/webhooks | Partial (webhook delivery via injected fetch in integration tests) | No HTTP-level test of v1 routes; scope bypass D2 uncaught |
| Notifications/audit/settings/setup | Source-string at best | No behavioural test |
| Plans/limits | Partial (plans/quota pure tests) | Limit enforcement sites untested; missing workflow limit uncaught |
| Cron | Indirect (schedule keys, send-once logic fragments) | 905-line route never executed in tests |
| Browser/UI/responsive | **None** (no Playwright/Cypress/Puppeteer in `package.json`); `responsive-forms`/`brand-icons` are source assertions | Rendering, clicks, redirects, mobile layouts unproven |
| Smoke | `scripts/smoke.mjs` checks 11 public URLs on live site | Manual only, not in CI, no auth |
| Load/perf | `qa-performance` (outbox query count, generation latency ceilings) + JS-size budget | No DB load, no API latency, no tenant-scale test |

Gap summary: the suite is an excellent pure-logic regression net and
a weak platform proof. The exact layers this audit flags — RLS,
grants, service-role scoping, auth cookies, PostgREST behaviour,
webhook/API HTTP contracts, cron, rendering — are the layers with no
executable coverage. 24/66 files use `readFileSync` source assertions,
which break on refactors and pass on broken behaviour as long as the
string remains.

## 10. Priority recommendations (platform only)

1. Add a DB integration harness (local Supabase/Postgres in CI):
   apply all 36 migrations, assert RLS/grants per table, run
   cross-tenant access tests for member/custom-role/viewer/anon.
2. Unify search into one permission-filtered service; delete the
   page's private queries. Unify API-key auth; add scope selection;
   stop returning secrets in URLs; display webhook secret once.
3. Introduce a canonical customer link: require/encourage
   `contact_id`/`account_id` on invoices/quotes/cases/POS/appointments
   and treat name/email copies as snapshots, not identity; remove
   email-string matching from Customer 360.
4. Enforce or un-advertise plan limits (workflows, records on all
   create paths, app gating).
5. Complete Go-live probes (all 36 migrations + grants check +
   service key), add a schema-version marker, and surface outbox
   dead-letters/webhook failures in an operator view.
6. Make export honest: all tables or labelled subset, pagination,
   error surfacing. Fix `hsn` export.
7. Fail closed on cron without `CRON_SECRET`; move outbox retry
   sweep to a frequent schedule; add Playwright smoke for
   signup→workspace→invite→search→settings.

## 11. What was not verified

Live database state (which migrations are actually applied), live
RLS/grants, Vercel/Supabase/Resend/Razorpay/WhatsApp configuration,
browser behaviour, and production data. Any status above that depends
on those is capped at `IMPLEMENTED BUT PARTIAL` or
`REQUIRES EXTERNAL PROVIDER` for that reason.
