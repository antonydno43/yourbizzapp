import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge } from "@/components/ui";

/**
 * Go-live wizard: one screen that turns green step by step.
 * Checks real state — env configuration and whether each migration's
 * tables exist — instead of asking the owner to guess.
 */
export default async function SetupPage() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();

  async function tableExists(table: string): Promise<boolean> {
    const { error } = await supabase.from(table).select("id", { head: true }).limit(1);
    return !error;
  }

  const MIGRATION_PROBES: [string, string, string][] = [
    // [migration file, probe table, what it unlocks]
    ["20261215190000_batches_a_d.sql", "login_events", "Login events, batches A–D"],
    ["20261215200000_batches_e_n.sql", "suppliers", "Suppliers, stock adjustments, status checks"],
    ["20261215210000_groups_1_10.sql", "cash_book", "Cash book, budgets, recurring expenses"],
    ["20261215220000_groups_200.sql", "scheduled_messages", "Scheduled messages, instalments"],
    ["20261215230000_groups_500.sql", "pos_sales", "POS sales, appointments, loyalty"],
    ["20261216170000_crm_depth.sql", "pipelines", "CRM depth: pipelines, custom modules, territories"],
    ["20261216190000_desk_depth.sql", "departments", "Desk depth: departments, SLA policies, macros"],
    ["20261216210000_depth_batch2.sql", "vendor_bills", "Depth batch 2: Books/Inventory/Campaigns/WhatsApp/Projects"],
    ["20261216230000_depth_batch3.sql", "payroll_runs", "Depth batch 3: payroll, POS tables, workflow delays"],
    ["20261218150000_checklist_state.sql", "checklist_state", "People onboarding/exit checklist state"],
    ["20261218180000_urbis_ai_pages.sql", "pages", "Urbis AI history/patterns + Pages app"],
    ["20261219140000_builder_projects.sql", "builder_projects", "Urbis AI build projects (persistent builder projects)"],
    ["20261219150000_forms_versions.sql", "form_versions", "Forms draft/publish, versioning, CRM mapping"],
    ["20261219160000_cross_app_events.sql", "domain_events", "Cross-app events/outbox, tool approvals, form targets"],
  ];
  const [growth, phases, phases610, phases1115, ...probeResults] = await Promise.all([
    tableExists("sequences"),
    tableExists("api_keys"),
    tableExists("approvals"),
    tableExists("feedback"),
    ...MIGRATION_PROBES.map(([, table]) => tableExists(table)),
  ]);
  // Forms depth adds columns, not tables — probe a column instead.
  const formsDepth = !(await supabase.from("web_forms")
    .select("closes_at", { head: true }).limit(1)).error;
  const pagesPro = !(await supabase.from("pages")
    .select("views", { head: true }).limit(1)).error;
  const pagesCanvas = !(await supabase.from("pages")
    .select("draft_blocks", { head: true }).limit(1)).error;
  // Custom-apps adds columns, not tables — probe a column instead.
  const customApps = !(await supabase.from("custom_modules")
    .select("status", { head: true }).limit(1)).error;
  // Phase 6 adds purchase_orders.source + draft status — probe column.
  const urbisDo = !(await supabase.from("purchase_orders")
    .select("source", { head: true }).limit(1)).error;

  const steps = [
    {
      title: "Core database migration",
      ok: true,
      detail: "Workspace, CRM, Books and team tables are live.",
    },
    {
      title: "Growth migration (20261215150000)",
      ok: growth,
      detail: growth
        ? "Sequences, custom fields, subscriptions tables present."
        : "Run supabase/migrations/20261215150000_growth_batches.sql in the Supabase SQL Editor.",
    },
    {
      title: "Phases 1–5 migration (20261215160000)",
      ok: phases,
      detail: phases
        ? "API keys, webhooks, attendance, milestones present."
        : "Run supabase/migrations/20261215160000_phases.sql in the Supabase SQL Editor.",
    },
    {
      title: "Phases 6–10 migration (20261215170000)",
      ok: phases610,
      detail: phases610
        ? "Attachments, payments, approvals, portal present."
        : "Run supabase/migrations/20261215170000_phases6_10.sql in the Supabase SQL Editor.",
    },
    {
      title: "Phases 11–15 migration (20261215180000)",
      ok: phases1115,
      detail: phases1115
        ? "Preferences, feedback, retention present."
        : "Run supabase/migrations/20261215180000_phases11_15.sql in the Supabase SQL Editor.",
    },
    ...MIGRATION_PROBES.map(([file, , unlocks], i) => ({
      title: `Migration ${file.slice(0, 14)}`,
      ok: probeResults[i],
      detail: probeResults[i]
        ? `${unlocks} — present.`
        : `Run supabase/migrations/${file} in the Supabase SQL Editor.`,
    })),
    {
      title: "Forms depth migration (20261215240000)",
      ok: formsDepth,
      detail: formsDepth
        ? "Form closes_at / submission limits present."
        : "Run supabase/migrations/20261215240000_forms_depth.sql in the Supabase SQL Editor.",
    },
    {
      title: "Pages pro migration (20261218190000)",
      ok: pagesPro,
      detail: pagesPro
        ? "Page views / soft-delete present."
        : "Run supabase/migrations/20261218190000_pages_pro.sql in the Supabase SQL Editor.",
    },
    {
      title: "Pages canvas migration (20261218210000)",
      ok: pagesCanvas,
      detail: pagesCanvas
        ? "Draft/publish + design columns present."
        : "Run supabase/migrations/20261218210000_pages_canvas.sql in the Supabase SQL Editor.",
    },
    {
      title: "Custom-apps migration (20261219170000)",
      ok: customApps,
      detail: customApps
        ? "Custom-app draft/publish + test-mode columns present."
        : "Run supabase/migrations/20261219170000_custom_apps.sql in the Supabase SQL Editor.",
    },
    {
      title: "Urbis Do/Insights migration (20261219180000)",
      ok: urbisDo,
      detail: urbisDo
        ? "Purchase-order drafts enabled for Urbis Do tools."
        : "Run supabase/migrations/20261219180000_urbis_do_insights.sql in the Supabase SQL Editor (only PO drafts need it; other Do tools work without).",
    },
    {
      title: "Email via Resend",
      ok: !!process.env.RESEND_API_KEY && !!process.env.RESEND_FROM_EMAIL,
      detail: process.env.RESEND_API_KEY
        ? "Resend key configured. Verify your sending domain (SPF/DKIM) and set Supabase Auth SMTP to Resend."
        : "Add RESEND_API_KEY + RESEND_FROM_EMAIL in Vercel, verify the domain, set Supabase Auth SMTP to Resend. For campaign open/click/bounce stats also enable tracking in Resend, add its webhook to /api/webhooks/resend and set RESEND_WEBHOOK_SECRET.",
    },
    {
      title: "Payments via Razorpay",
      ok: !!process.env.RAZORPAY_KEY_ID && !!process.env.RAZORPAY_WEBHOOK_SECRET,
      detail: process.env.RAZORPAY_KEY_ID
        ? "Razorpay configured. Confirm webhook events: payment.captured, subscription.*, payment_link.paid."
        : "Add RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET in Vercel and create the webhook.",
    },
    {
      title: "Daily automation engine",
      ok: !!process.env.CRON_SECRET,
      detail: process.env.CRON_SECRET
        ? "Cron secret set; sequences, reminders and recurring invoices run daily."
        : "Required in production: without CRON_SECRET the daily engine refuses to run (fail closed). Add it in Vercel so only Vercel Cron can trigger it.",
    },
    {
      title: "WhatsApp (optional)",
      ok: !!process.env.WHATSAPP_TOKEN,
      detail: process.env.WHATSAPP_TOKEN
        ? "WhatsApp token configured."
        : "Add WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_VERIFY_TOKEN, META_APP_SECRET when ready.",
    },
  ];
  const done = steps.filter((s) => s.ok).length;

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader
        title="Go-live setup"
        sub="Everything between code-live and money-live, checked against real state."
        action={<Badge tone={done === steps.length ? "green" : "amber"}>{done} / {steps.length} done</Badge>}
      />
      <div className="h-2.5 overflow-hidden rounded-full bg-slate-200">
        <div
          className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-emerald-500 transition-all"
          style={{ width: `${Math.round((done / steps.length) * 100)}%` }}
        />
      </div>
      <Card className="overflow-hidden">
        <ul className="divide-y divide-slate-100">
          {steps.map((step) => (
            <li key={step.title} className="flex items-start gap-4 px-5 py-4">
              <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold ${step.ok ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"}`}>
                {step.ok ? "✓" : "!"}
              </span>
              <div>
                <p className="font-semibold text-slate-900">{step.title}</p>
                <p className="mt-0.5 text-sm text-slate-500">{step.detail}</p>
              </div>
            </li>
          ))}
        </ul>
      </Card>
      <p className="text-xs text-slate-400">
        Migrations are additive and idempotent — safe to paste again. Never edit
        an existing migration file; always add a new one.
      </p>
    </div>
  );
}
