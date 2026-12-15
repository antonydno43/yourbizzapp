import Link from "next/link";
import { Logo } from "@/components/brand";

export const metadata = { title: "YourBizz vs Zoho / HubSpot — YourBizz", description: "Honest comparison for small companies." };

export default function Page() {
  return (
    <main className="min-h-full bg-slate-50">
      <header className="mx-auto flex max-w-4xl items-center justify-between px-4 py-6 sm:px-6">
        <Logo />
        <nav className="flex gap-4 text-sm font-medium text-slate-600">
          <Link href="/help" className="hover:text-indigo-700">Help</Link>
          <Link href="/" className="hover:text-indigo-700">Home</Link>
        </nav>
      </header>
      <section className="mx-auto max-w-4xl px-4 pb-20 sm:px-6">
        <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">YourBizz vs Zoho / HubSpot</h1>
        <p className="mt-2 text-slate-500">Honest comparison for small companies.</p>
        <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 text-slate-600 shadow-sm">
          <p>Zoho One: 55 apps, powerful, per-user pricing adds up. HubSpot: great CRM, expensive seats, weak GST. YourBizz: 12+ integrated apps built for India — GST invoicing, WhatsApp, khata/POS — per-workspace pricing from ₹0, own-backend intelligence (no customer data to external AI).</p>
        </div>
        <p className="mt-6 text-sm">
          <Link href="/signup" className="font-semibold text-indigo-700 hover:text-indigo-900">
            Start free — 14-day Growth trial, no card →
          </Link>
        </p>
      </section>
    </main>
  );
}
