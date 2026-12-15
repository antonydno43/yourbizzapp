import Link from "next/link";
import { Logo } from "@/components/brand";

export const metadata = { title: "ROI calculator — YourBizz", description: "What disconnected tools cost you." };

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
        <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">ROI calculator</h1>
        <p className="mt-2 text-slate-500">What disconnected tools cost you.</p>
        <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 text-slate-600 shadow-sm">
          <p>Typical 10-person company: CRM ₹8,000 + invoicing ₹2,000 + helpdesk ₹4,000 + HR ₹3,000 + forms ₹1,000 = ₹18,000/month across 5 logins. YourBizz Growth: ₹999/month, one login, shared customer record.</p>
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
