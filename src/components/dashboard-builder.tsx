"use client";

import { useState } from "react";
import { saveDashboard } from "@/app/dashboard/depth3-actions";

export const METRICS = [
  { key: "revenue_month", label: "Revenue (month)" },
  { key: "leads_month", label: "New leads (month)" },
  { key: "deals_won_month", label: "Deals won (month)" },
  { key: "open_tickets", label: "Open tickets" },
  { key: "csat", label: "CSAT" },
  { key: "pipeline_value", label: "Pipeline value" },
  { key: "pos_today", label: "POS sales (today)" },
  { key: "conversion", label: "Lead → deal conversion" },
] as const;

export function DashboardBuilder() {
  const [picked, setPicked] = useState<string[]>(["revenue_month", "leads_month", "open_tickets"]);
  const widgets = picked.map((metric) => ({
    metric,
    chart: "kpi",
    title: METRICS.find((m) => m.key === metric)?.label ?? metric,
  }));
  return (
    <form action={saveDashboard} className="space-y-3">
      <input type="hidden" name="widgets_json" value={JSON.stringify(widgets)} />
      <div className="flex flex-wrap gap-2">
        {METRICS.map((metric) => {
          const active = picked.includes(metric.key);
          return (
            <button key={metric.key} type="button"
              onClick={() => setPicked((p) =>
                active ? p.filter((k) => k !== metric.key) : [...p, metric.key])}
              className={`rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                active
                  ? "bg-cyan-600 text-white shadow-md shadow-cyan-600/25"
                  : "border border-cyan-200 bg-cyan-50 text-cyan-800 hover:border-cyan-400"}`}>
              {active ? "✓ " : "+ "}{metric.label}
            </button>
          );
        })}
      </div>
      <div className="flex gap-2">
        <input name="name" required placeholder="Dashboard name (e.g. Owner view)"
          className="flex-1 rounded-xl border border-slate-300 px-3 py-2.5 text-sm" />
        <button className="rounded-xl bg-cyan-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-cyan-700">
          Save dashboard
        </button>
      </div>
    </form>
  );
}
