"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { moveProjectTask } from "@/app/dashboard/depth2-actions";

export interface BoardTask {
  id: string; title: string; status: string; priority: string;
  due_at: string | null; start_date: string | null;
  percent_complete: number; blocked_by: string | null;
  blocked_title: string | null;
}

const COLUMNS = [
  { key: "open", label: "To do", tone: "bg-slate-100 text-slate-700" },
  { key: "in_progress", label: "In progress", tone: "bg-indigo-100 text-indigo-800" },
  { key: "done", label: "Done", tone: "bg-emerald-100 text-emerald-800" },
];

export function ProjectBoard({ tasks }: { tasks: BoardTask[] }) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  async function move(task: BoardTask, status: string) {
    setBusy(task.id); setError("");
    const res = await moveProjectTask(task.id, status);
    setBusy("");
    if (!res.ok) setError(res.error ?? "Could not move task.");
    else router.refresh();
  }

  return (
    <div>
      {error && (
        <p role="alert" className="mb-3 rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
          🔒 {error}
        </p>
      )}
      <div className="grid gap-4 md:grid-cols-3">
        {COLUMNS.map((col) => (
          <div key={col.key} className="rounded-3xl bg-slate-50 p-3">
            <p className={`inline-block rounded-full px-3 py-1 text-xs font-bold ${col.tone}`}>
              {col.label} ({tasks.filter((t) => t.status === col.key).length})
            </p>
            <div className="mt-3 space-y-2.5">
              {tasks.filter((t) => t.status === col.key).map((task) => (
                <div key={task.id} className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm">
                  <p className={`text-sm font-semibold ${task.status === "done" ? "text-slate-400 line-through" : "text-slate-900"}`}>
                    {task.title}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    {task.priority}
                    {task.due_at && ` · due ${task.due_at.slice(0, 10)}`}
                    {task.blocked_title && task.status !== "done" && (
                      <span className="font-semibold text-amber-600"> · 🔒 after {task.blocked_title}</span>
                    )}
                  </p>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100">
                    <div className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-cyan-400"
                      style={{ width: `${task.percent_complete}%` }} />
                  </div>
                  <div className="mt-2.5 flex gap-1.5">
                    {COLUMNS.filter((c) => c.key !== task.status).map((c) => (
                      <button key={c.key} disabled={busy === task.id}
                        onClick={() => move(task, c.key)}
                        className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-bold text-slate-600 hover:border-indigo-300 hover:text-indigo-700 disabled:opacity-50">
                        → {c.label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              {tasks.filter((t) => t.status === col.key).length === 0 && (
                <p className="px-2 py-4 text-center text-xs text-slate-400">Nothing here</p>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
