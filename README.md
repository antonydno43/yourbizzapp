# YourBizz

The all-in-one business suite for small companies — our own apps for the
jobs businesses buy Zoho One for, under one login and one workspace.
Built on **Next.js 16 + Supabase (auth, Postgres, storage) + Resend
(email) + Razorpay (billing) + Vercel**. No Zoho integration, no
external AI calls.

## Apps in the suite

| App | What it does |
| --- | --- |
| **CRM** | Leads (scored), contacts, accounts, deals kanban, activities, tasks, quotes |
| **Forms** | Public web-to-lead forms with honeypot anti-spam → leads automatically |
| **Books** | GST invoices, mark-paid, expenses, collected/outstanding totals |
| **Inventory** | Products, stock levels, reorder alerts, stock adjustments |
| **Desk** | Support tickets with priority, status and SLA due dates |
| **Campaigns** | Email campaigns sent through Resend |
| **WhatsApp** | Send from record timelines; signed inbound webhook |
| **Projects** | Projects with budgets, progress and their own tasks |
| **People** | Employees, departments, leave requests and approvals |
| **Automation** | Trigger → action workflows with run logs |
| **Analytics** | Reports, weighted forecast, YourBizz Intelligence insights |
| **Team & Billing** | Email invites with strict roles; Razorpay plans with enforced limits |

Plans (per workspace/month, + GST): **Free ₹0** · **Starter ₹499** ·
**Growth ₹999** · **Scale ₹2,499**. Every new workspace gets a 14-day
Growth trial. Limits (seats, records, forms, workflows) are enforced
in code from a single source of truth (`src/lib/plans.ts`).

## Setup — exactly these steps

### 1. Supabase (database, auth, storage)

1. Create a Supabase project.
2. **SQL Editor → New query**, paste the whole file
   `supabase/migrations/20261215000000_yourbizz_core.sql`, and **Run**.
   Then run the later migrations in filename order
   (`20261215130000_…`, `20261215140000_…`, `20261215150000_…`).
   Every migration is idempotent — running one again is safe and
   will not error.
3. **Authentication → URL Configuration**: set Site URL to your Vercel
   URL and add `https://your-app.vercel.app/auth/callback` to Redirect
   URLs (plus `http://localhost:3000/auth/callback` for local dev).
4. **Authentication → SMTP Settings** (all mail through Resend only):
   host `smtp.resend.com`, port `465`, username `resend`, password =
   your Resend API key, sender = your verified From address.
5. **Authentication → Policies**: minimum password length **10**,
   require letters + digits. Optional but recommended:
   **Bot and Abuse Protection** → enable CAPTCHA (Turnstile/hCaptcha).

### 2. Resend (email)

1. Verify your sending domain in Resend (SPF/DKIM DNS records).
2. Create an API key. `RESEND_FROM_EMAIL` must be on the verified domain.

### 3. Vercel (hosting)

1. Import this GitHub repo. Framework preset: **Next.js** (auto-detected).
   No build settings to change.
2. Add the environment variables below, then deploy.
3. Open `https://your-app.vercel.app/api/health` — every `configured`
   flag you set up should read `true`.

### 4. Razorpay (monetization)

1. Dashboard → Settings → API Keys: copy Key ID + Key Secret.
2. Settings → Webhooks: add `https://your-app.vercel.app/api/webhooks/razorpay`,
   subscribe to **`payment.captured`**, **`subscription.activated`**,
   **`subscription.charged`**, **`subscription.cancelled`**,
   **`subscription.halted`** and **`payment_link.paid`**, copy the webhook secret.
3. Complete Razorpay KYC/activation with the Privacy, Terms and Refund
   pages already in this app (`/privacy`, `/terms`, `/refund`).

### 5. WhatsApp (optional)

