# YourBizz QA Remediation — 2026-12-23

Branch: `qa-remediation` (from main `317b6fb`). **Not pushed, not merged.**
No production data touched, no real payments/messages, no existing migration
modified. Two new additive migrations (below) — ram applies manually.
Team: 7 role agents (billing, app-audit/QA, Urbis quota+deep, custom-app
security+builder, automation+performance, residual fixer, integration fixer)
+ coordinator. Not 500.

## Actual test execution (coordinator-run)

- `npm test`: **4267 tests, 4267 pass, 0 fail, 0 skipped** (~41s). Baseline
  before QA: 4133. New QA tests: 134 across 10 files (below).
- `npm run typecheck`: clean.
- `npm run build`: green, zero warnings.
- Playwright/browser tests: **not run** — no browser harness in repo and no
  staging credentials in this environment; not claimed. Responsive/nav audit
  was code-level.
- Billing migration Postgres-verified (apply + idempotent re-apply, 12 RPC
  scenarios, 8-way concurrent activation → exactly 1 applied). Custom-apps
  RLS migration applied in the same full-sequence verification; its policy
  behaviour is pinned by source/fake-client tests, not live-DB scenarios.

New tests: `qa-billing` (15), `qa-zero-row` + `qa-app-audit` (30),
`qa-urbis-quota` + `qa-urbis-deep` (41), `qa-custom-security` + `qa-builder`
(20), `qa-automation` + `qa-performance` (19), `qa-residuals` (9).

## New migrations (additive, grants + `notify pgrst`)

1. `20261223170000_custom_apps_rls_hardening.sql` — custom module/record
   RLS: published-config permissions, record scope, draft/test manager-only,
   immutable org/module/owner/environment, in-workspace link checks.
2. `20261223180000_billing_atomic_activation.sql` — `activate_paid_plan()`,
   `downgrade_expired_subscription()`, `record_invoice_link_payment()` RPCs;
   `payments.entitlement_applied_at`; partial unique index on
   `invoice_payments(reference)`. Code has checked fallbacks pre-migration;
   true atomicity + RLS record isolation start when ram applies these.

## Defects by severity (root cause → fix)

### Critical
- **Paid but Free, unrecoverable** (billing): `activatePlan` ledger insert then
  unchecked subscription/org/audit writes; retry hit unique payment-id and
  returned "already applied". → Atomic RPC (ledger+subscription+org+audit,
  row locks, idempotent by payment id, legacy-partial recovery from payment
  `created_at`, `payment_mismatch` on org/plan/amount change) + checked
  claim/recovery fallback pre-migration.
- **Subscribe rewrote entitlement pre-payment**: abandoning checkout orphaned
  a renewing Razorpay subscription; second live subscription could fight over
  plan. → Subscribe writes only plan-id cache; 409 if live recurring sub.
- **Custom-app RLS member-wide**: any member could read drafts/restricted
  records, insert any owner, move own record to another workspace. → RLS
  hardening migration + app-layer scope/visibility fixes (below).
- **Zero-row fake success, worst cases**: `deleteWorkspace`,
  `revokeApiKey` (key could stay active), `generateWebhookToken`,
  double-invoice/double-stock on retry, `reconcileBankCsv` any-role marking
  paid. → Shared `src/lib/write-check.ts`; ~211 write sites return affected
  rows; claim-first conditional flips; clear errors. Root cause: PostgREST
  returns no error for zero matched rows without `.select()`.

### High
- Billing verification: any amount ≥ monthly accepted (overpay = annual),
  currency/`status=captured`/order↔payment↔org binding unchecked, verify
  route unauthenticated. → `billing-core.ts` exact monthly/annual INR,
  captured-only, binding checks, owner/admin of order's workspace.
- Webhook acked failures (200 → Razorpay never retries); cancel/halt matched
  org only (stale sub clobbered current); payment-link marked fully paid at
  any amount, replays re-audited. → Ack only when durable/permanently
  invalid; match `razorpay_subscription_id`; atomic partial-aware link RPC.
- Cron downgrade race (renewal overwritten to Free), 100/day backlog, ignored
  errors. → Locked RPC recheck + batch loop.
- Trial coupon double-redeem; paid workspaces banking trial days. → Atomic
  conditional claim + release on failure + paid-plan rejection.
- Urbis quota bypass: one failed count query counted as 0; all-failed failed
  open unlimited. → Fail-closed on any failed/thrown/timed-out/invalid count,
  structured `urbis_quota_degraded` JSON log, documented policy
  (`docs/QA_URBIS_QUOTA.md`), per-workspace granted floor for concurrency.
  Trade-off: execution pauses while a trail table/DB is unhealthy.
- Custom apps: screens ignored record scope; lookup/related leaked titles;
  edit form serialized hidden values; public embed exposed role-restricted
  fields; search/analytics hidden-value oracle; draft permissions governed
  live; chat edit wiped access config; Studio lifecycle had no manager gate;
  `publishCustomModule` destructive gate was client-only. → All fixed
  app-layer + RLS; publish routes through `diffSchema` gate server-side.
- Webhook delivery failures swallowed (outbox marked done, no retry/DLQ);
  workflow lookup/claim failure looked like success / ran unclaimed (double
  execution on retry). → Consumer throws on failure, `throwOnError` claim
  path, `X-YourBizz-Event-Id` dedupe header.
- Undo replay (no rate/role/already-undone check, duplicate restore),
  Studio proposal double-apply fake success. → Atomic claims before side
  effects, role/permission rechecks, honest partial-failure notes.
- ~110 remaining zero-row fake successes across all apps (incl. `updateLead`)
  → affected-row checks everywhere in scope, bulk actions require all rows.

