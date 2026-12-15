# YourBizz architecture

## Stack

- **Next.js 16** (App Router, Server Components + Server Actions) on Vercel
- **Supabase**: Postgres (RLS multi-tenancy), Auth (email/password,
  magic links), private Storage bucket `org-files`
- **Resend**: all email, including Supabase Auth SMTP
- **Razorpay**: plan checkout + `payment.captured` webhook
- **WhatsApp Cloud API** (optional): send + signed inbound webhook

## Tenancy

Every business row carries `org_id`. Membership lives in
`organization_members` with roles `owner/admin/manager/rep/viewer`.
RLS helper functions (`is_org_member`, `org_role`, `can_edit_org`) are
`security definer` and created **after** the tables they read — the
ordering bug that made earlier migrations fail in the SQL editor.

The active workspace is a cookie that is only honoured when the user
is actually a member of that org (`src/lib/org.ts`), so it can never
be used to reach another tenant.

## Apps and tables

CRM (accounts, contacts, leads, deal_stages, deals, activities, tasks,
quotes + items, notes), Forms (web_forms, form_submissions), Books
(invoices + items, expenses), Inventory (products with stock), Desk
(cases), Campaigns (+ members), Projects, People (employees,
leave_requests), Automation (workflows, workflow_runs), comms
(whatsapp_messages, email_logs, notifications), billing
(subscriptions, payments), governance (organization_invites,
audit_events, security_events, custom_fields).

## Money

`src/lib/plans.ts` is the single source of truth for plan prices and
limits; landing, billing UI, checkout amounts and limit enforcement
all read it. A payment activates a plan for 30 days via
`activatePlan()` (`src/lib/billing.ts`), idempotent by
`razorpay_payment_id`. Free workspaces get Growth limits during a
14-day trial (`effectivePlanId`).

## Request flow

`src/proxy.ts` refreshes the Supabase session and guards app routes.
Server Actions re-resolve the org context server-side on every call
and write through the member's client so RLS is the final guard. The
service-role client is used only where RLS cannot apply: public form
submissions, invite acceptance, webhooks, billing activation, audit
writes. Audit/workflow side-effects are best-effort so a missing
service key can never fake-fail a record that already saved.

## Intelligence

`src/lib/ai-engine.ts` computes lead scores, win probability,
next-best-actions and duplicate detection with transparent rules in
our own backend. Zero external AI calls; customer data never leaves
the database for scoring.
