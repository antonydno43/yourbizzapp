import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Field, inputCls, DoneErrorBanner } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";
import { createAppointment } from "../batch5-actions";
import { updateAppointment, cancelAppointment } from "../actions";
import { JustCreatedBadge } from "@/components/urbis";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { filterByQuery, countBy } from "@/lib/list-enhance";

/** Month calendar of tasks due + activities, from existing records. */
export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; done?: string; error?: string; highlight?: string; created?: string; updated?: string; q?: string; status?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const params = await searchParams;
  const now = new Date();
  // Arriving from Urbis (?highlight=<appointment id>): open that
  // appointment's month so the highlighted row is actually on screen.
  if (params.highlight && !params.month) {
    const hlClient = await createClient();
    const { data: hl } = await hlClient.from("appointments")
      .select("starts_at").eq("org_id", org.orgId).eq("id", params.highlight)
      .maybeSingle().then((r) => r, () => ({ data: null }));
    if (hl?.starts_at) {
      const d = new Date(hl.starts_at);
      params.month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    }
  }
  const [y, m] = (params.month ?? "").match(/^\d{4}-\d{2}$/)
    ? params.month!.split("-").map(Number)
    : [now.getFullYear(), now.getMonth() + 1];
  const first = new Date(y, m - 1, 1);
  const last = new Date(y, m, 0);
  const supabase = await createClient();
  const [{ data: tasks }, { data: activities }, { data: appointments }] = await Promise.all([
    supabase.from("tasks").select("id, title, status, due_at")
      .eq("org_id", org.orgId)
      .gte("due_at", first.toISOString())
      .lte("due_at", new Date(last.getTime() + 86400000).toISOString())
      .limit(500),
    supabase.from("activities").select("id, kind, subject, created_at")
      .eq("org_id", org.orgId)
      .gte("created_at", first.toISOString())
      .lte("created_at", new Date(last.getTime() + 86400000).toISOString())
      .limit(500),
    supabase.from("appointments")
      .select("id, customer_name, phone, email, service, starts_at, status")
      .eq("org_id", org.orgId)
      .gte("starts_at", first.toISOString())
      .lt("starts_at", new Date(y, m, 1).toISOString())
      .order("starts_at").limit(200)
      .then((r) => r, () => ({ data: null })),
  ]);

  const byDay = new Map<number, { tasks: number; activities: number; appointments: number }>();
  for (const t of tasks ?? []) {
    if (!t.due_at) continue;
    const d = new Date(t.due_at).getDate();
    const entry = byDay.get(d) ?? { tasks: 0, activities: 0, appointments: 0 };
    entry.tasks++;
    byDay.set(d, entry);
  }
  for (const a of activities ?? []) {
    const d = new Date(a.created_at).getDate();
    const entry = byDay.get(d) ?? { tasks: 0, activities: 0, appointments: 0 };
    entry.activities++;
    byDay.set(d, entry);
  }
  for (const a of appointments ?? []) {
    const d = new Date(a.starts_at).getDate();
    const entry = byDay.get(d) ?? { tasks: 0, activities: 0, appointments: 0 };
    entry.appointments++;
    byDay.set(d, entry);
  }

  const prev = new Date(y, m - 2, 1);
  const next = new Date(y, m, 1);
  const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  const monthName = first.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
  const startOffset = (first.getDay() + 6) % 7; // Monday first
  const cells: (number | null)[] = [
    ...Array.from({ length: startOffset }, () => null),
    ...Array.from({ length: last.getDate() }, (_, i) => i + 1),
  ];

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader
        title="Calendar"
        sub="Tasks due and team activity, month by month."
        action={
          <div className="flex items-center gap-2">
            <Link href={`/dashboard/calendar?month=${fmt(prev)}`} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">← Prev</Link>
            <span className="text-sm font-bold text-slate-900">{monthName}</span>
            <Link href={`/dashboard/calendar?month=${fmt(next)}`} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">Next →</Link>
          </div>
        }
      />
      <DoneErrorBanner done={params.done} error={params.error} />
      <Card className="p-4 sm:p-5">
        <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] font-bold uppercase tracking-wide text-slate-400">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="py-1">{d}</div>)}
        </div>
        <div className="grid grid-cols-7 gap-1.5">
          {cells.map((day, i) => {
            const entry = day ? byDay.get(day) : undefined;
            const isToday = day === now.getDate() && m === now.getMonth() + 1 && y === now.getFullYear();
            return (
              <div
                key={i}
                className={`min-h-20 rounded-xl border p-2 text-left ${
                  day ? "border-slate-200 bg-white" : "border-transparent bg-transparent"
                } ${isToday ? "ring-2 ring-indigo-500" : ""}`}
              >
                {day && (
                  <>
                    <p className={`text-xs font-bold ${isToday ? "text-indigo-700" : "text-slate-700"}`}>{day}</p>
                    {entry && entry.tasks > 0 && (
                      <p className="mt-1"><Badge tone="amber">{entry.tasks} task{entry.tasks > 1 ? "s" : ""}</Badge></p>
                    )}
                    {entry && entry.appointments > 0 && (
                      <p className="mt-1"><Badge tone="green">{entry.appointments} appt{entry.appointments > 1 ? "s" : ""}</Badge></p>
                    )}
                    {entry && entry.activities > 0 && (
                      <p className="mt-1"><Badge tone="indigo">{entry.activities} activit{entry.activities > 1 ? "ies" : "y"}</Badge></p>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
        <p className="mt-4 text-xs text-slate-500">
          Tip: connect Google Calendar from your Google account settings to see these alongside personal events — tasks stay the single source here.
        </p>
      </Card>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Book appointment</h2>
        <form action={createAppointment} className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field label="Customer"><input name="customer_name" required className={inputCls} /></Field>
          <Field label="Phone"><input name="phone" className={inputCls} /></Field>
          <Field label="Service"><input name="service" placeholder="Haircut / Consultation / Demo" className={inputCls} /></Field>
          <Field label="When"><input name="starts_at" type="datetime-local" required className={inputCls} /></Field>
          <div className="sm:col-span-2">
            <button className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Book appointment
            </button>
          </div>
        </form>
        <p className="mt-2 text-xs text-slate-400">
          Reminders go out via WhatsApp/email when those keys are configured.
        </p>
        <h3 className="mt-5 font-semibold text-slate-900">
          Appointments in {monthName} ({(appointments ?? []).length})
        </h3>
        {(appointments ?? []).length > 0 && (() => {
          const appts = appointments ?? [];
          const statusCounts = countBy(appts, (a) => a.status);
          const shown = filterByQuery(appts, params.q ?? "", (a) => [a.customer_name, a.service, a.phone, a.email])
            .filter((a) => !params.status || a.status === params.status);
          return (
            <div className="mt-3">
              <ListToolbar action="/dashboard/calendar" q={params.q} placeholder="Search this month's appointments…"
                preserve={{ month: params.month }}
                filters={[{ name: "status", label: "Status", value: params.status, options: [...statusCounts].map(([s, n]) => ({ value: s, label: `${s.replace("_", " ")} (${n})` })) }]}
                resultCount={shown.length} totalCount={appts.length} noun="appointments this month" />
              {shown.length === 0
                ? <div className="mt-3"><NoResults noun="appointments" clearHref={`/dashboard/calendar${params.month ? `?month=${params.month}` : ""}`} /></div>
                : null}
              <ul className="mt-3 divide-y divide-slate-100 text-sm">
                {shown.map((a) => (
              <li key={a.id} data-urbis-highlight={a.id} className={`flex flex-wrap items-center gap-2 rounded-xl px-2 py-2.5 ${params.highlight === a.id ? "bg-[#eef6ee] ring-2 ring-inset ring-[#176b3a]" : ""}`}>
                <span className="min-w-0 flex-1">
                  <b className="text-slate-800">{a.customer_name}</b>
                  <span className="text-slate-500">
                    {a.service ? ` · ${a.service}` : ""} · {fmtDateTime(a.starts_at)}
                    {a.phone ? ` · ${a.phone}` : ""}{a.email ? ` · ${a.email}` : ""}
                  </span>
                </span>
                {params.highlight === a.id && <JustCreatedBadge updated={params.updated === "1"} />}
                <Badge tone={a.status === "booked" ? "green" : a.status === "done" ? "indigo" : "red"}>
                  {a.status.replace("_", " ")}
                </Badge>
                <details className="w-full">
                  <summary className="cursor-pointer text-xs font-semibold text-indigo-700">Edit appointment</summary>
                  <form action={updateAppointment.bind(null, a.id)} className="mt-2 grid gap-2 sm:grid-cols-2">
                    <input name="customer_name" required defaultValue={a.customer_name} aria-label="Customer" className={inputCls} />
                    <input name="phone" defaultValue={a.phone ?? ""} placeholder="Phone" aria-label="Phone" className={inputCls} />
                    <input name="email" type="email" defaultValue={a.email ?? ""} placeholder="Email" aria-label="Email" className={inputCls} />
                    <input name="service" defaultValue={a.service ?? ""} placeholder="Service" aria-label="Service" className={inputCls} />
                    <input name="starts_at" type="datetime-local" required defaultValue={a.starts_at.slice(0, 16)} aria-label="When" className={inputCls} />
                    <select name="status" defaultValue={a.status} aria-label="Status" className={inputCls}>
                      {["booked", "done", "no_show", "cancelled"].map((x) => <option key={x} value={x}>{x.replace("_", " ")}</option>)}
                    </select>
                    <button className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700">Save appointment</button>
                  </form>
                  {a.status !== "cancelled" && (
                    <details className="mt-2">
                      <summary className="cursor-pointer text-xs font-semibold text-red-600">Cancel appointment</summary>
                      <form action={cancelAppointment.bind(null, a.id)} className="mt-2">
                        <p className="text-sm text-slate-600">Cancel {a.customer_name}&apos;s appointment? It stays listed as cancelled.</p>
                        <button className="mt-2 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700">Yes, cancel appointment</button>
                      </form>
                    </details>
                  )}
                </details>
              </li>
                ))}
              </ul>
            </div>
          );
        })()}
        {(appointments ?? []).length === 0 && (
          <p className="mt-2 text-sm text-slate-500">No appointments booked this month yet — book the first one above.</p>
        )}
      </Card>
    </div>
  );
}