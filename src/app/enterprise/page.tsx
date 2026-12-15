import Link from "next/link";
import { Logo } from "@/components/brand";

export const metadata = { title: "Enterprise — YourBizz" };

export default function EnterprisePage() {
  return (
    <main className="min-h-full bg-slate-50">
      <header className="mx-auto flex max-w-4xl items-center justify-between px-4 py-6 sm:px-6">
        <Logo />
        <Link href="/security" className="text-sm font-medium text-slate-600 hover:text-indigo-700">Security</Link>
      </header>
      <section className="mx-auto max-w-4xl px-4 pb-20 sm:px-6">
        <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">
          YourBizz for larger teams
        </h1>
        <p className="mt-2 max-w-2xl text-slate-600">
          Custom roles, approvals, audit trail, API + webhooks, white-label
          branding and priority support — with an SLA that matches your scale.
        </p>
        <ul className="mt-8 grid gap-4 sm:grid-cols-2">
          {[
            "99.9% uptime SLA with status page + incident history",
            "Custom per-app roles and two-level approvals",
            "API keys with read/write scopes, signed webhooks",
            "Data export + retention controls, DPDP-ready",
            "Dedicated onboarding and migration from Zoho/Tally",
            "Annual GST invoicing, purchase-order friendly",
          ].map((item) => (
            <li key={item} className="rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-700 shadow-sm">
              ✓ {item}
            </li>
          ))}
        </ul>
        <p className="mt-8 text-sm text-slate-600">
          Talk to us:{" "}
          <a href="mailto:enterprise@yourbizz.app" className="font-semibold text-indigo-700">
            enterprise@yourbizz.app
          </a>
        </p>
      </section>
    </main>
  );
}
