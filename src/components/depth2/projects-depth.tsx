import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { Card, Badge, Field, inputCls } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import {
  createProjectTemplate, createProjectFromTemplate, approveTimeEntry,
} from "@/app/dashboard/depth2-actions";

/** Projects depth strip: templates, project boards, timesheet approvals. */
export async function ProjectsDepth({ orgId }: { orgId: string }) {
  const supabase = await createClient();
  const [{ data: templates }, { data: projects }, { data: pendingTime }, { data: tasks }] =
    await Promise.all([
      supabase.from("project_templates").select("*").eq("org_id", orgId).order("name")
        .then((r) => r, () => ({ data: null })),
      supabase.from("projects").select("id, name, status, due_date")
        .eq("org_id", orgId).order("created_at", { ascending: false }).limit(30),
      supabase.from("time_entries")
        .select("id, minutes, note, work_date, projects(name)")
        .eq("org_id", orgId).eq("approval_status", "pending")
        .order("created_at", { ascending: false }).limit(20)
        .then((r) => r, () => ({ data: null })),
      supabase.from("tasks").select("project_id, status")
        .eq("org_id", orgId).not("project_id", "is", null).limit(2000),
    ]);
  const progress = new Map<string, { total: number; done: number }>();
  for (const t of tasks ?? []) {
    if (!t.project_id) continue;
    const row = progress.get(t.project_id) ?? { total: 0, done: 0 };
    row.total++;
    if (t.status === "done") row.done++;
    progress.set(t.project_id, row);
  }

  return (
    <>
      <Card className="overflow-hidden">
        <div className="bg-gradient-to-r from-indigo-700 via-blue-600 to-cyan-500 px-5 py-4 text-white">
          <h2 className="font-bold">📋 Project boards & Gantt</h2>
          <p className="text-sm text-white/85">Open a project for its kanban board, timeline and dependency gates.</p>
        </div>
        {(projects ?? []).length === 0 ? (
          <p className="px-5 py-6 text-sm text-slate-400">Create a project below or from a template.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {(projects ?? []).map((p) => {
              const prog = progress.get(p.id);
              const pct = prog && prog.total > 0 ? Math.round(prog.done / prog.total * 100) : 0;
              return (
                <li key={p.id}>
                  <Link href={`/dashboard/projects/${p.id}`}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 transition hover:bg-indigo-50/50">
                    <span className="text-sm font-semibold text-slate-900">{p.name}</span>
                    <span className="flex items-center gap-3">
                      <span className="hidden h-2 w-32 overflow-hidden rounded-full bg-slate-100 sm:block">
                        <span className="block h-full rounded-full bg-gradient-to-r from-indigo-500 to-cyan-400"
                          style={{ width: `${pct}%` }} />
                      </span>
                      <span className="text-xs font-bold text-slate-600">
                        {pct}% {prog ? `(${prog.done}/${prog.total})` : ""}
                      </span>
                      <Badge tone={p.status === "active" ? "green" : "slate"}>{p.status}</Badge>
                      <span className="text-xs font-bold text-indigo-600">Board →</span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">🧩 Project templates</h2>
          <p className="mt-1 text-sm text-slate-500">
            One task per line: <code>Title | start day | duration days</code>
          </p>
          <form action={createProjectTemplate} className="mt-3 space-y-3">
            <Field label="Template name">
              <input name="name" required placeholder="Website delivery" className={inputCls} />
            </Field>
            <Field label="Tasks">
              <textarea name="tasks" required rows={5} className={inputCls}
                placeholder={"Discovery call | 0 | 2\nDesign mockups | 2 | 5\nBuild & test | 7 | 10\nLaunch | 17 | 1"} />
            </Field>
            <SubmitButton pendingText="Saving…"
              className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Save template
            </SubmitButton>
          </form>
          {(templates ?? []).length > 0 && (
            <div className="mt-4 space-y-3">
              {(templates ?? []).map((t) => (
                <form key={t.id} action={createProjectFromTemplate}
                  className="rounded-2xl bg-indigo-50 p-3.5">
                  <input type="hidden" name="template_id" value={t.id} />
                  <p className="text-sm font-bold text-indigo-900">
                    {t.name}
                    <span className="ml-2 font-normal text-indigo-500">
                      {Array.isArray(t.tasks) ? t.tasks.length : 0} tasks
                    </span>
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <input name="project_name" required placeholder="New project name"
                      className="min-w-40 flex-1 rounded-lg border border-indigo-200 bg-white px-3 py-2 text-sm" />
                    <input name="client_name" placeholder="Client (optional)"
                      className="min-w-32 flex-1 rounded-lg border border-indigo-200 bg-white px-3 py-2 text-sm" />
                    <button className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-bold text-white hover:bg-indigo-700">
                      Create project
                    </button>
                  </div>
                </form>
              ))}
            </div>
          )}
        </Card>

        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">⏱ Timesheet approvals</h2>
          {(pendingTime ?? []).length === 0 ? (
            <p className="mt-3 text-sm text-slate-400">
              No pending time entries. Log time on a project below; managers approve here before billing.
            </p>
          ) : (
            <ul className="mt-3 space-y-2">
              {(pendingTime ?? []).map((entry) => (
                <li key={entry.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 px-3.5 py-2.5 text-sm">
                  <span>
                    <b>{Math.floor(entry.minutes / 60)}h {entry.minutes % 60}m</b>
                    {" · "}{(entry.projects as unknown as { name: string } | null)?.name ?? "Project"}
                    {entry.note && <span className="text-slate-500"> · {entry.note}</span>}
                    <span className="text-slate-400"> · {entry.work_date}</span>
                  </span>
                  <span className="flex gap-1.5">
                    <form action={approveTimeEntry}>
                      <input type="hidden" name="entry_id" value={entry.id} />
                      <input type="hidden" name="decision" value="approved" />
                      <button className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white">Approve</button>
                    </form>
                    <form action={approveTimeEntry}>
                      <input type="hidden" name="entry_id" value={entry.id} />
                      <input type="hidden" name="decision" value="rejected" />
                      <button className="rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-red-600 ring-1 ring-red-200">Reject</button>
                    </form>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
