# YourBizz — Feature / Capability Registry

Phase 8 dedupe. Machine-checkable source: `src/lib/feature-registry.ts`
(this document mirrors it; `tests/phase8-registry.test.ts` asserts unique
feature ids, unique table ownership, and that every migration table has
exactly one owner). Regenerate this table from the registry when it changes.

## Rules

1. Every feature has exactly **one canonical owner**. Other surfaces call
   the owner; they never re-implement it.
2. Every database table is owned by exactly **one feature** (sole writer
   of record). Other features may read it; writes go through the owner or
   a documented integration event (domain-events outbox).
3. A new capability that overlaps an entry extends that entry. A genuinely
   new capability adds a registry entry in the same change.
4. `Aliases / retired` names duplicate surfaces that were consolidated, so
   nobody resurrects them.

## Registry

| Feature | App | Canonical owner | API / surfaces | Owned tables |
|---|---|---|---|---|
| **Workspaces, members, invites, roles** (`workspace-identity`) | platform | src/lib/org.ts + src/app/dashboard/team + onboarding actions | /dashboard/team; /onboarding; switchWorkspace | `organizations`, `organization_members`, `organization_invites`, `profiles`, `user_prefs`, `custom_roles`, `checklist_state` |
| **Plans, subscriptions, trial, referrals** (`billing-subscriptions`) | platform | src/lib/plans.ts + src/lib/billing.ts + src/lib/billing-core.ts + src/lib/plan-limits.ts | /dashboard/billing; /api/webhooks/razorpay; checkWorkflowLimit/checkRecordLimit (plan-limits.ts) | `subscriptions`, `payments`, `trial_coupons`, `referrals`, `affiliate_payouts` |
| **Public API v1 + API keys** (`public-api`) | platform | src/lib/api-auth.ts (guardApiRequest: rate limit + authenticateApiKey + scope) | /api/v1/leads; /api/v1/contacts; /api/v1/deals; /api/v1/invoices; /dashboard/settings (key management) | `api_keys` |
| **Global search (palette, search page, Urbis tools)** (`global-search`) | platform | src/lib/search-service.ts (SEARCH_ENTITIES + searchWorkspace) | /api/search; /dashboard/search; crm.search_customers tool; custom.search_records tool | — |
| **Send core (consent, dispatch, logging, scheduling)** (`send-core`) | platform | src/lib/send-core.ts (checkSendConsent, dispatchEmail, dispatchWhatsApp, loadEmailExclusions, unsubscribeFooter, nextSendAt) | campaigns send; sequence cron; automation send_email/send_whatsapp; scheduled-messages cron | `email_logs`, `email_suppressions` |
| **Email provider + sender identity** (`email-provider`) | platform | src/lib/email.ts (sendEmail/emailShell) + src/lib/email-identity.ts (loadSenderIdentity) + src/lib/unsubscribe.ts | /api/webhooks/resend; /unsubscribe | — |
| **Domain events / outbox / outbound webhooks** (`domain-events`) | platform | src/lib/integration/events.ts + events-core.ts + src/lib/outbound-webhooks.ts | /api/hooks/workflow/[id]; cron outbox sweep | `domain_events`, `event_outbox`, `event_consumer_runs`, `outbound_webhooks`, `webhook_deliveries` |
| **Notifications, audit, security events** (`notifications-audit`) | platform | src/lib/audit.ts + dashboard notifications | /dashboard/notifications; /api/client-error; /api/login-event | `notifications`, `audit_events`, `security_events`, `login_events`, `status_checks` |
| **CSV import / export** (`import-export`) | platform | src/app/dashboard/import + src/app/api/export + export-all + src/lib/csv.ts | /dashboard/import; /api/export; /api/export-all | `saved_views` |
| **Approvals** (`approvals`) | platform | src/app/dashboard/approvals (+ workflow approval gate in src/lib/workflows.ts) | /dashboard/approvals | `approvals` |
| **Customer portal** (`customer-portal`) | platform | src/app/portal/[token] | /portal/[token] | `portal_tokens` |
| **Leads, contacts, accounts (canonical customer)** (`crm-customers`) | crm | src/app/dashboard/{leads,contacts,accounts} + src/lib/crm.ts + src/lib/assignment.ts | /dashboard/leads; /dashboard/contacts; /dashboard/accounts; /api/v1/leads; /api/v1/contacts; /api/inbound/lead | `leads`, `contacts`, `accounts`, `assignment_rules`, `territories`, `lead_score_history`, `lead_scoring_settings`, `crm_field_permissions` |
| **Deals, pipelines, activities, notes, tasks** (`crm-deals`) | crm | src/app/dashboard/{deals,activities,tasks} + src/lib/integration/customer360.ts (read stitching) | /dashboard/deals; /dashboard/activities; /dashboard/tasks; /api/v1/deals | `deals`, `deal_items`, `deal_stages`, `pipelines`, `activities`, `notes`, `tasks`, `visit_logs`, `sales_targets`, `custom_fields`, `record_files` |
| **Quotes → invoice** (`quotes`) | quotes | src/app/dashboard/quotes + src/lib/integration/quote-invoice.ts + quote-totals.ts (one conversion path) | /dashboard/quotes; /quote/[token] | `quotes`, `quote_items`, `contracts` |
| **Sequences / cadences** (`sequences`) | crm | src/app/dashboard/sequences + cron §1 (send via send-core) | /dashboard/sequences; cron sequence steps | `sequences`, `sequence_steps`, `sequence_enrollments` |
| **Calendar / appointments** (`calendar`) | crm | src/app/dashboard/calendar | /dashboard/calendar | `appointments` |
| **Books (GST invoicing, expenses, payments-in)** (`books`) | books | src/app/dashboard/books + src/lib/gst.ts | /dashboard/books; /api/v1/invoices; cron invoice reminders/dunning | `invoices`, `invoice_items`, `invoice_payments`, `expenses`, `expense_budgets`, `expense_claims`, `vendor_bills`, `credit_notes`, `recurring_invoices`, `recurring_expenses`, `journal_entries`, `cash_book`, `cheques`, `instalments`, `loans`, `fixed_assets` |
| **Inventory & products** (`inventory`) | inventory | src/app/dashboard/inventory (products page merged here Dec 18 — the dedupe model) | /dashboard/inventory; /dashboard/products (redirect) | `products`, `warehouses`, `warehouse_stock`, `stock_adjustments`, `stock_transfers`, `suppliers`, `purchase_orders`, `purchase_receives`, `bundle_items`, `price_tiers`, `price_history`, `serial_units` |
| **POS** (`pos`) | pos | src/app/dashboard/pos | /dashboard/pos | `pos_orders`, `pos_sales`, `pos_tables`, `sales_orders`, `loyalty_points` |
| **Desk (tickets, KB, SLA)** (`desk`) | desk | src/app/dashboard/cases + src/lib/desk.ts + src/lib/desk-ticket.ts | /dashboard/cases; public KB; cron SLA alerts | `cases`, `case_messages`, `case_views`, `kb_articles`, `macros`, `canned_replies`, `sla_policies`, `feedback`, `nps_responses` |
| **Projects** (`projects`) | projects | src/app/dashboard/projects | /dashboard/projects | `projects`, `project_milestones`, `project_checklist`, `project_templates`, `time_entries`, `change_requests`, `incidents`, `roadmap_items` |
| **People (HR, payroll, leave, attendance)** (`people`) | people | src/app/dashboard/people | /dashboard/people | `employees`, `departments`, `attendance`, `leave_requests`, `holidays`, `shifts`, `payroll_runs`, `payslips`, `announcements`, `assets`, `okrs`, `exit_surveys` |
| **Team Wiki** (`wiki`) | wiki | src/app/dashboard/help-internal | /dashboard/help-internal | `wiki_pages` |
| **Forms** (`forms`) | forms | src/app/dashboard/forms + src/lib/forms/* + src/app/f/actions.ts (public submit) | /dashboard/forms; /f/[slug]; /api/form-start | `web_forms`, `form_submissions`, `form_versions` |
| **Campaigns (bulk email)** (`campaigns`) | campaigns | src/lib/campaign-send.ts (sendCampaignCore; audience/claim/A-B) + src/lib/campaign-blocks.ts; consent/dispatch via send-core | /dashboard/campaigns; campaigns.send Urbis tool | `campaigns`, `campaign_members`, `audience_segments`, `email_templates`, `social_drafts` |
| **WhatsApp inbox, templates, broadcasts** (`whatsapp-inbox`) | whatsapp | src/app/dashboard/whatsapp + src/lib/whatsapp.ts (provider adapter) | /dashboard/whatsapp; /api/webhooks/whatsapp | `whatsapp_messages`, `whatsapp_conversations`, `whatsapp_templates`, `whatsapp_quick_replies`, `whatsapp_auto_replies` |
| **Automation (workflows)** (`automation`) | automation | src/lib/workflows.ts (engine) + src/app/dashboard/depth3-actions.ts (builder/recipes/clone/toggle) | /dashboard/automation; cron delayed runs; /api/hooks/workflow/[id] | `workflows`, `workflow_runs`, `workflow_delayed_runs`, `automation_runs` |
| **Scheduled one-off messages** (`scheduled-messages`) | automation | scheduled_messages producer actions + cron §11 (consent/dispatch via send-core) | cron scheduled messages | `scheduled_messages` |
| **Analytics / reports** (`analytics`) | analytics | src/app/dashboard/reports + src/lib/integration/insights.ts | /dashboard/reports | `analytics_dashboards`, `kpi_targets` |
| **Template packs** (`templates`) | platform | src/app/dashboard/templates | /dashboard/templates | — |
| **Pages (websites, page flows, redirects)** (`pages`) | pages | src/app/dashboard/pages + src/lib/page-flows/* + src/lib/page-enquiry.ts + src/lib/page-links.ts | /dashboard/pages; /p/[org]/[page] | `pages`, `page_redirects`, `page_flow_submissions`, `page_flow_events`, `testimonials` |
| **Urbis AI (one prompt surface, own engine)** (`urbis-ai`) | urbis | src/lib/urbis/* (parser/semantics/generate/route) + src/lib/integration/tool-service.ts + tool-service-phase6.ts (approval-bound tools) + src/app/dashboard/urbis-actions.ts | /dashboard/ai; editor chat (Pages); compact panels | `ai_actions`, `ai_patterns`, `tool_runs` |
| **Custom modules / apps builder** (`custom-apps`) | crm | src/lib/custom-apps/{plan,service,screens,expressions}.ts + src/app/dashboard/{modules,studio} | /dashboard/modules; /dashboard/studio | `custom_modules`, `custom_records`, `builder_projects`, `builder_threads`, `builder_messages`, `builder_runs`, `builder_versions` |
| **Vertical playbooks** (`verticals`) | verticals | src/app/dashboard/verticals | /dashboard/verticals | `vertical_records` |

## Retired duplicates & notes

- **workspace-identity** Custom-role per-app permissions are enforced via src/lib/integration/permissions.ts (canAccess) — the one permission decision for tools/search/nav aliases.
- **public-api** — retired: per-route key lookup in api/v1/leads (retired P0; scope bypass); per-route rate-limit blocks ×7 (retired Phase 8). Read-only keys may only GET on every route (apiKeyScopeAllows in engagement.ts). Keys stored hashed, shown once, never in a URL.
- **global-search** — retired: api/search hand-rolled queries (retired Phase 8); dashboard/search RLS-only queries — custom-role leak (retired Phase 8); tool-service searchCustomers/searchCustomRecords copies (retired Phase 8). Reads owner tables of other features; permission-filtered by canAccess incl. custom roles on every surface.
- **send-core** — retired: per-engine suppression/DNC/opt-in checks ×4 (retired Phase 8); scheduledMessageConsent copy in engagement.ts (now a re-export of sendConsentDecision). Engines keep audience/claim/step logic; consent + provider dispatch + log row are decided here once. whatsapp_messages is owned by whatsapp-inbox; dispatchWhatsApp is its sanctioned writer for engine sends.
- **email-provider** All mail via Resend only. Engagement status writes: src/lib/engagement.ts decisions + Resend webhook route.
- **approvals** Expense-claim approval queue is a known partial duplicate (MASTER_AUDIT §4) — not consolidated in Phase 8; see register status.
- **crm-customers** Customer identity lives here; other apps reference lead/contact/account ids instead of copying name/email where the schema allows (copies on invoices/quotes/cases remain a known gap, MASTER_AUDIT §5).
- **quotes** — retired: three competing quote→invoice paths (consolidated P0/Phase 2; quote-invoice.ts is canonical).
- **sequences** Drip timing/step advancement is sequence-owned; consent/dispatch/logging via send-core.
- **books** payments (subscription payments) is billing-owned; invoice_payments is Books-owned.
- **inventory** products.stock_quantity vs warehouse_stock dual truth is a known gap (audit D11), not resolved in Phase 8.
- **campaigns** Saved segments/email templates are write-only today (audit §4) — registered here so wiring them reuses this owner instead of adding a second store.
- **whatsapp-inbox** Engine sends (automation/scheduled) write whatsapp_messages only through send-core dispatchWhatsApp.
- **automation** — retired: createWorkflow/toggleWorkflow in dashboard/actions.ts (dead, retired Phase 8); installAutomationPreset + PRESETS in growth-actions.ts (dead, retired Phase 8; recipes are canonical). Send actions go through send-core consent/dispatch; workflow limit enforced on builder/clone/recipe/Urbis paths (plan-limits).
- **scheduled-messages** Kept as a distinct one-off scheduler (different UX from sequences/automation); safety rules are no longer distinct — same send-core consent as every engine.
- **templates** Seeds records owned by other features; owns no tables.
- **urbis-ai** — retired: separate Studio AI surface (retired Dec 19 — one Urbis only); studio/provider.ts external-LLM stub (honest own-engine status; no paid API). Deterministic own engine, not an LLM. Search/read tools delegate to search-service; sends delegate to campaign-send/send-core.
- **custom-apps** App-layer permissions over workspace RLS (documented limit). Verticals is a known partial duplicate of this owner (audit §4) — not merged in Phase 8.
- **verticals** — retired: generic register duplicating custom-apps (audit §4; merge deferred — data migration, not a code dedupe).

## What was consolidated in Phase 8

- **Search ×3 → ×1**: `src/lib/search-service.ts` behind `/api/search`
  (palette), `/dashboard/search` (page) and the Urbis
  `crm.search_customers` / `custom.search_records` tools. One entity
  registry, one label/href scheme, one permission rule
  (`canAccess` incl. custom roles) on every surface — the search page
  previously checked RLS only and leaked apps set to "none".
- **API-key auth ×1**: `guardApiRequest` in `src/lib/api-auth.ts`
  (rate limit + hashed-key auth + read-scope) on every `/api/v1` route;
  the leads copy was retired in P0, the seven rate-limit copies in Phase 8.
- **Send engines ×4 → one core**: `src/lib/send-core.ts` owns consent
  (suppression + do-not-contact + WhatsApp opt-in), provider dispatch,
  `email_logs`/`whatsapp_messages` logging, unsubscribe footer and
  delay scheduling for campaigns, sequences, automation and scheduled
  messages. Engines keep audience/claim/step logic only.
- **Dead code retired**: `createWorkflow`, `toggleWorkflow`
  (dashboard/actions.ts) and `installAutomationPreset` + `PRESETS`
  (growth-actions.ts) — no UI references; builder/recipes are canonical.

## Known duplicates NOT consolidated (honest limits)

- Verticals vs custom-apps: merging needs a data migration
  (`vertical_records` → `custom_records`), not a code dedupe.
- Expense-claims queue vs Approvals: needs a product decision on
  posting to Books before the queues can merge.
- Customer name/email copies on invoices/quotes/cases/POS/appointments
  vs canonical CRM identity: schema/FK work (Phase 2 territory).
- `products.stock_quantity` vs `warehouse_stock` dual stock truth.
- Saved segments / email templates write-only: wiring them into the
  campaign owner is feature work, registered under `campaigns`.
- One-off transactional sends (invoice mail, form/page-flow mail, desk
  replies, broadcasts) still call `sendEmail`/`sendWhatsApp` directly
  with their own consent context; only the four engines share send-core.
  Cron `sendOnce` dedupe-claim mail dispatches through send-core
  (`existingLogId`) but keeps its claim logic.
- Urbis named-record resolution (`resolveNamed`) and list-page filters
  (`list-enhance`) are picker/filter UX, not global search; left as-is.
