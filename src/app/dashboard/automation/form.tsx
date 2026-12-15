"use client";

import { useState } from "react";
import { Card, Field, inputCls } from "@/components/ui";

interface ActionDraft {
  type: string;
  title: string;
  body: string;
  due_days: string;
  subject: string;
  status: string;
}

const ACTION_TYPES = [
  { value: "create_task", label: "Create a task" },
  { value: "send_email", label: "Send an email" },
  { value: "send_whatsapp", label: "Send a WhatsApp" },
  { value: "set_lead_status", label: "Set lead status" },
  { value: "log_activity", label: "Log an activity note" },
];

export function WorkflowForm({
  events,
  createAction,
}: {
  events: string[];
  createAction: (formData: FormData) => Promise<void>;
}) {
  const [actions, setActions] = useState<ActionDraft[]>([
    { type: "create_task", title: "Follow up", body: "", due_days: "1", subject: "", status: "contacted" },
  ]);

  function update(idx: number, patch: Partial<ActionDraft>) {
    setActions((prev) => prev.map((a, i) => (i === idx ? { ...a, ...patch } : a)));
  }

  function toPayload(a: ActionDraft) {
    switch (a.type) {
      case "create_task":
        return { type: a.type, title: a.title, due_days: Number(a.due_days) || 1, priority: "medium" };
      case "send_email":
        return { type: a.type, subject: a.subject, body: a.body };
      case "send_whatsapp":
        return { type: a.type, body: a.body };
      case "set_lead_status":
        return { type: a.type, status: a.status };
      case "log_activity":
        return { type: a.type, subject: a.subject, body: a.body };
      default:
        return { type: a.type };
    }
  }

  return (
    <Card className="p-5">
      <h2 className="font-semibold text-slate-900">New workflow</h2>
      <form
        action={async (fd: FormData) => {
          fd.set("actions", JSON.stringify(actions.map(toPayload)));
          fd.set("conditions", JSON.stringify({}));
          await createAction(fd);
        }}
        className="mt-4 space-y-4"
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Workflow name">
            <input name="name" required placeholder="Welcome new leads" className={inputCls} />
          </Field>
          <Field label="Trigger">
            <select name="trigger_event" className={inputCls} defaultValue="lead.created">
              {events.map((e) => (
                <option key={e} value={e}>{e}</option>
              ))}
            </select>
          </Field>
        </div>
        <div className="space-y-3">
          {actions.map((a, idx) => (
            <div key={idx} className="grid gap-3 rounded-2xl border border-slate-200 p-3 sm:grid-cols-12">
              <select
                value={a.type}
                onChange={(e) => update(idx, { type: e.target.value })}
                className={`${inputCls} sm:col-span-3`}
              >
                {ACTION_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>{t.label}</option>
                ))}
              </select>
              {a.type === "create_task" && (
                <>
                  <input value={a.title} onChange={(e) => update(idx, { title: e.target.value })} placeholder="Task title" className={`${inputCls} sm:col-span-6`} />
                  <input value={a.due_days} onChange={(e) => update(idx, { due_days: e.target.value })} placeholder="Due in days" type="number" min={0} className={`${inputCls} sm:col-span-2`} />
                </>
              )}
              {(a.type === "send_email" || a.type === "log_activity") && (
                <>
                  <input value={a.subject} onChange={(e) => update(idx, { subject: e.target.value })} placeholder="Subject" className={`${inputCls} sm:col-span-3`} />
                  <input value={a.body} onChange={(e) => update(idx, { body: e.target.value })} placeholder="Message" className={`${inputCls} sm:col-span-5`} />
                </>
              )}
              {a.type === "send_whatsapp" && (
                <input value={a.body} onChange={(e) => update(idx, { body: e.target.value })} placeholder="WhatsApp message" className={`${inputCls} sm:col-span-8`} />
              )}
              {a.type === "set_lead_status" && (
                <select value={a.status} onChange={(e) => update(idx, { status: e.target.value })} className={`${inputCls} sm:col-span-8`}>
                  {["new", "contacted", "qualified", "unqualified"].map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              )}
              <button
                type="button"
                onClick={() => setActions((prev) => prev.filter((_, i) => i !== idx))}
                className="rounded-xl border border-red-200 px-2 text-sm text-red-600 hover:bg-red-50 sm:col-span-1"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setActions((prev) => [...prev, { type: "create_task", title: "Follow up", body: "", due_days: "1", subject: "", status: "contacted" }])}
            className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            + Add action
          </button>
          <button className="rounded-xl bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-700">
            Create workflow
          </button>
        </div>
      </form>
    </Card>
  );
}
