import Link from "next/link";
import { Logo } from "@/components/brand";

export const metadata = { title: "Trust centre — YourBizz", description: "Security, privacy and compliance in one place." };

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
        <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">Trust centre</h1>
        <p className="mt-2 text-slate-500">Security, privacy and compliance in one place.</p>
        <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 text-slate-600 shadow-sm">
          <p>Row-level tenant isolation, hashed tokens, signed webhooks, audit trail, DPDP-ready consent and export, data residency notes, sub-processor list (Supabase, Vercel, Resend, Razorpay), vulnerability disclosure: security@yourbizz.app.</p>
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
