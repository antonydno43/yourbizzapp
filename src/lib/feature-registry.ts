/**
 * Feature / capability registry (Phase 8 dedupe) — the canonical
 * owner, API surface and tables for every YourBizz feature.
 *
 * Why this exists: the master audit (docs/MASTER_AUDIT.md §4) found
 * duplication was systemic — search ×3, API-key auth ×2, four send
 * engines, dead duplicate actions — because nothing declared which
 * module owns a capability, so each surface grew its own copy.
 * This registry is that declaration. Rules:
 *
 *   1. Every feature has exactly ONE canonical owner (module/files
 *      below). Other surfaces call the owner; they never re-implement.
 *   2. Every database table is owned by exactly ONE feature
 *      (`tables`). Other features may read it; writes go through
 *      the owner (or a documented integration event).
 *   3. A new capability that overlaps an entry here extends that
 *      entry — it does not add a parallel implementation. If it is
 *      genuinely new, add a registry entry in the same change.
 *   4. `aliases` names retired/duplicate surfaces and where they
 *      were consolidated, so nobody resurrects them.
 *
 * docs/FEATURE_REGISTRY.md is the human-readable mirror; this file
 * is the machine-checkable source (tests/phase8-registry.test.ts
 * asserts unique ids, unique table ownership, and that every
 * migration table has an owner). Pure data — importable anywhere.
 */

export interface FeatureEntry {
  /** Stable kebab-case id, e.g. "crm-leads". */
  id: string;
  name: string;
  /** Suite app id (src/lib/apps.ts) or "platform". */
  app: string;
  /** Canonical owner: the module/files that implement it. */
  owner: string;
  /** Public surfaces: routes, server actions, tools, cron. */
  api: string[];
  /** Tables this feature owns (sole writer of record). */
  tables: string[];
  /** Retired duplicates / alternate names, and their fate. */
  aliases?: string[];
  notes?: string;
}

