import Link from "next/link";
import { Logo } from "@/components/brand";

export const metadata = { title: "Press kit — YourBizz" };

export default function PressPage() {
  return (
    <main className="min-h-full bg-slate-50">
      <header className="mx-auto flex max-w-4xl items-center justify-between px-4 py-6 sm:px-6">
        <Logo />
        <Link href="/" className="text-sm font-medium text-slate-600 hover:text-indigo-700">Home</Link>
      </header>
      <section className="mx-auto max-w-4xl px-4 pb-20 sm:px-6">
        <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">Press kit</h1>
        <div className="mt-6 space-y-4 text-slate-600">
          <p>
            <b className="text-slate-900">YourBizz</b> is the all-in-one business
            suite for small companies: CRM, GST invoicing, inventory, support
            desk, projects, HR, forms, campaigns, WhatsApp and automation under
            one login — priced for India, starting free.
          </p>
          <p>
            Built web-first (no app-store install), with row-level tenant
            isolation, signed webhooks, a public API, and deterministic
            own-backend intelligence — customer data is never sent to external
            AI services.
          </p>
          <p>
            Media enquiries:{" "}
            <a href="mailto:press@yourbizz.app" className="font-semibold text-indigo-700">
              press@yourbizz.app
            </a>
          </p>
        </div>
      </section>
    </main>
  );
}
