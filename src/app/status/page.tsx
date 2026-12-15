import Link from "next/link";
import { Logo } from "@/components/brand";
import { createServiceClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const metadata = { title: "System status — YourBizz" };

/** Public status: configuration health without leaking secrets. */
export default async function StatusPage() {
  let history: { ok: boolean; checked_at: string }[] = [];
  try {
    const svc = await createServiceClient();
    const { data } = await svc.from("status_checks")
      .select("ok, checked_at").order("checked_at", { ascending: false }).limit(30);
    history = data ?? [];
  } catch { /* history needs migration 9 */ }
  let incidents: { id: string; title: string; detail: string | null; status: string; created_at: string }[] = [];
  try {
    const { createServiceClient } = await import("@/lib/supabase/server");
    const svc = await createServiceClient();
    const { data } = await svc.from("incidents")
      .select("id, title, detail, status, created_at")
      .order("created_at", { ascending: false }).limit(5);
    incidents = data ?? [];
  } catch { incidents = []; }
  const checks = [
    { name: "Web app", ok: true, note: "Serving pages" },
    {
      name: "Database & auth (Supabase)",
      ok: !!process.env.NEXT_PUBLIC_SUPABASE_URL && !!process.env.SUPABASE_SECRET_KEY,
      note: "Workspaces, records, row-level security",
    },
    {
      name: "Email (Resend)",
      ok: !!process.env.RESEND_API_KEY,
      note: "Invites, campaigns, sequences, invoice mail",
    },
    {
      name: "Payments (Razorpay)",
      ok: !!process.env.RAZORPAY_KEY_ID && !!process.env.RAZORPAY_WEBHOOK_SECRET,
      note: "Subscriptions, payment links",
    },
    {
      name: "WhatsApp (Meta)",
      ok: !!process.env.WHATSAPP_TOKEN,
      note: "Templates, broadcasts, inbox",
    },
    {
      name: "Daily automation engine",
      ok: true,
      note: "Sequences, reminders, recurring invoices, SLA alerts",
    },
  ];
  const allOk = checks.every((c) => c.ok);
  return (
    <main className="min-h-full bg-slate-50">
      <header className="mx-auto flex max-w-3xl items-center justify-between px-4 py-6 sm:px-6">
        <Logo />
        <Link href="/" className="text-sm font-medium text-slate-600 hover:text-indigo-700">Home</Link>
      </header>
      <section className="mx-auto max-w-3xl px-4 pb-20 sm:px-6">
        <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">System status</h1>
        <p className={`mt-4 rounded-2xl px-5 py-4 font-semibold ${allOk ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800"}`}>
          {allOk ? "All systems operational." : "Core app is running; some integrations are not configured yet."}
        </p>
        <ul className="mt-6 space-y-3">
          {checks.map((c) => (
            <li key={c.name} className="flex items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
              <span>
                <b className="text-slate-900">{c.name}</b>
                <span className="block text-xs text-slate-500">{c.note}</span>
              </span>
              <span className={`shrink-0 rounded-full px-3 py-1 text-xs font-bold ${c.ok ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>
                {c.ok ? "Operational" : "Not configured"}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-6 text-xs text-slate-400">
          Checked live on each visit. Machine-readable version: <code>/api/health</code>
        </p>

        <h2 className="mt-10 text-lg font-bold text-slate-900">Last 30 daily checks</h2>
        {history.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">
            Daily check history starts appearing after the next automation run.
          </p>
        ) : (
          <div className="mt-3 flex flex-wrap gap-1.5" aria-label="Status history">
            {history.map((h, i) => (
              <span key={i} title={`${new Date(h.checked_at).toLocaleDateString("en-IN")} — ${h.ok ? "operational" : "issue"}`}
                className={`h-8 w-2.5 rounded-full ${h.ok ? "bg-emerald-500" : "bg-red-500"}`} />
            ))}
          </div>
        )}
        {incidents.length > 0 && (
          <div className="mt-8 space-y-3">
            <h2 className="font-bold text-slate-900">Recent incidents</h2>
            {incidents.map((i) => (
              <div key={i.id} className="rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4">
                <p className="font-semibold text-amber-950">
                  {i.title} · <span className="capitalize">{i.status}</span>
                </p>
                {i.detail && <p className="mt-1 text-sm text-amber-900">{i.detail}</p>}
                <p className="mt-1 text-xs text-amber-700">{new Date(i.created_at).toLocaleString("en-IN")}</p>
              </div>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}