Meta app → WhatsApp → API Setup for the token + phone number ID;
webhook URL `https://your-app.vercel.app/api/webhooks/whatsapp` with
your `WHATSAPP_VERIFY_TOKEN`; set `META_APP_SECRET` from App Settings
so inbound payloads are signature-verified.

## Environment variables (Vercel)

| Variable | Required | Where to get it |
| --- | --- | --- |
| `NEXT_PUBLIC_APP_URL` | ✅ | Your Vercel URL, no trailing slash |
| `NEXT_PUBLIC_SUPABASE_URL` | ✅ | Supabase → Settings → API |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | ✅ | Supabase → Settings → API |
| `SUPABASE_SECRET_KEY` | ✅ | Supabase → Settings → API (secret key, server only) |
| `RESEND_API_KEY` | ✅ | Resend → API Keys |
| `RESEND_FROM_EMAIL` | ✅ | e.g. `YourBizz <hello@yourdomain.com>` |
| `RAZORPAY_KEY_ID` | For billing | Razorpay → Settings → API Keys |
| `RAZORPAY_KEY_SECRET` | For billing | Razorpay → Settings → API Keys |
| `RAZORPAY_WEBHOOK_SECRET` | For billing | Razorpay → Settings → Webhooks |
| `WHATSAPP_TOKEN` | Optional | Meta app → WhatsApp → API Setup |
| `WHATSAPP_PHONE_NUMBER_ID` | Optional | Meta app → WhatsApp → API Setup |
| `WHATSAPP_VERIFY_TOKEN` | Optional | Any secret string you choose |
| `WHATSAPP_API_VERSION` | Optional | `v21.0` |
| `META_APP_SECRET` | With WhatsApp | Meta app → Settings → Basic |
| `CRON_SECRET` | Optional | Any long random string; protects the daily cron (sequences, invoice reminders, SLA alerts) |
| `UNSUBSCRIBE_SECRET` | Optional | Any long random string; signs unsubscribe links (falls back to the Supabase secret key) |

Nothing else is read by the code — do not add extra variables.

## Security model

- **Tenant isolation in Postgres**: Row Level Security on all 36 tables;
  a workspace can only ever access its own rows. Verified against a
  real Postgres instance, including the classic self-join hole
  (joining another workspace as owner) — closed.
- **Honeypot anti-bot** on signup, login, password reset and public
  forms, plus minimum fill-time and per-IP rate limits. Bots get a
  silent fake success.
- **Auth**: Supabase email/password + magic links, 10+ character
  password policy, generic errors (no account enumeration),
  open-redirect-proof callbacks, session refresh in `src/proxy.ts`.
- **Invites**: 256-bit tokens stored only as SHA-256 hashes, 7-day
  expiry, email match required, owner can never be invited.
- **Payments**: plan/amount read from the Razorpay order server-side,
  constant-time signature checks, idempotent payments ledger, and a
  database trigger so a workspace cannot upgrade its own plan.
- **Headers**: CSP, HSTS, anti-clickjacking, nosniff, referrer and
  permissions policies on every response.
- **Audit**: append-only audit trail; security events (honeypot hits,
  rate limits) logged for owner/admin review.
- **Storage**: private `org-files` bucket; paths are `<org_id>/…` and
  policies enforce workspace membership.

## Development

```bash
npm ci
cp .env.example .env.local   # fill in your values
npm run dev                  # http://localhost:3000
npm run typecheck            # tsc --noEmit
npm test                     # unit tests (node --test)
npm run build                # production build
```

## Docs

- `docs/ARCHITECTURE.md` — system design and data model
- `docs/SECURITY.md` — threat model and controls
- `docs/DEPLOYMENT.md` — go-live checklist and operations


Migrations run in filename order; latest is `20261215180000_phases11_15.sql, then 20261215190000_batches_a_d.sql, then 20261215200000_batches_e_n.sql` (additive, idempotent).

## Phases 1–5 (Dec 2026)

