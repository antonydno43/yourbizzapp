# Implementation Status — Urbis/Studio rebuild (2026-12-19, Phase 7 final)

All seven phases complete in code. Live behaviour of Phases 1–6
depends on ram applying the five migrations below in order and
retesting; Phase 7 needed **no new migration**.

| Phase | State | Evidence |
|---|---|---|
| 0 Audit | Done | `docs/URBIS_YOURBIZZ_AUDIT.md` (+ Phase 7 addendum) |
| 1 Foundation | Code complete, migration pending ram | `20261219140000_builder_projects.sql` Postgres-verified idempotent; persistent projects/threads/messages/runs/versions, provider adapter env-gated off |
| 2 Pages slice | Code complete, migration pending ram | Plan→review→multi-page draft→visual/chat proposals→validate→publish→rollback |
| 3 Forms slice | Code complete, migration pending ram | Draft→preview→approve→publish (never auto), registry validation, versioning, mapping/dedupe/consent, analytics |
| 4 Cross-app | Code complete, migration pending ram | Event/outbox retries/dead-letter, approval-bound tool registry, Lead→Deal/Task→Quote→invoice-draft, Customer 360, form targets |
| 5 Custom apps | Code complete, migration pending ram | Describe→plan→draft→test samples→publish (destructive = explicit approval)→rollback |
| 6 Do/Insights | Code complete, migration pending ram | Chat→registry, 18 tools, consent-gated sends, owner/admin payroll, manager+ finance |
| 7 Hardening | **Done, no migration** | 22-test security suite (`tests/security-hardening.test.ts`): cross-workspace args/ids/prompt injection, approval replay/tamper/expiry, XSS/SSRF schema validation, upload allowlist; rate limits, plan-aware daily quotas, audit redaction + tool `audit_events`, N+1 removal, a11y basics, docs complete. Defects fixed: legacy finance bypassed manager+ gate; cross-workspace update/delete faked success; undo unconstrained; image verify followed redirects to private hosts; hero images unvalidated; HTML/SVG uploads with client content type; "delete all invoices" not refused. **381/381 tests, typecheck clean, build zero warnings** |

## Final acceptance — spec §18

Pass = proven by tests/code as stated; Partial = built but live
proof or a named piece missing. No live claim before migrations+retest.

| # | Item | Verdict | Evidence |
|---|---|---|---|
| 1 | Website project from brief, saved | Pass (code) | Project+thread+messages persisted; studio-projects tests. Live after 140000 |
| 2 | Plan/sitemap, refine before build | Pass (code) | Plan review, assumptions, chat proposals; studio-site tests |
| 3 | Multi-page coherent, non-placeholder visuals | Pass (tests) | Coherence/placeholder gates; verified CC images only |
| 4 | Chat edit keeps accepted sections | Pass (code) | Proposals preview→Apply/Discard→version |
| 5 | Reopen, continue same conversation | Pass (code) | DB-persisted threads/messages. Live after 140000 |
| 6 | Preview phone/tablet/desktop; published page outside editor | Partial | Real 768/390 canvas previews + public route exist; live publish→public check pending migrations+retest |
| 7 | Images as project assets, persist | Partial | Verified URLs+attribution persist in blocks/versions; **not** copied to storage asset library — dead source URL can break an image |
| 8 | Conditional form preview/publish, submission stored | Pass (logic) | Validation, conditional visibility, versioned submissions. Live after 150000 |
| 9 | Submission→Lead explicit mapping+dedupe | Pass (logic) | Mapping review, email/phone dedupe, consent gate, review mode |
| 10 | Custom app plan; destructive approval | Pass (logic) | Plan/diff/permissions/sample tests; explicit tick required. Live after 170000 |
| 11 | Authorised customer info + source links | Pass (logic) | Customer 360, permission-gated sections, source links |
| 12 | Prepare→confirm→execute→verify | Pass (logic) | Approval-bound tool_runs, journey+chat, idempotent, verify step. Sends need Meta/Resend keys |
| 13 | Workspace A cannot access B (injection/API/args) | Pass (tests+RLS) | Identity stripping, org-scoped queries, approval binding, undo constraints, role gates; hardening suite + Postgres RLS |
| 14 | No dead Studio buttons | Pass (code audit) | All controls wired or honest message; validator blocks dead buttons/links. Live click-through pending ram |
| 15 | Tests/typecheck/build | Pass | 381/381, tsc clean, build zero warnings (2026-12-19) |

## Operational vs partial

Operational now (pre-migration degrades truthfully): deterministic
Urbis chat with confirm+undo, Pages canvas/public, Forms
builder/submissions→CRM, rate limits, quotas (fail-open
pre-migration), upload allowlist, SSRF/XSS validation.

Partial: Studio/versioning/tool approvals/custom-app draft/PO
drafts need migrations + live retest; WhatsApp/campaign delivery
needs Meta/Resend keys; Razorpay deferred by ram; images are
verified external URLs (no asset library, no generation provider);
external LLM off/refusing (Urbis is deterministic, not an LLM);
rate limits per-instance in-memory (quotas are durable bound);
DNS-rebinding residual in `docs/SECURITY_AND_PERMISSIONS.md`;
a11y basics only, canvas WCAG audit open; older non-Urbis actions
don't all emit events/audit rows.

## Ram's exact next steps

Supabase SQL Editor, in order (additive, idempotent,
Postgres-verified; ~30s between):

1. `20261219140000_builder_projects.sql`
2. `20261219150000_forms_versions.sql`
3. `20261219160000_cross_app_events.sql`
4. `20261219170000_custom_apps.sql`
5. `20261219180000_urbis_do_insights.sql`

No Phase 7 migration. Existing forms stay published; new forms
start draft, need Publish.

Env vars (names only): required `NEXT_PUBLIC_APP_URL`,
`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`,
`SUPABASE_SECRET_KEY`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`;
deferred `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`,
`RAZORPAY_WEBHOOK_SECRET`; WhatsApp `WHATSAPP_TOKEN`,
`WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN`,
`WHATSAPP_API_VERSION`, `META_APP_SECRET`; optional `CRON_SECRET`,
`UNSUBSCRIBE_SECRET`, `INBOUND_LEAD_SECRET`, `INBOUND_EMAIL_SECRET`,
`URBIS_LLM_PROVIDER`, `URBIS_LLM_API_KEY` (off by default). Plus
Supabase Auth custom SMTP via Resend + redirect URLs.

Then live-retest: Studio brief→plan→build→chat edit→publish→public
page on phone; conditional form→submission→lead; custom app
publish; Phase 6 prompts (overdue invoices, low stock+PO draft,
WhatsApp opted-in, campaign proposal, payroll owner vs manager);
second-workspace isolation spot-check.

Next implementation step: none queued — await ram's migration +
live verdict; fix live findings before new scope.
