import Link from "next/link";
import { Logo } from "@/components/brand";

export const metadata = { title: "Business glossary — YourBizz", description: "Plain-English definitions." };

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
        <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">Business glossary</h1>
        <p className="mt-2 text-slate-500">Plain-English definitions.</p>
        <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 text-slate-600 shadow-sm">
          <p>CRM: system to track customers and deals. GSTIN: 15-character GST registration. GSTR-1: outward supplies return. Khata: informal credit ledger. Pipeline: deals by stage. SLA: promised response time. MRR: monthly recurring revenue. Churn: customers lost per period.</p>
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
