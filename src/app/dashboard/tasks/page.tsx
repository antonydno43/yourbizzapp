import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Btn, EmptyState, Field, inputCls, DoneErrorBanner } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";
import { createTask, toggleTask } from "../actions";
import { bulkTaskAction } from "../batch-actions";
import { setTaskBlocker } from "../batch2-actions";
import { SubmitButton } from "@/components/submit-button";
import { addVisitLog } from "../batch4-actions";
import { JustCreatedBadge } from "@/components/urbis";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { filterByQuery, countBy, dueState } from "@/lib/list-enhance";

export default async function TasksPage({ searchParams }: { searchParams: Promise<{ done?: string; error?: string; highlight?: string; created?: string; updated?: string; q?: string; priority?: string; due?: string }> }) {
  const params = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const { data: tasks } = await supabase
    .from("tasks")
    .select("*")
    .eq("org_id", org.orgId)
    .order("due_at", { ascending: true, nullsFirst: false })
    .limit(200);
  const { data: visitLogs } = await supabase.from("visit_logs")
    .select("id, customer_name, note, location_note, created_at")
    .eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(30)
    .then((r) => r, () => ({ data: null }));
  const open = (tasks ?? []).filter((t) => t.status !== "done" && t.status !== "cancelled");
  const priorityCounts = countBy(open, (t) => t.priority);
  const overdueCount = open.filter((t) => dueState(t.due_at) === "overdue").length;
  const filteredOpen = filterByQuery(open, params.q ?? "", (t) => [t.title, t.description, t.priority])
    .filter((t) => (!params.priority || t.priority === params.priority)
      && (!params.due || dueState(t.due_at) === params.due));
  const done = (tasks ?? []).filter((t) => t.status === "done");

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title="Tasks" sub="Follow-ups that keep deals moving." />
      <DoneErrorBanner done={params.done} error={params.error} />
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

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold text-slate-900">Open ({open.length})</h2>
        {overdueCount > 0 && <Badge tone="red">{overdueCount} overdue</Badge>}
      </div>
      {open.length > 0 && (
        <ListToolbar action="/dashboard/tasks" q={params.q} placeholder="Search open tasks…"
          filters={[
            { name: "priority", label: "Priority", value: params.priority, options: [...priorityCounts].map(([p, n]) => ({ value: p, label: `${p} (${n})` })) },
            { name: "due", label: "Due", value: params.due, options: [
              { value: "overdue", label: `overdue (${overdueCount})` },
              { value: "today", label: "due today" },
              { value: "soon", label: "due in next 3 days" },
              { value: "none", label: "no due date" },
            ] },
          ]}
          resultCount={filteredOpen.length} totalCount={open.length} noun="open tasks" />
      )}
      <form action={bulkTaskAction} id="bulk-tasks" className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-bold uppercase tracking-widest text-slate-400">Bulk</span>
        <select name="bulk_action" className="rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium" defaultValue="complete">
          <option value="complete">Mark done</option>
          <option value="assign_me">Assign to me</option>
          <option value="delete">Delete selected</option>
        </select>
        <SubmitButton pendingText="Applying…" className="rounded-full bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800">
          Apply to selected
        </SubmitButton>
      </form>
      {open.length === 0 ? (
        <Card><EmptyState icon="tasks" title="All caught up" sub="No open tasks. Create one above." /></Card>
      ) : filteredOpen.length === 0 ? (
        <NoResults noun="open tasks" clearHref="/dashboard/tasks" />
      ) : (
        <Card className="divide-y divide-slate-100">
          {filteredOpen.map((t) => (
            <div key={t.id} data-urbis-highlight={t.id} className={`flex items-center justify-between gap-4 px-5 py-4 ${params.highlight === t.id ? "bg-[#eef6ee] ring-2 ring-inset ring-[#176b3a]" : ""}`}>
              <input type="checkbox" name="task_ids" value={t.id} form="bulk-tasks" aria-label={`Select ${t.title}`} className="h-4 w-4 shrink-0 rounded" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-slate-900">{t.title}</p>
                <p className="text-xs text-slate-500">
                  {t.description ?? ""} {t.due_at ? `· Due ${fmtDateTime(t.due_at)}` : "· No due date"}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {params.highlight === t.id && <JustCreatedBadge updated={params.updated === "1"} />}
                {dueState(t.due_at) === "overdue" && <Badge tone="red">overdue</Badge>}
                {dueState(t.due_at) === "today" && <Badge tone="amber">due today</Badge>}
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
              <div key={t.id} data-urbis-highlight={t.id} className={`flex items-center justify-between px-5 py-3 text-sm ${params.highlight === t.id ? "bg-[#eef6ee] ring-2 ring-inset ring-[#176b3a]" : ""}`}>
                <span className="flex items-center gap-2"><span className="line-through text-slate-500">{t.title}</span>{params.highlight === t.id && <JustCreatedBadge updated={params.updated === "1"} />}</span>
                <form action={toggleTask.bind(null, t.id, false)}>
                  <button className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-50">Reopen</button>
                </form>
              </div>
            ))}
          </Card>
        </>
      )}

      {open.length > 1 && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Task dependencies</h2>
          <p className="mt-1 text-sm text-slate-500">Mark a task as blocked by another — finish the blocker first.</p>
          <form action={setTaskBlocker} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Task">
              <select name="task_id" className={inputCls}>
                {open.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
              </select>
            </Field>
            <Field label="Blocked by">
              <select name="blocked_by" className={inputCls} defaultValue="">
                <option value="">Nothing (clear blocker)</option>
                {open.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
              </select>
            </Field>
            <div className="sm:col-span-2">
              <SubmitButton pendingText="Saving…" className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">
                Save dependency
              </SubmitButton>
            </div>
          </form>
          <ul className="mt-3 space-y-1 text-sm text-slate-600">
            {open
              .filter((t) => (t as { blocked_by?: string | null }).blocked_by)
              .map((t) => {
                const blocker = open.find(
                  (x) => x.id === (t as { blocked_by?: string | null }).blocked_by);
                return (
                  <li key={t.id}>
                    <b>{t.title}</b> is blocked by <b>{blocker?.title ?? "a completed task"}</b>
                  </li>
                );
              })}
          </ul>
        </Card>
      )}

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Sales visit log</h2>
        <form action={addVisitLog} className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field label="Customer"><input name="customer_name" className={inputCls} /></Field>
          <Field label="Location note"><input name="location_note" placeholder="Anna Nagar, Chennai" className={inputCls} /></Field>
          <Field label="Visit note"><input name="note" placeholder="Demo done, quote requested" className={inputCls} /></Field>
          <div className="flex items-end">
            <button className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Log visit
            </button>
          </div>
        </form>
        <p className="mt-2 text-xs text-slate-400">
          Tip: attach visit photos from the record&apos;s Files section (camera works on mobile web).
        </p>
        <h3 className="mt-5 font-semibold text-slate-900">Recent visits ({(visitLogs ?? []).length})</h3>
        {(visitLogs ?? []).length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">No visits logged yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-slate-100 text-sm">
            {(visitLogs ?? []).map((v) => (
              <li key={v.id} className="py-2.5">
                <b className="text-slate-800">{v.customer_name ?? "Visit"}</b>
                <span className="text-slate-500">
                  {v.location_note ? ` · ${v.location_note}` : ""} · {fmtDateTime(v.created_at)}
                </span>
                {v.note ? <span className="block text-xs text-slate-400">{v.note}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}