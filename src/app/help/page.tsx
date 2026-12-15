import Link from "next/link";
import { Logo } from "@/components/brand";

export const metadata = {
  title: "Help centre — YourBizz",
  description: "Guides for getting started, billing, importing data, WhatsApp, and security on YourBizz.",
};

const GUIDES: { title: string; body: string }[] = [
  {
    title: "Getting started in 10 minutes",
    body: "Create your workspace, follow the setup checklist on the dashboard, load sample data to explore, then import your real leads from CSV (Import / Export). Invite your team from Team & Billing — every new workspace starts with a 14-day Growth trial, no card needed.",
  },
  {
    title: "Importing from Excel, Zoho or Tally",
    body: "Export a CSV from your old tool, then open Import / Export in YourBizz. Columns are matched automatically (Name, Email, Phone, Company…), duplicates by email are skipped, and your plan's record limit is respected. Exports are always available — your data is never locked in.",
  },
  {
    title: "Billing, plans and GST invoices",
    body: "Plans are per workspace per month plus GST: Free ₹0, Starter ₹499, Growth ₹999, Scale ₹2,499. Pay once for 30 days or subscribe for auto-renewal via Razorpay (UPI, cards, netbanking). Cancel anytime from Team & Billing; access continues to the end of the paid period.",
  },
  {
    title: "WhatsApp templates and broadcasts",
    body: "Create message templates in WhatsApp, get them approved in Meta Business Manager, then broadcast to leads and contacts with phone numbers. Replies land back in your inbox and on the customer record.",
  },
  {
    title: "Forms, QR codes and the chat widget",
    body: "Every form gets a public link, an embed snippet, a printable QR code for your shop counter, and a chat-widget version for your website. Submissions become CRM leads instantly, protected by honeypot and rate-limit anti-spam checks.",
  },
  {
    title: "Security and your data",
    body: "Each workspace is isolated with database-level row security. Turn on two-factor authentication in Settings, export your audit trail any time, and download all your data whenever you like. Email is sent only through Resend; payments only through Razorpay.",
  },
  {
    title: "API and webhooks for developers",
    body: "Create an API key in Settings to read and create leads via GET/POST /api/v1/leads. Outbound webhooks send signed events (lead.created, form.submitted, deal.won, invoice.paid) to Zapier, Make or your own server.",
  },
  {
    title: "Keyboard shortcuts",
    body: "Press / for global search, n for a new lead, d for dashboard, b for Books and t for tasks — anywhere in the app, when you are not typing in a field.",
  },
];

export default async function HelpPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { q } = await searchParams;
  const query = (q ?? "").trim().toLowerCase();
  const guides = query
    ? GUIDES.filter((g) =>
        g.title.toLowerCase().includes(query) || g.body.toLowerCase().includes(query))
    : GUIDES;
  return (
    <main className="min-h-full bg-slate-50">
      <header className="mx-auto flex max-w-5xl items-center justify-between px-4 py-6 sm:px-6">
        <Logo />
        <nav className="flex gap-4 text-sm font-medium text-slate-600">
          <Link href="/" className="hover:text-indigo-700">Home</Link>
          <Link href="/dashboard" className="hover:text-indigo-700">Open app</Link>
        </nav>
      </header>
      <section className="mx-auto max-w-5xl px-4 pb-20 sm:px-6">
        <h1 className="text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl">
          Help centre
        </h1>
        <p className="mt-2 max-w-2xl text-slate-600">
          Short, honest guides. Still stuck? Email{" "}
          <a href="mailto:support@yourbizz.app" className="font-semibold text-indigo-700">
            support@yourbizz.app
          </a>{" "}
          and a human will reply.
        </p>
        <form method="get" className="mt-8 flex max-w-lg gap-2">
          <input name="q" defaultValue={q ?? ""} placeholder="Search guides… e.g. WhatsApp, billing, import"
            aria-label="Search help guides"
            className="w-full rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none focus:border-indigo-500" />
          <button className="shrink-0 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
            Search
          </button>
        </form>
        {guides.length === 0 && (
          <p className="mt-8 text-sm text-slate-500">
            No guides match “{q}”. Try another word, or email support@yourbizz.app.
          </p>
        )}
        <div className="mt-10 grid gap-5 sm:grid-cols-2">
          {guides.map((g) => (
            <article key={g.title} className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
              <h2 className="font-bold text-slate-900">{g.title}</h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">{g.body}</p>
            </article>
          ))}
        </div>
      </section>
    </main>
  );
}