- **Efficiency:** pagination, loading skeletons, keyboard shortcuts (`/`, `n`, `d`, `b`, `t`), client error reporting to function logs, GitHub Actions CI (typecheck + tests + build), hot-path indexes. Web app only — no store app.
- **Depth:** lead bulk actions + duplicate merge; recurring invoices (daily cron), credit notes, GSTR-1 CSV; Desk canned replies; purchase orders with receive-to-stock; attendance; project milestones + time tracking; form embed/QR/chat widget.
- **Intelligence:** cash-flow forecast, hot-untouched leads, churn-risk accounts, SLA-risk tickets on Analytics.
- **Integrations:** API keys + `GET/POST /api/v1/leads`, signed outbound webhooks, website chat widget, Google sign-in (enable the Google provider in Supabase Auth → Providers).
- **Trust:** TOTP MFA in Settings, audit-trail CSV export, `/help` centre, Hindi navigation toggle, DPDP consent record at signup.

## Phases 6–10 (Dec 2026)

- **Speed/quality:** trigram search indexes, record attachments (private bucket, signed URLs), public `/status`, optimistic kanban.
- **Revenue:** partial invoice payments + receipts, customer statement + HSN CSV exports, deal line items (amount auto-syncs), round-robin lead assignment rules.
- **Team:** custom per-app roles, one approvals engine (discount/expense/leave), calendar month view, @mention notifications in notes.
- **Customer-facing:** magic-link customer portal, workspace branding + white-label name, referral link, annual billing (12 months for the price of 10).
- **Scale:** Hindi/Tamil/Telugu/Marathi navigation, multi-currency setting, `/security` trust page, API v1 contacts/deals/invoices + `/docs/api`.

## Phases 11–15 (Dec 2026)

- **Go-live:** `/dashboard/setup` wizard checking migrations + integrations against real state; `node scripts/smoke.mjs` post-deploy checks.
- **Daily speed:** Ctrl+K command palette, inline lead status, email-to-record (`POST /api/inbound/email`, secret header, fail-closed), per-user preferences.
- **Money loop:** dunning + trial-ending reminders in the daily cron, Tally XML + e-invoice JSON exports, approved expenses post into Books.
- **Growth:** industry templates gallery, `/changelog`, in-app feedback/NPS.
- **Platform:** API v1 write endpoints (contacts/deals), audit-trail filtering, retention archiving, performance budget in CI.
- Optional env: `INBOUND_EMAIL_SECRET` for email-to-record.

## Batches A–D — 20 efficiency upgrades (Dec 2026)

Saved views (contacts/accounts) + bulk contacts/tasks, unified record
timeline, duplicate-lead guard, palette recents; quote acceptance links
(`/quote/[token]`, auto-invoice), one-click invoice email + payment link,
low-stock PO, leave balance, project budget vs actual; ticket satisfaction
(`/rate/[caseId]` signed links), form success message/redirect/two-step,
WhatsApp opt-in in broadcasts, portal raise-ticket + accept-quote; login
history, Monday weekly owner report (cron), custom domain field, API usage
+ rate-limit headers, accessibility (skip link, focus states).
Migration: `20261215190000_batches_a_d.sql` (additive, idempotent).

## Batches E–N — 50 efficiency upgrades (Dec 2026)

CRM ageing/quick-add/contact-360/follow-ups; GST slabs, GSTIN/state,
expense payment mode, P&L, receivables ageing; SKU/barcode search, stock
adjustments, suppliers, sales orders, supplier PO email; first-response
timer, ticket auto-assign/merge, SLA escalation, help search; campaign
A/B subject, source ROI, form conversion, WhatsApp catalogue, birthday
greetings; employee documents, attendance CSV, project clone, task
dependencies, workload; Desk/Books presets, win probability, churn
playbook, Sunday-safe reminders, duplicate scan; portal payment history
+ callback, quote expiry reminders, WhatsApp ticket updates, Hindi/Tamil
invoice; export-everything JSON, status history, session/IP settings;
usage warnings, trial coupons, referral ledger, onboarding drip, public
roadmap (`/roadmap`). Migration: `20261215200000_batches_e_n.sql`.