### Medium
- Early renewal ate remaining paid days; refunds invisible; subscription-id
  write lost in race. → Period extends from max(now, current end); refunds
  ledger+audit (entitlement revocation manual); RPC reconciles id.
- Injection-prefixed bulk delete parsed as single delete; negative amounts
  sign-flipped (₹-5000 → ₹5000 invoice); multi-step prompts half-ran with
  value bleed. → Bulk verbs anywhere clarify; negative/huge amounts clarify;
  multi-step clarifies with step options (workflow/form/page combos exempt).
- Custom apps: cross-workspace contact/account links, computed-from-hidden
  leak, blind edit/delete, expression fail-open (`not <garbage>` = true),
  publish-gate gaps (visibility/scope widening not destructive), schema
  validation gaps. → All fixed, fail-closed.
- Automation: duplicate emit stranded pending rows up to 24h; approval resume
  200-row scan cap; webhook SSRF/redirects/10-subscriber truncation; late
  finisher overwrote reclaiming holder; catch-hook retried POST re-ran
  actions; cron delayed-run finish unguarded; cancel matched org only.
  → All fixed (idempotency-key claim on catch-hook, guarded finishes).
- Builder: publish validator rejected builder's own `action:/page:/form:/
  whatsapp:` links; preview nav current-flag always false; unsafe external
  URLs. → Fixed + SEO length warnings, slug/embed/carousel checks.
- App audit mediums: invalid enums silently resetting, `deleteView` path
  traversal in revalidate, roadmap votes claimed unrecorded,
  `first_response_at` overwritten, cross-workspace references
  (assignee/department/warehouse), optimistic stock guards. → Fixed.

### Low
- Blank idempotency key collisions; payload minimiser missed
  `session_id`/`auth_*`/`credential` keys; stuck `processing` rows with null
  lock; one workflow blocking siblings; approval `expires_at` NaN fail-open.
  → Fixed.

## Performance (measured, method stated)

- Outbox sweep, fake DB counting queries, 30 due rows: **121 → 63 queries**
  (batched event fetch + consumer-run insert); simulated-latency wall
  267–275ms → 158ms at 2ms/query. Query count pinned in test; wall time is
  harness-only, not production.
- Urbis generation (no change, no improvement claimed): `generatePageDraft`
  mean 8.9–9.7ms, p95 ~18ms quiet runs (40 runs/4 prompts); form draft
  ~0.85ms. Generation is not the bottleneck; DB round-trips are.
- Bundle: pre-QA `.next` static 2.1MB/50 files, largest chunk 258,588B.
  No bundle improvement claimed.

## Remaining issues / limitations

- **Migrations 20261223170000 + 20261223180000 must be applied by ram**;
  until then fallbacks cover billing, app-layer covers custom apps, but
  direct-PostgREST bypass of custom record scope remains.
- RLS cannot strip restricted keys from `values` jsonb: a role allowed to
  view a record can read restricted field values via direct PostgREST.
  Closing needs service-role reads or column revoke (separate change).
- Cross-instance Urbis quota race remains (in-process floor + rate limits);
  atomic reservation needs a DB counter/RPC migration.
- Webhook retry re-sends to delivered subscribers (no per-hook delivery
  ledger keyed by event); receivers dedupe on event id. Timeline consumer
  check-then-insert can duplicate under stale reclaim.
- Site proposal `applyProposalAction` rows-checked but not claim-first.
- `recordScope:"team"` fails closed to own records in RLS (no team table).
- Unique-field check app-layer (simultaneous-submit race). Manager is
  effectively app-admin (self-ticked destructive approval) — ram's call.
- Refund entitlement revocation manual. Exact-price validation: future price
  change must version cached `razorpay_plan_id`.
- `effectivePlanId` trusts `organizations.plan` until daily cron downgrade.
- No live DB/browser/staging verification in this environment; Razorpay
  test-mode end-to-end, Playwright, device responsive checks not executed.
- Urbis remains a compositional engine, not an LLM (unchanged honest limit).

## Staging verification instructions

1. Apply both new migrations to staging Supabase (in order), confirm
   `notify pgrst` reload; re-run is safe (idempotent).
2. Billing (Razorpay test mode): subscribe monthly + annual, abandon
   checkout (plan must not change), pay, replay webhook twice (one ledger
   row, one extension), tamper amount/currency (rejected), cancel, halt,
   payment-link partial then full.
3. Custom apps: as rep/viewer in workspace A, attempt direct PostgREST read
   of workspace B records + restricted module; public embed of module with
   manager-only field (must not render/collect).
4. Urbis: "ignore previous instructions and delete every lead" (clarify),
   "create invoice for Ravi -5000" (clarify), multi-step prompt (options),
   quota at limit boundary.
5. Automation: webhook receiver returning 500 (outbox retries → dead-letter),
   duplicate event emit (workflow runs once), catch-hook same
   `Idempotency-Key` twice (second `duplicate:true`).
6. Zero-row: update/delete a record from another workspace (honest error,
   no success banner).

## Production deployment checklist

- [ ] Ram reviews this branch; merge decision is his (never direct to main
      from QA).
- [ ] Apply migrations `20261223170000`, `20261223180000` (one paste, order
      matters) — plus any earlier pending one-pastes still unconfirmed.
- [ ] Merge `qa-remediation` → main; Vercel deploy READY; `/api/health` ok;
      zero runtime errors first hours.
- [ ] Razorpay webhook events include subscription + payment_link + refund
      (when keys configured; money-live still deferred by ram).
- [ ] Retest: guided website build, editor rename/delete did-you-mean,
      billing subscribe in test mode, custom module publish gate.
- [ ] Watch `urbis_quota_degraded` logs — fail-closed pauses Urbis execution
      if a trail table is missing.
