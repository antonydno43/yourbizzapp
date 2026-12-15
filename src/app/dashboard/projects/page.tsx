import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, Field, inputCls } from "@/components/ui";
import { inr, fmtDate } from "@/lib/utils";
import { createProject, createProjectTask, updateProjectStatus } from "../suite-actions";

const STATUS_TONE: Record<string, "slate" | "green" | "amber" | "red" | "indigo" | "cyan"> = {
  planned: "slate", active: "indigo", on_hold: "amber", completed: "green", cancelled: "red",
};

export default async function ProjectsPage() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const [{ data: projects }, { data: tasks }] = await Promise.all([
    supabase.from("projects").select("*").eq("org_id", org.orgId)
      .order("created_at", { ascending: false }).limit(50),
    supabase.from("tasks").select("id, project_id, title, status, priority, due_at")
      .eq("org_id", org.orgId).not("project_id", "is", null)
      .order("created_at", { ascending: false }).limit(200),
  ]);
  const list = projects ?? [];
  const taskList = tasks ?? [];

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title="Projects" sub="Deliver client work on time — projects with their own tasks and budgets." />

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">New project</h2>
        <form action={createProject} className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Project name"><input name="name" required placeholder="Website redesign — Acme" className={inputCls} /></Field>
          <Field label="Description"><input name="description" placeholder="Scope in one line" className={inputCls} /></Field>
          <Field label="Due date"><input name="due_date" type="date" className={inputCls} /></Field>
          <Field label="Budget (₹)"><input name="budget_rupees" type="number" min={0} placeholder="150000" className={inputCls} /></Field>
          <div className="sm:col-span-2 lg:col-span-4">
            <button className="w-full rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 sm:w-auto">
              Create project
            </button>
          </div>
        </form>
      </Card>

      {list.length === 0 ? (
        <Card><EmptyState icon="kanban" title="No projects yet" sub="Create a project and break it into tasks your team can tick off." /></Card>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          {list.map((p) => {
            const mine = taskList.filter((t) => t.project_id === p.id);
            const done = mine.filter((t) => t.status === "done").length;
            const pct = mine.length ? Math.round((done / mine.length) * 100) : 0;
            return (
              <Card key={p.id} className="flex flex-col p-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate font-bold text-slate-900">{p.name}</h3>
                    {p.description && <p className="mt-0.5 text-sm text-slate-500">{p.description}</p>}
                  </div>
                  <Badge tone={STATUS_TONE[p.status] ?? "slate"}>{p.status.replace("_", " ")}</Badge>
                </div>
                <p className="mt-3 text-xs text-slate-500">
                  {p.due_date ? `Due ${fmtDate(p.due_date)} · ` : ""}
                  {p.budget_paise > 0 ? `Budget ${inr(p.budget_paise)} · ` : ""}
                  {done}/{mine.length} tasks done
                </p>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100">
                  <div className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-cyan-400" style={{ width: `${pct}%` }} />
                </div>

                {mine.length > 0 && (
                  <ul className="mt-4 space-y-1.5 text-sm">
                    {mine.slice(0, 5).map((t) => (
                      <li key={t.id} className="flex items-center gap-2">
                        <span className={`h-2 w-2 shrink-0 rounded-full ${t.status === "done" ? "bg-emerald-500" : t.priority === "urgent" || t.priority === "high" ? "bg-rose-500" : "bg-slate-300"}`} />
                        <span className={`truncate ${t.status === "done" ? "text-slate-400 line-through" : "text-slate-700"}`}>{t.title}</span>
                      </li>
                    ))}
                  </ul>
                )}

                <form action={createProjectTask.bind(null, p.id)} className="mt-4 flex gap-2">
                  <input name="title" required placeholder="Add a task…" maxLength={200} className={inputCls} />
                  <button className="shrink-0 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                    Add
                  </button>
                </form>

                <form action={updateProjectStatus.bind(null, p.id)} className="mt-3 flex items-center gap-2">
                  <select name="status" defaultValue={p.status} className={`${inputCls} w-auto flex-1`} aria-label="Project status">
                    {["planned", "active", "on_hold", "completed", "cancelled"].map((s) => (
                      <option key={s} value={s}>{s.replace("_", " ")}</option>
                    ))}
                  </select>
                  <button className="shrink-0 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">
                    Update
                  </button>
                </form>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
