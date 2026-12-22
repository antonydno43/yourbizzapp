# YourBizz — Phase 0 Audit: Urbis AI + Studio (Pages/Forms) Rebuild

> **Historical record (2026-12-19), superseded as current status.**
> "Studio" was merged into Urbis AI Build projects the same day
> (`c7bdd69`) — one prompt surface, no duplicate AI. Dec 21–22
> work (variety engine, direct routing, every-door events, and
> the six-phase program Phases 0–4) changed several findings
> below, incl. POS settle → stock + Books and the workflow
> trigger set (23 live triggers; 7+3 need Dec 22 migrations to
> save). Current truth: `docs/IMPLEMENTATION_STATUS.md` +
> `docs/INTEGRATION_MATRIX.md`. Findings below are kept as the
> audit evidence they were, not current claims.

> Audit date: 2026-12-19 (IST). Scope: Master Prompt v2 §2 + §16 Phase 0, and
> Complete Spec v2 Part I §36.1 inventory. Method: repository evidence only
> (code, migrations, tests run locally). **No live database, Vercel deployment,
> or authenticated dashboard was inspected**, so "working" below means
> *route + tables + server actions exist and are wired in code*, not
> live-verified. Anything depending on which migrations ram has applied in
> Supabase, or on env vars set in Vercel, is marked **unknown (live)**.
> No secret values appear in this document — env var names only.

## 0. Executive summary

- YourBizz is a single Next.js 16 / React 19 / TypeScript app (App Router,
  Server Actions, Tailwind 4) on Supabase (Postgres + Auth + Storage) deployed
  to Vercel. There is **no separate backend service, no LLM/provider SDK, and
  no job queue** in `package.json` (deps: `@supabase/ssr`, `@supabase/supabase-js`,
  `next`, `react`, `react-dom`, `resend`, Tailwind).
- The database surface is large: **22 migration files, 137 distinct tables**
  created across them, RLS enabled via loop-generated policies
  (~500 effective policies; see §3 for counting method), one private storage
  bucket (`org-files`).
- **Urbis is a deterministic, own-code engine** (`src/lib/urbis/*`, ~3,160 lines
  + `src/app/dashboard/urbis-actions.ts` 736 lines): synonym/stem/fuzzy semantic
  parser → preview/confirm card → direct table writes in a server action.
  There is no model API route, no tool registry, no conversation/thread/project
  persistence, and no Ask/Do/Build mode split. `ai_actions` is an action log
  with undo payloads; `ai_patterns` stores two learned defaults (city/stage).
- **Pages is a single-page (not multi-page site) builder**: one `pages` row per
  page, `blocks` jsonb (13 block types), `draft_blocks`/`draft_design` vs live
  `blocks`/`design`, `is_published` + `published_at`, public renderer at
  `/p/[orgSlug]/[pageSlug]`. No sitemap, collections, dynamic pages, versions,
  or asset library. Editor (`src/components/page-builder.tsx`, 998 lines) is a
  real canvas with autosave, undo/redo (in-memory), device widths, inline
  heading/text editing, and a keyword-only in-editor AI (`page-ai.ts`).
- **Forms is the deepest builder**: 40 field types (`src/lib/form-fields.ts`),
  drag reorder, conditional show/hide, calculation, quiz scoring, classic/card
  modes, public `/f/[slug]`, submissions → CRM lead with `mapTo` mapping.
  Gaps: no form versions, no draft/publish lifecycle (only `is_active`), payment
  field collects an amount but takes no payment, file/signature answers are
  stored as truncated data-URLs in jsonb (no storage upload), `submission_limit`
  is selected but never enforced.
