import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Field, inputCls, DoneErrorBanner } from "@/components/ui";
import { ProjectBoard, type BoardTask } from "@/components/project-board";
import { inr } from "@/lib/utils";
import { updateProject } from "../../suite-actions";
import { SubmitButton } from "@/components/submit-button";

export default async function ProjectDetailPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ done?: string; error?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const { id } = await params;
  const query = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects")
    .select("*").eq("id", id).eq("org_id", org.orgId).maybeSingle();
  if (!project) notFound();
  const [{ data: tasks }, { data: timeEntries }] = await Promise.all([
    supabase.from("tasks")
      .select("id, title, status, priority, due_at, start_date, percent_complete, blocked_by")
      .eq("org_id", org.orgId).eq("project_id", id)
      .order("due_at", { ascending: true }).limit(300)
      .then((r) => r, () => ({ data: null })),
    supabase.from("time_entries")
      .select("minutes, approval_status, billable")
      .eq("org_id", org.orgId).eq("project_id", id).limit(1000)
      .then((r) => r, () => ({ data: null })),
  ]);
  const titleById = new Map((tasks ?? []).map((t) => [t.id, t.title]));
  const boardTasks: BoardTask[] = (tasks ?? []).map((t) => ({
    ...t,
    start_date: t.start_date ?? null,
    percent_complete: t.percent_complete ?? (t.status === "done" ? 100 : 0),
    blocked_title: t.blocked_by ? titleById.get(t.blocked_by) ?? null : null,
  }));
  const done = boardTasks.filter((t) => t.status === "done").length;
  const pct = boardTasks.length ? Math.round(done / boardTasks.length * 100) : 0;
  const approvedMinutes = (timeEntries ?? [])
    .filter((e) => (e.approval_status ?? "approved") === "approved")
    .reduce((s, e) => s + e.minutes, 0);

  // Gantt window: project start (or earliest task) → latest due.
  const starts = boardTasks.map((t) => t.start_date).filter(Boolean) as string[];
  const dues = boardTasks.map((t) => t.due_at?.slice(0, 10)).filter(Boolean) as string[];
  const windowStart = new Date(project.start_date ?? starts.sort()[0] ?? new Date().toISOString());
  const windowEnd = new Date(project.due_date ?? dues.sort().at(-1) ?? windowStart);
  const span = Math.max(1, windowEnd.getTime() - windowStart.getTime());
  const pos = (date: string) =>
    Math.min(100, Math.max(0, (new Date(date).getTime() - windowStart.getTime()) / span * 100));

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title={project.name}
        sub={[project.client_name, project.template_name && `from template ${project.template_name}`,
          project.due_date && `due ${project.due_date}`].filter(Boolean).join(" · ") || "Project board"}
        action={<Link href="/dashboard/projects"
          className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700">
          ← Projects</Link>} />
      <DoneErrorBanner done={query.done} error={query.error} />

      <div className="grid gap-4 sm:grid-cols-4">
        {[
          { label: "Progress", value: `${pct}%`, sub: `${done}/${boardTasks.length} tasks done` },
          { label: "Approved time", value: `${Math.floor(approvedMinutes / 60)}h ${approvedMinutes % 60}m`, sub: "billable after approval" },
          { label: "Budget", value: project.budget_paise ? inr(project.budget_paise) : "—", sub: project.status },
          { label: "Blocked tasks", value: String(boardTasks.filter((t) => t.blocked_by && t.status !== "done").length), sub: "dependency-gated" },
        ].map((stat) => (
          <div key={stat.label} className="rounded-3xl bg-gradient-to-br from-indigo-700 to-cyan-600 p-5 text-white shadow-lg">
            <p className="text-[11px] font-bold uppercase tracking-widest text-white/80">{stat.label}</p>
            <p className="mt-1 text-2xl font-extrabold">{stat.value}</p>
            <p className="text-xs text-white/85">{stat.sub}</p>
          </div>
        ))}
      </div>

      <Card className="p-5">
        <details>
          <summary className="cursor-pointer font-semibold text-slate-900">Edit project</summary>
          <form action={updateProject.bind(null, project.id)} className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Name"><input name="name" required defaultValue={project.name} className={inputCls} /></Field>
            <Field label="Client"><input name="client_name" defaultValue={project.client_name ?? ""} className={inputCls} /></Field>
            <Field label="Status">
              <select name="status" defaultValue={project.status} className={inputCls}>
                {["planned", "active", "on_hold", "completed", "cancelled"].map((x) => <option key={x} value={x}>{x.replace("_", " ")}</option>)}
              </select>
            </Field>
            <Field label="Start date"><input name="start_date" type="date" defaultValue={project.start_date ?? ""} className={inputCls} /></Field>
            <Field label="Due date"><input name="due_date" type="date" defaultValue={project.due_date ?? ""} className={inputCls} /></Field>
            <Field label="Budget (₹)"><input name="budget_rupees" type="number" min={0} step="0.01" defaultValue={project.budget_paise ? project.budget_paise / 100 : ""} className={inputCls} /></Field>
            <div className="sm:col-span-2 lg:col-span-3">
              <Field label="Description"><textarea name="description" rows={2} defaultValue={project.description ?? ""} className={inputCls} /></Field>
            </div>
            <div><SubmitButton pendingText="Saving…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Save project</SubmitButton></div>
          </form>
        </details>
      </Card>

      <Card className="p-5">
        <h2 className="mb-4 font-semibold text-slate-900">Kanban board</h2>
        <ProjectBoard tasks={boardTasks} />
      </Card>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">📊 Gantt timeline</h2>
        <p className="mt-1 text-xs text-slate-500">
          {windowStart.toISOString().slice(0, 10)} → {windowEnd.toISOString().slice(0, 10)}
        </p>
        <div className="mt-4 space-y-2.5">
          {boardTasks.map((task) => {
            const start = task.start_date ?? task.due_at?.slice(0, 10);
            const end = task.due_at?.slice(0, 10) ?? start;
            if (!start || !end) return null;
            const left = pos(start);
            const width = Math.max(2, pos(end) - left);
            return (
              <div key={task.id} className="grid grid-cols-[150px_1fr] items-center gap-3 text-sm sm:grid-cols-[220px_1fr]">
                <span className="truncate font-medium text-slate-700">{task.title}</span>
                <span className="relative h-6 rounded-lg bg-slate-100">
                  <span className={`absolute top-1 h-4 rounded-md ${
                    task.status === "done" ? "bg-emerald-500"
                    : task.status === "in_progress" ? "bg-gradient-to-r from-indigo-500 to-cyan-400"
                    : "bg-slate-400"}`}
                    style={{ left: `${left}%`, width: `${width}%` }} />
                </span>
              </div>
            );
          })}
          {boardTasks.length === 0 && (
            <p className="text-sm text-slate-400">No tasks yet — add tasks to this project.</p>
          )}
        </div>
        <div className="mt-4 flex gap-2">
          <Badge tone="green">done</Badge>
          <Badge tone="indigo">in progress</Badge>
          <Badge tone="slate">to do</Badge>
        </div>
      </Card>
    </div>
  );
}
