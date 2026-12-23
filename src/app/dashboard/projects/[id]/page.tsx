import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Field, inputCls, DoneErrorBanner } from "@/components/ui";
import { ProjectBoard, type BoardTask } from "@/components/project-board";
import { inr } from "@/lib/utils";
import { updateProject, createProjectTask } from "../../suite-actions";
import {
  linkProjectCrm, addProjectMember, removeProjectMember,
  addProjectComment, assignProjectTask,
} from "../../service-work-actions";
import { RecordFiles } from "@/components/record-files";
import { fmtDateTime } from "@/lib/utils";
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
      .select("id, title, status, priority, due_at, start_date, percent_complete, blocked_by, owner_id")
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
  const [
    { data: accounts }, { data: deals }, { data: members },
    { data: projectMembers }, { data: comments },
  ] = await Promise.all([
    supabase.from("accounts").select("id, name").eq("org_id", org.orgId)
      .order("name").limit(200).then((r) => r, () => ({ data: null })),
    supabase.from("deals").select("id, title").eq("org_id", org.orgId)
      .order("created_at", { ascending: false }).limit(200)
      .then((r) => r, () => ({ data: null })),
    supabase.from("organization_members")
      .select("profile_id, profiles(full_name, email)")
      .eq("org_id", org.orgId).then((r) => r, () => ({ data: null })),
    supabase.from("project_members").select("profile_id, role")
      .eq("org_id", org.orgId).eq("project_id", id)
      .then((r) => r, () => ({ data: null })),
    supabase.from("project_comments")
      .select("id, author_name, body, created_at")
      .eq("org_id", org.orgId).eq("project_id", id)
      .order("created_at", { ascending: false }).limit(50)
      .then((r) => r, () => ({ data: null })),
  ]);
  const memberName = new Map((members ?? []).map((mm) => {
    const profile = mm.profiles as unknown as
      { full_name?: string | null; email?: string | null } | null;
    return [mm.profile_id, profile?.full_name || profile?.email || "Team member"];
  }));
  const accountName = (accounts ?? []).find(
    (a) => a.id === (project as { account_id?: string | null }).account_id)?.name;
  const dealTitle = (deals ?? []).find(
    (d) => d.id === (project as { deal_id?: string | null }).deal_id)?.title;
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
        sub={[accountName ?? project.client_name,
          dealTitle && `deal: ${dealTitle}`,
          project.template_name && `from template ${project.template_name}`,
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
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Client &amp; deal (CRM link)</h2>
          <p className="mt-1 text-sm text-slate-500">
            {accountName ? `Account: ${accountName}` : "No account linked"}
            {dealTitle ? ` · Deal: ${dealTitle}` : " · No deal linked"}
          </p>
          <form action={linkProjectCrm.bind(null, project.id)} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Account">
              <select name="account_id" className={inputCls}
                defaultValue={(project as { account_id?: string | null }).account_id ?? ""}>
                <option value="">No account</option>
                {(accounts ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </Field>
            <Field label="Deal">
              <select name="deal_id" className={inputCls}
                defaultValue={(project as { deal_id?: string | null }).deal_id ?? ""}>
                <option value="">No deal</option>
                {(deals ?? []).map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
              </select>
            </Field>
            <div><SubmitButton pendingText="Linking…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Save CRM link</SubmitButton></div>
          </form>
          <h3 className="mt-6 font-semibold text-slate-900">Team members</h3>
          {(projectMembers ?? []).length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">
              No members yet{projectMembers === null
                ? " (members need migration 20261223243000)" : ""} — add the delivery team below.
            </p>
          ) : (
            <ul className="mt-3 space-y-2 text-sm">
              {(projectMembers ?? []).map((m) => (
                <li key={m.profile_id} className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-4 py-2.5">
                  <span className="font-medium text-slate-800">
                    {memberName.get(m.profile_id) ?? "Team member"}
                    <span className="ml-2 text-xs capitalize text-slate-400">{m.role}</span>
                  </span>
                  <form action={removeProjectMember.bind(null, project.id)}>
                    <input type="hidden" name="profile_id" value={m.profile_id} />
                    <button className="text-xs font-semibold text-red-600">Remove</button>
                  </form>
                </li>
              ))}
            </ul>
          )}
          <form action={addProjectMember.bind(null, project.id)} className="mt-4 flex flex-wrap gap-2">
            <select name="profile_id" required aria-label="Member" className={`${inputCls} w-auto flex-1`} defaultValue="">
              <option value="" disabled>Pick a team member…</option>
              {[...memberName.entries()].map(([mid, name]) => (
                <option key={mid} value={mid}>{name}</option>))}
            </select>
            <select name="role" aria-label="Member role" className={`${inputCls} w-auto`} defaultValue="member">
              <option value="member">Member</option>
              <option value="lead">Lead</option>
            </select>
            <SubmitButton pendingText="Adding…" className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">Add</SubmitButton>
          </form>
        </Card>

        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Discussion</h2>
          <form action={addProjectComment.bind(null, project.id)} className="mt-4 grid gap-3">
            <textarea name="body" required rows={3} maxLength={5000}
              placeholder="Update for the team… members get notified"
              aria-label="Comment" className={inputCls} />
            <div><SubmitButton pendingText="Posting…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Post comment</SubmitButton></div>
          </form>
          <ul className="mt-4 space-y-3 text-sm">
            {(comments ?? []).map((c) => (
              <li key={c.id} className="rounded-xl bg-slate-50 px-4 py-3">
                <p className="text-xs font-semibold text-slate-500">
                  {c.author_name ?? "Team member"} · {fmtDateTime(c.created_at)}
                </p>
                <p className="mt-1 whitespace-pre-wrap text-slate-700">{c.body}</p>
              </li>
            ))}
            {(comments ?? []).length === 0 && (
              <li className="text-slate-500">
                No comments yet{comments === null
                  ? " (discussion needs migration 20261223243000)" : ""}.
              </li>
            )}
          </ul>
        </Card>
      </div>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Tasks &amp; assignees</h2>
        <form action={createProjectTask.bind(null, project.id)} className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Task"><input name="title" required maxLength={200} placeholder="Design homepage" className={inputCls} /></Field>
          <Field label="Assign to">
            <select name="assignee_id" className={inputCls} defaultValue="">
              <option value="">Me</option>
              {[...memberName.entries()].map(([mid, name]) => (
                <option key={mid} value={mid}>{name}</option>))}
            </select>
          </Field>
          <Field label="Start"><input name="start_date" type="date" className={inputCls} /></Field>
          <Field label="Due"><input name="due_date" type="date" className={inputCls} /></Field>
          <div className="sm:col-span-2 lg:col-span-4">
            <Field label="Description"><input name="description" maxLength={1000} placeholder="Scope, links, acceptance…" className={inputCls} /></Field>
          </div>
          <div><SubmitButton pendingText="Adding…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Add task</SubmitButton></div>
        </form>
        <ul className="mt-4 divide-y divide-slate-100 text-sm">
          {(tasks ?? []).map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-2 py-2.5">
              <span className="min-w-0 flex-1">
                <b className="text-slate-800">{t.title}</b>
                <span className="text-slate-500">
                  {" "}· {t.status.replace("_", " ")}
                  {(t as { owner_id?: string | null }).owner_id
                    ? ` · ${memberName.get((t as { owner_id?: string }).owner_id!) ?? "assigned"}`
                    : " · unassigned"}
                </span>
              </span>
              <form action={assignProjectTask.bind(null, project.id)} className="flex items-center gap-2">
                <input type="hidden" name="task_id" value={t.id} />
                <select name="assignee_id" aria-label={`Assign ${t.title}`}
                  defaultValue={(t as { owner_id?: string | null }).owner_id ?? ""}
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs">
                  <option value="">Unassigned</option>
                  {[...memberName.entries()].map(([mid, name]) => (
                    <option key={mid} value={mid}>{name}</option>))}
                </select>
                <button className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700">Assign</button>
              </form>
            </li>
          ))}
          {(tasks ?? []).length === 0 && <li className="py-2 text-slate-500">No tasks yet — add the first above.</li>}
        </ul>
      </Card>

      <RecordFiles orgId={org.orgId} relatedType="project" relatedId={project.id}
        back={`/dashboard/projects/${project.id}`} />
    </div>
  );
}
