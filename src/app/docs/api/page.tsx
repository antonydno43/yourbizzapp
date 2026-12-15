import Link from "next/link";
import { Logo } from "@/components/brand";

export const metadata = {
  title: "API documentation — YourBizz",
  description: "YourBizz public API v1: leads, contacts, deals and invoices with API-key authentication and signed webhooks.",
};

const ENDPOINTS: { method: string; path: string; body: string }[] = [
  { method: "GET", path: "/api/v1/leads", body: "Latest 100 leads in your workspace." },
  { method: "POST", path: "/api/v1/leads", body: "Create a lead. JSON: name (required), email and/or phone, company, source. Assignment rules and webhooks fire automatically." },
  { method: "GET", path: "/api/v1/contacts", body: "Latest 100 contacts." },
  { method: "GET", path: "/api/v1/deals", body: "Latest 100 deals with stage, amount and probability." },
  { method: "GET", path: "/api/v1/invoices", body: "Latest 100 invoices with status and totals." },
];

export default function ApiDocsPage() {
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
        <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">API documentation</h1>
        <p className="mt-2 max-w-2xl text-slate-600">
          Create a key in Settings → API access (owners/admins). Keys are shown
          once and stored hashed; a key can only ever touch its own workspace.
          Rate limit: 120 requests/minute.
        </p>
        <pre className="mt-6 overflow-x-auto rounded-2xl bg-slate-900 p-5 text-sm leading-relaxed text-slate-100">{`curl https://yourbizzapp.vercel.app/api/v1/leads \\
  -H "Authorization: Bearer yb_YOUR_KEY"

curl -X POST https://yourbizzapp.vercel.app/api/v1/leads \\
  -H "Authorization: Bearer yb_YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"name":"Priya Sharma","phone":"+919876543210","source":"website"}'`}</pre>

        <h2 className="mt-10 text-xl font-bold text-slate-900">Endpoints</h2>
        <ul className="mt-4 space-y-3">
          {ENDPOINTS.map((e) => (
            <li key={`${e.method} ${e.path}`} className="rounded-2xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
              <p className="font-mono text-sm">
                <span className={`mr-2 rounded px-2 py-0.5 text-xs font-bold ${e.method === "GET" ? "bg-emerald-100 text-emerald-700" : "bg-indigo-100 text-indigo-700"}`}>
                  {e.method}
                </span>
                {e.path}
              </p>
              <p className="mt-1.5 text-sm text-slate-600">{e.body}</p>
            </li>
          ))}
        </ul>

        <h2 className="mt-10 text-xl font-bold text-slate-900">Webhooks</h2>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          Add outbound webhooks in Settings for <code>lead.created</code>,{" "}
          <code>form.submitted</code>, <code>deal.won</code> and{" "}
          <code>invoice.paid</code>. Each POST is signed with HMAC-SHA256 in the{" "}
          <code>X-YourBizz-Signature</code> header using your webhook secret —
          verify it before trusting the payload. Works with Zapier and Make.
        </p>
      </section>
    </main>
  );
}
