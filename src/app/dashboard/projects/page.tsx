import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { ProjectsDepth } from "@/components/depth2/projects-depth";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, Field, inputCls, DoneErrorBanner } from "@/components/ui";
import { inr, fmtDate } from "@/lib/utils";
import { createProject, createProjectTask, updateProjectStatus } from "../suite-actions";
import { addMilestone, toggleMilestone, logTime } from "../phase-actions";
import { updateProjectRate } from "../batch-actions";
import { cloneProject } from "../batch2-actions";
import { addChecklistItem, toggleChecklistItem, updateProjectRisks } from "../batch3-actions";
import { addChangeRequest, setProjectHealth } from "../batch4-actions";
import { decideChangeRequest } from "../service-work-actions";
import Link from "next/link";
import { SubmitButton } from "@/components/submit-button";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { filterByQuery, sortBy, countBy, dueState } from "@/lib/list-enhance";

const STATUS_TONE: Record<string, "slate" | "green" | "amber" | "red" | "indigo" | "cyan"> = {
  planned: "slate", active: "indigo", on_hold: "amber", completed: "green", cancelled: "red",
};

export default async function ProjectsPage({ searchParams }: { searchParams: Promise<{ done?: string; error?: string; q?: string; status?: string; sort?: string }> }) {
  const params = await searchParams;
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
  const [{ data: milestones }, { data: timeEntries }] = await Promise.all([
    supabase.from("project_milestones").select("*").eq("org_id", org.orgId).order("due_date").limit(100),
    supabase.from("time_entries").select("project_id, minutes").eq("org_id", org.orgId).limit(1000),
  ]);
  const hoursByProject = new Map<string, number>();
  for (const t of timeEntries ?? []) {
    hoursByProject.set(t.project_id, (hoursByProject.get(t.project_id) ?? 0) + t.minutes / 60);
  }
  const { data: checklist } = await supabase.from("project_checklist")
    .select("*").eq("org_id", org.orgId).order("created_at").limit(100)
    .then((r) => r, () => ({ data: null }));
  const [{ data: accounts }, { data: deals }, { data: members }] = await Promise.all([
    supabase.from("accounts").select("id, name").eq("org_id", org.orgId)
      .order("name").limit(200).then((r) => r, () => ({ data: null })),
    supabase.from("deals").select("id, title").eq("org_id", org.orgId)
      .order("created_at", { ascending: false }).limit(200)
      .then((r) => r, () => ({ data: null })),
    supabase.from("organization_members")
      .select("profile_id, profiles(full_name, email)")
      .eq("org_id", org.orgId).then((r) => r, () => ({ data: null })),
  ]);
  const memberName = new Map((members ?? []).map((mm) => {
    const profile = mm.profiles as unknown as
      { full_name?: string | null; email?: string | null } | null;
    return [mm.profile_id, profile?.full_name || profile?.email || "Team member"];
  }));
  const { data: changeRequests } = await supabase.from("change_requests")
    .select("id, project_id, title, cost_paise, status, created_at")
    .eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(30)
    .then((r) => r, () => ({ data: null }));
  const list = projects ?? [];
  const statusCounts = countBy(list, (p) => p.status);
  const filteredProjects = sortBy(
    filterByQuery(list, params.q ?? "", (p) => [p.name, p.description, p.status])
      .filter((p) => !params.status || (params.status === "overdue"
        ? dueState(p.due_date) === "overdue" && !["completed", "cancelled"].includes(p.status)
        : p.status === params.status)),
    (p) => (params.sort === "due" ? p.due_date : params.sort === "budget" ? p.budget_paise : p.created_at),
    params.sort === "due" ? "asc" : "desc",
  );
  const taskList = tasks ?? [];

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title="Projects" sub="Deliver client work on time — projects with their own tasks and budgets." />
      <DoneErrorBanner done={params.done} error={params.error} />
      <ProjectsDepth orgId={org.orgId} />

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">New project</h2>
        <form action={createProject} className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Project name"><input name="name" required placeholder="Website redesign — Acme" className={inputCls} /></Field>
          <Field label="Description"><input name="description" placeholder="Scope in one line" className={inputCls} /></Field>
          <Field label="Due date"><input name="due_date" type="date" className={inputCls} /></Field>
          <Field label="Budget (₹)"><input name="budget_rupees" type="number" min={0} placeholder="150000" className={inputCls} /></Field>
          <Field label="Client account (CRM)">
            <select name="account_id" className={inputCls} defaultValue="">
              <option value="">No account</option>
              {(accounts ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </Field>
          <Field label="Won deal (CRM)">
            <select name="deal_id" className={inputCls} defaultValue="">
              <option value="">No deal</option>
              {(deals ?? []).map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
            </select>
          </Field>
          <div className="sm:col-span-2 lg:col-span-4">
            <button className="w-full rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 sm:w-auto">
              Create project
            </button>
          </div>
        </form>
      </Card>

      {list.length > 0 && (
        <ListToolbar action="/dashboard/projects" q={params.q} placeholder="Search projects by name or scope…"
          filters={[{ name: "status", label: "Status", value: params.status, options: [...[...statusCounts].map(([s, n]) => ({ value: s, label: `${s.replace("_", " ")} (${n})` })), { value: "overdue", label: "overdue, still open" }] }]}
          sort={{ value: params.sort, options: [{ value: "", label: "newest first" }, { value: "due", label: "due soonest" }, { value: "budget", label: "budget, high first" }] }}
          resultCount={filteredProjects.length} totalCount={list.length} noun="projects" />
      )}
      {list.length === 0 ? (
        <Card><EmptyState icon="kanban" title="No projects yet" sub="Create a project and break it into tasks your team can tick off." /></Card>
      ) : filteredProjects.length === 0 ? (
        <NoResults noun="projects" clearHref="/dashboard/projects" />
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          {filteredProjects.map((p) => {
            const mine = taskList.filter((t) => t.project_id === p.id);
            const done = mine.filter((t) => t.status === "done").length;
            const pct = mine.length ? Math.round((done / mine.length) * 100) : 0;
            return (
              <Card key={p.id} className="flex flex-col p-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate font-bold text-slate-900">
                      <Link href={`/dashboard/projects/${p.id}`} className="hover:text-indigo-700">{p.name}</Link>
                    </h3>
                    {p.description && <p className="mt-0.5 text-sm text-slate-500">{p.description}</p>}
                  </div>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    <Badge tone={STATUS_TONE[p.status] ?? "slate"}>{p.status.replace("_", " ")}</Badge>
                    {!["completed", "cancelled"].includes(p.status) && dueState(p.due_date) === "overdue" && <Badge tone="red">overdue</Badge>}
                    {!["completed", "cancelled"].includes(p.status) && dueState(p.due_date) === "today" && <Badge tone="amber">due today</Badge>}
                  </span>
                </div>
                <p className="mt-3 text-xs text-slate-500">
                  {p.due_date ? `Due ${fmtDate(p.due_date)} · ` : ""}
                  {p.budget_paise > 0 ? `Budget ${inr(p.budget_paise)} · ` : ""}
                  {done}/{mine.length} tasks done
                </p>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100">
                  <div className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-cyan-400" style={{ width: `${pct}%` }} />
                </div>
                {(() => {
                  const hours = hoursByProject.get(p.id) ?? 0;
                  const rate = (p as { hourly_rate_paise?: number }).hourly_rate_paise ?? 0;
                  const cost = Math.round(hours * rate);
                  const usedPct = p.budget_paise > 0 && rate > 0
                    ? Math.round((cost / p.budget_paise) * 100) : null;
                  return (
                    <div className="mt-3 rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
                      <p>
                        <b>{hours.toFixed(1)}h</b> logged
                        {rate > 0 ? <> · cost so far <b>{inr(cost)}</b></> : " · set an hourly rate to track cost"}
                        {usedPct !== null && (
                          <> · <b className={usedPct >= 100 ? "text-red-600" : usedPct >= 80 ? "text-amber-600" : "text-emerald-600"}>
                            {usedPct}% of budget{usedPct >= 80 ? " — warning" : ""}
                          </b></>
                        )}
                      </p>
                      <form action={updateProjectRate} className="mt-2 flex items-center gap-2">
                        <input type="hidden" name="project_id" value={p.id} />
                        <input name="rate_rupees" type="number" min={0} step="1"
                          defaultValue={rate > 0 ? rate / 100 : ""}
                          placeholder="Rate ₹/hour" aria-label="Hourly rate in rupees"
                          className="w-32 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500" />
                        <button className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700">
                          Save rate
                        </button>
                      </form>
                    </div>
                  );
                })()}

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

                <form action={createProjectTask.bind(null, p.id)} className="mt-4 flex flex-wrap gap-2">
                  <input name="title" required placeholder="Add a task…" maxLength={200} className={`${inputCls} min-w-40 flex-1`} />
                  <select name="assignee_id" aria-label="Task assignee" className={`${inputCls} w-auto`} defaultValue="">
                    <option value="">Assign to me</option>
                    {[...memberName.entries()].map(([id, name]) => (
                      <option key={id} value={id}>{name}</option>))}
                  </select>
                  <input name="due_date" type="date" aria-label="Task due date" className={`${inputCls} w-auto`} />
                  <button className="shrink-0 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                    Add
                  </button>
                </form>

                <form action={cloneProject.bind(null, p.id)} className="mt-3">
                  <button className="w-full rounded-xl border border-dashed border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">
                    Clone as template (tasks + milestones)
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

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Milestones</h2>
          {(milestones ?? []).length > 0 && (
            <ul className="mt-3 space-y-2 text-sm">
              {(milestones ?? []).map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-4 py-2.5">
                  <span className={m.done_at ? "text-slate-400 line-through" : "font-medium text-slate-800"}>
                    {m.name}
                    {m.due_date && <span className="ml-2 text-xs text-slate-400">{fmtDate(m.due_date)}</span>}
                  </span>
                  <form action={toggleMilestone.bind(null, m.id, !!m.done_at)}>
                    <button className="text-xs font-semibold text-indigo-700">{m.done_at ? "Reopen" : "Mark done"}</button>
                  </form>
                </li>
              ))}
            </ul>
          )}
          <form action={addMilestone} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Project">
              <select name="project_id" required className={inputCls}>
                {list.map((pr) => <option key={pr.id} value={pr.id}>{pr.name}</option>)}
              </select>
            </Field>
            <Field label="Milestone"><input name="name" required placeholder="Design approved" className={inputCls} /></Field>
            <Field label="Due date"><input name="due_date" type="date" className={inputCls} /></Field>
            <div className="flex items-end">
              <SubmitButton pendingText="Adding…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                Add milestone
              </SubmitButton>
            </div>
          </form>
        </Card>

        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Time tracking</h2>
          {list.length > 0 && (
            <ul className="mt-3 space-y-2 text-sm">
              {list.map((pr) => (
                <li key={pr.id} className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-2.5">
                  <span className="font-medium text-slate-800">{pr.name}</span>
                  <span className="font-semibold">{(hoursByProject.get(pr.id) ?? 0).toFixed(1)} hrs</span>
                </li>
              ))}
            </ul>
          )}
          <form action={logTime} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Project">
              <select name="project_id" required className={inputCls}>
                {list.map((pr) => <option key={pr.id} value={pr.id}>{pr.name}</option>)}
              </select>
            </Field>
            <Field label="Hours"><input name="hours" type="number" min="0.1" max="24" step="0.1" required placeholder="2.5" className={inputCls} /></Field>
            <Field label="Note"><input name="note" placeholder="Client call + revisions" className={inputCls} /></Field>
            <div className="flex items-end">
              <SubmitButton pendingText="Logging…" className="rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800">
                Log time
              </SubmitButton>
            </div>
          </form>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Deliverable checklist</h2>
          <form action={addChecklistItem} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Project">
              <select name="project_id" className={inputCls}>
                {list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
            <Field label="Deliverable"><input name="title" required placeholder="Homepage design approved" className={inputCls} /></Field>
            <div className="sm:col-span-2">
              <SubmitButton pendingText="Adding…" className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                Add deliverable
              </SubmitButton>
            </div>
          </form>
          <ul className="mt-3 space-y-1.5 text-sm">
            {(checklist ?? []).map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-2">
                <span className={item.done ? "text-slate-400 line-through" : "text-slate-700"}>
                  {list.find((p) => p.id === item.project_id)?.name ?? "Project"} · {item.title}
                </span>
                <form action={toggleChecklistItem.bind(null, item.id, !item.done)}>
                  <button className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-50">
                    {item.done ? "Reopen" : "Done ✓"}
                  </button>
                </form>
              </li>
            ))}
          </ul>
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Risks, retainer &amp; profitability</h2>
          <form action={updateProjectRisks} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Project">
              <select name="project_id" className={inputCls}>
                {list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
            <Field label="Retainer hours / month"><input name="retainer_hours" type="number" min={0} step="0.5" className={inputCls} /></Field>
            <Field label="Risks (blank keeps existing)"><input name="risks" placeholder="Client feedback delays, scope creep…" className={inputCls} /></Field>
            <div className="flex items-end">
              <SubmitButton pendingText="Saving…" className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">
                Save
              </SubmitButton>
            </div>
          </form>
          <ul className="mt-4 divide-y divide-slate-100 text-sm">
            {list.map((p) => {
              const hours = hoursByProject.get(p.id) ?? 0;
              const rate = (p as { hourly_rate_paise?: number }).hourly_rate_paise ?? 0;
              const cost = Math.round(hours * rate);
              const margin = p.budget_paise - cost;
              const retainer = (p as { retainer_hours?: number }).retainer_hours ?? 0;
              return (
                <li key={p.id} className="py-2.5">
                  <span className="font-medium text-slate-800">{p.name}</span>
                  <span className="block text-xs text-slate-500">
                    {hours.toFixed(1)}h logged
                    {retainer > 0 ? ` of ${retainer}h retainer (${Math.round(hours / retainer * 100)}% burned)` : ""}
                    {p.budget_paise > 0 && rate > 0
                      ? ` · margin ${margin >= 0 ? "+" : "−"}${inr(Math.abs(margin))}`
                      : ""}
                    {(p as { risks?: string | null }).risks
                      ? ` · ⚠ ${(p as { risks?: string }).risks}` : ""}
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="mt-3 text-xs text-slate-400">
            Milestones and the project Gantt (open a project) track delivery.
            Change requests decide here or in Approvals — approved cost is added
            to the budget/invoice in Books.
          </p>
        </Card>
      </div>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Change requests &amp; health</h2>
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <form action={addChangeRequest} className="grid gap-3 sm:grid-cols-2">
            <Field label="Project">
              <select name="project_id" className={inputCls}>
                {list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
            <Field label="Extra cost (₹)"><input name="cost_rupees" type="number" min={0} className={inputCls} /></Field>
            <Field label="Change requested"><input name="title" required placeholder="Add Hindi version" className={inputCls} /></Field>
            <div className="flex items-end">
              <SubmitButton pendingText="Saving…" className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                Log change request
              </SubmitButton>
            </div>
          </form>
          <form action={setProjectHealth} className="grid gap-3 sm:grid-cols-2">
            <Field label="Project">
              <select name="project_id" className={inputCls}>
                {list.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {(p as { health?: string }).health ?? "green"}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Health (RAG)">
              <select name="health" className={inputCls} defaultValue="green">
                <option value="green">🟢 On track</option>
                <option value="amber">🟠 At risk</option>
                <option value="red">🔴 Blocked</option>
              </select>
            </Field>
            <div className="sm:col-span-2">
              <SubmitButton pendingText="Saving…" className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">
                Update health
              </SubmitButton>
            </div>
          </form>
        </div>
        <h3 className="mt-5 font-semibold text-slate-900">
          Logged change requests ({(changeRequests ?? []).length})
        </h3>
        {(changeRequests ?? []).length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">No change requests logged yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-slate-100 text-sm">
            {(changeRequests ?? []).map((cr) => (
              <li key={cr.id} className="flex flex-wrap items-center gap-2 py-2.5">
                <span className="min-w-0 flex-1">
                  <b className="text-slate-800">{cr.title}</b>
                  <span className="text-slate-500">
                    {" "}· {list.find((p) => p.id === cr.project_id)?.name ?? "Project"}
                    {" "}· {fmtDate(cr.created_at)}
                  </span>
                </span>
                {cr.cost_paise > 0 && <b className="text-slate-900">+{inr(cr.cost_paise)}</b>}
                <Badge tone={cr.status === "approved" ? "green" : cr.status === "rejected" ? "red" : "amber"}>
                  {cr.status}
                </Badge>
                {cr.status === "pending" && (
                  <>
                    <form action={decideChangeRequest.bind(null, cr.id, "approved")}>
                      <button className="rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-700">Approve</button>
                    </form>
                    <form action={decideChangeRequest.bind(null, cr.id, "rejected")}>
                      <button className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-50">Reject</button>
                    </form>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}