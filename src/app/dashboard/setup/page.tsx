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

  const [growth, phases, phases610, phases1115] = await Promise.all([
    tableExists("sequences"),
    tableExists("api_keys"),
    tableExists("approvals"),
    tableExists("feedback"),
  ]);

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
    {
      title: "Email via Resend",
      ok: !!process.env.RESEND_API_KEY && !!process.env.RESEND_FROM_EMAIL,
      detail: process.env.RESEND_API_KEY
        ? "Resend key configured. Verify your sending domain (SPF/DKIM) and set Supabase Auth SMTP to Resend."
        : "Add RESEND_API_KEY + RESEND_FROM_EMAIL in Vercel, verify the domain, set Supabase Auth SMTP to Resend.",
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
        : "Optional but recommended: add CRON_SECRET in Vercel so only Vercel can trigger the daily engine.",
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