## Groups 1–10 (100 upgrades, migration `20261215210000_groups_1_10.sql`)

CRM intelligence (next-best-action, velocity/slip/forecast-by-rep, reactivation,
win/loss, engagement, best-time), sales execution (quote versioning, discount
approval, call outcomes, meeting notes, UTM), finance (cash book, cheques,
expense budgets, recurring expenses, bank CSV reconciliation), inventory
(batch/expiry/location, bundles, dead-stock/expiry alerts, audit sheet), desk
(tags, agent leaderboard, CSAT export), marketing (landing/lead-magnet,
festive calendar, review requests, sequence performance), people
(announcements, holidays, assets, expense claims), projects (deliverable
checklist, risks/retainer, profitability), platform (API scopes, webhook
delivery log, platform controls), company (NPS, investor metrics, exit
survey, /partners, /academy).

## 200 upgrades (migration `20261215220000_groups_200.sql`)

Lead quality (phone/email-typo/junk/completeness, VIP, do-not-contact),
collections queue + instalments + promise-to-pay/dispute/late-fee + doc types
(proforma/challan/debit note) + e-way fields, email templates + subject
scorer + spam check, segments, scheduled messages (cron-sent), social queue,
serial/warranty, ABC analysis, stock transfers, order delivery tracking,
knowledge base, sentiment watch, salary structure, org chart, change
requests, project RAG health, cohorts/anomaly, lead-capture webhook
(`/api/inbound/lead`, INBOUND_LEAD_SECRET — IndiaMART/JustDial/Facebook/
Zapier), cookie banner, sales visit log, email signature, status incidents,
UPI/pay QR on invoices, /careers /enterprise /press, changelog RSS.

## 500 upgrades (migration `20261215230000_groups_500.sql`)

New surfaces: **POS** (`/dashboard/pos` — counter billing cash/UPI/card/khata,
day-end tally), **Verticals** (`/dashboard/verticals` — education admissions/
fees, real-estate properties/site-visits, manufacturing work orders, logistics
trips, retail offers, services packages), **Team Wiki**, appointments on
Calendar, journals/fixed-assets/loans in Books, OKRs + contracts in Reports,
PWA manifest (home-screen, no store), public pages: /compare /blog /glossary
/trust /about /roi /migration /tools/gst-calculator, expanded sitemap.
Remaining groups (capture/nurture/deals/accounts/contacts/activities/email/
WhatsApp/campaigns/forms depth, tax/payments/inventory/orders/desk/people/
payroll/projects/automation/analytics/AI/integrations/API/security/
compliance/UX/mobile/monetization/growth/SEO/support/reliability/data/
collaboration/finance-ops/sales-ops/CS/international/i18n/admin/packs/
ecosystem/company) extend the existing modules named in the plan delivered
2026-12-15; schema support: appointments, pos_sales, loyalty_points,
vertical_records, journal_entries, fixed_assets, loans, okrs, wiki_pages,
contracts, task recurrence/snooze, deal forecast category, account hierarchy,
contact role/language.

## Forms depth (migration `20261215240000_forms_depth.sql`)

Zoho Forms / Jotform-class builder at `/dashboard/forms/[id]/builder`:
40 field types (name/email/phone/address, text/number/currency, dropdown/
radio/checkboxes/multi-select/image-choice/yes-no/ranking/matrix-Likert,
date/time/appointment, star rating/opinion scale/NPS/slider, file upload,
signature pad, terms/consent, calculation with GST factor, payment amount,
repeatable subform rows, hidden, unique ID, geolocation, heading/
description/divider/page-break), drag reorder, duplicate, per-field
settings, conditional logic (show when), quiz scoring, lead field mapping,
6 templates, classic + card (one-at-a-time) modes, live preview.
Responses inbox with per-question charts, averages, conversion, CSV export.
Legacy fixed-field forms keep working when no builder fields are saved.

