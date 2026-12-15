import Link from "next/link";
import { Logo } from "@/components/brand";

export const metadata = {
  title: "Partner program — YourBizz",
  description: "Earn recurring commission by bringing small businesses to YourBizz.",
};

const TIERS = [
  { name: "Referrer", commission: "20%", note: "Share your referral link. Paid monthly on collected subscriptions." },
  { name: "Agency", commission: "30%", note: "5+ active client workspaces. Co-branded onboarding support." },
  { name: "Reseller", commission: "40%", note: "25+ workspaces, dedicated success manager, white-label options." },
];

export default function PartnersPage() {
  return (
    <main className="min-h-full bg-slate-50">
      <header className="mx-auto flex max-w-4xl items-center justify-between px-4 py-6 sm:px-6">
        <Logo />
        <nav className="flex gap-4 text-sm font-medium text-slate-600">
          <Link href="/academy" className="hover:text-indigo-700">Academy</Link>
          <Link href="/" className="hover:text-indigo-700">Home</Link>
        </nav>
      </header>
      <section className="mx-auto max-w-4xl px-4 pb-20 sm:px-6">
        <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">
          Partner program
        </h1>
        <p className="mt-2 max-w-2xl text-slate-600">
          Accountants, agencies and consultants: bring your clients one app for
          CRM, GST invoicing, WhatsApp and support — and earn recurring
          commission for as long as they stay.
        </p>
        <div className="mt-8 grid gap-5 sm:grid-cols-3">
          {TIERS.map((tier) => (
            <div key={tier.name} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
              <p className="font-bold text-slate-900">{tier.name}</p>
              <p className="mt-2 text-4xl font-extrabold text-indigo-700">{tier.commission}</p>
              <p className="mt-2 text-sm text-slate-500">{tier.note}</p>
            </div>
          ))}
        </div>
        <p className="mt-8 text-sm text-slate-600">
          Your referral link and earnings ledger live in Team &amp; Billing inside
          the app. Questions:{" "}
          <a href="mailto:partners@yourbizz.app" className="font-semibold text-indigo-700">
            partners@yourbizz.app
          </a>
        </p>
      </section>
    </main>
  );
}
