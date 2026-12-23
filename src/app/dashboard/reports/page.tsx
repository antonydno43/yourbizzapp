import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { ReportsDepth } from "@/components/depth3/reports-depth";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Field, inputCls, DoneErrorBanner } from "@/components/ui";
import { inr, inrShort, fmtDate } from "@/lib/utils";
import { forecastPipeline } from "@/lib/ai-engine";
import { addOkr, addContract } from "../batch5-actions";
import { appAccess } from "@/lib/integration/permissions";
import { canModuleAccess, moduleAnalytics, type AppField } from "@/lib/custom-apps/plan";
import { modulePermissions, moduleStatus, type ModuleRow } from "@/lib/custom-apps/service";
import Link from "next/link";
import {
  ANALYTICS_ROW_CAP, parseDateRange, truncationNotice,
} from "@/lib/analytics-range";

export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ done?: string; error?: string; from?: string; to?: string }> }) {
  const params = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const range = parseDateRange({ from: params.from, to: params.to });
  // Date range applies in the query (not after a silent cap); every
  // capped query is labelled below when it hits the cap.
  const ranged = <Q,>(q: Q): Q => {
    let query = q as { gte: (c: string, v: string) => unknown;
                        lt: (c: string, v: string) => unknown };
    if (range.fromIso) query = query.gte("created_at", range.fromIso) as typeof query;
    if (range.toIsoExclusive)
      query = query.lt("created_at", range.toIsoExclusive) as typeof query;
    return query as Q;
  };
  const [{ data: deals }, { data: stages }, { data: leads }, { data: activities }, { data: cases }] = await Promise.all([
    ranged(supabase.from("deals").select("stage, amount_paise, probability, source, created_at, expected_close_date, owner_id, competitor, lost_reason, won_reason").eq("org_id", org.orgId)).limit(ANALYTICS_ROW_CAP),
    supabase.from("deal_stages").select("name, is_closed_won, is_closed_lost").eq("org_id", org.orgId).order("position"),
    ranged(supabase.from("leads").select("source, status, created_at, first_name, last_name, score").eq("org_id", org.orgId)).limit(ANALYTICS_ROW_CAP),
    ranged(supabase.from("activities").select("kind, created_at").eq("org_id", org.orgId)).limit(ANALYTICS_ROW_CAP),
    ranged(supabase.from("cases").select("status, created_at").eq("org_id", org.orgId)).limit(ANALYTICS_ROW_CAP),
  ]);
  const truncationNotes = [
    truncationNotice({ shown: deals?.length ?? 0, cap: ANALYTICS_ROW_CAP, what: "deals" }),
    truncationNotice({ shown: leads?.length ?? 0, cap: ANALYTICS_ROW_CAP, what: "leads" }),
    truncationNotice({ shown: activities?.length ?? 0, cap: ANALYTICS_ROW_CAP, what: "activities" }),
    truncationNotice({ shown: cases?.length ?? 0, cap: ANALYTICS_ROW_CAP, what: "cases" }),
  ].filter(Boolean) as string[];
  const [{ data: okrs }, { data: contracts }] = await Promise.all([
    supabase.from("okrs")
      .select("id, objective, key_result, progress_percent, quarter, created_at")
      .eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(30)
      .then((r) => r, () => ({ data: null })),
    supabase.from("contracts")
      .select("id, title, counterparty, value_paise, renewal_date, status, created_at")
      .eq("org_id", org.orgId).order("renewal_date", { ascending: true, nullsFirst: false }).limit(30)
      .then((r) => r, () => ({ data: null })),
  ]);

  const wonStage = (stages ?? []).find((s) => s.is_closed_won)?.name;
  const lostStage = (stages ?? []).find((s) => s.is_closed_lost)?.name;
  const allDeals = deals ?? [];
  const openDeals = allDeals.filter((d) => d.stage !== wonStage && d.stage !== lostStage);
  const wonDeals = allDeals.filter((d) => d.stage === wonStage);
  const lostDeals = allDeals.filter((d) => d.stage === lostStage);
  const winRate = wonDeals.length + lostDeals.length > 0
    ? Math.round((wonDeals.length / (wonDeals.length + lostDeals.length)) * 100)
    : 0;
  const forecast = forecastPipeline(openDeals);

  const bySource = new Map<string, { count: number; value: number }>();
  for (const d of allDeals) {
    const key = d.source ?? "unknown";
    const cur = bySource.get(key) ?? { count: 0, value: 0 };
    cur.count++;
    cur.value += d.amount_paise;
    bySource.set(key, cur);
  }

  const leadByStatus = new Map<string, number>();
  for (const l of leads ?? []) {
    leadByStatus.set(l.status, (leadByStatus.get(l.status) ?? 0) + 1);
  }
  const actByKind = new Map<string, number>();
  for (const a of activities ?? []) {
    actByKind.set(a.kind, (actByKind.get(a.kind) ?? 0) + 1);
  }
  // Phase 5: published custom modules in analytics (live records only,
  // per-entity view permission; drafts/test/sample excluded).
  const { data: customModulesRaw } = await supabase.from("custom_modules")
    .select("*").eq("org_id", org.orgId).order("created_at")
    .then((r) => r, () => ({ data: null }));
  const customModules = ((customModulesRaw ?? []) as ModuleRow[]).filter((m) =>
    moduleStatus(m) === "published" &&
    canModuleAccess({ permissions: modulePermissions(m), role: org.role,
      action: "view", crmAccess: appAccess(org, "crm") }));
  const customAnalytics: { mod: ModuleRow; total: number; lines: string[] }[] = [];
  if (customModules.length) {
    const { data: customRecords } = await supabase.from("custom_records")
      .select("module_id, title, values, environment, is_sample")
      .eq("org_id", org.orgId)
      .in("module_id", customModules.map((m) => m.id)).limit(5000)
      .then((r) => r, () => ({ data: null }));
    for (const mod of customModules) {
      const fields = (mod.fields ?? []) as AppField[];
      const a = moduleAnalytics(fields,
        ((customRecords ?? []) as Record<string, unknown>[])
          .filter((r) => r.module_id === mod.id) as never);
      const lines: string[] = [];
      for (const f of fields) {
        if (f.type === "select" && a.groupBy[f.key])
          lines.push(`${f.label}: ${Object.entries(a.groupBy[f.key]).map(([k, v]) => `${k} ${v}`).join(" · ")}`);
        if ((f.type === "currency" || f.type === "number") && a.sums[f.key])
          lines.push(`Total ${f.label}: ${f.type === "currency" ? "₹" : ""}${a.sums[f.key].toLocaleString("en-IN")}`);
      }
      customAnalytics.push({ mod, total: a.total, lines });
    }
  }
  const openCases = (cases ?? []).filter((c) => c.status === "open" || c.status === "in_progress").length;

  return (
    <div className="mx-auto max-w-7xl space-y-8">
      <PageHeader title="Reports" sub="Your business, measured. All figures computed live from your records." />
      <DoneErrorBanner done={params.done} error={params.error} />
      <Card className="p-4">
        <form method="get" className="flex flex-wrap items-end gap-3">
          <Field label="From"><input type="date" name="from" defaultValue={range.from ?? ""} className={inputCls} /></Field>
          <Field label="To"><input type="date" name="to" defaultValue={range.to ?? ""} className={inputCls} /></Field>
          <button className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Apply range</button>
          <a href="/dashboard/reports" className="text-sm font-semibold text-slate-500 hover:text-slate-800">All time</a>
          <span className="ml-auto flex gap-2 text-sm font-semibold">
            {(["leads", "deals", "cases"] as const).map((entity) => (
              <a key={entity}
                href={`/api/reports-export?entity=${entity}${range.from ? `&from=${range.from}` : ""}${range.to ? `&to=${range.to}` : ""}`}
                className="rounded-lg border border-slate-300 px-3 py-2 capitalize hover:border-indigo-400 hover:text-indigo-700">
                Export {entity} CSV
              </a>
            ))}
          </span>
        </form>
        <p className="mt-2 text-xs text-slate-500">Range: {range.label}. Exports use the same range and are formula-safe.</p>
        {truncationNotes.map((note) => (
          <p key={note} className="mt-1 text-xs font-semibold text-amber-700">⚠ {note}</p>
        ))}
      </Card>
      <ReportsDepth orgId={org.orgId} />
      {customAnalytics.length > 0 && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">🧩 Custom modules &amp; apps</h2>
          <p className="mt-1 text-xs text-slate-500">Live records only — drafts and test/sample records are excluded.</p>
          <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {customAnalytics.map(({ mod, total, lines }) => (
              <div key={mod.id} className="rounded-xl bg-slate-50 px-4 py-3">
                <Link href={`/dashboard/modules/${mod.slug}`} className="font-semibold text-slate-900 hover:text-indigo-700">
                  {mod.icon} {mod.name}
                </Link>
                <p className="mt-1 text-2xl font-extrabold text-slate-900">{total}</p>
                {lines.map((line) => (
                  <p key={line} className="text-xs text-slate-500">{line}</p>
                ))}
              </div>
            ))}
          </div>
        </Card>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="p-5">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Total pipeline</p>
          <p className="mt-2 text-2xl font-extrabold text-slate-900">{inrShort(allDeals.reduce((s, d) => s + d.amount_paise, 0))}</p>
          <p className="mt-1 text-xs text-slate-500">{allDeals.length} deals · {range.label}</p>
        </Card>
        <Card className="p-5">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Won revenue</p>
          <p className="mt-2 text-2xl font-extrabold text-emerald-600">{inrShort(wonDeals.reduce((s, d) => s + d.amount_paise, 0))}</p>
          <p className="mt-1 text-xs text-slate-500">{wonDeals.length} deals won · {winRate}% win rate</p>
        </Card>
        <Card className="p-5">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Weighted forecast</p>
          <p className="mt-2 text-2xl font-extrabold text-slate-900">{inrShort(forecast.weighted)}</p>
          <p className="mt-1 text-xs text-slate-500">from {inrShort(forecast.total)} open</p>
        </Card>
        <Card className="p-5">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Open cases</p>
          <p className="mt-2 text-2xl font-extrabold text-slate-900">{openCases}</p>
          <p className="mt-1 text-xs text-slate-500">{(cases ?? []).length} cases total</p>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Deals by stage</h2>
          <div className="mt-4 space-y-3">
            {(stages ?? []).map((s) => {
              const list = allDeals.filter((d) => d.stage === s.name);
              const value = list.reduce((sum, d) => sum + d.amount_paise, 0);
              return (
                <div key={s.name} className="flex items-center gap-3 text-sm">
                  <span className="w-32 shrink-0 truncate text-slate-600">{s.name}</span>
                  <div className="h-3 flex-1 overflow-hidden rounded-full bg-slate-100">
                    <div className="h-full rounded-full bg-indigo-500" style={{ width: `${Math.max(2, (value / Math.max(1, allDeals.reduce((a, d) => a + d.amount_paise, 0))) * 100)}%` }} />
                  </div>
                  <span className="w-24 shrink-0 text-right text-xs text-slate-500">{list.length} · {inrShort(value)}</span>
                </div>
              );
            })}
          </div>
        </Card>

        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Deals by source</h2>
          <div className="mt-4 space-y-2">
            {[...bySource.entries()].map(([source, v]) => (
              <div key={source} className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-2.5 text-sm">
                <span className="font-medium text-slate-900">{source}</span>
                <span className="text-slate-500">{v.count} deals · <span className="font-bold text-slate-900">{inrShort(v.value)}</span></span>
              </div>
            ))}
            {bySource.size === 0 && <p className="text-sm text-slate-500">No deals yet.</p>}
          </div>
          <h2 className="mt-6 font-semibold text-slate-900">Leads by status</h2>
          <div className="mt-3 flex flex-wrap gap-2">
            {[...leadByStatus.entries()].map(([status, n]) => (
              <span key={status} className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700">
                {status}: {n}
              </span>
            ))}
            {leadByStatus.size === 0 && <p className="text-sm text-slate-500">No leads yet.</p>}
          </div>
          <h2 className="mt-6 font-semibold text-slate-900">Activity mix</h2>
          <div className="mt-3 flex flex-wrap gap-2">
            {[...actByKind.entries()].map(([kind, n]) => (
              <span key={kind} className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700">
                {kind}: {n}
              </span>
            ))}
            {actByKind.size === 0 && <p className="text-sm text-slate-500">No activities yet.</p>}
          </div>
        </Card>
      </div>
      <p className="text-xs text-slate-400">Report generated {fmtDate(new Date().toISOString())} · live data, no caching.</p>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Lead source ROI</h2>
        <p className="mt-1 text-xs text-slate-500">Which channels actually turn into revenue.</p>
        {(() => {
          const leadCount = new Map<string, number>();
          for (const l of leads ?? []) {
            const key = l.source ?? "unknown";
            leadCount.set(key, (leadCount.get(key) ?? 0) + 1);
          }
          const rows = [...leadCount.entries()].map(([source, count]) => {
            const won = wonDeals
              .filter((d) => (d.source ?? "unknown") === source)
              .reduce((sum, d) => sum + d.amount_paise, 0);
            return { source, count, won, perLead: count ? Math.round(won / count) : 0 };
          }).sort((a, b) => b.won - a.won);
          return rows.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">No leads yet — source ROI appears as leads arrive.</p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-100 text-sm">
              {rows.map((r) => (
                <li key={r.source} className="flex flex-wrap justify-between gap-2 py-2.5">
                  <span className="font-medium capitalize text-slate-800">{r.source}</span>
                  <span className="text-slate-500">
                    {r.count} leads · <b className="text-emerald-600">{inrShort(r.won)} won</b> · {inrShort(r.perLead)}/lead
                  </span>
                </li>
              ))}
            </ul>
          );
        })()}
      </Card>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Deal win probability</h2>
        <p className="mt-1 text-xs text-slate-500">
          Own-backend estimate from stage probability, deal age and close date. No external AI.
        </p>
        {openDeals.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">No open deals to score.</p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {openDeals.slice(0, 10).map((d) => {
              const ageDays = Math.floor(
                (Date.now() - new Date(d.created_at).getTime()) / 86400000);
              let score = d.probability ?? 50;
              if (ageDays > 30) score -= 15;
              else if (ageDays > 14) score -= 8;
              if (d.amount_paise >= 10000000) score -= 5;
              score = Math.max(5, Math.min(95, score));
              return (
                <li key={`${d.stage}-${d.created_at}-${d.amount_paise}`} className="flex flex-wrap justify-between gap-2 py-2.5">
                  <span className="font-medium text-slate-800">{d.stage} · {inrShort(d.amount_paise)}</span>
                  <span className="text-slate-500">
                    {ageDays}d old · <b className={score >= 60 ? "text-emerald-600" : score >= 35 ? "text-amber-600" : "text-red-600"}>{score}% likely</b>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Pipeline velocity &amp; slip risk</h2>
          {(() => {
            const won = wonDeals;
            const avgDays = won.length
              ? Math.round(won.reduce((sum, d) =>
                  sum + Math.max(0, (Date.now() - new Date(d.created_at).getTime()) / 86400000), 0) / won.length)
              : null;
            const slipping = openDeals.filter((d) =>
              d.expected_close_date && new Date(d.expected_close_date).getTime() < Date.now());
            return (
              <div className="mt-3 space-y-2 text-sm text-slate-600">
                <p>Average deal age at win: <b>{avgDays !== null ? `${avgDays} days` : "no won deals yet"}</b></p>
                <p className={slipping.length ? "font-semibold text-red-600" : ""}>
                  {slipping.length} open deal(s) past expected close date — slip risk.
                </p>
                <p>Win rate: <b>{winRate}%</b> · Weighted forecast: <b>{inrShort(forecast.weighted)}</b></p>
              </div>
            );
          })()}
          <h3 className="mt-5 font-semibold text-slate-900">Forecast by rep</h3>
          {(() => {
            const byRep = new Map<string, number>();
            for (const d of openDeals) {
              const key = d.owner_id ?? "unassigned";
              byRep.set(key, (byRep.get(key) ?? 0) +
                Math.round(d.amount_paise * (d.probability ?? 50) / 100));
            }
            return byRep.size === 0 ? (
              <p className="mt-2 text-sm text-slate-500">No open deals.</p>
            ) : (
              <ul className="mt-2 divide-y divide-slate-100 text-sm">
                {[...byRep.entries()].map(([rep, value]) => (
                  <li key={rep} className="flex justify-between py-2">
                    <span className="truncate text-slate-600">{rep === "unassigned" ? "Unassigned" : `Rep ${rep.slice(0, 8)}…`}</span>
                    <b>{inrShort(value)}</b>
                  </li>
                ))}
              </ul>
            );
          })()}
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Reactivation &amp; win/loss</h2>
          {(() => {
            const stale = (leads ?? []).filter((l) =>
              ["unqualified", "new"].includes(l.status) &&
              (Date.now() - new Date(l.created_at).getTime()) > 30 * 86400000);
            const reasons = new Map<string, number>();
            for (const d of lostDeals) {
              const key = (d as { lost_reason?: string | null }).lost_reason ?? "not recorded";
              reasons.set(key, (reasons.get(key) ?? 0) + 1);
            }
            const competitors = new Map<string, { won: number; lost: number }>();
            for (const d of allDeals) {
              const comp = (d as { competitor?: string | null }).competitor;
              if (!comp) continue;
              const cur = competitors.get(comp) ?? { won: 0, lost: 0 };
              if (d.stage === wonStage) cur.won++;
              if (d.stage === lostStage) cur.lost++;
              competitors.set(comp, cur);
            }
            return (
              <div className="mt-3 space-y-3 text-sm text-slate-600">
                <p><b>{stale.length}</b> old/unqualified lead(s) worth a reactivation attempt
                  {stale[0] ? ` — start with ${stale[0].first_name} ${stale[0].last_name}` : ""}.</p>
                {[...reasons.entries()].map(([reason, count]) => (
                  <p key={reason}>Lost — {reason}: <b>{count}</b></p>
                ))}
                {[...competitors.entries()].map(([comp, v]) => (
                  <p key={comp}>vs {comp}: <b>{v.won} won / {v.lost} lost</b></p>
                ))}
              </div>
            );
          })()}
        </Card>
      </div>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Business metrics (owner view)</h2>
        {(() => {
          const wonValue = wonDeals.reduce((sum, d) => sum + d.amount_paise, 0);
          const avgDeal = wonDeals.length ? Math.round(wonValue / wonDeals.length) : 0;
          const ltv = avgDeal * 12;
          return (
            <div className="mt-3 grid gap-4 text-sm sm:grid-cols-4">
              <p>Won revenue<br /><b className="text-lg">{inrShort(wonValue)}</b></p>
              <p>Avg deal size<br /><b className="text-lg">{inrShort(avgDeal)}</b></p>
              <p>Est. customer LTV (12 deals)<br /><b className="text-lg">{inrShort(ltv)}</b></p>
              <p>Win rate<br /><b className="text-lg">{winRate}%</b></p>
            </div>
          );
        })()}
        <p className="mt-3 text-xs text-slate-400">
          Computed live from your records. MRR/churn for the SaaS itself live in
          Billing; export everything from Settings for investor diligence.
        </p>
      </Card>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Cohorts &amp; anomaly watch</h2>
        {(() => {
          const cohorts = new Map<string, number>();
          for (const l of leads ?? []) {
            const month = l.created_at.slice(0, 7);
            cohorts.set(month, (cohorts.get(month) ?? 0) + 1);
          }
          const months = [...cohorts.entries()].sort().slice(-6);
          const last = months[months.length - 1]?.[1] ?? 0;
          const prev = months[months.length - 2]?.[1] ?? 0;
          const anomaly = prev > 0 && (last > prev * 1.8 || last < prev * 0.4);
          return (
            <div className="mt-3 space-y-2 text-sm text-slate-600">
              <p>Leads by signup month:{" "}
                {months.map(([m, c]) => `${m}: ${c}`).join(" · ") || "no data yet"}
              </p>
              {anomaly && (
                <p className="font-semibold text-amber-700">
                  ⚠ Anomaly: latest month ({last}) vs previous ({prev}) — check campaigns/sources.
                </p>
              )}
              <p className="text-xs text-slate-400">
                RFM: sort contacts by last activity + deal value on Contacts;
                champions = recent + frequent + high value.
              </p>
            </div>
          );
        })()}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Team OKRs</h2>
          <form action={addOkr} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Objective"><input name="objective" required placeholder="Become #1 in our city" className={inputCls} /></Field>
            <Field label="Key result"><input name="key_result" placeholder="500 active customers" className={inputCls} /></Field>
            <Field label="Progress %"><input name="progress_percent" type="number" min={0} max={100} className={inputCls} /></Field>
            <Field label="Quarter"><input name="quarter" placeholder="Q1 FY27" className={inputCls} /></Field>
            <div className="sm:col-span-2">
              <button className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Save OKR</button>
            </div>
          </form>
          {(okrs ?? []).length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">No OKRs saved yet.</p>
          ) : (
            <ul className="mt-3 space-y-3 text-sm">
              {(okrs ?? []).map((o) => (
                <li key={o.id}>
                  <span className="flex flex-wrap justify-between gap-2">
                    <b className="text-slate-800">{o.objective}</b>
                    <span className="text-slate-500">
                      {o.quarter ? `${o.quarter} · ` : ""}{o.progress_percent}%
                    </span>
                  </span>
                  {o.key_result ? (
                    <span className="block text-xs text-slate-400">KR: {o.key_result}</span>
                  ) : null}
                  <span className="mt-1 block h-2 overflow-hidden rounded-full bg-slate-100">
                    <span
                      className="block h-full rounded-full bg-gradient-to-r from-indigo-500 to-cyan-400"
                      style={{ width: `${Math.min(100, Math.max(0, o.progress_percent))}%` }}
                    />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Contracts &amp; renewals</h2>
          <form action={addContract} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Contract"><input name="title" required placeholder="AMC — Acme Traders" className={inputCls} /></Field>
            <Field label="Counterparty"><input name="counterparty" className={inputCls} /></Field>
            <Field label="Value (₹)"><input name="value_rupees" type="number" min={0} className={inputCls} /></Field>
            <Field label="Renewal date"><input name="renewal_date" type="date" className={inputCls} /></Field>
            <div className="sm:col-span-2">
              <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">Track contract</button>
            </div>
          </form>
          {(contracts ?? []).length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">No contracts tracked yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-100 text-sm">
              {(contracts ?? []).map((c) => {
                const renewsIn = c.renewal_date
                  ? Math.ceil((new Date(c.renewal_date).getTime() - Date.now()) / 86400000)
                  : null;
                return (
                  <li key={c.id} className="flex flex-wrap items-center gap-2 py-2.5">
                    <span className="min-w-0 flex-1">
                      <b className="text-slate-800">{c.title}</b>
                      <span className="text-slate-500">
                        {c.counterparty ? ` · ${c.counterparty}` : ""}
                        {c.renewal_date ? ` · renews ${fmtDate(c.renewal_date)}` : ""}
                        {renewsIn !== null && renewsIn < 0 ? " (overdue)" : ""}
                        {renewsIn !== null && renewsIn >= 0 && renewsIn <= 30
                          ? ` (in ${renewsIn}d)` : ""}
                      </span>
                    </span>
                    {c.value_paise > 0 && <b className="text-slate-900">{inr(c.value_paise)}</b>}
                    <Badge tone={
                      c.status === "active" ? "green"
                      : c.status === "expired" || (renewsIn !== null && renewsIn < 0) ? "red"
                      : "amber"
                    }>
                      {c.status}
                    </Badge>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}