- Every advertised app in §36.1 has a real route, real tables, and server
  actions (matrix in §7). None is purely a screenshot mock. But depth is
  uneven, several advertised claims overstate the code (Forms "payments",
  Urbis "no API cost" is true only because there is no model; Pages "wired
  into Inventory" is a live product list, not bindings), and cross-app
  integration is point-to-point code + a small workflow engine (7 trigger
  events in `src/lib/workflows.ts`), not an event/outbox layer.
- The three screenshot defects are all reproduced/traced in code (§8):
  (1) nonsense headline — subject extraction keeps the trailing style clause
  ("with light and dark theme") and drops "photography studio";
  (2) letter-tile gallery — gradient + initial-letter fallback in both editor
  and public renderer when hotlinked image URLs are empty/broken;
  (3) "add another button that…" — the in-editor AI has no button concept at
  all (blocks have a single `cta` string; `applyPagePrompt` returns `null`).
- Baseline: `npm run typecheck` **clean**, `npm test` **273/273 pass**
  (8 test files, Node test runner). No lint script exists. Production build
  was not run in this audit (task scope: typecheck + tests).

---

## 1. Framework, structure, deployment

| Item | Evidence |
|---|---|
| Framework | Next.js 16.4.0, React 19.3.0, TypeScript 5.9 strict (`package.json`, `tsconfig.json`, path alias `@/* → ./src/*`) |
| Package manager | npm (`package-lock.json`); Node ≥ 20 (`engines`) |
| Styling | Tailwind CSS 4 (`@tailwindcss/postcss`, `@tailwindcss/turbopack`); theme tokens remapped in `src/app/globals.css` (cream `#faf6ec`, sunshine `#ffd964`, deep green; Instrument Sans via `--font-instrument`) |
| Structure | `src/app/**` App Router (239 source files total); `src/components/**` (incl. `depth2/`, `depth3/` module components); `src/lib/**` domain helpers; `src/lib/urbis/**` Urbis engine; `src/proxy.ts` session/route guard (Next 16 proxy convention); `supabase/migrations/**`; `tests/**`; `scripts/{smoke,perf-budget}.mjs`; `docs/{ARCHITECTURE,DEPLOYMENT,SECURITY}.md` |
| Server model | React Server Components + **Server Actions** for almost all mutations (`src/app/dashboard/*-actions.ts`, ~19 action files, ~230 exported actions). Route handlers only for: billing (`api/billing/*`), cron (`api/cron/daily`), export (`api/export`, `api/export-all`), health, inbound email/lead, login-event, search, public API v1 (contacts/deals/invoices/leads), webhooks (Razorpay, WhatsApp), workflow hook (`api/hooks/workflow/[id]`) |
| Deployment | Vercel (`vercel.json`: framework nextjs, region `bom1`, daily cron `30 3 * * *` → `/api/cron/daily`). Security headers + CSP in `next.config.ts` (Razorpay checkout + Supabase connect-src allowlisted; `img-src https:` — any hotlinked image allowed) |
| External integrations in code | Supabase (auth/db/storage), Resend (email, `src/lib/email.ts`), Razorpay (billing + payment links + webhook), WhatsApp Cloud API (`src/lib/whatsapp.ts`, one global credential set), Openverse + Wikimedia Commons (live CC image search, `src/lib/urbis/images.ts`), Unsplash hotlinks (curated image IDs, `src/lib/urbis/knowledge.ts:30`). **No LLM/image-generation provider anywhere.** |
| Reusable UI | `src/components/ui.tsx` (PageHeader/Card/Badge…), hand-built SVG icons (`icons.tsx`, no icon library), `dashboard-sidebar.tsx`, `command-palette.tsx`, `quick-add.tsx`, `submit-button.tsx`, `pagination.tsx`, `saved-views-bar.tsx`, `custom-fields-card.tsx`, `record-timeline.tsx`, `record-files.tsx` |
| Drag/drop | Native HTML5 `draggable` only (`form-builder.tsx`, page-builder section move is up/down buttons + click-select). No dnd library |
| Rich text | None. Inline `contentEditable` plain-text for page headings/body (`page-builder.tsx:86`); textareas elsewhere |
| Charting | None. Hand-built CSS/SVG bars (`brand.tsx`, reports/depth components) |
| Image handling | Plain `<img>` with gradient fallback (`SafeImg`/`PageImg`); no `next/image` optimisation, no upload-to-storage for page/form images (URLs typed in a panel, or hotlinked search results) |
| Tests | `node --test` over 8 files in `tests/` (unit, urbis-trials, page-enquiry, pages-canvas, urbis-suggestions, urbis-generation, urbis-universal, urbis-semantics). Pure-function tests; no E2E/browser tests, no DB/RLS integration tests |

## 2. Auth, session, workspace/tenant model

- **Auth**: Supabase Auth via `@supabase/ssr` cookie sessions
  (`src/lib/supabase/server.ts` server client, `client.ts` browser client —
  publishable key only). `src/proxy.ts` refreshes the session on every page
  request, redirects signed-out users from `/dashboard` + `/onboarding` to
  `/login?next=…`, and signed-in users away from `/login`/`/signup`. If
  Supabase env vars are missing, public pages still render and app routes
  bounce to login. Auth routes: `/login`, `/signup`, `/forgot-password`,
  `/reset-password`, `/auth/callback`, `/invite/[token]`, `/onboarding`.
  MFA card exists (`src/components/mfa-card.tsx`, settings page) — depth
  **unknown (live)**. Whether Supabase Auth mail goes through Resend SMTP is a
  Supabase dashboard setting — **unknown from repo**.
- **Tenant model**: `organizations` (workspace) → `organization_members`
  (`profile_id`, role `owner|admin|manager|rep|viewer`, unique per org+profile)
  → every business table carries `org_id`. `profiles` mirrors `auth.users`.
  Plans on the org row (`free|starter|growth|scale`, 14-day trial).
- **Active workspace resolution** (`src/lib/org.ts`): `getOrgContext()` loads
  the user's memberships (RLS-scoped), honours the `yourbizz_org_id` cookie
  **only if it names an org the user belongs to**, else picks the newest
  membership. Returns role, plan/effective plan, and optional custom role
  (`custom_roles` per-app `none|view|edit` permissions jsonb). Dashboard layout
  redirects to `/login` (no user) or `/onboarding` (no org), hides nav items
  for custom-role `none` apps and billing for non-owner/admin — nav hiding is
  UX only; enforcement is RLS + action-level role checks (uneven, see §9).
- **Role helpers**: `canManage`/`canDelete` = owner/admin/manager
  (`src/lib/org.ts`). Invite rules enforced in code (never invite as owner;
  only owner invites admins).
- **Service-role client** (`createServiceClient`, `SUPABASE_SECRET_KEY`):
  bypasses RLS; used by webhooks, cron, public form/page submission, public
  API, assignment, outbound webhooks, billing. Every such call site must
  scope by `org_id` itself — this is the main tenant-isolation risk surface
  (§9). Public page rendering (`/p/...`) prefers the service client and only
  falls back to the anon client, i.e. published-only filtering is done in
  query code, not solely by RLS.
- **API keys**: `api_keys` table + `src/lib/api-auth.ts` guard the
  `/api/v1/{leads,contacts,deals,invoices}` endpoints (service client after
  key check).

## 3. Database schema, migrations, RLS, storage

### 3.1 Migration files (22, applied manually by ram — live state unknown)

```
20261215000000_yourbizz_core.sql        20261216170000_crm_depth.sql
20261215130000_backfill_profiles.sql    20261216190000_desk_depth.sql
20261215140000_workspace_dedupe.sql     20261216210000_depth_batch2.sql
20261215150000_growth_batches.sql       20261216230000_depth_batch3.sql
20261215160000_phases.sql               20261218150000_checklist_state.sql
20261215170000_phases6_10.sql           20261218180000_urbis_ai_pages.sql
20261215180000_phases11_15.sql          20261218190000_pages_pro.sql
20261215190000_batches_a_d.sql          20261218200000_grants_fix.sql
20261215200000_batches_e_n.sql          20261218210000_pages_canvas.sql
20261215210000_groups_1_10.sql
20261215220000_groups_200.sql
20261215230000_groups_500.sql
20261215240000_forms_depth.sql
```

Convention (verified in file headers): additive + idempotent
(`create table if not exists`, `add column if not exists`, drop-policy-if-exists
before create), existing migrations never edited. Code degrades
column-by-column when a migration is missing (retry-without-column patterns in
`urbis-actions.ts`, `pages/actions.ts`, `f/actions.ts`) — which also means
**repo state ≠ live schema** and several features silently run in legacy mode
until ram applies the file.

### 3.2 Counts (from migration source, not live DB)

- **137 distinct tables** (`create table` across all 22 files; core file alone
  creates 36). Full list: accounts, activities, affiliate_payouts, ai_actions,
  ai_patterns, analytics_dashboards, announcements, api_keys, appointments,
  approvals, assets, assignment_rules, attendance, audience_segments,
  audit_events, automation_runs, bundle_items, campaign_members, campaigns,
  canned_replies, case_messages, case_views, cases, cash_book, change_requests,
  checklist_state, cheques, contacts, contracts, credit_notes, custom_fields,
  custom_modules, custom_records, custom_roles, deal_items, deal_stages, deals,
  departments, email_logs, email_suppressions, email_templates, employees,
  exit_surveys, expense_budgets, expense_claims, expenses, feedback,
  fixed_assets, form_submissions, holidays, incidents, instalments,
  invoice_items, invoice_payments, invoices, journal_entries, kb_articles,
  kpi_targets, leads, leave_requests, loans, login_events, loyalty_points,
  macros, notes, notifications, nps_responses, okrs, organization_invites,
  organization_members, organizations, outbound_webhooks, pages, payments,
  payroll_runs, payslips, pipelines, portal_tokens, pos_orders, pos_sales,
  pos_tables, price_history, price_tiers, products, profiles,
  project_checklist, project_milestones, project_templates, projects,
  purchase_orders, purchase_receives, quote_items, quotes, record_files,
  recurring_expenses, recurring_invoices, referrals, roadmap_items,
  sales_orders, sales_targets, saved_views, scheduled_messages,
  security_events, sequence_enrollments, sequence_steps, sequences,
  serial_units, shifts, sla_policies, social_drafts, status_checks,
  stock_adjustments, stock_transfers, subscriptions, suppliers, tasks,
  territories, testimonials, time_entries, trial_coupons, user_prefs,
  vendor_bills, vertical_records, visit_logs, warehouse_stock, warehouses,
  web_forms, webhook_deliveries, whatsapp_auto_replies, whatsapp_conversations,
  whatsapp_messages, whatsapp_quick_replies, whatsapp_templates, wiki_pages,
  workflow_delayed_runs, workflow_runs, workflows.
- **Policies**: 130 `create policy` statements appear in source, but most are
  templates inside `DO $$ … foreach t in array … execute format(…)` loops that
  generate 4 policies (select/insert/update/delete) per table. Counting loop
  arrays + explicit policies gives **≈500 effective policies** if all
  migrations are applied. Exact live count is **unknown** without DB access;
  do not quote 499/500 as verified.
- **RLS pattern**: helper functions `is_org_member(org_id)`,
  `can_edit_org(org_id)`, `org_role(org_id)` (core migration). Loop pattern per
  new table: enable RLS, `revoke all … from anon`,
  `grant select,insert,update,delete … to authenticated`,
  `grant all … to service_role`, then member-read / editor-write policies
  (owned vs managed table lists in core). Child tables without `org_id`
  (quote_items, invoice_items, campaign_members, sequence_steps, workflow_runs)
  get parent-join policies. Special cases: `pages` readable by anyone when
  `is_published` (anon grant added in grants-fix), `form_submissions`
  select-only for members (inserts via service client), subscriptions/payments
  select-only, notifications own-row.
- **Functions**: `set_updated_at`, `is_org_member`, `org_role`, `can_edit_org`,
  `org_has_no_members`, `can_access_storage_path`, `create_org_with_owner`,
  `handle_new_user`, `guard_organization_billing`, `increment_page_view`
  (security definer, published-only).
- **Storage**: one private bucket `org-files` (core migration), path-prefix
  access via `can_access_storage_path`, 4 storage policies. Used only for
  record file attachments (`phase2-actions.ts` upload/delete,
  `record-files.tsx` signed access). **No public/media bucket** — page/form
  images are external hotlinks, never copied into storage.
- **Money**: integer paise columns (`amount_paise`, `total_paise`, …).
  **JSONB-heavy config**: `pages.blocks/design`, `web_forms.fields/theme`,
  `custom_modules.fields`, `custom_records.values`, `workflows.conditions/actions`,
  `organizations.settings`, `ai_actions.payload/result/undo_payload`.

### 3.3 Known schema/code inconsistencies

1. **`pages.theme` check vs code**: migration `20261218180000` constrains
   `theme in ('cream','dark','minimal','sunshine')`, but
   `PAGE_THEMES` in `src/lib/urbis/generate.ts` defines **10** themes
   (+rose, ocean, royal, terracotta, lavender, slate) and
   `insertPageDraft` (`pages/actions.ts`) passes any of the 10 through.
   No later migration widens the check. On a DB that matches the migrations,
   generating a rose/ocean/… page fails the insert (error doesn't match the
   missing-column retry regex, so it surfaces as a failure). Live DB may have
   been altered manually — **unknown**; repo evidence says broken.
2. **Grants bug (history)**: Dec-18 migrations (`checklist_state`,
   `20261218180000_urbis_ai_pages`) created tables + RLS but omitted
   table-level GRANTs → PostgREST `42501 permission denied for table pages`.
   Fixed by `20261218200000_grants_fix.sql` (grants for checklist_state,
   ai_actions, ai_patterns, pages + anon select on pages) and re-asserted in
   `20261218210000_pages_canvas.sql`. Lesson recorded in both files; any new
   table migration must include grants + `notify pgrst, 'reload schema'`.
3. Several tables exist with thin/no UI (e.g. `automation_runs` vs
   `workflow_runs` duplication, `status_checks`, `roadmap_items`,
   `affiliate_payouts`, `trial_coupons`, `social_drafts`) — schema-first
   breadth from the 500-upgrade batches; treat as partial until walked.

## 4. Current Urbis AI

### 4.1 Surfaces

- **Floating panel** on every dashboard page: `UrbisFloating` in
  `src/components/urbis.tsx`, mounted in `src/app/dashboard/layout.tsx`.
  Other surfaces hand prompts to it via `window` CustomEvent `urbis:open`.
- **Urbis AI page** `/dashboard/ai` (`src/app/dashboard/ai/page.tsx`, 319
  lines): `UrbisPanel` + deterministic insights from `src/lib/ai-engine.ts`
  (lead scoring, win probability, next-best-actions, weighted forecast,
  cash-flow buckets, duplicate detection, churn/SLA risk) + proactive
  suggestions + recent `ai_actions` history list. This is analytics, not chat
  history — prompts/results are not shown as a conversation.
- **Inline panels**: Pages list (`guided-page.tsx` + hand-off), Forms and Desk
  pages embed `UrbisPanel`/chips. Routing is surface-independent by design
  (`src/lib/urbis/route.ts`: context argument deliberately ignored).

### 4.2 Engine (`src/lib/urbis/`)

| File | Lines | Role |
|---|---|---|
| `semantics.ts` | 458 | Synonym graph per entity, stemming, fuzzy edit-distance, context scoring, ambiguity detection (`isAmbiguous`) |
| `parser.ts` | 240 | Prompt → `ParsedAction {kind, entity, fields, targetQuery, confidence, clarify?}`; kinds: create/update/delete/search/report/generate/clarify/unknown; 14 entities: lead, deal, contact, account, task, invoice, ticket, product, employee, appointment, note, page, form, module, workflow |
| `route.ts` | 54 | Universal routing wrapper; guided questions only for page generation |
| `knowledge.ts` | 820 | 22-industry KB (services/prices, headlines, subs, abouts, FAQs, testimonials, themes/fonts/layouts, 4 Unsplash image IDs each), 11 form purposes, ~90 cities |
| `generate.ts` | 856 | Prompt analysis (industry/variant/goal/tone/location/audience/services/prices/subject/imageQuery), seeded-PRGB composition of page drafts (13 block types, 10 themes), form drafts, module field inference, workflow inference, guided questions, `resolveDesign` |
| `images.ts` | 286 | Live CC image search (Openverse + Wikimedia, licence filter CC0/PD/BY/BY-SA, 3s budget, in-memory cache, URL verification, attribution into block data); fallback = curated Unsplash set |
| `page-ai.ts` | 190 | In-editor keyword transforms (improve copy/layout, add section, rename heading/button, centre, accent bg, remove section) |
| `suggestions.ts` | 256 | Pure chip builder from workspace signals |

There is **no model API route, no system prompt, no tool registry, no
streaming, no embeddings/RAG, no conversation memory**. "No API cost"
(`src/lib/apps.ts:36`) is accurate only in the sense that no model is called;
the trade-off is the defect class in §8. Copy in the panel says "Your own AI —
no external calls" (`urbis.tsx`) — also not strictly true: page generation
calls Openverse/Wikimedia server-side.

### 4.3 Execution (`src/app/dashboard/urbis-actions.ts`, 736 lines)

- `previewUrbis(prompt)`: resolves org, applies `ai_patterns` defaults,
  answers report/search inline (`answerQuery`: overdue invoices, hot leads,
  deals, tasks, tickets, generic name search — hardcoded branches, org-scoped),
  builds a plan for generate (page/form/module/workflow), finds update/delete
  targets (fetch ≤300 rows org-scoped, rank exact>prefix>contains>fuzzy,
  duplicate picker with distinguishing details, never auto-pick when >1),
  duplicate-create warning for lead/contact by phone/name.
- `executeUrbis(prompt, edited, targetId, guided)`: re-parses server-side
  (confirm executes what was shown), viewer role blocked, delete requires
  `canDelete`. Writes **directly to tables** (no domain service layer):
  create lead/contact/account/deal/task/invoice(draft, GST computed in
  action)/ticket/product/employee/appointment; generate page (guided draft +
  live images → `insertPageDraft`), form (`web_forms` insert with
  column-degradation retries), custom module, workflow; update is a fixed
  patch whitelist (deal stage/amount, product price, phone/email, task
  done/due, invoice paid, ticket resolved, priority). No idempotency key:
  double-confirm can double-create (except lead email unique index). No
  approval token binding preview→execute; edited fields are trusted after
  re-parse. Cross-app journeys (quote→invoice, lead→deal+task) do not exist
  as Urbis operations.
- `undoUrbis(actionId)`: applies `ai_actions.undo_payload`
  (delete-created / restore-prior / re-insert-deleted row). Undo of a delete
  re-inserts the full prior row including its id. No expiry, no check that
  the record hasn't changed since.
- `urbisChips()` / `urbisSuggestions()`: org-scoped signal queries (top deal,
  overdue invoices, hot leads, recent lead, product, page, stale deals) →
  `buildUrbisChips`. **Hardcoded-suggestions history**: earlier chips named
  example entities from another workspace (e.g. a "Sri Corp" deal suggestion
  appearing in a different workspace); fixed by generating chips only from the
  current org's data (`suggestions.ts` header + `tests/urbis-suggestions.test.ts`).
  Residual hardcoding: empty-workspace setup chips and default stage names
  (`URBIS_DEFAULT_STAGE_ORDER`, parser-known stage set) are fixed strings.
- **Persistence**: `ai_actions` (org, user, prompt, intent, entity, payload,
  status proposed/confirmed/done/cancelled/failed/undone, result,
  undo_payload) — written best-effort (`logAction` swallows errors; preview
  writes only for report/search answers, proposed rows are not consistently
  created). `ai_patterns` (org, pattern_key `default:<entity>`, value jsonb,
  hits) — only `city` and `stage` are ever learned/applied. **No threads,
  messages, projects, runs, or versions**; closing the panel loses the
  conversation; "continue/change the header" has no project context to load.
- **Permissions**: org scoping on every query + RLS underneath; role checks
  are coarse (viewer blocked, delete gated). Custom-role per-app permissions
  are **not** consulted by Urbis (a user with People=`none` can still ask
  Urbis to create/search employees — employee is in `TABLES`). People/payroll
  and finance data have no extra Urbis gate.

## 5. Pages: model, editor, renderer, publish

- **Model** (`pages` table, migrations 180000/190000/210000): `id, org_id,
  title, slug (unique per org), theme (checked text, see §3.3), blocks jsonb,
  seo_title, seo_description, is_published, views, deleted_at (soft delete),
  draft_blocks jsonb, design jsonb, draft_design jsonb, social_image_url,
  noindex, connected_form_slug, published_at, timestamps`.
  `leads.page_id` FK for enquiry attribution. One row = one page; **no site,
  sitemap, parent/child pages, collections, or version history**.
- **Blocks**: untyped jsonb array; `PageBlock {id, type, [k:string]:unknown}`
  (`generate.ts:15`). 13 types: hero, about, services, pricing, gallery,
  testimonials, faq, contact, form, products, cta, whatsapp, footer. Variants
  per type (services cards/list/grid, gallery grid/masonry/list, …) resolved
  independently in editor and public renderer (duplicated `VARIANTS` tables —
  drift risk). No schema validation on save: `savePageDraft` stores whatever
  blocks array the client sends (org-scoped update only).
- **Creation paths**: Pages list (`dashboard/pages/page.tsx`) — blank/title,
  industry template, guided prompt (`guided-page.tsx` → `createGuidedPage`);
  Urbis generate → `insertPageDraft`. All produce a **draft** (`is_published`
  false) with random slug suffix.
- **Editor** (`dashboard/pages/[id]` → `src/components/page-builder.tsx`):
  click-to-select canvas, right inspector (never empty — first section
  preselected), inline contentEditable heading/text, section add/remove/
  reorder/hide, variant + alignment + background controls, image URL fields,
  Design tab (theme swatches, fonts, colours, radius), Settings tab
  (title/slug/SEO/social image/noindex/connected form), Analytics tab
  (views + enquiries via `leads.page_id` + conversion %), desktop/tablet/
  mobile canvas widths, in-memory undo/redo (≤50), debounced autosave to
  `draft_blocks` (1.5s), Publish button, in-editor Urbis prompt
  (`applyPagePrompt` with confirm-summary), missing-section suggestions
  (`suggestSections`). Sidebar becomes icon-rail in builder (layout-level).
- **Draft/publish**: autosave writes draft only; `publishPageDraft` copies
  `draft_blocks→blocks`, `draft_design→design`, sets `is_published`,
  `published_at`. Pre-canvas-migration fallback saves straight to live blocks.
  Unpublish flips `is_published`. No publish checklist enforcement, no
  rollback (previous live blocks are overwritten), no scheduled publish.
- **Public renderer** (`src/app/p/[orgSlug]/[pageSlug]/page.tsx`, 551 lines):
  service-client load of org by slug + published, non-deleted page; SEO
  metadata + OG image + noindex; nav from present sections; hero layouts;
  live Inventory products block (active products, limit 12) and approved
  testimonials fallback; form block either links to `/f/[formSlug]` (or
  `connected_form_slug`) or renders inline enquiry form → `submitEnquiry`
  server action (honeypot, rate limit, lead insert with `page_id`
  attribution, duplicate-email refresh); WhatsApp/call CTAs; view counter RPC;
  image attribution footer. Unknown block types/variants fall back silently.
- **Gaps vs spec**: single page not multi-page site; no brand kit entity
  (design jsonb per page); no asset library/uploads; no layout validation
  pass; alt text always `""`; generated testimonials/prices are invented KB
  content presented as real (see §8.5); connected form is a link-out, not an
  embedded bound form; custom domain field exists in batch actions
  (`updateCustomDomain`) but no routing evidence in repo (**unknown**).

## 6. Forms: model, builder, logic, submission, CRM mapping

- **Model**: `web_forms` (core: id, org_id, name, slug globally unique,
  headline, is_active; later columns via growth/forms-depth migrations:
  fields jsonb, theme jsonb, display_mode classic|card, submit_label,
  closes_at, submission_limit, notify_email, respondent_email,
  success_message, landing_benefits, lead_magnet_url) and `form_submissions`
  (org_id, form_id, lead_id FK, name/email/phone/company/message, answers
  jsonb, score). **No form versions** — editing fields changes the live form;
  submissions store answers keyed by field id with no version reference.
  No draft state: `is_active` toggle is the publish switch
  (`createWebForm`/`toggleWebForm` in `suite-actions.ts`).
- **Builder** (`dashboard/forms/[id]/builder` → `src/components/form-builder.tsx`,
  319 lines; field library `src/lib/form-fields.ts`): 40 field types in 8
  groups, 6 templates, palette click-to-add, HTML5 drag reorder + up/down,
  duplicate/delete, per-field settings (label/placeholder/help/required/width/
  options/matrix rows/range), conditional logic (show when field equals /
  non-empty), calculation (sum × factor), quiz scoring (correct option +
  points), lead mapping (`mapTo` name/email/phone/company/message),
  classic/card mode, live preview (`dynamic-form-fields.tsx`, 435 lines).
  Save via `saveFormBuilder` (`batch5-actions.ts`) storing fields jsonb;
  options editing via `updateFormOptions` (`batch-actions.ts`).
- **Public form** `/f/[slug]` (+ `/widget/[slug]` embed): renders builder
  fields or legacy 5-field form when `fields='[]'`; theme/headline/success
  message from the row; Urbis-generated forms store purpose inside theme jsonb.
- **Submission** (`src/app/f/actions.ts` `submitWebForm`, service client):
  honeypot + min-fill-time + per-IP rate limit (5/10min) with fake-success
  for bots, `closes_at` enforced, required validation, quiz score computed,
  answers collected as `ans_<fieldId>`, lead created (score/band via
  `ai-engine.scoreLead`, assignment via `pickAssignee`, UTM source/campaign),
  duplicate email reuses existing lead, lead-magnet email, outbound webhook
  `form.submitted`, submission row + lead note + admin notifications.
- **CRM mapping**: only to **Lead**, via per-field `mapTo` (5 target slots).
  No contact/account/ticket/subscriber/booking/quote mapping, no mapping UI
  beyond the field setting, no consent field enforcement, dedupe = email
  unique index only (phone duplicates create new leads).
- **Defects/gaps**: `submission_limit` selected but **never checked**;
  required validation ignores conditional visibility (a required field hidden
  by logic blocks submission server-side while invisible client-side);
  `payment` field is a numeric amount — no Razorpay checkout, so "payments"
  in the app tagline is overstated; `file`/`signature` answers stored as
  data-URL truncated to 200k chars in answers jsonb (no storage, no virus/
  type checks); calculation is client-computed display, not re-validated
  server-side; no analytics beyond responses list
  (`dashboard/forms/[id]/responses`); no multi-ending/branching beyond
  show/hide; page_break is display-only in classic mode.

## 7. App capability matrix (§36.1 inventory)

Status key — **working**: route + tables + server actions wired in code
(not live-verified; depends on migrations applied). **partial**: real but
material advertised capability missing/shallow. **UI-only**: screen exists,
backing behaviour absent. **missing**: no route/table/action evidence.
Action files are under `src/app/dashboard/` unless noted.

### 7.1 CRM subareas

| Capability | Route | Tables | Server actions (evidence) | Status |
|---|---|---|---|---|
| Leads | `/dashboard/leads`, `/new`, `/[id]` | leads, activities, notes, saved_views, record_files | `actions.ts` create/update/delete/convertLead; `phase-actions.ts` bulkLeadAction, mergeDuplicateLeads; `phase3-actions.ts` inlineLeadStatus; `batch4-actions.ts` toggleLeadVip, toggleDoNotContact | working |
| Contacts | `/dashboard/contacts`, `/new`, `/[id]` | contacts, activities, notes | `actions.ts` create/deleteContact; `batch-actions.ts` bulkContactAction | working |
| Accounts | `/dashboard/accounts`, `/new`, `/[id]` | accounts, contacts, deals, notes | `actions.ts` create/deleteAccount | working (no account edit action found; detail page is read + notes) |
| Deals | `/dashboard/deals`, `/new`, `/[id]`, board | deals, deal_stages, pipelines, deal_items, activities, notes | `actions.ts` createDeal, moveDealStage, deleteDeal, refreshDealProbability; `phase2-actions.ts` add/deleteDealItem; `crm-actions.ts` updateDealCrmFields | working |
| Pipelines & Rules | `/dashboard/deals/pipelines` | pipelines, deal_stages, territories, assignment_rules | `crm-actions.ts` create/deletePipeline, addStage, updateStageSettings, deleteStage, create/deleteTerritory; `phase2-actions.ts` assignment rules; stage gating/playbook via `togglePlaybookItem` | working (gating depth unverified live) |
| Custom Modules | `/dashboard/modules`, `/[slug]` | custom_modules (fields jsonb), custom_records (values jsonb, contact/account FKs) | `crm-actions.ts` create/deleteCustomModule, create/deleteCustomRecord; Urbis module generate | partial — flat records only; no relationships/views/permissions/dashboards per module, no draft/publish |
| Activities | `/dashboard/activities` | activities | `actions.ts` logActivity, addNote | working (related_id is a pasted UUID in the form — weak UX, no picker) |
| Tasks | `/dashboard/tasks` | tasks, visit_logs | `actions.ts` create/toggleTask; `batch-actions.ts` bulkTaskAction; `batch5-actions.ts` snoozeTask; `batch2-actions.ts` setTaskBlocker | working |
| Calendar | `/dashboard/calendar` | appointments, activities, tasks | `batch5-actions.ts` createAppointment | partial — own appointments list; no Google/Meet sync, no booking links |
| Approvals | `/dashboard/approvals` | approvals | `phase2-actions.ts` requestApproval, decideApproval; `batch3-actions.ts` requestDiscountApproval | working (generic request/decide; no multi-step chains evidence) |
| Templates | `/dashboard/templates` | sequences, canned_replies (seeded) | `phase3-actions.ts` applyTemplate (4 industry packs, idempotent); email templates in `batch4-actions.ts` createEmailTemplate | partial — starter packs + email templates; not a general template library |
| Quotes | `/dashboard/quotes`, `/new`, `/[id]`, public `/quote/[token]` | quotes, quote_items, sales_orders | `actions.ts` createQuote, updateQuoteStatus; `batch3-actions.ts` reviseQuote; `batch-actions.ts` createQuoteAcceptLink; `suite-actions.ts` convertQuoteToInvoice | working |
| Forms (CRM view) | `/dashboard/forms` (+builder/responses) | web_forms, form_submissions | see §6 | partial (see §6 gaps) |
| Import / Export | `/dashboard/import` | — (writes leads/contacts/accounts/products) | `growth-actions.ts` importRecords (CSV header matching), loadSampleData; export via `api/export?entity=` (leads/contacts/accounts/products/invoices) + `api/export-all` | working (CSV only; 5 export entities) |

### 7.2 Suite apps

| App | Route | Tables (main) | Server actions / engine (evidence) | Status |
|---|---|---|---|---|
| Books | `/dashboard/books`, `/[id]` | invoices, invoice_items, invoice_payments, expenses, vendor_bills, credit_notes, recurring_invoices/expenses, cash_book, cheques, journal_entries, fixed_assets, loans, instalments, expense_budgets/claims | `suite-actions.ts` createInvoice, markInvoicePaid, createExpense, convertQuoteToInvoice; `depth2-actions.ts` vendor bills; `growth-actions.ts` payment links, emailInvoice; `batch3-actions.ts` cash book/cheques/budgets/reconcileBankCsv; `components/depth2/books-depth.tsx` | partial — GST invoice/bills/TDS/GSTR-3B summary UI exists; no bank-feed auto-reconciliation, no IRN e-invoicing; payment-live depends on Razorpay keys (**unknown live**) |
| Inventory | `/dashboard/inventory`, `/labels` | products, warehouses, warehouse_stock, stock_adjustments/transfers, suppliers, purchase_orders/receives, sales_orders, bundle_items, serial_units, price_tiers/history | `suite-actions.ts` adjustStock, createInventoryItem; `depth2-actions.ts` warehouses, receivePurchase, transferStock, autoReorder; `batch2-actions.ts` suppliers, sales orders; `batch-actions.ts` createLowStockPO | working (barcode labels page exists; scanner flows unknown) |
| POS | `/dashboard/pos` | pos_tables, pos_orders, pos_sales | `depth3-actions.ts` createPosTable/Order, addPosItem, sendKot, settlePosOrder; `batch5-actions.ts` createPosSale; `components/depth3/pos-depth.tsx` | partial — tables/KOT/split/khata/Z-report UI + actions; no offline mode, no aggregator integration; stock/accounting coupling unverified **(Dec 22 Phase 4: POS settle now deducts stock + writes Books in code, live-unproven; offline/aggregator limits unchanged)** |
| Desk | `/dashboard/cases`, `/[id]` | cases, case_messages, case_views, departments, macros, canned_replies, sla_policies, kb_articles | `actions.ts` createCase, updateCaseStatus; `desk-actions.ts` replyToCase, applyMacro, createChildTicket, addCaseTime…; `batch2-actions.ts` autoAssignTickets, mergeTickets | working (no live chat; SLA clock depth unverified) |
| Desk settings | `/dashboard/cases/settings` | departments, sla_policies, macros, case_views | `desk-actions.ts` create/deleteDepartment, updateSlaPolicies, macro/view CRUD | working |
| WhatsApp | `/dashboard/whatsapp` | whatsapp_conversations, whatsapp_messages, whatsapp_templates, whatsapp_auto_replies, whatsapp_quick_replies | `actions.ts` sendWhatsAppMessage; `depth2-actions.ts` replyWhatsApp, conversation state, quick/auto replies; `growth-actions.ts` template broadcast; webhook `api/webhooks/whatsapp` | partial — one global Meta number/credential for all workspaces (env vars), not per-workspace; live depends on Meta config (**unknown**) |
| Campaigns | `/dashboard/campaigns`, `/[id]` | campaigns, campaign_members, audience_segments, email_templates, social_drafts, email_suppressions | `actions.ts` createCampaign; `depth2-actions.ts` saveCampaignBlocks, sendCampaign (A/B split); `components/campaign-builder.tsx`, `depth2/campaigns-depth.tsx` | partial — block builder (not drag-drop canvas), segments, A/B send in code; deliverability/tracking depth unknown; no open/click tracking evidence |
| Pages | `/dashboard/pages`, `/[id]`, public `/p/[org]/[page]` | pages, leads.page_id | `pages/actions.ts` (12 actions, §5) | partial (§5, §8) |
| Cadences | `/dashboard/sequences` | sequences, sequence_steps, sequence_enrollments, email_suppressions | `growth-actions.ts` createSequence, enrollInSequence, toggleSequence; cron sends due steps | working (email cadences; multi-channel depth unknown) |
| Automation | `/dashboard/automation`, `/[id]` | workflows (conditions/actions jsonb), workflow_runs, workflow_delayed_runs, outbound_webhooks, webhook_deliveries | `actions.ts` create/toggle/deleteWorkflow; `depth3-actions.ts` saveWorkflowSteps, testWorkflow, generateWebhookToken; engine `src/lib/workflows.ts` (7 trigger events: lead/deal created, deal stage/won/lost, case created, task overdue; actions incl. create_task, send_email, WhatsApp, delay); presets `growth-actions.ts` installAutomationPreset; inbound `api/hooks/workflow/[id]` | partial — single-condition filter (field equals/in), no branches, no visual canvas beyond step list (`workflow-builder.tsx`); Urbis workflows use same table |
| Projects | `/dashboard/projects`, `/[id]` | projects, tasks, project_milestones, project_checklist, project_templates, time_entries, change_requests | `suite-actions.ts` createProject/Task, updateProjectStatus; `depth2-actions.ts` templates, moveProjectTask, approveTimeEntry; `batch2-actions.ts` cloneProject, setTaskBlocker; `components/project-board.tsx`, `depth2/projects-depth.tsx` | partial — board/Gantt view (view-only), dependency via task blocker; timesheet approvals exist |
| Analytics | `/dashboard/reports` | analytics_dashboards, kpi_targets + reads across leads/deals/cases/activities/contracts/okrs | `depth3-actions.ts` save/deleteDashboard, setKpiTarget; `components/dashboard-builder.tsx`, `depth3/reports-depth.tsx` | partial — KPI/pivot/funnel over live queries; not full BI; no scheduled reports evidence |
| Verticals | `/dashboard/verticals` | vertical_records | `batch5-actions.ts` addVerticalRecord; `components/depth3/verticals-depth.tsx` | partial — generic records + presets for education/real-estate/manufacturing/logistics; not deep vertical workflows |
| People | `/dashboard/people`, `/payslip/[id]` | employees, attendance, leave_requests, payroll_runs, payslips, shifts, holidays, announcements, assets, expense_claims, checklist_state | `suite-actions.ts` employee/leave CRUD; `depth3-actions.ts` runPayroll, finalizePayroll, assignShift; `phase-actions.ts` markAttendance; `components/depth3/people-depth.tsx` | partial — PF/ESI/PT/TDS figures indicative; no Form 16/24Q; HR permission gating is role/custom-role only |
| Team Wiki | `/dashboard/help-internal` (public KB: `/kb/[slug]`, `/help`) | wiki_pages, kb_articles | `batch5-actions.ts` addWikiPage; `batch4-actions.ts` addKbArticle | partial — simple page list/add (53-line page); no versioning, no Urbis retrieval over it |
| Urbis AI | `/dashboard/ai` + floating panel everywhere | ai_actions, ai_patterns | `urbis-actions.ts` preview/execute/undo/chips/suggestions (§4) | partial (§4, §8) |

Also present but outside §36.1: Overview dashboard, All Apps launcher
(`src/lib/apps.ts`, 17 apps), Team & invites, Settings (custom fields/roles,
API keys, webhooks, audit log, branding, MFA), Billing (plans, Razorpay
checkout, subscriptions/payments/referrals), Notifications, Global search
(`/dashboard/search`, `api/search`), Go-live Setup checklist
(`/dashboard/setup` — probes tables/migrations; probe coverage has lagged new
migrations before), customer Portal (`/portal/[token]`), rating (`/rate/[caseId]`),
unsubscribe, marketing site (landing/blog/compare/tools/etc.).

**Missing (no evidence)**: builder projects/threads/messages/runs/versions,
site/multi-page model, collections/dynamic pages, asset library, image
generation, LLM provider, event outbox, Customer 360 unified profile (record
detail pages show related lists per entity only), form versions/mappings
beyond lead, custom-app views/permissions, workflow branches, email
open/click tracking, live chat, bank feeds, e-invoicing IRN, per-workspace
WhatsApp numbers, offline POS.

## 8. Known defects (with root-cause traces)

### 8.1 Nonsense headline: "Your neighbourhood with light and dark theme experts" (photography studio)

Reproduced locally against the real code:

```
analyzePrompt("create a website for a photography studio with light and dark theme", …)
→ { industry: "photography", variant: "studio", style: "dark",
    subject: "with light and dark theme",
    imageQuery: "with light and dark theme photography" }
```

Trace (`src/lib/urbis/generate.ts`):
1. `STYLE_WORDS` correctly detects `dark theme` → style, but
   `extractSubject()` never strips style/theme clauses. Its strip list
   (`SUBJECT_STRIP`) removes create/website/premium/modern… but not
   `with|light|dark|theme`. The "with …" strip only matches
   `with (services|prices|pricing|booking|enquiry|online booking)`.
2. `extractSubject` keeps the **last 5 words** of the segment, so
   "photography studio with light and dark theme" → subject
   `"with light and dark theme"` — the actual business is discarded.
3. `effectiveIndustry()`: subject is ≥2 words and ≠ variant label/industry
   label → `specific = true` → the good photography KB headlines
   (`knowledge.ts:392`, "Moments, kept beautifully by {name}"…) are
   **replaced** by `subjectCopy()` templates, one of which is
   `` `Your neighbourhood ${subject} experts` `` (`generate.ts:314`).
   Seeded pick lands on it → the screenshot headline. Same pollution flows
   into sub-copy, about, FAQs, derived services and `imageQuery`
   (hence irrelevant gallery images too).
4. No validation pass exists to catch a subject starting with a preposition
   or containing instruction words (theme/light/dark), and no test covers
   style-clause prompts. Root cause class: **instruction words leaking into
   the subject slot + subject-copy overriding a known-industry KB**.

### 8.2 Placeholder gallery tiles (letter tiles)

- Editor: `SafeImg` (`page-builder.tsx:118-133`) renders, on empty/failed
  src, a gradient div with `(label.trim()[0]).toUpperCase()` — the page
  title's first letter. Empty gallery explicitly renders 3 such tiles with
  label "✦" plus "Add image URLs in the panel →".
- Public: `PageImg` (`p/[orgSlug]/[pageSlug]/page.tsx:135-152`) always
  renders gradient + brand initial behind the `<img>`; a broken/hotlink-
  blocked URL leaves the letter tile visible. Empty gallery is hidden
  publicly, broken gallery is not.
- Why URLs break: images are hotlinks, never copied to storage — curated
  Unsplash IDs (`knowledge.ts`, 4 per industry, unverified at runtime) or
  Openverse/Wikimedia results (`images.ts`, verified once at generation
  within a 3s budget, then trusted forever). Polluted `imageQuery` (§8.1)
  also returns off-topic or no results → silent curated fallback. Alt text
  is always `""`. There is no asset record, no re-verification, no
  replace/regenerate UI per image (URL textarea only).

### 8.3 Editor follow-up "add another button that…" does nothing

`applyPagePrompt` (`src/lib/urbis/page-ai.ts:154-190`) is a fixed keyword
ladder: improve copy / improve layout / `add (faq|pricing|gallery|…|cta|…)`
section / rename heading / rename button text / centre / left / accent bg /
remove bg / hide-remove selected. **"button" is not an addable thing** —
`addMatch` has no `button` alternative, and the block model has no button
entity: hero/cta blocks carry a single `cta` label string with a hardcoded
href resolution in the renderer (form anchor → WhatsApp → tel). There is no
secondary CTA, no link target field, no per-button action. So
"add another button that opens WhatsApp" matches nothing → returns `null` →
editor shows "Urbis couldn't tell what to change…" (`page-builder.tsx`
`runAi`). Same class: any multi-part or compositional edit ("add a button
and make the hero dark") executes at most one clause. The transform is also
stateless — no memory of previous editor prompts.

### 8.4 Hardcoded suggestions (history, fixed — residual risk)

Urbis chips/suggestions previously named fixed example entities, so a
suggestion referencing another workspace's deal appeared in this workspace.
Now generated from org-scoped signals (`suggestions.ts`,
`fetchUrbisContext` in `urbis-actions.ts`, regression tests in
`tests/urbis-suggestions.test.ts`). Residual: empty-workspace setup chips,
default stage order, and KB testimonial/service content are still fixed
strings (see 8.5). Any future chip source must stay org-scoped.

### 8.5 Invented content presented as real

Generated pages include KB testimonials with invented names/quotes
(`knowledge.ts` per industry; `subjectCopy` "Happy customer" quotes),
invented service prices when the prompt gives none (`derivedServices`
multipliers), and 5-star ratings added by the composer
(`generate.ts` testimonials `rating: 5`). Nothing labels these as samples to
replace. This violates the spec's no-fake-testimonials rule and is a trust/
legal risk if published as-is.

### 8.6 Other defects found in this audit

- `pages.theme` check constraint vs 10 code themes (§3.3.1).
- Forms: `submission_limit` unenforced; required+hidden-by-logic deadlock;
  payment field takes no payment; file/signature data-URL truncation (§6).
- Urbis execute has no idempotency; preview→confirm not token-bound; custom-
  role app permissions ignored; `ai_actions` logging best-effort (undo may
  silently not exist); report/search answers are 5 hardcoded branches, not
  general Ask.
- Page save accepts unvalidated blocks jsonb; editor/public variant tables
  duplicated; publish overwrites live with no version/rollback.
- Rate limiting is in-memory per instance (`src/lib/rate-limit.ts` usage in
  public endpoints) — resets on cold start, not shared across instances.
- Setup page migration probes have lagged behind new migrations before
  (can show all-green while a migration is missing) — probe list must be
  audited whenever a migration is added.
- `activities` create form asks for a raw related UUID.
- Panel copy claims "no external calls" while generation calls
  Openverse/Wikimedia.

## 9. Data flows, risks

### 9.1 Current data flows (text diagram)

```
Browser (RSC + client components)
  │  Supabase cookie session (@supabase/ssr)          src/proxy.ts guard
  ▼
Next.js server (Vercel bom1)
  ├─ Server Components ──► Supabase Postgres (anon/publishable key + RLS)
  ├─ Server Actions ─────► getOrgContext() [membership + cookie] ──► tables (org_id scoped)
  │     ├─ Urbis: prompt ─► semantics/parser ─► preview card ─► confirm ─► direct table write
  │     │            └─ page/form generate ─► knowledge/generate ─► images.ts ─► Openverse/Wikimedia
  │     └─ Pages editor autosave ─► pages.draft_blocks ─► publish ─► pages.blocks
  ├─ Route handlers: billing/webhooks/cron/export/api-v1/search/inbound
  │     └─ service-role client (RLS bypass; org_id scoped in code)
  └─ Email (Resend) · Razorpay checkout/webhook · WhatsApp Cloud API

Public visitor
  ├─ /p/[orgSlug]/[pageSlug] ─► service client ─► published page + products/testimonials
  │     └─ enquiry ─► leads insert (page_id) ─► CRM
  ├─ /f/[slug] ─► submitWebForm ─► lead + form_submissions + note + notify + outbound webhook
  └─ /quote/[token], /portal/[token], /kb/[slug], /widget/[slug]

Cron (Vercel daily + external pinger) ─► /api/cron/daily ─► sequences due,
  delayed workflow runs, reminders, SLA checks (service client)
Workflows: record event (in action code) ─► fireWorkflows ─► tasks/email/
  WhatsApp/delay ─► workflow_runs log        (no outbox; inline, best-effort)
```

### 9.2 Risks for the rebuild

1. **Tenant isolation via service client**: public/API/cron paths bypass RLS;
   a missing `org_id` filter is a cross-tenant leak. New builder tables must
   default to RLS + user client; service client only where justified.
2. **Migration drift**: ram applies migrations manually; code already carries
   many pre-migration fallbacks. Every new table needs grants + RLS +
   `notify pgrst` + a Setup probe + graceful degradation, or features fail
   silently in legacy mode.
3. **Unvalidated jsonb** (blocks/fields/actions): adding a typed schema must
   migrate/validate existing rows without breaking published pages/forms.
4. **Fake content liability** (§8.5) and hotlinked-image licence/availability
   (§8.2): assets must be copied to storage with attribution records.
5. **No idempotency/audit immutability**: `ai_actions` is mutable and
   best-effort; approvals aren't bound to payloads. Do-mode needs proposal +
   token + run records before broadening write tools.
6. **Permission granularity**: custom roles are nav-level + partial action
   checks; Urbis ignores them. People/finance need explicit tool gates.
7. **Single-number WhatsApp + global secrets**: cross-workspace blast radius
   if mis-scoped; consent/unsubscribe handling must precede Urbis sends.
8. **Performance**: Urbis target search fetches 300 rows and ranks in memory;
   AI page loads up to 1,000 activities/500 invoices per render. Project
   history retrieval needs indexed, paginated queries.
9. **Theme constraint + slug collisions**: generated slugs use 3-char random
   suffixes; theme check mismatch (§3.3) can fail generation outright.
10. **No E2E/RLS tests**: 273 unit tests cover pure functions only; tenant
    isolation and publish/submit journeys are untested automatically.

## 10. Proposed migrations for builder projects/threads/messages/runs/versions

Additive only, one timestamped file per phase slice, each with table grants +
RLS (member-read/editor-write via `is_org_member`/`can_edit_org`) +
`notify pgrst, 'reload schema'`. Names below are proposals to adapt after
Phase 1 design; **nothing here exists yet**. Existing `ai_actions`/
`ai_patterns`/`pages`/`web_forms` rows are preserved and linked, not replaced.

| Proposed table | Purpose / key columns | Links to existing |
|---|---|---|
| `builder_projects` | id, org_id, created_by, kind (`site`/`page`/`form`/`custom_app`/`workflow`/`dashboard`), title, status (`draft`/`in_review`/`published`/`archived`), brief jsonb, brand_kit jsonb, summary text (rolling), current_version_id, timestamps, deleted_at | org; optional page_id/form_id/module_id/workflow_id FKs (nullable, set-null) so current Pages/Forms become project artifacts without data move |
| `builder_threads` | id, org_id, project_id FK cascade, title, mode (`ask`/`do`/`build`), created_by, last_message_at, archived_at | project; a project has ≥1 thread; standalone Ask threads have project_id null |
| `builder_messages` | id, org_id, thread_id FK cascade, role (`user`/`assistant`/`system`/`tool`), content text, structured jsonb (plan/card/clarify payload), run_id FK nullable, created_by, created_at; index (thread_id, created_at) | thread; replaces panel-only state; `ai_actions` rows can be backfilled as tool messages later (optional) |
| `builder_runs` | id, org_id, project_id/thread_id/message_id FKs, kind (`plan`/`build`/`edit`/`action`/`publish`/`validate`), status (`queued`/`running`/`awaiting_approval`/`succeeded`/`failed`/`cancelled`), provider/model text nullable, input jsonb, output jsonb, error text, idempotency_key unique per org, started_at/finished_at, created_by | project/thread; durable progress + reload recovery; approval binding lives here or in `builder_approvals` |
| `builder_versions` | id, org_id, project_id FK cascade, version_no int (unique per project), label, snapshot jsonb (typed page/form/app schema), diff_summary text, created_by, run_id FK nullable, created_at | project; publish points project.current_version_id here; restore = new version copying snapshot (never mutate history) |
| `builder_artifacts` | id, org_id, project_id, version_id nullable, kind (`page`/`form`/`module`/`workflow`/`dashboard`), entity_id uuid, path/slug, status | bridges versions to real `pages`/`web_forms`/`custom_modules`/`workflows` rows |
| `builder_assets` | id, org_id, project_id nullable, storage_path (new private/public media bucket TBD), source (`upload`/`generated`/`stock`), provider, licence, attribution, alt_text, width/height, created_by | replaces hotlinks; gallery/hero reference asset ids |
| `builder_approvals` | id, org_id, run_id FK, payload_hash, approved_by, expires_at, consumed_at, decision | binds confirm card to exact payload (Do-mode) |
| `domain_events` / `event_outbox` (Phase 4) | id, org_id, event_type, entity_type/id, correlation_id, schema_version, payload jsonb (minimal), status, attempts, available_at, processed_at | supersedes inline `fireWorkflows` calls gradually; `workflow_runs` kept for history |

Also needed in the same programme (separate additive files): widen
`pages.theme` check to the 10 code themes (or move theme fully into design
jsonb); `form_versions` + `form_submissions.form_version_id`; page/site
tables if multi-page is adopted (`sites`, `site_pages` or `pages.site_id` +
`path`) — decide in Phase 2 design, do not pre-create. Rollback for all of
the above = drop new tables / ignore new columns; no existing data is
rewritten, so rollback is safe until backfills run.

## 11. Environment variables (names only)

From `.env.example`, cross-checked against `process.env.*` in `src/**` — the
two sets match exactly (18 names). No LLM/image-provider variables exist.

```
NEXT_PUBLIC_APP_URL
NEXT_PUBLIC_SUPABASE_URL
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
SUPABASE_SECRET_KEY
RESEND_API_KEY
RESEND_FROM_EMAIL
RAZORPAY_KEY_ID
RAZORPAY_KEY_SECRET
RAZORPAY_WEBHOOK_SECRET
WHATSAPP_TOKEN
WHATSAPP_PHONE_NUMBER_ID
WHATSAPP_VERIFY_TOKEN
WHATSAPP_API_VERSION
META_APP_SECRET
CRON_SECRET
UNSUBSCRIBE_SECRET
INBOUND_LEAD_SECRET
INBOUND_EMAIL_SECRET
```

Which are actually set in Vercel / Supabase Auth SMTP + redirect URLs /
Razorpay webhook events: **unknown from repo** (check `/api/health` booleans
live; never print values).

## 12. Baseline verification (this audit)

- `npm run typecheck` (`tsc --noEmit`, strict): **pass, zero errors**.
- `npm test` (`node --test`, 8 files): **273 pass, 0 fail** (~2.8s).
  Warnings: `MODULE_TYPELESS_PACKAGE_JSON` reparsing notices only.
- No lint script in `package.json`; production build not run (audit scope).
- Defect §8.1 reproduced by executing `analyzePrompt` from
  `src/lib/urbis/generate.ts` directly (output quoted in §8.1).
- Working tree was clean before this file; this audit adds only
  `docs/URBIS_YOURBIZZ_AUDIT.md`. No code, migration, or config changes.

## 13. Weakest areas / Phase 1 entry points

1. **No project/thread persistence** — every Urbis/Pages/Forms conversation
   evaporates; continuation ("change the header") is impossible by
   construction. Phase 1 foundation (§10) is the unblock.
2. **Subject/copy generation** (§8.1, §8.5): instruction leakage, KB override,
   invented testimonials/prices, no validation pass. Needs typed blueprint +
   validation before any visual rebuild matters.
3. **Block model**: untyped jsonb, single-CTA buttons, duplicated renderer
   logic, no versions/rollback, hotlinked images (§5, §8.2, §8.3).
4. **Forms lifecycle**: no versions/draft, mapping only to Lead, payment/
   file fields are façades (§6).
5. **Do-mode safety**: direct table writes, no idempotency, no approval
   binding, custom-role permissions ignored (§4.3).
6. **Integration**: inline workflow firing, 7 events, no outbox/Customer 360;
   cross-app journeys in spec §11 mostly do not exist as code paths yet.


## Phase 7 addendum (2026-12-19) — outcome vs this audit

Phases 1–7 are complete in code (commits 36bc023 → Phase 7);
`docs/IMPLEMENTATION_STATUS.md` carries the §18 acceptance table.
The audit defects in §8 are addressed: headline coherence gate +
copy-coherence generation, verified-images-only (no letter tiles),
follow-up chat edits as apply/discard proposals, workspace-derived
suggestions, no invented testimonials. Remaining honest gaps are
listed in IMPLEMENTATION_STATUS (asset-library image storage,
external LLM/image providers off, live retest pending ram applying
migrations 20261219140000–20261219180000 in order). This audit file
is otherwise preserved as the Phase 0 record.