export const FEATURE_REGISTRY: FeatureEntry[] = [
  /* ---------------- Platform ---------------- */
  {
    id: "workspace-identity", name: "Workspaces, members, invites, roles",
    app: "platform",
    owner: "src/lib/org.ts + src/app/dashboard/team + onboarding actions",
    api: ["/dashboard/team", "/onboarding", "switchWorkspace"],
    tables: [
      "organizations", "organization_members", "organization_invites",
      "profiles", "user_prefs", "custom_roles", "checklist_state",
    ],
    notes: "Custom-role per-app permissions are enforced via src/lib/integration/permissions.ts (canAccess) — the one permission decision for tools/search/nav aliases.",
  },
  {
    id: "billing-subscriptions", name: "Plans, subscriptions, trial, referrals",
    app: "platform",
    owner: "src/lib/plans.ts + src/lib/billing.ts + src/lib/billing-core.ts + src/lib/plan-limits.ts",
    api: ["/dashboard/billing", "/api/webhooks/razorpay", "checkWorkflowLimit/checkRecordLimit (plan-limits.ts)"],
    tables: ["subscriptions", "payments", "trial_coupons", "referrals", "affiliate_payouts"],
  },
  {
    id: "public-api", name: "Public API v1 + API keys",
    app: "platform",
    owner: "src/lib/api-auth.ts (guardApiRequest: rate limit + authenticateApiKey + scope)",
    api: ["/api/v1/leads", "/api/v1/contacts", "/api/v1/deals", "/api/v1/invoices", "/dashboard/settings (key management)"],
    tables: ["api_keys"],
    aliases: ["per-route key lookup in api/v1/leads (retired P0; scope bypass)", "per-route rate-limit blocks ×7 (retired Phase 8)"],
    notes: "Read-only keys may only GET on every route (apiKeyScopeAllows in engagement.ts). Keys stored hashed, shown once, never in a URL.",
  },
  {
    id: "global-search", name: "Global search (palette, search page, Urbis tools)",
    app: "platform",
    owner: "src/lib/search-service.ts (SEARCH_ENTITIES + searchWorkspace)",
    api: ["/api/search", "/dashboard/search", "crm.search_customers tool", "custom.search_records tool"],
    tables: [],
    aliases: ["api/search hand-rolled queries (retired Phase 8)", "dashboard/search RLS-only queries — custom-role leak (retired Phase 8)", "tool-service searchCustomers/searchCustomRecords copies (retired Phase 8)"],
    notes: "Reads owner tables of other features; permission-filtered by canAccess incl. custom roles on every surface.",
  },
  {
    id: "send-core", name: "Send core (consent, dispatch, logging, scheduling)",
    app: "platform",
    owner: "src/lib/send-core.ts (checkSendConsent, dispatchEmail, dispatchWhatsApp, loadEmailExclusions, unsubscribeFooter, nextSendAt)",
    api: ["campaigns send", "sequence cron", "automation send_email/send_whatsapp", "scheduled-messages cron"],
    tables: ["email_logs", "email_suppressions"],
    aliases: ["per-engine suppression/DNC/opt-in checks ×4 (retired Phase 8)", "scheduledMessageConsent copy in engagement.ts (now a re-export of sendConsentDecision)"],
    notes: "Engines keep audience/claim/step logic; consent + provider dispatch + log row are decided here once. whatsapp_messages is owned by whatsapp-inbox; dispatchWhatsApp is its sanctioned writer for engine sends.",
  },
  {
    id: "email-provider", name: "Email provider + sender identity",
    app: "platform",
    owner: "src/lib/email.ts (sendEmail/emailShell) + src/lib/email-identity.ts (loadSenderIdentity) + src/lib/unsubscribe.ts",
    api: ["/api/webhooks/resend", "/unsubscribe"],
    tables: [],
    notes: "All mail via Resend only. Engagement status writes: src/lib/engagement.ts decisions + Resend webhook route.",
  },
  {
    id: "domain-events", name: "Domain events / outbox / outbound webhooks",
    app: "platform",
    owner: "src/lib/integration/events.ts + events-core.ts + src/lib/outbound-webhooks.ts",
    api: ["/api/hooks/workflow/[id]", "cron outbox sweep"],
    tables: ["domain_events", "event_outbox", "event_consumer_runs", "outbound_webhooks", "webhook_deliveries"],
  },
  {
    id: "notifications-audit", name: "Notifications, audit, security events",
    app: "platform",
    owner: "src/lib/audit.ts + dashboard notifications",
    api: ["/dashboard/notifications", "/api/client-error", "/api/login-event"],
    tables: ["notifications", "audit_events", "security_events", "login_events", "status_checks"],
  },
  {
    id: "import-export", name: "CSV import / export",
    app: "platform",
    owner: "src/app/dashboard/import + src/app/api/export + export-all + src/lib/csv.ts + src/lib/import-mapping.ts (mapping/error file)",
    api: ["/dashboard/import", "/api/export", "/api/export-all", "/api/import-errors", "/api/reports-export"],
    tables: ["saved_views", "import_jobs"],
    notes: "Phase 3-C: column-mapping UI, per-row error file (import_jobs), formula-injection-safe CSV everywhere via csv.ts.",
  },
  {
    id: "approvals", name: "Approvals",
    app: "platform",
    owner: "src/app/dashboard/approvals + src/lib/approvals-core.ts (one-engine source mirror) (+ workflow approval gate in src/lib/workflows.ts)",
    api: ["/dashboard/approvals"],
    tables: ["approvals"],
    notes: "Phase 3-B: leave/expense-claim/timesheet/change-request decisions mirror into this one queue via approvals.source_type/source_id; deciding either side applies/closes the other. Source tables stay owned by People/Projects/Books.",
  },
  {
    id: "customer-portal", name: "Customer portal",
    app: "platform",
    owner: "src/app/portal/[token]",
    api: ["/portal/[token]"],
    tables: ["portal_tokens"],
  },

  /* ---------------- CRM / Sales ---------------- */
  {
    id: "crm-customers", name: "Leads, contacts, accounts (canonical customer)",
    app: "crm",
    owner: "src/app/dashboard/{leads,contacts,accounts} + src/lib/crm.ts + src/lib/assignment.ts",
    api: ["/dashboard/leads", "/dashboard/contacts", "/dashboard/accounts", "/api/v1/leads", "/api/v1/contacts", "/api/inbound/lead"],
    tables: [
      "leads", "contacts", "accounts", "assignment_rules", "territories",
      "lead_score_history", "lead_scoring_settings", "crm_field_permissions",
    ],
    notes: "Customer identity lives here; other apps reference lead/contact/account ids instead of copying name/email where the schema allows (copies on invoices/quotes/cases remain a known gap, MASTER_AUDIT §5).",
  },
  {
    id: "crm-deals", name: "Deals, pipelines, activities, notes, tasks",
    app: "crm",
    owner: "src/app/dashboard/{deals,activities,tasks} + src/lib/integration/customer360.ts (read stitching)",
    api: ["/dashboard/deals", "/dashboard/activities", "/dashboard/tasks", "/api/v1/deals"],
    tables: [
      "deals", "deal_items", "deal_stages", "pipelines", "activities",
      "notes", "tasks", "visit_logs", "sales_targets", "custom_fields",
      "record_files",
    ],
  },
  {
    id: "quotes", name: "Quotes → invoice",
    app: "quotes",
    owner: "src/app/dashboard/quotes + src/lib/integration/quote-invoice.ts + quote-totals.ts (one conversion path)",
    api: ["/dashboard/quotes", "/quote/[token]"],
    tables: ["quotes", "quote_items", "contracts"],
    aliases: ["three competing quote→invoice paths (consolidated P0/Phase 2; quote-invoice.ts is canonical)"],
  },
  {
    id: "sequences", name: "Sequences / cadences",
    app: "crm",
    owner: "src/app/dashboard/sequences + cron §1 (send via send-core)",
    api: ["/dashboard/sequences", "cron sequence steps"],
    tables: ["sequences", "sequence_steps", "sequence_enrollments"],
    notes: "Drip timing/step advancement is sequence-owned; consent/dispatch/logging via send-core.",
  },
  {
    id: "calendar", name: "Calendar / appointments",
    app: "crm",
    owner: "src/app/dashboard/calendar + src/lib/service-work.ts (duration/conflict/recurrence)",
    api: ["/dashboard/calendar"],
    tables: ["appointments"],
  },

  /* ---------------- Finance / Ops ---------------- */
  {
    id: "books", name: "Books (GST invoicing, expenses, payments-in)",
    app: "books",
    owner: "src/app/dashboard/books + src/lib/gst.ts + src/lib/finance-ops.ts (GL-lite/P&L/GSTR/TDS/bank-recon engine)",
    api: ["/dashboard/books", "/api/v1/invoices", "cron invoice reminders/dunning"],
    tables: [
      "invoices", "invoice_items", "invoice_payments", "expenses",
      "expense_budgets", "expense_claims", "vendor_bills", "credit_notes",
      "recurring_invoices", "recurring_expenses", "journal_entries",
      "cash_book", "cheques", "instalments", "loans", "fixed_assets",
      "bank_reconciliation_matches",
    ],
    notes: "payments (subscription payments) is billing-owned; invoice_payments is Books-owned.",
  },
  {
    id: "inventory", name: "Inventory & products",
    app: "inventory",
    owner: "src/app/dashboard/inventory (products page merged here Dec 18 — the dedupe model)",
    api: ["/dashboard/inventory", "/dashboard/products (redirect)"],
    tables: [
      "products", "warehouses", "warehouse_stock", "stock_adjustments",
      "stock_transfers", "suppliers", "purchase_orders", "purchase_receives",
      "bundle_items", "price_tiers", "price_history", "serial_units",
    ],
    notes: "Phase 3-A: warehouse_stock sum is truth for products with location rows (divergence surfaced + corrected in Inventory); products.cost_price_paise drives valuation/COGS.",
  },
  {
    id: "pos", name: "POS",
    app: "pos",
    owner: "src/app/dashboard/pos",
    api: ["/dashboard/pos"],
    tables: ["pos_orders", "pos_sales", "pos_tables", "pos_returns", "sales_orders", "loyalty_points"],
  },

  /* ---------------- Service / Work ---------------- */
  {
    id: "desk", name: "Desk (tickets, KB, SLA)",
    app: "desk",
    owner: "src/app/dashboard/cases + src/lib/desk.ts + src/lib/desk-ticket.ts + src/lib/service-work.ts (business-hours SLA, email threading)",
    api: ["/dashboard/cases", "public KB", "cron SLA alerts", "/api/inbound/email (email-to-ticket)"],
    tables: [
      "cases", "case_messages", "case_views", "kb_articles", "macros",
      "canned_replies", "sla_policies", "feedback", "nps_responses",
    ],
  },
  {
    id: "projects", name: "Projects",
    app: "projects",
    owner: "src/app/dashboard/projects",
    api: ["/dashboard/projects"],
    tables: [
      "projects", "project_milestones", "project_checklist",
      "project_templates", "time_entries", "change_requests", "incidents",
      "project_members", "project_comments",
      "roadmap_items",
    ],
  },
  {
    id: "people", name: "People (HR, payroll, leave, attendance)",
    app: "people",
    owner: "src/app/dashboard/people",
    api: ["/dashboard/people"],
    tables: [
      "employees", "departments", "attendance", "leave_requests",
      "holidays", "shifts", "payroll_runs", "payslips", "announcements",
      "assets", "okrs", "exit_surveys",
    ],
  },
  {
    id: "wiki", name: "Team Wiki",
    app: "wiki",
    owner: "src/app/dashboard/help-internal + src/lib/service-work.ts (markdown-lite blocks/search)",
    api: ["/dashboard/help-internal"],
    tables: ["wiki_pages", "wiki_page_versions"],
  },

  /* ---------------- Growth ---------------- */
  {
    id: "forms", name: "Forms",
    app: "forms",
    owner: "src/app/dashboard/forms + src/lib/forms/* + src/app/f/actions.ts (public submit)",
    api: ["/dashboard/forms", "/f/[slug]", "/api/form-start"],
    tables: ["web_forms", "form_submissions", "form_versions"],
  },
  {
    id: "campaigns", name: "Campaigns (bulk email)",
    app: "campaigns",
    owner: "src/lib/campaign-send.ts (sendCampaignCore; audience/claim/A-B) + src/lib/campaign-blocks.ts; consent/dispatch via send-core",
    api: ["/dashboard/campaigns", "campaigns.send Urbis tool"],
    tables: [
      "campaigns", "campaign_members", "audience_segments",
      "email_templates", "social_drafts",
    ],
    notes: "Phase 3-C: audience = leads/contacts/subscribers (recorded email_opt_in)/all deduped by email; saved audience_segments resolve into the send; chunked queue in campaign_members (queued/sending) with resume via Send button or /api/cron/tick. Email templates still write-only.",
  },
  {
    id: "whatsapp-inbox", name: "WhatsApp inbox, templates, broadcasts",
    app: "whatsapp",
    owner: "src/app/dashboard/whatsapp + src/lib/whatsapp.ts (provider adapter)",
    api: ["/dashboard/whatsapp", "/api/webhooks/whatsapp"],
    tables: [
      "whatsapp_messages", "whatsapp_conversations", "whatsapp_templates",
      "whatsapp_quick_replies", "whatsapp_auto_replies",
    ],
    notes: "Engine sends (automation/scheduled) write whatsapp_messages only through send-core dispatchWhatsApp. Phase 3-C: template {{n}} parameters (resolveTemplateParams), unknown sender captured as lead when workspace resolves via keyword rule.",
  },
  {
    id: "automation", name: "Automation (workflows)",
    app: "automation",
    owner: "src/lib/workflows.ts (engine) + src/app/dashboard/depth3-actions.ts (builder/recipes/clone/toggle)",
    api: ["/dashboard/automation", "cron delayed runs", "/api/cron/tick", "/api/hooks/workflow/[id]"],
    tables: ["workflows", "workflow_runs", "workflow_delayed_runs", "automation_runs"],
    aliases: ["createWorkflow/toggleWorkflow in dashboard/actions.ts (dead, retired Phase 8)", "installAutomationPreset + PRESETS in growth-actions.ts (dead, retired Phase 8; recipes are canonical)"],
    notes: "Send actions go through send-core consent/dispatch; workflow limit enforced on builder/clone/recipe/Urbis paths (plan-limits). Phase 3-C: if/else branch markers, schedule.daily/weekly triggers (cron/tick producer, idempotent per IST day), minute/until-time delays via processDueDelayedRuns shared by daily cron + tick.",
  },
  {
    id: "scheduled-messages", name: "Scheduled one-off messages",
    app: "automation",
    owner: "scheduled_messages producer actions + cron §11 (consent/dispatch via send-core)",
    api: ["cron scheduled messages"],
    tables: ["scheduled_messages"],
    notes: "Kept as a distinct one-off scheduler (different UX from sequences/automation); safety rules are no longer distinct — same send-core consent as every engine.",
  },
  {
    id: "analytics", name: "Analytics / reports",
    app: "analytics",
    owner: "src/app/dashboard/reports + src/lib/integration/insights.ts + src/lib/analytics-range.ts (date range/truncation)",
    api: ["/dashboard/reports", "/api/reports-export"],
    tables: ["analytics_dashboards", "kpi_targets"],
  },
  {
    id: "templates", name: "Template packs",
    app: "platform",
    owner: "src/app/dashboard/templates",
    api: ["/dashboard/templates"],
    tables: [],
    notes: "Seeds records owned by other features; owns no tables.",
  },

  /* ---------------- Pages / AI / Custom apps ---------------- */
  {
    id: "pages", name: "Pages (websites, page flows, redirects)",
    app: "pages",
    owner: "src/app/dashboard/pages + src/lib/page-flows/* + src/lib/page-enquiry.ts + src/lib/page-links.ts",
    api: ["/dashboard/pages", "/p/[org]/[page]"],
    tables: ["pages", "page_redirects", "page_flow_submissions", "page_flow_events", "testimonials"],
  },
  {
    id: "urbis-ai", name: "Urbis AI (one prompt surface, own engine)",
    app: "urbis",
    owner: "src/lib/urbis/* (parser/semantics/generate/route) + src/lib/integration/tool-service.ts + tool-service-phase6.ts (approval-bound tools) + src/app/dashboard/urbis-actions.ts",
    api: ["/dashboard/ai", "editor chat (Pages)", "compact panels"],
    tables: ["ai_actions", "ai_patterns", "tool_runs"],
    aliases: ["separate Studio AI surface (retired Dec 19 — one Urbis only)", "studio/provider.ts external-LLM stub (honest own-engine status; no paid API)"],
    notes: "Deterministic own engine, not an LLM. Search/read tools delegate to search-service; sends delegate to campaign-send/send-core.",
  },
  {
    id: "custom-apps", name: "Custom modules / apps builder",
    app: "crm",
    owner: "src/lib/custom-apps/{plan,service,screens,expressions,phase7}.ts + src/app/dashboard/{modules,studio}",
    api: ["/dashboard/modules", "/dashboard/studio", "/api/v1/custom-records"],
    tables: [
      "custom_modules", "custom_records", "custom_record_links",
      "custom_app_approvals", "custom_schema_versions",
      "builder_projects", "builder_threads", "builder_messages",
      "builder_runs", "builder_versions",
    ],
    notes: "Per-entity permissions in RLS + field write guard/RPC (raw values read limit documented). Verticals is a known partial duplicate of this owner (audit §4) — not merged in Phase 8.",
  },
  {
    id: "verticals", name: "Vertical playbooks",
    app: "verticals",
    owner: "src/app/dashboard/verticals",
    api: ["/dashboard/verticals"],
    tables: ["vertical_records"],
    aliases: ["generic register duplicating custom-apps (audit §4; merge deferred — data migration, not a code dedupe)"],
  },
];

/** Feature by id, or undefined. */
export function featureById(id: string): FeatureEntry | undefined {
  return FEATURE_REGISTRY.find((f) => f.id === id);
}

/** Features belonging to one suite app. */
export function featuresForApp(app: string): FeatureEntry[] {
  return FEATURE_REGISTRY.filter((f) => f.app === app);
}

/** Canonical owner feature of a table, or undefined if unregistered. */
export function tableOwner(table: string): FeatureEntry | undefined {
  return FEATURE_REGISTRY.find((f) => f.tables.includes(table));
}

/** All registered owned tables. */
export function registeredTables(): string[] {
  return FEATURE_REGISTRY.flatMap((f) => f.tables);
}