## CRM depth (migration `20261216170000_crm_depth.sql`)

Zoho CRM + HubSpot Sales Hub depth: multiple pipelines with per-pipeline
stages (Sales/Renewals/Partners templates), Blueprint-style stage gating
(required fields + required note enforced server-side on board drag and
detail move, with the exact missing fields shown), forecast categories
(pipeline/best case/most likely/commit) with rollup on Deals, per-stage
playbook checklists with progress on the deal, custom modules/records
(user-defined record types linked to contacts/accounts), territories,
mass-update territory/source on Leads, cadences (sequence steps can be
email/call/WhatsApp/task — non-email steps create tasks via daily cron),
and validation rules on custom fields (required, regex, min/max).
Legacy deals/stages are backfilled into a default pipeline by the
migration; gating defaults off so nothing breaks.

## Desk depth (migration `20261216190000_desk_depth.sql`)

Zoho Desk + Zendesk depth: departments (Support/Billing/Technical seeded),
SLA policies per priority (first-response + resolution targets seeded,
editable; new tickets get both clocks, breach escalation already in cron),
agent workspace per ticket (`/dashboard/cases/[id]`: conversation thread
with public replies vs internal notes, customer context + history,
child tickets, time logging, SLA panel), macros (reply + status/priority/
tags/assignee in one click; canned replies kept as text-only), saved views
+ built-in queues (mine/unassigned/urgent/breaching/waiting), ticket
type/channel/category, custom fields on tickets, and a public help center
at `/kb/<workspace-slug>` from published KB articles. Public replies email
the customer via Resend when configured.

## Depth batch 2 (migration `20261216210000_depth_batch2.sql`)

- **Books** (vs Zoho Books/Tally): vendor bills & payables with GST input
  credit + TDS, part/full payments, balance-sheet snapshot, GSTR-3B-style
  monthly summary (output − input GST).
- **Inventory** (vs Zoho Inventory): warehouses (Main seeded) + stock by
  location (product total = sum), purchase receives against POs,
  auto-reorder draft PO, printable barcode/SKU labels, picklist.
- **Campaigns** (vs Mailchimp/Zoho Campaigns): block email builder with
  live preview at `/dashboard/campaigns/[id]`, lead segments
  (source/status/min score), real A/B subject split send with
  suppression checks, per-variant open/CTR report.
- **WhatsApp** (vs Interakt/Wati): shared team inbox grouped by phone
  (assign/label/resolve), quick replies, keyword auto-replies fired from
  the webhook, delivery/read report.
- **Projects** (vs Zoho Projects/Asana): project templates → dated tasks,
  kanban board with dependency gates, Gantt timeline, progress,
  timesheet approvals.

## Depth batch 3 (migration `20261216230000_depth_batch3.sql`)

- **People** (vs Zoho People/Keka): India payroll run — PF 12% (₹15k
  cap), ESI 0.75% ≤₹21k, PT, new-regime TDS estimate, LOP from
  attendance; payslips + printable payslip page; shift roster.
- **Automation** (vs Zoho Flow/Zapier): multi-step builder with filter,
  delays (cron-executed), notify-team / create-ticket / webhook-POST /
  move-deal actions, test runs, webhook trigger endpoint with
  hashed token (`/api/hooks/workflow/[id]`).
- **Analytics** (vs Zoho Analytics): saved KPI dashboards, monthly KPI
  targets with progress, sales funnel, leads pivot (source × status).
- **POS/Verticals** (vs Vyapar/Petpooja): floor tables (6 seeded), KOT
  orders, split bills, discount + 5% GST, khata mode, day-end Z report
  by payment mode; industry playbook cards with live counts.
