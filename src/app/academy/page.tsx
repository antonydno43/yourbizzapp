import Link from "next/link";
import { Logo } from "@/components/brand";

export const metadata = {
  title: "Academy — YourBizz",
  description: "Step-by-step guides to run your business on YourBizz.",
};

const COURSES = [
  { title: "CRM in a day", steps: "Import leads → pipeline stages → follow-up tasks → WhatsApp templates." },
  { title: "GST invoicing without fear", steps: "GSTIN setup → slabs → payment links → GSTR-1 export for your CA." },
  { title: "WhatsApp selling", steps: "Opt-in list → approved templates → catalogue broadcast → replies to records." },
  { title: "Support desk basics", steps: "Tickets → SLA → canned replies → satisfaction ratings." },
  { title: "Automation recipes", steps: "Welcome leads, ticket acknowledgement, payment thanks, dunning." },
  { title: "Migrating from Zoho / Tally / Excel", steps: "Export CSV → import wizard → verify counts → invite team → go live." },
];

export default function AcademyPage() {
  return (
    <main className="min-h-full bg-slate-50">
      <header className="mx-auto flex max-w-4xl items-center justify-between px-4 py-6 sm:px-6">
        <Logo />
        <nav className="flex gap-4 text-sm font-medium text-slate-600">
          <Link href="/help" className="hover:text-indigo-700">Help centre</Link>
          <Link href="/" className="hover:text-indigo-700">Home</Link>
        </nav>
      </header>
      <section className="mx-auto max-w-4xl px-4 pb-20 sm:px-6">
        <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">
          YourBizz Academy
        </h1>
        <p className="mt-2 max-w-2xl text-slate-600">
          Short, practical courses — no fluff. Each one ends with something
          working in your workspace.
        </p>
        <div className="mt-8 grid gap-5 sm:grid-cols-2">
          {COURSES.map((course) => (
            <div key={course.title} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
              <p className="font-bold text-slate-900">{course.title}</p>
              <p className="mt-2 text-sm text-slate-500">{course.steps}</p>
              <Link href="/help" className="mt-3 inline-block text-sm font-semibold text-indigo-700 hover:text-indigo-900">
                Start in help centre →
              </Link>
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}
