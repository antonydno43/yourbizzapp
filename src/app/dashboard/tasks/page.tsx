import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Btn, EmptyState, Field, inputCls } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";
import { createTask, toggleTask } from "../actions";

export default async function TasksPage() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const { data: tasks } = await supabase
    .from("tasks")
    .select("*")
    .eq("org_id", org.orgId)
    .order("due_at", { ascending: true, nullsFirst: false })
    .limit(200);
  const open = (tasks ?? []).filter((t) => t.status !== "done" && t.status !== "cancelled");
  const done = (tasks ?? []).filter((t) => t.status === "done");

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title="Tasks" sub="Follow-ups that keep deals moving." />
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">New task</h2>
        <form action={createTask} className="mt-4 space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Title"><input name="title" required placeholder="Call Acme back" className={inputCls} /></Field>
            <Field label="Priority">
              <select name="priority" className={inputCls} defaultValue="medium">
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </select>
            </Field>
            <Field label="Due"><input name="due_at" type="datetime-local" className={inputCls} /></Field>
            <Field label="Description"><input name="description" placeholder="Details…" className={inputCls} /></Field>
          </div>
          <button className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Create task</button>
        </form>
      </Card>

      <h2 className="font-semibold text-slate-900">Open ({open.length})</h2>
      {open.length === 0 ? (
        <Card><EmptyState icon="tasks" title="All caught up" sub="No open tasks. Create one above." /></Card>
      ) : (
        <Card className="divide-y divide-slate-100">
          {open.map((t) => (
            <div key={t.id} className="flex items-center justify-between gap-4 px-5 py-4">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-slate-900">{t.title}</p>
                <p className="text-xs text-slate-500">
                  {t.description ?? ""} {t.due_at ? `· Due ${fmtDateTime(t.due_at)}` : "· No due date"}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Badge tone={t.priority === "urgent" ? "red" : t.priority === "high" ? "amber" : "slate"}>{t.priority}</Badge>
                <form action={toggleTask.bind(null, t.id, true)}>
                  <button className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">Done ✓</button>
                </form>
              </div>
            </div>
          ))}
        </Card>
      )}
      {done.length > 0 && (
        <>
          <h2 className="font-semibold text-slate-900">Completed ({done.length})</h2>
          <Card className="divide-y divide-slate-100 opacity-70">
            {done.map((t) => (
              <div key={t.id} className="flex items-center justify-between px-5 py-3 text-sm">
                <span className="line-through text-slate-500">{t.title}</span>
                <form action={toggleTask.bind(null, t.id, false)}>
                  <button className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-50">Reopen</button>
                </form>
              </div>
            ))}
          </Card>
        </>
      )}
    </div>
  );
}
