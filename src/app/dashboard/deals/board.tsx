"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { moveDealStage } from "../actions";
import { inrShort } from "@/lib/utils";
import { forecastMeta, type StageRow } from "@/lib/crm";

export interface DealCard {
  id: string;
  title: string;
  amount_paise: number;
  probability: number;
  stage: string;
  expected_close_date: string | null;
  updated_at?: string;
  next_step?: string | null;
  territory?: string | null;
  forecast_category?: string | null;
  accounts: { name: string } | null;
  contacts: { first_name: string; last_name: string } | null;
}

export type Stage = StageRow;

const STAGE_ACCENTS = [
  "from-slate-400 to-slate-500", "from-sky-400 to-blue-500",
  "from-cyan-400 to-teal-500", "from-violet-400 to-purple-500",
  "from-amber-400 to-orange-500", "from-emerald-400 to-green-500",
  "from-rose-400 to-red-500", "from-indigo-400 to-indigo-600",
];

export function DealsBoard({ stages, deals: initialDeals }: { stages: Stage[]; deals: DealCard[] }) {
  const [deals, setDeals] = useState(initialDeals);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overStage, setOverStage] = useState<string | null>(null);
  const [gateError, setGateError] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  function onDrop(stage: string) {
    if (!dragId) return;
    const deal = deals.find((d) => d.id === dragId);
    if (deal && deal.stage !== stage) {
      const previous = deals;
      setGateError(null);
      setDeals((current) =>
        current.map((d) => (d.id === dragId ? { ...d, stage } : d)));
      const id = dragId;
      startTransition(async () => {
        try {
          const result = await moveDealStage(id, stage);
          if (!result.ok) {
            setDeals(previous);
            setGateError(result.error ?? "That move is not allowed yet.");
          }
        } catch {
          setDeals(previous);
          setGateError("Could not move the deal. Please retry.");
        }
      });
    }
    setDragId(null);
    setOverStage(null);
  }

  return (
    <div>
      {gateError && (
        <div role="alert" className="anim-pop mb-4 flex items-start justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
          <span>🔒 {gateError}</span>
          <button onClick={() => setGateError(null)} aria-label="Dismiss"
            className="shrink-0 rounded-full px-2 font-bold text-amber-600 hover:bg-amber-100">✕</button>
        </div>
      )}
      <div className="flex gap-4 overflow-x-auto pb-4">
        {stages.map((s, stageIndex) => {
          const cards = deals.filter((d) => d.stage === s.name);
          const total = cards.reduce((sum, d) => sum + d.amount_paise, 0);
          const weighted = cards.reduce(
            (sum, d) => sum + Math.round(d.amount_paise * (d.probability / 100)), 0);
          const gated = (s.required_fields?.length ?? 0) > 0 || s.requires_note;
          const meta = forecastMeta(s.forecast_category);
          return (
            <div
              key={s.name}
              onDragOver={(e) => { e.preventDefault(); setOverStage(s.name); }}
              onDragLeave={() => setOverStage(null)}
              onDrop={() => onDrop(s.name)}
              className={`w-72 shrink-0 overflow-hidden rounded-2xl border bg-slate-100/70 transition ${
                overStage === s.name
                  ? "kanban-over border-indigo-400 ring-2 ring-indigo-200"
                  : "border-slate-200"}`}
            >
              <div className={`h-1.5 bg-gradient-to-r ${
                s.is_closed_won ? "from-emerald-400 to-green-500"
                : s.is_closed_lost ? "from-rose-400 to-red-500"
                : STAGE_ACCENTS[stageIndex % STAGE_ACCENTS.length]}`} />
              <div className="p-3">
                <div className="flex items-center justify-between gap-2 px-1">
                  <h3 className="truncate text-sm font-bold text-slate-900">
                    {s.name}
                    {gated && <span title="Required fields enforced" className="ml-1">🔒</span>}
                    <span className="ml-2 rounded-full bg-white px-2 py-0.5 text-xs font-semibold text-slate-500">
                      {cards.length}
                    </span>
                  </h3>
                  <span className="shrink-0 text-xs font-bold text-slate-600">{inrShort(total)}</span>
                </div>
                <div className="mt-1.5 flex items-center justify-between px-1">
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${meta.tone}`}>
                    {meta.label}
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {s.probability_default ?? 0}% · weighted {inrShort(weighted)}
                  </span>
                </div>
                <div className="mt-3 space-y-2.5">
                  {cards.map((d) => {
                    const days = d.updated_at
                      ? Math.floor((Date.now() - new Date(d.updated_at).getTime()) / 86400000)
                      : 0;
                    const overdue = d.expected_close_date &&
                      new Date(d.expected_close_date).getTime() < Date.now() &&
                      !s.is_closed_won && !s.is_closed_lost;
                    return (
                      <div
                        key={d.id}
                        draggable
                        onDragStart={() => setDragId(d.id)}
                        onDragEnd={() => setDragId(null)}
                        className={`cursor-grab rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm transition hover:-translate-y-0.5 hover:border-indigo-300 hover:shadow-md active:cursor-grabbing ${
                          dragId === d.id ? "kanban-dragging" : ""}`}
                      >
                        <Link href={`/dashboard/deals/${d.id}`} className="block">
                          <p className="text-sm font-semibold leading-snug text-slate-900">{d.title}</p>
                          <p className="mt-1 truncate text-xs text-slate-500">
                            {d.accounts?.name ?? "No account"}
                            {d.contacts ? ` · ${d.contacts.first_name} ${d.contacts.last_name}` : ""}
                          </p>
                          {d.next_step && (
                            <p className="mt-2 truncate rounded-lg bg-indigo-50 px-2 py-1 text-xs font-medium text-indigo-800">
                              → {d.next_step}
                            </p>
                          )}
                          <div className="mt-3 flex flex-wrap items-center gap-1.5">
                            <span className="mr-auto text-sm font-extrabold text-slate-900">
                              {inrShort(d.amount_paise)}
                            </span>
                            <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-semibold text-indigo-700">
                              {d.probability}%
                            </span>
                            {d.territory && (
                              <span className="rounded-full bg-cyan-50 px-2 py-0.5 text-xs font-semibold text-cyan-700">
                                📍 {d.territory}
                              </span>
                            )}
                            {days >= 7 && !s.is_closed_won && !s.is_closed_lost ? (
                              <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700">
                                {days}d in stage
                              </span>
                            ) : days >= 1 ? (
                              <span className="text-xs text-slate-400">{days}d</span>
                            ) : null}
                          </div>
                          {d.expected_close_date && (
                            <p className={`mt-2 text-xs ${overdue ? "font-bold text-red-600" : "text-slate-400"}`}>
                              {overdue ? "⚠ Close date passed: " : "Close by "}{d.expected_close_date}
                            </p>
                          )}
                        </Link>
                      </div>
                    );
                  })}
                  {cards.length === 0 && (
                    <p className="rounded-xl border-2 border-dashed border-slate-200 px-3 py-6 text-center text-xs text-slate-400">
                      Drop deals here
                    </p>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
