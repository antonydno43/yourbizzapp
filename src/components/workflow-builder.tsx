"use client";

import { useState } from "react";
import { saveWorkflowSteps } from "@/app/dashboard/depth3-actions";

export interface WorkflowStep {
  type: string;
  [key: string]: unknown;
}

const STEP_TYPES = [
  { type: "create_task", label: "Create task", icon: "✅", fields: [["title", "Task title"], ["due_days", "Due in days"]] },
  { type: "send_email", label: "Send email", icon: "✉️", fields: [["subject", "Subject"], ["body", "Body"]] },
  { type: "send_whatsapp", label: "Send WhatsApp", icon: "💬", fields: [["body", "Message"]] },
  { type: "notify_team", label: "Notify team", icon: "🔔", fields: [["title", "Title"], ["body", "Message"]] },
  { type: "create_case", label: "Create ticket", icon: "🎫", fields: [["subject", "Ticket subject"]] },
  { type: "set_lead_status", label: "Set lead status", icon: "🎯", fields: [["status", "Status"]] },
  { type: "update_deal_stage", label: "Move deal stage", icon: "📈", fields: [["stage", "Stage name"]] },
  { type: "webhook_post", label: "POST webhook", icon: "🪝", fields: [["url", "https://…"]] },
  { type: "delay", label: "Wait (delay)", icon: "⏳", fields: [["hours", "Hours to wait"]] },
  { type: "log_activity", label: "Log activity", icon: "📝", fields: [["subject", "Subject"], ["body", "Note"]] },
] as const;

export function WorkflowBuilder({
  workflowId, initialSteps, condition,
}: {
  workflowId: string;
  initialSteps: WorkflowStep[];
  condition: { field?: string; equals?: string };
}) {
  const [steps, setSteps] = useState<WorkflowStep[]>(initialSteps);

  function update(index: number, key: string, value: string) {
    setSteps((prev) => prev.map((s, i) => (i === index ? { ...s, [key]: value } : s)));
  }
  function move(index: number, dir: -1 | 1) {
    setSteps((prev) => {
      const next = [...prev];
      const target = index + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  return (
    <form action={saveWorkflowSteps.bind(null, workflowId)} className="space-y-4">
      <input type="hidden" name="actions_json" value={JSON.stringify(steps)} />
      <fieldset className="rounded-2xl bg-amber-50 p-4">
        <legend className="px-1 text-xs font-bold uppercase tracking-wide text-amber-700">
          Filter — only run when (optional)
        </legend>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <input name="condition_field" defaultValue={condition.field ?? ""}
            placeholder="field (source, status…)"
            className="rounded-lg border border-amber-200 bg-white px-3 py-2" />
          <span className="font-bold text-amber-700">equals</span>
          <input name="condition_equals" defaultValue={condition.equals ?? ""}
            placeholder="value"
            className="rounded-lg border border-amber-200 bg-white px-3 py-2" />
        </div>
      </fieldset>

      <div className="space-y-0">
        {steps.map((step, index) => {
          const meta = STEP_TYPES.find((s) => s.type === step.type);
          return (
            <div key={index}>
              {index > 0 && <div aria-hidden className="ml-8 h-5 w-0.5 bg-indigo-200" />}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="flex items-center justify-between">
                  <p className="font-bold text-slate-900">
                    <span className="mr-2 inline-flex h-7 w-7 items-center justify-center rounded-full bg-indigo-600 text-xs font-extrabold text-white">
                      {index + 1}
                    </span>
                    {meta?.icon} {meta?.label ?? step.type}
                  </p>
                  <span className="flex gap-1.5 text-xs font-bold text-slate-400">
                    <button type="button" onClick={() => move(index, -1)} aria-label="Move up">↑</button>
                    <button type="button" onClick={() => move(index, 1)} aria-label="Move down">↓</button>
                    <button type="button" aria-label="Delete step"
                      onClick={() => setSteps((p) => p.filter((_, i) => i !== index))}
                      className="text-red-500">✕</button>
                  </span>
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {(meta?.fields ?? []).map(([key, label]) => (
                    <label key={key} className="block">
                      <span className="mb-1 block text-xs font-semibold text-slate-500">{label}</span>
                      <input value={String(step[key] ?? "")}
                        onChange={(e) => update(index, key, e.target.value)}
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
                    </label>
                  ))}
                </div>
              </div>
            </div>
          );
        })}
        {steps.length === 0 && (
          <p className="rounded-2xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-400">
            No steps yet — add your first action below.
          </p>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        {STEP_TYPES.map((s) => (
          <button key={s.type} type="button"
            onClick={() => setSteps((p) => [...p, { type: s.type }])}
            className="rounded-full border border-indigo-200 bg-indigo-50 px-3.5 py-1.5 text-xs font-bold text-indigo-700 hover:border-indigo-400">
            + {s.icon} {s.label}
          </button>
        ))}
      </div>
      <button className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-indigo-700">
        Save workflow
      </button>
    </form>
  );
}
