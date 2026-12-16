import { createClient } from "@/lib/supabase/server";
import { Card, Field, inputCls } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { inr } from "@/lib/utils";
import { DashboardBuilder, METRICS } from "@/components/dashboard-builder";
import { deleteDashboard, setKpiTarget } from "@/app/dashboard/depth3-actions";

/** Analytics depth: saved KPI dashboards, pivot table, funnel, targets. */
export async function ReportsDepth({ orgId }: { orgId: string }) {
  const supabase = await createClient();
  const monthStart = new Date().toISOString().slice(0, 8) + "01";
  const today = new Date().toISOString().slice(0, 10);
  const [
    { data: dashboards }, { data: targets }, { data: invoices },
    { data: leads }, { data: deals }, { data: cases }, { data: posSales },
  ] = await Promise.all([
    supabase.from("analytics_dashboards").select("*").eq("org_id", orgId)
      .order("created_at", { ascending: false }).limit(10)
      .then((r) => r, () => ({ data: null })),
    supabase.from("kpi_targets").select("*").eq("org_id", orgId)
      .then((r) => r, () => ({ data: null })),
    supabase.from("invoices").select("total_paise, amount_paid_paise, status, issue_date")
      .eq("org_id", orgId).limit(2000),
    supabase.from("leads").select("source, status, created_at")
      .eq("org_id", orgId).limit(3000),
    supabase.from("deals").select("stage, amount_paise, created_at")
      .eq("org_id", orgId).limit(2000),
    supabase.from("cases").select("status, satisfaction_score")
      .eq("org_id", orgId).limit(2000),
    supabase.from("pos_sales").select("total_paise, created_at")
      .eq("org_id", orgId).gte("created_at", today).limit(1000)
      .then((r) => r, () => ({ data: null })),
  ]);
  const scored = (cases ?? []).filter((c) => c.satisfaction_score);
  const values: Record<string, { display: string; raw: number }> = {
    revenue_month: (() => {
      const v = (invoices ?? []).filter((i) => i.issue_date >= monthStart)
        .reduce((s, i) => s + i.amount_paid_paise, 0);
      return { display: inr(v), raw: v / 100 };
    })(),
    leads_month: (() => {
      const v = (leads ?? []).filter((l) => l.created_at >= monthStart).length;
      return { display: String(v), raw: v };
    })(),
    deals_won_month: (() => {
      const v = (deals ?? []).filter((d) =>
        d.stage?.toLowerCase().includes("won") && d.created_at >= monthStart).length;
      return { display: String(v), raw: v };
    })(),
    open_tickets: (() => {
      const v = (cases ?? []).filter((c) => !["resolved", "closed"].includes(c.status)).length;
      return { display: String(v), raw: v };
    })(),
    csat: (() => {
      const v = scored.length
        ? scored.reduce((s, c) => s + (c.satisfaction_score ?? 0), 0) / scored.length : 0;
      return { display: v ? `★ ${v.toFixed(1)}/5` : "—", raw: v };
    })(),
    pipeline_value: (() => {
      const v = (deals ?? []).filter((d) =>
        !/won|lost/i.test(d.stage ?? "")).reduce((s, d) => s + (d.amount_paise ?? 0), 0);
      return { display: inr(v), raw: v / 100 };
    })(),
    pos_today: (() => {
      const v = (posSales ?? []).reduce((s, p) => s + p.total_paise, 0);
      return { display: inr(v), raw: v / 100 };
    })(),
    conversion: (() => {
      const v = (leads ?? []).length
        ? Math.round((deals ?? []).length / (leads ?? []).length * 100) : 0;
      return { display: `${v}%`, raw: v };
    })(),
  };
  const targetBy = new Map((targets ?? []).map((t) => [t.metric, Number(t.target)]));

  // Pivot: lead source × status
  const sources = [...new Set((leads ?? []).map((l) => l.source || "unknown"))].slice(0, 8);
  const statuses = [...new Set((leads ?? []).map((l) => l.status || "new"))].slice(0, 6);
  const pivot = new Map<string, number>();
  for (const lead of leads ?? []) {
    const key = `${lead.source || "unknown"}|${lead.status || "new"}`;
    pivot.set(key, (pivot.get(key) ?? 0) + 1);
  }
  const funnel = [
    { label: "Leads", value: (leads ?? []).length },
    { label: "Deals", value: (deals ?? []).length },
    { label: "Won", value: (deals ?? []).filter((d) => /won/i.test(d.stage ?? "")).length },
    { label: "Paid invoices", value: (invoices ?? []).filter((i) => i.status === "paid").length },
  ];
  const funnelMax = Math.max(1, funnel[0].value);

  return (
    <>
      <Card className="overflow-hidden">
        <div className="bg-gradient-to-r from-cyan-600 via-sky-600 to-indigo-600 px-5 py-4 text-white">
          <h2 className="font-bold">📊 My dashboards & KPI targets</h2>
          <p className="text-sm text-white/85">Pick widgets, save a dashboard, set monthly targets.</p>
        </div>
        <div className="space-y-5 p-5">
          <DashboardBuilder />
          {(dashboards ?? []).map((dash) => (
            <div key={dash.id}>
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-slate-900">{dash.name}</h3>
                <form action={deleteDashboard}>
                  <input type="hidden" name="dashboard_id" value={dash.id} />
                  <button className="text-xs font-semibold text-red-500">Delete</button>
                </form>
              </div>
              <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {(Array.isArray(dash.widgets) ? dash.widgets : []).map(
                  (widget: { metric: string; title: string }, i: number) => {
                    const value = values[widget.metric];
                    const target = targetBy.get(widget.metric);
                    const pct = target && value
                      ? Math.min(100, Math.round(value.raw / target * 100)) : null;
                    return (
                      <div key={i} className="rounded-2xl bg-gradient-to-br from-cyan-50 to-indigo-50 p-4 ring-1 ring-cyan-100">
                        <p className="text-[11px] font-bold uppercase tracking-widest text-cyan-700">
                          {widget.title}
                        </p>
                        <p className="mt-1 text-2xl font-extrabold text-slate-900">
                          {value?.display ?? "—"}
                        </p>
                        {pct !== null && (
                          <>
                            <div className="mt-2 h-2 overflow-hidden rounded-full bg-white">
                              <div className={`h-full rounded-full ${pct >= 100 ? "bg-emerald-500" : "bg-cyan-500"}`}
                                style={{ width: `${pct}%` }} />
                            </div>
                            <p className="mt-1 text-xs text-slate-500">{pct}% of target {target}</p>
                          </>
                        )}
                      </div>
                    );
                  })}
              </div>
            </div>
          ))}
          <form action={setKpiTarget} className="grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-3">
            <Field label="KPI metric">
              <select name="metric" className={inputCls} defaultValue="revenue_month">
                {METRICS.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
              </select>
            </Field>
            <Field label="Monthly target">
              <input name="target" type="number" min="1" required className={inputCls}
                placeholder="100000" />
            </Field>
            <div className="flex items-end">
              <SubmitButton pendingText="Saving…"
                className="w-full rounded-xl bg-cyan-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-cyan-700">
                Set target
              </SubmitButton>
            </div>
          </form>
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">🔻 Sales funnel</h2>
          <div className="mt-4 space-y-2.5">
            {funnel.map((stage, i) => (
              <div key={stage.label}>
                <div className="flex justify-between text-sm">
                  <span className="font-semibold text-slate-700">{stage.label}</span>
                  <span className="font-bold">{stage.value}
                    {i > 0 && funnel[i - 1].value > 0 &&
                      ` (${Math.round(stage.value / funnel[i - 1].value * 100)}%)`}
                  </span>
                </div>
                <div className="mt-1 h-4 overflow-hidden rounded-full bg-slate-100">
                  <div className="h-full rounded-full bg-gradient-to-r from-cyan-500 to-indigo-600"
                    style={{ width: `${Math.max(3, stage.value / funnelMax * 100)}%` }} />
                </div>
              </div>
            ))}
          </div>
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">🧮 Pivot — leads by source × status</h2>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[420px] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-400">
                  <th className="py-2 pr-3">Source</th>
                  {statuses.map((s) => <th key={s} className="py-2 pr-3">{s}</th>)}
                  <th className="py-2">Total</th>
                </tr>
              </thead>
              <tbody>
                {sources.map((source) => {
                  const rowTotal = statuses.reduce((sum, s) =>
                    sum + (pivot.get(`${source}|${s}`) ?? 0), 0);
                  return (
                    <tr key={source} className="border-b border-slate-100 last:border-0">
                      <td className="py-2 pr-3 font-semibold">{source}</td>
                      {statuses.map((s) => {
                        const v = pivot.get(`${source}|${s}`) ?? 0;
                        return (
                          <td key={s} className="py-2 pr-3">
                            <span className={`rounded-md px-2 py-0.5 font-semibold ${
                              v > 0 ? "bg-cyan-100 text-cyan-900" : "text-slate-300"}`}>
                              {v}
                            </span>
                          </td>
                        );
                      })}
                      <td className="py-2 font-extrabold">{rowTotal}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    </>
  );
}
