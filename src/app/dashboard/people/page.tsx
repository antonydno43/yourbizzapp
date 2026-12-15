import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, Field, Avatar, inputCls } from "@/components/ui";
import { fmtDate } from "@/lib/utils";
import { createEmployee, createLeaveRequest, decideLeaveRequest } from "../suite-actions";
import { markAttendance } from "../phase-actions";
import { SubmitButton } from "@/components/submit-button";
import { RecordFiles } from "@/components/record-files";

export default async function PeoplePage() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const [{ data: employees }, { data: leaves }] = await Promise.all([
    supabase.from("employees").select("*").eq("org_id", org.orgId).order("full_name").limit(200),
    supabase.from("leave_requests")
      .select("*, employees(full_name)")
      .eq("org_id", org.orgId)
      .order("created_at", { ascending: false }).limit(50),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  const { data: attendanceToday } = await supabase
    .from("attendance").select("employee_id, status")
    .eq("org_id", org.orgId).eq("work_date", today);
  const attendanceMap = new Map((attendanceToday ?? []).map((a) => [a.employee_id, a.status]));
  const staff = employees ?? [];
  const leaveList = (leaves ?? []) as unknown as Array<{
    id: string; leave_type: string; start_date: string; end_date: string;
    reason: string | null; status: string;
    employees: { full_name: string } | null;
  }>;
  const pending = leaveList.filter((l) => l.status === "pending");
  const manager = canManage(org.role);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="People"
        sub="Employees, departments and leave — HR-lite for small teams."
        action={<Badge tone="indigo">{staff.length} employees</Badge>}
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Add employee</h2>
          {manager ? (
            <form action={createEmployee} className="mt-4 grid gap-4 sm:grid-cols-2">
              <Field label="Full name"><input name="full_name" required placeholder="Priya Sharma" className={inputCls} /></Field>
              <Field label="Email"><input name="email" type="email" placeholder="priya@company.com" className={inputCls} /></Field>
              <Field label="Phone"><input name="phone" placeholder="+91…" className={inputCls} /></Field>
              <Field label="Department"><input name="department" placeholder="Sales" className={inputCls} /></Field>
              <Field label="Job title"><input name="job_title" placeholder="Sales Executive" className={inputCls} /></Field>
              <Field label="Joined on"><input name="joined_on" type="date" className={inputCls} /></Field>
              <div className="sm:col-span-2">
                <button className="w-full rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 sm:w-auto">
                  Add employee
                </button>
              </div>
            </form>
          ) : (
            <p className="mt-3 text-sm text-slate-500">Only owners, admins and managers can add employees.</p>
          )}
        </Card>

        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Request leave</h2>
          {staff.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">Add an employee first, then leave requests can be recorded here.</p>
          ) : (
            <form action={createLeaveRequest} className="mt-4 grid gap-4 sm:grid-cols-2">
              <Field label="Employee">
                <select name="employee_id" required className={inputCls}>
                  {staff.map((e) => <option key={e.id} value={e.id}>{e.full_name}</option>)}
                </select>
              </Field>
              <Field label="Type">
                <select name="leave_type" className={inputCls} defaultValue="casual">
                  {["casual", "sick", "earned", "unpaid", "other"].map((t) => (
                    <option key={t} value={t}>{t[0].toUpperCase() + t.slice(1)}</option>
                  ))}
                </select>
              </Field>
              <Field label="From"><input name="start_date" type="date" required className={inputCls} /></Field>
              <Field label="To"><input name="end_date" type="date" required className={inputCls} /></Field>
              <div className="sm:col-span-2">
                <Field label="Reason"><input name="reason" placeholder="Family function" maxLength={300} className={inputCls} /></Field>
              </div>
              <div className="sm:col-span-2">
                <button className="w-full rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 sm:w-auto">
                  Submit request
                </button>
              </div>
            </form>
          )}
        </Card>
      </div>

      {pending.length > 0 && (
        <Card className="overflow-hidden">
          <h2 className="border-b border-slate-100 px-5 py-4 font-semibold text-slate-900">
            Pending leave approvals ({pending.length})
          </h2>
          <div className="divide-y divide-slate-100">
            {pending.map((l) => (
              <div key={l.id} className="flex flex-wrap items-center gap-3 px-5 py-4">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold capitalize text-slate-900">
                    {l.employees?.full_name ?? "Employee"} · {l.leave_type} leave
                  </p>
                  <p className="text-xs text-slate-500">
                    {fmtDate(l.start_date)} → {fmtDate(l.end_date)}
                    {l.reason ? ` · ${l.reason}` : ""}
                  </p>
                </div>
                {manager && (
                  <div className="flex gap-2">
                    <form action={decideLeaveRequest.bind(null, l.id, "approved")}>
                      <button className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">Approve</button>
                    </form>
                    <form action={decideLeaveRequest.bind(null, l.id, "rejected")}>
                      <button className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">Reject</button>
                    </form>
                  </div>
                )}
              </div>
            ))}
          </div>
        </Card>
      )}

      <Card className="overflow-hidden">
        <h2 className="border-b border-slate-100 px-5 py-4 font-semibold text-slate-900">Team directory</h2>
        {staff.length === 0 ? (
          <EmptyState icon="team" title="No employees yet" sub="Add your team to track departments, joining dates and leave in one place." />
        ) : (
          <div className="divide-y divide-slate-100">
            {staff.map((e) => (
              <div key={e.id} className="flex flex-wrap items-center gap-3 px-5 py-4">
                <Avatar name={e.full_name} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-slate-900">{e.full_name}</p>
                  <p className="truncate text-xs text-slate-500">
                    {[e.job_title, e.department, e.email].filter(Boolean).join(" · ") || "—"}
                  </p>
                </div>
                {e.joined_on && <span className="hidden text-xs text-slate-400 sm:block">Joined {fmtDate(e.joined_on)}</span>}
                <Badge tone={e.status === "active" ? "green" : e.status === "on_leave" ? "amber" : "slate"}>
                  {e.status.replace("_", " ")}
                </Badge>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Attendance — today</h2>
        <p className="mt-1 text-xs text-slate-500">
          {(attendanceToday ?? []).filter((a) => a.status === "present").length} present ·{" "}
          {(attendanceToday ?? []).filter((a) => a.status === "absent").length} absent ·{" "}
          {(attendanceToday ?? []).filter((a) => a.status === "half_day").length} half day
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {staff.map((e) => (
            <form key={e.id} action={markAttendance} className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-4 py-2.5">
              <input type="hidden" name="employee_id" value={e.id} />
              <span className="min-w-0 truncate text-sm font-medium text-slate-800">
                {e.full_name}
                {attendanceMap.has(e.id) && (
                  <span className="ml-2 text-xs capitalize text-slate-400">{attendanceMap.get(e.id)?.replace("_", " ")}</span>
                )}
              </span>
              <span className="flex shrink-0 gap-1.5">
                <select name="status" defaultValue={attendanceMap.get(e.id) ?? "present"} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs">
                  <option value="present">Present</option>
                  <option value="absent">Absent</option>
                  <option value="half_day">Half day</option>
                  <option value="leave">Leave</option>
                </select>
                <button className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700">Mark</button>
              </span>
            </form>
          ))}
        </div>
        {staff.length === 0 && <p className="mt-3 text-sm text-slate-500">Add employees first, then mark attendance here.</p>}
      </Card>

      {staff.length > 0 && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Leave balance ({new Date().getFullYear()})</h2>
          <ul className="mt-3 divide-y divide-slate-100">
            {staff.map((e) => {
              const quota = (e as { leave_quota_days?: number }).leave_quota_days ?? 18;
              const used = leaveList
                .filter((l) => l.status === "approved"
                  && (l as unknown as { employee_id?: string }).employee_id === e.id
                  && l.start_date.startsWith(String(new Date().getFullYear())))
                .reduce((sum, l) => sum + Math.max(1,
                  Math.round((new Date(l.end_date).getTime() - new Date(l.start_date).getTime()) / 86400000) + 1), 0);
              const left = Math.max(0, quota - used);
              return (
                <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                  <span className="font-medium text-slate-800">{e.full_name}</span>
                  <span className="text-slate-500">
                    {used} used · <b className={left <= 2 ? "text-amber-600" : "text-emerald-600"}>{left} days left</b> of {quota}
                  </span>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Attendance report</h2>
        <p className="mt-1 text-sm text-slate-500">
          Download this month&apos;s attendance and the employee directory as CSV.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <a href="/api/export?entity=attendance"
            className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">
            Attendance CSV
          </a>
          <a href="/api/export?entity=employees"
            className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            Employees CSV
          </a>
        </div>
      </Card>
      {staff[0] && (
        <div>
          <p className="mb-2 text-xs font-bold uppercase tracking-widest text-slate-400">
            Employee documents — {staff[0].full_name} (offer letters, ID proofs; private bucket)
          </p>
          <RecordFiles orgId={org.orgId} relatedType="employee" relatedId={staff[0].id} back="/dashboard/people" />
        </div>
      )}
    </div>
  );
}