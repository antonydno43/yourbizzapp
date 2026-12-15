import Link from "next/link";
import { Logo } from "@/components/brand";

export const metadata = {
  title: "Changelog — YourBizz",
  description: "What is new in YourBizz: features shipped, in plain language.",
};

const RELEASES: { date: string; title: string; items: string[] }[] = [
  {
    date: "15 December 2026",
    title: "Batches E–N: 50 efficiency upgrades",
    items: [
      "CRM speed: lead/deal ageing, quick-add everywhere, contact 360, smart follow-ups",
      "Books & inventory: GST slabs + GSTIN, P&L, receivables ageing, suppliers, sales orders, stock adjustments",
      "Desk & marketing: first-response timer, ticket merge/auto-assign, source ROI, form conversion, WhatsApp catalogue",
      "Team & intelligence: workload view, project templates, win probability, churn playbook, duplicate scan",
      "Trust & growth: export everything, status history, usage warnings, trial coupons, public roadmap",
    ],
  },
  {
    date: "15 December 2026",
    title: "Batches A–D: 20 efficiency upgrades",
    items: [
      "Saved views and bulk actions on more lists, unified record timeline, duplicate-lead guard, recent records in Ctrl+K",
      "Quote acceptance links that auto-create invoices, one-click invoice email with payment link, low-stock purchase orders, leave balance, project budget vs actual",
      "Ticket satisfaction ratings, form thank-you/redirect/two-step mode, WhatsApp opt-in respected in broadcasts, portal ticket raising and quote acceptance",
      "Login history, weekly owner report email, custom domain, API usage with rate-limit headers, accessibility pass",
    ],
  },
  {
    date: "15 December 2026",
    title: "Phases 11–15: go-live, speed, money loop, growth, platform",
    items: [
      "Go-live setup wizard that checks migrations and integrations against real state",
      "Ctrl+K command palette, inline lead status editing, email-to-record timeline",
      "Dunning reminders, trial-ending nudges, Tally XML and e-invoice JSON exports",
      "Industry templates gallery, in-app feedback, this changelog",
      "API write endpoints, audit filtering, retention archiving, performance budget in CI",
    ],
  },
  {
    date: "15 December 2026",
    title: "Phases 6–10: depth, team, portal, scale",
    items: [
      "Record attachments, public status page, optimistic kanban",
      "Partial invoice payments, deal line items, round-robin lead assignment",
      "Custom per-app roles, approvals engine, calendar, @mentions",
      "Customer portal magic links, branding/white-label, referral, annual billing",
      "Tamil/Telugu/Marathi navigation, security page, API docs",
    ],
  },
  {
    date: "15 December 2026",
    title: "Phases 1–5: efficiency, intelligence, integrations, trust",
    items: [
      "Pagination, keyboard shortcuts, CI on every push, error reporting",
      "Bulk actions, duplicate merge, recurring invoices, credit notes, GSTR-1 export",
      "Cash-flow forecast, churn and SLA risk on Analytics",
      "API keys, signed webhooks, website chat widget, Google sign-in",
      "Two-factor authentication, audit export, help centre, Hindi navigation",
    ],
  },
  {
    date: "15 December 2026",
    title: "YourBizz launch",
    items: [
      "12 integrated apps: CRM, Forms, Books, Inventory, Desk, Campaigns, WhatsApp, Projects, People, Automation, Analytics, Team & Billing",
      "GST invoicing, Razorpay billing, Resend email, honeypot anti-spam forms",
      "14-day Growth trial on every new workspace",
    ],
  },
];

export default function ChangelogPage() {
  return (
    <main className="min-h-full bg-slate-50">
      <header className="mx-auto flex max-w-3xl items-center justify-between px-4 py-6 sm:px-6">
        <Logo />
        <nav className="flex gap-4 text-sm font-medium text-slate-600">
          <Link href="/help" className="hover:text-indigo-700">Help</Link>
          <Link href="/" className="hover:text-indigo-700">Home</Link>
        </nav>
      </header>
      <section className="mx-auto max-w-3xl px-4 pb-20 sm:px-6">
        <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">Changelog</h1>
        <p className="mt-2 text-slate-600">Progress you can see — shipped, not promised.</p>
        <div className="mt-10 space-y-8">
          {RELEASES.map((r) => (
            <article key={r.title} className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
              <p className="text-xs font-bold uppercase tracking-widest text-indigo-600">{r.date}</p>
              <h2 className="mt-1 text-lg font-bold text-slate-900">{r.title}</h2>
              <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-slate-600">
                {r.items.map((item) => <li key={item}>{item}</li>)}
              </ul>
            </article>
          ))}
        </div>
      </section>
    </main>
  );
}
