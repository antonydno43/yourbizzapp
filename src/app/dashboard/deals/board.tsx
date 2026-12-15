"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { moveDealStage } from "../actions";
import { inrShort } from "@/lib/utils";

export interface DealCard {
  id: string;
  title: string;
  amount_paise: number;
  probability: number;
  stage: string;
  expected_close_date: string | null;
  updated_at?: string;
  accounts: { name: string } | null;
  contacts: { first_name: string; last_name: string } | null;
}

export interface Stage {
  name: string;
  is_closed_won: boolean;
  is_closed_lost: boolean;
}

export function DealsBoard({ stages, deals: initialDeals }: { stages: Stage[]; deals: DealCard[] }) {
  const [deals, setDeals] = useState(initialDeals);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overStage, setOverStage] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  function onDrop(stage: string) {
    if (!dragId) return;
    const deal = deals.find((d) => d.id === dragId);
    if (deal && deal.stage !== stage) {
      // Optimistic: move the card instantly, roll back if the server refuses.
      const previous = deals;
      setDeals((current) =>
        current.map((d) => (d.id === dragId ? { ...d, stage } : d))
      );
      startTransition(() => {
        moveDealStage(dragId, stage).catch(() => setDeals(previous));
      });
    }
    setDragId(null);
    setOverStage(null);
  }

  return (
    <div className="flex gap-4 overflow-x-auto pb-4">
      {stages.map((s) => {
        const cards = deals.filter((d) => d.stage === s.name);
        const total = cards.reduce((sum, d) => sum + d.amount_paise, 0);
        return (
          <div
            key={s.name}
            onDragOver={(e) => {
              e.preventDefault();
              setOverStage(s.name);
            }}
            onDragLeave={() => setOverStage(null)}
            onDrop={() => onDrop(s.name)}
            className={`w-72 shrink-0 rounded-2xl border border-slate-200 bg-slate-100/70 p-3 ${overStage === s.name ? "kanban-over" : ""}`}
          >
            <div className="flex items-center justify-between px-1 pb-2">
              <h3 className="text-sm font-bold text-slate-900">
                {s.name}
                <span className="ml-2 rounded-full bg-white px-2 py-0.5 text-xs font-semibold text-slate-500">{cards.length}</span>
              </h3>
              <span className="text-xs font-medium text-slate-500">{inrShort(total)}</span>
            </div>
            <div className="space-y-2.5">
              {cards.map((d) => (
                <div
                  key={d.id}
                  draggable
                  onDragStart={() => setDragId(d.id)}
                  onDragEnd={() => setDragId(null)}
                  className={`cursor-grab rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm transition hover:border-indigo-300 hover:shadow-md active:cursor-grabbing ${dragId === d.id ? "kanban-dragging" : ""}`}
                >
                  <Link href={`/dashboard/deals/${d.id}`} className="block">
                    <p className="text-sm font-semibold leading-snug text-slate-900">{d.title}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      {d.accounts?.name ?? "No account"}
                      {d.contacts ? ` · ${d.contacts.first_name} ${d.contacts.last_name}` : ""}
                    </p>
                    <div className="mt-3 flex items-center justify-between">
                      <span className="text-sm font-bold text-slate-900">{inrShort(d.amount_paise)}</span>
                      <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-semibold text-indigo-700">{d.probability}%</span>
                      {d.updated_at && (() => {
                        const days = Math.floor((Date.now() - new Date(d.updated_at).getTime()) / 86400000);
                        return days >= 7 ? (
                          <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700">{days}d in stage</span>
                        ) : days >= 1 ? (
                          <span className="text-xs text-slate-400">{days}d in stage</span>
                        ) : null;
                      })()}
                    </div>
                    {d.expected_close_date && (
                      <p className="mt-2 text-xs text-slate-400">Close by {d.expected_close_date}</p>
                    )}
                  </Link>
                </div>
              ))}
              {cards.length === 0 && (
                <p className="rounded-xl border-2 border-dashed border-slate-200 px-3 py-6 text-center text-xs text-slate-400">
                  Drop deals here
                </p>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
