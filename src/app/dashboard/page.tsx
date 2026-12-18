import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { ensureDefaultPipeline } from "@/lib/pipeline-heal";
import { Card, Stat, Badge, DoneErrorBanner } from "@/components/ui";
import { inrShort, fmtDateTime, daysAgo } from "@/lib/utils";
import { forecastPipeline } from "@/lib/ai-engine";
import { SUITE_APPS } from "@/lib/apps";
import { Icon } from "@/components/icons";
import { loadSampleData } from "./growth-actions";
import { SubmitButton } from "@/components/submit-button";
import { submitFeedback } from "./phase3-actions";
import { submitNps } from "./batch3-actions";

export default async function DashboardOverview({ searchParams }: { searchParams: Promise<{ done?: string; error?: string; feedback?: string }> }) {
  const params = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  await ensureDefaultPipeline(org.orgId);

  const [
    { count: leadCount },
    { count: dealCount },
    { count: contactCount },
    { data: deals },
    { data: stages },
    { data: activities },
    { data: tasks },
    { data: hotLeads },
    { data: allDeals },
  ] = await Promise.all([
    supabase.from("leads").select("id", { count: "exact", head: true }).eq("org_id", org.orgId),
    supabase.from("deals").select("id", { count: "exact", head: true }).eq("org_id", org.orgId),
    supabase.from("contacts").select("id", { count: "exact", head: true }).eq("org_id", org.orgId),
    supabase.from("deals").select("id, title, amount_paise, stage, probability, expected_close_date").eq("org_id", org.orgId).order("amount_paise", { ascending: false }).limit(5),
    supabase.from("deal_stages").select("name, is_closed_won, is_closed_lost").eq("org_id", org.orgId).order("position"),
    supabase.from("activities").select("id, kind, subject, created_at").eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(8),
    supabase.from("tasks").select("id, title, due_at, priority").eq("org_id", org.orgId).eq("status", "open").order("due_at").limit(6),
    supabase.from("leads").select("id, first_name, last_name, company, score").eq("org_id", org.orgId).gte("score", 70).order("score", { ascending: false }).limit(5),
    supabase.from("deals").select("amount_paise, probability, stage").eq("org_id", org.orgId),
  ]);

  // Cross-app pulse: Books, Desk, Inventory, People, Projects at a glance.
  const [openInvoices, openTickets, products, pendingLeave, activeProjects] =
    await Promise.all([
      supabase.from("invoices").select("total_paise, amount_paid_paise")
        .eq("org_id", org.orgId).in("status", ["sent", "overdue", "partially_paid"]),
      supabase.from("cases").select("id", { count: "exact", head: true })
        .eq("org_id", org.orgId).in("status", ["open", "in_progress", "waiting"]),
      supabase.from("products").select("stock_quantity, reorder_level")
        .eq("org_id", org.orgId),
      supabase.from("leave_requests").select("id", { count: "exact", head: true })
        .eq("org_id", org.orgId).eq("status", "pending"),
      supabase.from("projects").select("id", { count: "exact", head: true })
        .eq("org_id", org.orgId).eq("status", "active"),
    ]);
  const outstanding = (openInvoices.data ?? []).reduce(
    (sum, i) => sum + Math.max(0, i.total_paise - i.amount_paid_paise), 0);
  const lowStock = (products.data ?? []).filter(
    (p) => p.stock_quantity <= p.reorder_level).length;
  const [{ count: memberCount }, { count: formCount }, { count: invoiceCount }] =
    await Promise.all([
      supabase.from("organization_members").select("id", { count: "exact", head: true }).eq("org_id", org.orgId),
      supabase.from("web_forms").select("id", { count: "exact", head: true }).eq("org_id", org.orgId),
      supabase.from("invoices").select("id", { count: "exact", head: true }).eq("org_id", org.orgId),
    ]);
  const checklist = [
    { label: "Add or import your first lead", done: (leadCount ?? 0) > 0, href: "/dashboard/import" },
    { label: "Create your first deal or invoice", done: (dealCount ?? 0) > 0 || (invoiceCount ?? 0) > 0, href: "/dashboard/deals/new" },
    { label: "Publish a web-to-lead form", done: (formCount ?? 0) > 0, href: "/dashboard/forms" },
    { label: "Invite your team", done: (memberCount ?? 0) > 1, href: "/dashboard/team" },
    { label: "Set up your sales pipeline", done: (stages ?? []).length > 0, href: "/dashboard/deals/pipelines" },
  ];
  const checklistDone = checklist.filter((c) => c.done).length;

  const pulse = [
    { label: "Outstanding invoices", value: inrShort(outstanding), href: "/dashboard/books", sub: `${(openInvoices.data ?? []).length} unpaid · Books` },
    { label: "Open tickets", value: String(openTickets.count ?? 0), href: "/dashboard/cases", sub: "Desk" },
    { label: "Low-stock items", value: String(lowStock), href: "/dashboard/inventory", sub: "Inventory" },
    { label: "Leave approvals", value: String(pendingLeave.count ?? 0), href: "/dashboard/people", sub: "People" },
    { label: "Active projects", value: String(activeProjects.count ?? 0), href: "/dashboard/projects", sub: "Projects" },
  ];

  const closedWon = (stages ?? []).find((s) => s.is_closed_won)?.name;
  const closedLost = (stages ?? []).find((s) => s.is_closed_lost)?.name;
  const openDeals = (allDeals ?? []).filter((d) => d.stage !== closedWon && d.stage !== closedLost);
  const wonDeals = (allDeals ?? []).filter((d) => d.stage === closedWon);
  const forecast = forecastPipeline(openDeals);
  const wonValue = wonDeals.reduce((s, d) => s + d.amount_paise, 0);

  const uniqueStages = [...new Map((stages ?? []).map((s) => [s.name, s])).values()];
  const byStage = uniqueStages.map((s) => ({
    name: s.name,
    count: (allDeals ?? []).filter((d) => d.stage === s.name).length,
    value: (allDeals ?? []).filter((d) => d.stage === s.name).reduce((sum, d) => sum + d.amount_paise, 0),
  }));
  const maxStageValue = Math.max(1, ...byStage.map((s) => s.value));

  return (
    <div className="mx-auto max-w-7xl space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Good {new Date().getHours() < 12 ? "morning" : new Date().getHours() < 17 ? "afternoon" : "evening"}, {org.orgName}
          </h1>
          <p className="mt-1 text-sm text-slate-500">Here&apos;s your pipeline at a glance.</p>
        </div>
        <div className="flex gap-2">
          <Link href="/dashboard/leads/new" className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">+ Lead</Link>
          <Link href="/dashboard/deals/new" className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm shadow-indigo-600/30 hover:bg-indigo-700">+ Deal</Link>
        </div>
      </div>

      <DoneErrorBanner
        done={params.feedback === "thanks" ? "Thanks for the feedback — read by the team." : params.done === "nps" ? "Thanks for rating YourBizz!" : params.done}
        error={params.error}
      />
      {(() => {
        const hot = (hotLeads ?? [])[0] as { id: string; first_name: string; last_name: string; score: number } | undefined;
        const overdueTask = (tasks ?? []).find(
          (t) => t.due_at && new Date(t.due_at).getTime() < Date.now());
        const action = overdueTask
          ? { text: `Overdue task: ${overdueTask.title}`, href: "/dashboard/tasks", cta: "Open tasks" }
          : hot
            ? { text: `Hot lead waiting: ${hot.first_name} ${hot.last_name} (score ${hot.score})`, href: `/dashboard/leads/${hot.id}`, cta: "Follow up now" }
            : outstanding > 0
              ? { text: `${inrShort(outstanding)} outstanding — chase the oldest invoice`, href: "/dashboard/books", cta: "Open Books" }
              : lowStock > 0
                ? { text: `${lowStock} item(s) low on stock`, href: "/dashboard/inventory", cta: "Reorder" }
                : { text: "All clear — add a lead or publish a form to grow the pipeline", href: "/dashboard/forms", cta: "Grow pipeline" };
        return (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-indigo-200 bg-gradient-to-r from-indigo-50 to-cyan-50 px-5 py-4">
            <p className="text-sm text-indigo-950">
              <b>Next best action:</b> {action.text}
            </p>
            <Link href={action.href}
              className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700">
              {action.cta} →
            </Link>
          </div>
        );
      })()}

      {checklistDone < checklist.length && (
        <Card className="border-indigo-100 bg-gradient-to-br from-indigo-50 to-white p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-bold text-slate-900">
                Get {org.orgName} running — {checklistDone}/{checklist.length} done
              </h2>
              <div className="mt-2 h-2 w-56 overflow-hidden rounded-full bg-indigo-100">
                <div
                  className="h-full rounded-full bg-indigo-600 transition-all"
                  style={{ width: `${(checklistDone / checklist.length) * 100}%` }}
                />
              </div>
            </div>
            {(leadCount ?? 0) === 0 && (
              <form action={loadSampleData}>
                <SubmitButton
                  pendingText="Loading sample data…"
                  className="rounded-xl border border-indigo-200 bg-white px-4 py-2.5 text-sm font-semibold text-indigo-700 hover:bg-indigo-50"
                >
                  Explore with sample data
                </SubmitButton>
              </form>
            )}
          </div>
          <ul className="mt-4 grid gap-2 sm:grid-cols-2">
            {checklist.map((item) => (
              <li key={item.label}>
                {item.done ? (
                  <span className="flex items-center gap-2 text-sm text-slate-500">
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500 text-[11px] font-bold text-white">✓</span>
                    <s>{item.label}</s>
                  </span>
                ) : (
                  <Link href={item.href} className="flex items-center gap-2 text-sm font-medium text-slate-800 hover:text-indigo-700">
                    <span className="h-5 w-5 rounded-full border-2 border-indigo-300" />
                    {item.label} →
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <section aria-label="YourBizz apps" className="flex gap-2 overflow-x-auto pb-1">
        {SUITE_APPS.map((app) => (
          <Link
            key={app.id}
            href={app.href}
            className="flex shrink-0 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-700 shadow-sm transition hover:border-indigo-200 hover:text-indigo-700"
          >
            <span className={`flex h-6 w-6 items-center justify-center rounded-md text-white ${app.tone}`}>
              <Icon name={app.icon} className="h-3.5 w-3.5" />
            </span>
            {app.name}
          </Link>
        ))}
      </section>

      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Total leads" value={String(leadCount ?? 0)} icon="leads" tone="indigo" sub={`${(hotLeads ?? []).length} hot right now`} />
        <Stat label="Open deals" value={String(openDeals.length)} icon="deals" tone="cyan" sub={`${inrShort(forecast.total)} pipeline`} />
        <Stat label="Weighted forecast" value={inrShort(forecast.weighted)} icon="trend" tone="emerald" sub="Probability-adjusted" />
        <Stat label="Won value" value={inrShort(wonValue)} icon="target" tone="amber" sub={`${wonDeals.length} deals closed won`} />
      </section>

      <section aria-label="Across your apps" className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        {pulse.map((item) => (
          <Link key={item.label} href={item.href}>
            <Card className="p-4 transition hover:border-indigo-200 hover:shadow-md">
              <p className="text-[11px] font-bold uppercase tracking-widest text-slate-400">{item.label}</p>
              <p className="mt-1 text-2xl font-extrabold tracking-tight text-slate-900">{item.value}</p>
              <p className="mt-0.5 text-xs text-slate-500">{item.sub}</p>
            </Card>
          </Link>
        ))}
      </section>

      <div className="grid gap-6 lg:grid-cols-5">
        <Card className="p-5 lg:col-span-3">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold text-slate-900">Pipeline by stage</h2>
            <Link href="/dashboard/deals" className="text-xs font-medium text-indigo-600 hover:text-indigo-800">Open board →</Link>
          </div>
          <div className="mt-4 space-y-3">
            {byStage.map((s) => (
              <div key={s.name} className="flex items-center gap-3 text-sm">
                <span className="w-32 shrink-0 truncate text-slate-600">{s.name}</span>
                <div className="h-3 flex-1 overflow-hidden rounded-full bg-slate-100">
                  <div className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-cyan-400" style={{ width: `${Math.max(2, (s.value / maxStageValue) * 100)}%` }} />
                </div>
                <span className="w-20 shrink-0 text-right text-xs text-slate-500">{s.count} · {inrShort(s.value)}</span>
              </div>
            ))}
            {byStage.length === 0 && <p className="text-sm text-slate-500">No stages yet — open Pipelines &amp; rules to create your sales pipeline.</p>}
          </div>
        </Card>

        <Card className="p-5 lg:col-span-2">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold text-slate-900">✦ Hot leads</h2>
            <Link href="/dashboard/ai" className="text-xs font-medium text-indigo-600 hover:text-indigo-800">AI insights →</Link>
          </div>
          {(hotLeads ?? []).length === 0 ? (
            <p className="mt-4 text-sm text-slate-500">No hot leads yet. Scores update automatically as leads engage.</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {(hotLeads ?? []).map((l) => (
                <li key={l.id}>
                  <Link href={`/dashboard/leads/${l.id}`} className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2.5 transition hover:bg-indigo-50">
                    <span className="truncate text-sm font-medium text-slate-900">
                      {l.first_name} {l.last_name}
                      <span className="block truncate text-xs font-normal text-slate-500">{l.company ?? "—"}</span>
                    </span>
                    <Badge tone="red">{l.score} 🔥</Badge>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold text-slate-900">Top deals</h2>
            <Link href="/dashboard/deals" className="text-xs font-medium text-indigo-600 hover:text-indigo-800">View all →</Link>
          </div>
          {(deals ?? []).length === 0 ? (
            <p className="mt-4 text-sm text-slate-500">No deals yet. <Link href="/dashboard/deals/new" className="text-indigo-600 hover:underline">Create your first deal</Link>.</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {(deals ?? []).map((d) => (
                <li key={d.id}>
                  <Link href={`/dashboard/deals/${d.id}`} className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2.5 transition hover:bg-indigo-50">
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-slate-900">{d.title}</span>
                      <span className="text-xs text-slate-500">{d.stage} · {d.probability}%</span>
                    </span>
                    <span className="shrink-0 text-sm font-bold text-slate-900">{inrShort(d.amount_paise)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="space-y-6">
          <Card className="p-5">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-slate-900">Tasks due</h2>
              <Link href="/dashboard/tasks" className="text-xs font-medium text-indigo-600 hover:text-indigo-800">All tasks →</Link>
            </div>
            {(tasks ?? []).length === 0 ? (
              <p className="mt-4 text-sm text-slate-500">Nothing due. Enjoy the calm.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {(tasks ?? []).map((t) => (
                  <li key={t.id} className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2.5 text-sm">
                    <span className="truncate font-medium text-slate-900">{t.title}</span>
                    <Badge tone={t.priority === "urgent" || t.priority === "high" ? "red" : "slate"}>
                      {t.due_at ? fmtDateTime(t.due_at) : "No due date"}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">Recent activity</h2>
            {(activities ?? []).length === 0 ? (
              <p className="mt-4 text-sm text-slate-500">No activity yet.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {(activities ?? []).map((a) => (
                  <li key={a.id} className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2.5 text-sm">
                    <span className="truncate"><Badge tone="slate">{a.kind}</Badge> <span className="ml-1 font-medium text-slate-900">{a.subject}</span></span>
                    <span className="shrink-0 text-xs text-slate-400">{daysAgo(a.created_at) === 0 ? "today" : `${daysAgo(a.created_at)}d ago`}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">How is YourBizz working for you?</h2>
        <p className="mt-1 text-xs text-slate-500">Score 0–10 and tell us one thing to improve. Read by the team, shown on Analytics.</p>
        <form action={submitFeedback} className="mt-4 flex flex-wrap items-center gap-2">
          <select name="score" defaultValue="9" aria-label="Score out of 10" className="rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm">
            {[10,9,8,7,6,5,4,3,2,1,0].map((n) => <option key={n} value={n}>{n} / 10</option>)}
          </select>
          <input name="message" placeholder="One thing to improve…" maxLength={1000} className="min-w-52 flex-1 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm outline-none focus:border-indigo-500" />
          <SubmitButton pendingText="Sending…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
            Send feedback
          </SubmitButton>
        </form>
      </Card>

      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="font-semibold text-slate-900">
          How likely are you to recommend YourBizz? (0–10)
        </h2>
        <form action={submitNps} className="mt-3 flex flex-wrap items-center gap-1.5">
          {Array.from({ length: 11 }, (_, n) => (
            <button key={n} name="score" value={n} aria-label={`Score ${n}`}
              className="h-9 w-9 rounded-full border border-slate-300 bg-white text-sm font-bold text-slate-700 transition hover:border-indigo-500 hover:bg-indigo-50 hover:text-indigo-700">
              {n}
            </button>
          ))}
          <input name="comment" placeholder="One line why (optional)"
            className="ml-2 min-w-48 flex-1 rounded-xl border border-slate-300 px-3.5 py-2 text-sm outline-none focus:border-indigo-500" />
        </form>
      </div>
    </div>
  );
}