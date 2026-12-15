import Link from "next/link";
import { Logo } from "@/components/brand";

export const metadata = {
  title: "Security — YourBizz",
  description: "How YourBizz protects your business data: tenant isolation, encryption, MFA, audit trails and data ownership.",
};

const POINTS: { title: string; body: string }[] = [
  {
    title: "Workspace isolation at the database level",
    body: "Every record carries its workspace id, and Postgres row-level security policies enforce isolation in the database itself — not just in the app. A bug in a page cannot leak another company's data, and browser-side plan changes are blocked by a database trigger.",
  },
  {
    title: "Authentication hardened by default",
    body: "Strong password policy, generic sign-in errors (no account enumeration), honeypot + timing anti-bot checks on every public form, rate limiting, optional CAPTCHA, Google sign-in and TOTP two-factor authentication for owners and admins.",
  },
  {
    title: "Secrets handled properly",
    body: "API keys, invite tokens and portal links are stored only as SHA-256 hashes and shown once. Payments run through Razorpay with server-verified amounts and signatures; email goes only through Resend. Webhooks in and out are HMAC-signed and fail closed when secrets are missing.",
  },
  {
    title: "Audit trail & transparency",
    body: "Important actions are written to an append-only audit log you can export any time. A public status page shows integration health live, and browser errors are reported to our logs before customers need to complain.",
  },
  {
    title: "Your data is yours",
    body: "Export leads, contacts, accounts, products, invoices and your audit trail as CSV whenever you like — including after cancelling. No lock-in, no hostage data. DPDP consent is recorded at signup.",
  },
  {
    title: "Backups & recovery",
    body: "Data lives in managed Postgres (Supabase) with point-in-time recovery available on production plans, and migrations are additive and idempotent — schema changes never rewrite history or collapse policies.",
  },
];

export default function SecurityPage() {
  return (
    <main className="min-h-full bg-slate-50">
      <header className="mx-auto flex max-w-5xl items-center justify-between px-4 py-6 sm:px-6">
        <Logo />
        <nav className="flex gap-4 text-sm font-medium text-slate-600">
          <Link href="/status" className="hover:text-indigo-700">Status</Link>
          <Link href="/help" className="hover:text-indigo-700">Help</Link>
          <Link href="/" className="hover:text-indigo-700">Home</Link>
        </nav>
      </header>
      <section className="mx-auto max-w-5xl px-4 pb-20 sm:px-6">
        <h1 className="text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl">
          Security & trust
        </h1>
        <p className="mt-2 max-w-2xl text-slate-600">
          Your business runs on this data. Here is exactly how it is protected —
          no marketing fog.
        </p>
        <div className="mt-10 grid gap-5 sm:grid-cols-2">
          {POINTS.map((p) => (
            <article key={p.title} className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
              <h2 className="font-bold text-slate-900">{p.title}</h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">{p.body}</p>
            </article>
          ))}
        </div>
      </section>
    </main>
  );
}
