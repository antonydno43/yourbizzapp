import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { createClient } from "@/lib/supabase/server";
import { PeopleDepth } from "@/components/depth3/people-depth";
import { getOrgContext, canManage } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, Field, Avatar, inputCls, DoneErrorBanner } from "@/components/ui";
import { fmtDate, istToday } from "@/lib/utils";
import { createEmployee, updateEmployee, createLeaveRequest, decideLeaveRequest, deactivateEmployee, reactivateEmployee } from "../suite-actions";
import { markAttendance } from "../phase-actions";
import { SubmitButton } from "@/components/submit-button";
import { RecordFiles } from "@/components/record-files";
import { addAsset, addAnnouncement, addHoliday, submitExpenseClaim, decideExpenseClaim } from "../batch3-actions";
import { JustCreatedBadge } from "@/components/urbis";
import { toggleChecklistState } from "../checklist-actions";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { filterByQuery, sortBy, countBy, distinctValues } from "@/lib/list-enhance";
import {
  updateEmployeeOrg, requestMyLeave, markMyAttendance,
} from "../service-work-actions";
import { buildOrgChart, leaveWorkingDays, type OrgNode } from "@/lib/service-work";

export default async function PeoplePage({ searchParams }: { searchParams: Promise<{ done?: string; error?: string; docs_employee?: string; highlight?: string; created?: string; updated?: string; q?: string; dept?: string; status?: string; sort?: string }> }) {
  const params = await searchParams;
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
  const today = istToday();
  const { data: attendanceToday } = await supabase
    .from("attendance").select("employee_id, status")
    .eq("org_id", org.orgId).eq("work_date", today);
  const attendanceMap = new Map((attendanceToday ?? []).map((a) => [a.employee_id, a.status]));
  const { data: checklistRows } = await supabase.from("checklist_state")
    .select("scope, item_key, done").eq("org_id", org.orgId)
    .then((r) => r, () => ({ data: null }));
  const checklistDone = new Set((checklistRows ?? []).filter((r) => r.done).map((r) => `${r.scope}:${r.item_key}`));
  const staff = employees ?? [];
  const deptOptions = distinctValues(staff, (e) => e.department);
  const statusCounts = countBy(staff, (e) => e.status);
  const filteredStaff = sortBy(
    filterByQuery(staff, params.q ?? "", (e) => [e.full_name, e.email, e.phone, e.department, e.job_title])
      .filter((e) => (!params.dept || e.department === params.dept) && (!params.status || e.status === params.status)),
    (e) => (params.sort === "joined" ? e.joined_on : e.full_name),
    params.sort === "joined" ? "desc" : "asc",
  );
  const leaveList = (leaves ?? []) as unknown as Array<{
    id: string; leave_type: string; start_date: string; end_date: string;
    reason: string | null; status: string;
    employees: { full_name: string } | null;
  }>;
  const pending = leaveList.filter((l) => l.status === "pending");
  const [{ data: assets }, { data: announcements }, { data: holidays }, { data: claims }] =
    await Promise.all([
      supabase.from("assets").select("*, employees(full_name)").eq("org_id", org.orgId)
        .order("created_at", { ascending: false }).limit(30)
        .then((r) => r, () => ({ data: null })),
      supabase.from("announcements").select("*").eq("org_id", org.orgId)
        .order("created_at", { ascending: false }).limit(10)
        .then((r) => r, () => ({ data: null })),
      supabase.from("holidays").select("*").eq("org_id", org.orgId)
        .order("holiday_date").limit(30)
        .then((r) => r, () => ({ data: null })),
      supabase.from("expense_claims").select("*, employees(full_name)").eq("org_id", org.orgId)
        .order("created_at", { ascending: false }).limit(30)
        .then((r) => r, () => ({ data: null })),
    ]);
  const manager = canManage(org.role);
  const [{ data: members }, { data: mySlips }] = await Promise.all([
    supabase.from("organization_members")
      .select("profile_id, profiles(full_name, email)")
      .eq("org_id", org.orgId).then((r) => r, () => ({ data: null })),
    supabase.from("payslips").select("id, employee_id, net_paise, payroll_runs(month)")
      .eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(100)
      .then((r) => r, () => ({ data: null })),
  ]);
  const memberName = new Map((members ?? []).map((mm) => {
    const profile = mm.profiles as unknown as
      { full_name?: string | null; email?: string | null } | null;
    return [mm.profile_id, profile?.full_name || profile?.email || "Team member"];
  }));
  const myEmployee = staff.find(
    (e) => (e as { profile_id?: string | null }).profile_id === org.userId) ?? null;
  const holidaySet = new Set((holidays ?? []).map(
    (h) => String(h.holiday_date).slice(0, 10)));
  const myLeave = myEmployee
    ? leaveList.filter((l) =>
        (l as unknown as { employee_id?: string }).employee_id === myEmployee.id)
    : [];
  const myUsedDays = myLeave.filter((l) => l.status === "approved")
    .reduce((sum, l) => sum + leaveWorkingDays(l.start_date, l.end_date, holidaySet), 0);
  const myQuota = (myEmployee as { leave_quota_days?: number } | null)?.leave_quota_days ?? 18;
  const myPayslips = myEmployee
    ? (mySlips ?? []).filter((sl) => sl.employee_id === myEmployee.id).slice(0, 6)
    : [];

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="People"
        sub="Employees, departments and leave — HR-lite for small teams."
        action={<Badge tone="indigo">{staff.length} employees</Badge>}
      />
      <DoneErrorBanner done={params.done} error={params.error} />
      <PeopleDepth orgId={org.orgId} />

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">My self-service</h2>
        {!myEmployee ? (
          <p className="mt-2 text-sm text-slate-500">
            No employee record is linked to your login yet. A manager can link it
            in the directory below (“Manager, emergency &amp; login link”) — then
            you can check in, file leave and see your payslips here.
          </p>
        ) : (
          <div className="mt-3 grid gap-5 lg:grid-cols-3">
            <div>
              <p className="text-sm text-slate-600">
                <b className="text-slate-900">{myEmployee.full_name}</b>
                {myEmployee.job_title ? ` · ${myEmployee.job_title}` : ""}
                <span className="block text-xs text-slate-500">
                  Leave: {myUsedDays} working day(s) used · {Math.max(0, myQuota - myUsedDays)} of {myQuota} left
                  (Sundays/holidays not charged)
                </span>
                <span className="block text-xs text-slate-500">
                  Today: {attendanceMap.get(myEmployee.id)?.replace("_", " ") ?? "not marked"}
                </span>
              </p>
              <form action={markMyAttendance} className="mt-3 flex items-center gap-2">
                <select name="status" aria-label="Check-in status" className={`${inputCls} w-auto`} defaultValue="present">
                  <option value="present">Present</option>
                  <option value="half_day">Half day</option>
                </select>
                <SubmitButton pendingText="Marking…" className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">
                  Check in today
                </SubmitButton>
              </form>
              {myPayslips.length > 0 && (
                <ul className="mt-3 space-y-1 text-sm">
                  {myPayslips.map((sl) => (
                    <li key={sl.id}>
                      <a href={`/dashboard/people/payslip/${sl.id}`}
                        className="font-medium text-indigo-700 hover:underline">
                        Payslip {(sl.payroll_runs as unknown as { month?: string } | null)?.month ?? ""}
                      </a>
                      <span className="text-slate-500"> · ₹{((sl.net_paise ?? 0) / 100).toLocaleString("en-IN")} net</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <form action={requestMyLeave} className="grid gap-3 sm:grid-cols-2 lg:col-span-2">
              <Field label="Leave type">
                <select name="leave_type" className={inputCls} defaultValue="casual">
                  {["casual", "sick", "earned", "unpaid", "other"].map((t) => (
                    <option key={t} value={t}>{t[0].toUpperCase() + t.slice(1)}</option>))}
                </select>
              </Field>
              <Field label="Reason"><input name="reason" placeholder="Family function" maxLength={300} className={inputCls} /></Field>
              <Field label="From"><input name="start_date" type="date" required className={inputCls} /></Field>
              <Field label="To"><input name="end_date" type="date" required className={inputCls} /></Field>
              <div className="sm:col-span-2">
                <SubmitButton pendingText="Filing…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                  Request my leave
                </SubmitButton>
                <span className="ml-2 text-xs text-slate-400">Goes to the Approvals queue; overlaps are rejected.</span>
              </div>
            </form>
          </div>
        )}
      </Card>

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
              <Field label="Monthly salary (₹)"><input name="salary_rupees" type="number" min={0} step="0.01" placeholder="40000" className={inputCls} /></Field>
              <Field label="Basic pay (₹, optional)"><input name="basic_rupees" type="number" min={0} step="0.01" placeholder="50% of salary" className={inputCls} /></Field>
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" name="pf_enabled" defaultChecked className="h-4 w-4 rounded" /> PF enabled
              </label>
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" name="esi_enabled" className="h-4 w-4 rounded" /> ESI enabled
              </label>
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

      {staff.length > 0 && (
        <ListToolbar action="/dashboard/people" q={params.q} placeholder="Search directory by name, email, phone or role…"
          filters={[
            { name: "dept", label: "Department", value: params.dept, options: deptOptions.map((d) => ({ value: d, label: d })) },
            { name: "status", label: "Status", value: params.status, options: [...statusCounts].map(([s, n]) => ({ value: s, label: `${s.replace("_", " ")} (${n})` })) },
          ]}
          sort={{ value: params.sort, options: [{ value: "", label: "name A–Z" }, { value: "joined", label: "recently joined" }] }}
          resultCount={filteredStaff.length} totalCount={staff.length} noun="employees" />
      )}
      <Card className="overflow-hidden">
        <h2 className="border-b border-slate-100 px-5 py-4 font-semibold text-slate-900">Team directory</h2>
        {staff.length === 0 ? (
          <EmptyState icon="team" title="No employees yet" sub="Add your team to track departments, joining dates and leave in one place." />
        ) : filteredStaff.length === 0 ? (
          <NoResults noun="employees" clearHref="/dashboard/people" />
        ) : (
          <div className="divide-y divide-slate-100">
            {filteredStaff.map((e) => {
              const salary = (e as { salary_paise?: number }).salary_paise ?? 0;
              const basic = (e as { basic_paise?: number }).basic_paise ?? 0;
              return (
              <div key={e.id} data-urbis-highlight={e.id} className={`px-5 py-4 ${params.highlight === e.id ? "bg-[#eef6ee] ring-2 ring-inset ring-[#176b3a]" : ""}`}>
                <div className="flex flex-wrap items-center gap-3">
                  <Avatar name={e.full_name} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-900">{e.full_name}</p>
                    <p className="truncate text-xs text-slate-500">
                      {[e.job_title, e.department, e.email].filter(Boolean).join(" · ") || "—"}
                      {salary > 0 ? ` · ₹${(salary / 100).toLocaleString("en-IN")}/month` : " · salary not set"}
                    </p>
                  </div>
                  {e.joined_on && <span className="hidden text-xs text-slate-400 sm:block">Joined {fmtDate(e.joined_on)}</span>}
                  {params.highlight === e.id && <JustCreatedBadge updated={params.updated === "1"} />}
                  <Badge tone={e.status === "active" ? "green" : e.status === "on_leave" ? "amber" : "slate"}>
                    {e.status.replace("_", " ")}
                  </Badge>
                </div>
                {manager && (
                  <details className="mt-2">
                    <summary className="cursor-pointer text-xs font-semibold text-indigo-700">Edit employee &amp; salary</summary>
                    <form action={updateEmployee} className="mt-3 grid gap-3 sm:grid-cols-3">
                      <input type="hidden" name="employee_id" value={e.id} />
                      <Field label="Full name"><input name="full_name" required defaultValue={e.full_name} className={inputCls} /></Field>
                      <Field label="Email"><input name="email" type="email" defaultValue={e.email ?? ""} className={inputCls} /></Field>
                      <Field label="Phone"><input name="phone" defaultValue={e.phone ?? ""} className={inputCls} /></Field>
                      <Field label="Department"><input name="department" defaultValue={e.department ?? ""} className={inputCls} /></Field>
                      <Field label="Job title"><input name="job_title" defaultValue={e.job_title ?? ""} className={inputCls} /></Field>
                      <Field label="Monthly salary (₹)"><input name="salary_rupees" type="number" min={0} step="0.01" defaultValue={salary ? salary / 100 : ""} placeholder="40000" className={inputCls} /></Field>
                      <Field label="Basic pay (₹, optional)"><input name="basic_rupees" type="number" min={0} step="0.01" defaultValue={basic ? basic / 100 : ""} placeholder="50% of salary" className={inputCls} /></Field>
                      <label className="flex items-center gap-2 text-sm text-slate-700">
                        <input type="checkbox" name="pf_enabled" defaultChecked={(e as { pf_enabled?: boolean }).pf_enabled ?? true} className="h-4 w-4 rounded" /> PF enabled
                      </label>
                      <label className="flex items-center gap-2 text-sm text-slate-700">
                        <input type="checkbox" name="esi_enabled" defaultChecked={!!(e as { esi_enabled?: boolean }).esi_enabled} className="h-4 w-4 rounded" /> ESI enabled
                      </label>
                      <div className="sm:col-span-3">
                        <SubmitButton pendingText="Saving…" className="rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800">
                          Save employee
                        </SubmitButton>
                      </div>
                    </form>
                  </details>
                )}
                {manager && (
                  <details className="mt-2">
                    <summary className="cursor-pointer text-xs font-semibold text-indigo-700">
                      Manager, emergency &amp; login link
                    </summary>
                    <form action={updateEmployeeOrg} className="mt-3 grid gap-3 sm:grid-cols-3">
                      <input type="hidden" name="employee_id" value={e.id} />
                      <Field label="Reports to">
                        <select name="manager_id" className={inputCls}
                          defaultValue={(e as { manager_id?: string | null }).manager_id ?? ""}>
                          <option value="">No manager (top level)</option>
                          {staff.filter((x) => x.id !== e.id).map((x) => (
                            <option key={x.id} value={x.id}>{x.full_name}</option>))}
                        </select>
                      </Field>
                      <Field label="Emergency contact">
                        <input name="emergency_contact"
                          defaultValue={(e as { emergency_contact?: string | null }).emergency_contact ?? ""}
                          placeholder="Name + phone" className={inputCls} />
                      </Field>
                      <Field label="Login user (self-service)">
                        <select name="profile_id" className={inputCls}
                          defaultValue={(e as { profile_id?: string | null }).profile_id ?? ""}>
                          <option value="">Not linked</option>
                          {[...memberName.entries()].map(([id, name]) => (
                            <option key={id} value={id}>{name}</option>))}
                        </select>
                      </Field>
                      <div className="sm:col-span-3">
                        <SubmitButton pendingText="Saving…" className="rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800">
                          Save org fields
                        </SubmitButton>
                      </div>
                    </form>
                  </details>
                )}
                {manager && (e.status === "exited" ? (
                  <form action={reactivateEmployee.bind(null, e.id)} className="mt-2">
                    <button className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100">Reactivate employee</button>
                  </form>
                ) : (
                  <details className="mt-2">
                    <summary className="cursor-pointer text-xs font-semibold text-red-600">Deactivate employee</summary>
                    <form action={deactivateEmployee.bind(null, e.id)} className="mt-2">
                      <p className="text-sm text-slate-600">Mark {e.full_name} as exited? Their leave and payroll history stays, and you can reactivate them later.</p>
                      <button className="mt-2 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700">Yes, deactivate</button>
                    </form>
                  </details>
                ))}
              </div>
              );
            })}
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
          <h2 className="font-semibold text-slate-900">Leave balance ({new Date().getFullYear()}, working days)</h2>
          <ul className="mt-3 divide-y divide-slate-100">
            {staff.map((e) => {
              const quota = (e as { leave_quota_days?: number }).leave_quota_days ?? 18;
              const used = leaveList
                .filter((l) => l.status === "approved"
                  && (l as unknown as { employee_id?: string }).employee_id === e.id
                  && l.start_date.startsWith(String(new Date().getFullYear())))
                .reduce((sum, l) => sum + leaveWorkingDays(
                  l.start_date, l.end_date, holidaySet), 0);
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
      {staff.length > 0 && (() => {
        const docEmployee = staff.find((e) => e.id === params.docs_employee) ?? staff[0];
        return (
          <div>
            <div className="mb-2 flex flex-wrap items-center gap-3">
              <p className="text-xs font-bold uppercase tracking-widest text-slate-400">
                Employee documents (offer letters, ID proofs; private bucket)
              </p>
              <form method="get" className="flex items-center gap-2">
                <select name="docs_employee" defaultValue={docEmployee.id}
                  aria-label="Employee for documents"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm">
                  {staff.map((e) => (
                    <option key={e.id} value={e.id}>{e.full_name}</option>
                  ))}
                </select>
                <button className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white">
                  View documents
                </button>
              </form>
            </div>
            <RecordFiles orgId={org.orgId} relatedType="employee" relatedId={docEmployee.id} back={`/dashboard/people?docs_employee=${docEmployee.id}`} />
          </div>
        );
      })()}

      {(announcements ?? []).length > 0 && (
        <div className="space-y-2">
          {(announcements ?? []).map((a) => (
            <div key={a.id} className="rounded-2xl border border-indigo-100 bg-indigo-50 px-5 py-4">
              <p className="font-bold text-indigo-950">📣 {a.title}</p>
              {a.body && <p className="mt-1 text-sm text-indigo-900">{a.body}</p>}
            </div>
          ))}
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Announcements &amp; holidays</h2>
          {manager && (
            <form action={addAnnouncement} className="mt-4 grid gap-3">
              <Field label="Announcement title"><input name="title" required className={inputCls} /></Field>
              <Field label="Details"><input name="body" className={inputCls} /></Field>
              <button className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Post announcement</button>
            </form>
          )}
          {manager && (
            <form action={addHoliday} className="mt-4 grid gap-3 sm:grid-cols-2">
              <Field label="Holiday date"><input name="holiday_date" type="date" required className={inputCls} /></Field>
              <Field label="Name"><input name="name" required placeholder="Diwali" className={inputCls} /></Field>
              <div className="sm:col-span-2">
                <button className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">Add holiday</button>
              </div>
            </form>
          )}
          <ul className="mt-3 text-sm text-slate-600">
            {(holidays ?? []).map((h) => (
              <li key={h.id} className="py-1">🎉 {h.holiday_date} — {h.name}</li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-slate-400">
            Holidays are not charged as leave, show on the Calendar, and pause
            business-hours Desk SLA clocks.
          </p>
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Asset register</h2>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {(assets ?? []).map((a) => (
              <li key={a.id} className="flex justify-between py-2">
                <span className="text-slate-700">{a.name}</span>
                <span className="text-slate-500">
                  {(a.employees as unknown as { full_name: string } | null)?.full_name ?? "Unassigned"} · {a.status}
                </span>
              </li>
            ))}
          </ul>
          {manager && (
            <form action={addAsset} className="mt-4 grid gap-3 sm:grid-cols-2">
              <Field label="Asset"><input name="name" required placeholder="Laptop — Dell i5" className={inputCls} /></Field>
              <Field label="Issued to">
                <select name="employee_id" className={inputCls} defaultValue="">
                  <option value="">Unassigned</option>
                  {staff.map((e) => <option key={e.id} value={e.id}>{e.full_name}</option>)}
                </select>
              </Field>
              <div className="sm:col-span-2">
                <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">Add asset</button>
              </div>
            </form>
          )}
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Expense claims</h2>
          <form action={submitExpenseClaim} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Employee">
              <select name="employee_id" className={inputCls} defaultValue="">
                <option value="">Select…</option>
                {staff.map((e) => <option key={e.id} value={e.id}>{e.full_name}</option>)}
              </select>
            </Field>
            <Field label="Amount (₹)"><input name="amount_rupees" type="number" min={1} required className={inputCls} /></Field>
            <Field label="Description"><input name="description" required placeholder="Client travel — Chennai" className={inputCls} /></Field>
            <div className="flex items-end">
              <button className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Submit claim</button>
            </div>
          </form>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {(claims ?? []).map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <span className="text-slate-700">
                  {(c.employees as unknown as { full_name: string } | null)?.full_name ?? "Staff"} · {c.description} · ₹{(c.amount_paise / 100).toLocaleString("en-IN")}
                </span>
                <span className="flex items-center gap-1.5">
                  <Badge tone={c.status === "approved" || c.status === "paid" ? "green" : c.status === "rejected" ? "red" : "amber"}>{c.status}</Badge>
                  {manager && c.status === "pending" && (
                    <>
                      {(c as { requested_by?: string | null }).requested_by === org.userId ? (
                        <span className="text-xs text-slate-500">Your claim — another manager must approve</span>
                      ) : (
                        <form action={decideExpenseClaim.bind(null, c.id, "approved")}>
                          <button className="rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white">Approve</button>
                        </form>
                      )}
                      <form action={decideExpenseClaim.bind(null, c.id, "rejected")}>
                        <button className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-600">Reject</button>
                      </form>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Onboarding &amp; exit checklists</h2>
          <div className="mt-3 grid gap-4 text-sm text-slate-600 sm:grid-cols-2">
            {([
              { scope: "people_onboarding", title: "New joiner", items: ["Offer letter filed", "ID proof collected", "Laptop/asset issued", "Workspace invite sent", "Buddy assigned", "First-week goals set"] },
              { scope: "people_exit", title: "Exit", items: ["Assets returned", "Workspace access revoked", "Records reassigned", "Final settlement", "Experience letter"] },
            ] as const).map((group) => (
              <div key={group.scope}>
                <p className="font-semibold text-slate-800">{group.title}</p>
                <ul className="mt-1.5 space-y-1">
                  {group.items.map((x) => {
                    const done = checklistDone.has(`${group.scope}:${x}`);
                    return (
                      <li key={x}>
                        <form action={toggleChecklistState}>
                          <input type="hidden" name="scope" value={group.scope} />
                          <input type="hidden" name="item_key" value={x} />
                          <input type="hidden" name="done" value={done ? "false" : "true"} />
                          <button type="submit" aria-pressed={done}
                            className="flex items-center gap-2 rounded-lg px-1 py-0.5 text-left transition hover:bg-slate-100">
                            <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border-2 text-[11px] font-bold ${done ? "border-emerald-600 bg-emerald-600 text-white" : "border-slate-300 bg-white text-transparent"}`}>✓</span>
                            <span className={done ? "text-slate-400 line-through" : ""}>{x}</span>
                          </button>
                        </form>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-slate-400">
            Shift roster: set each employee&apos;s shift in their record; overtime is
            visible from attendance exports. Payslips: salary × present-days from the
            attendance CSV.
          </p>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Salary structure (indicative)</h2>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {staff.map((e) => {
              const salary = (e as { salary_paise?: number }).salary_paise ?? 0;
              const basic = Math.round(salary * 0.5);
              const hra = Math.round(salary * 0.2);
              const pf = Math.round(Math.min(basic, 1500000) * 0.12);
              return (
                <li key={e.id} className="py-2.5">
                  <span className="font-medium text-slate-800">{e.full_name}</span>
                  <span className="block text-xs text-slate-500">
                    {salary > 0
                      ? `CTC ₹${(salary / 100).toLocaleString("en-IN")} · Basic ₹${(basic / 100).toLocaleString("en-IN")} · HRA ₹${(hra / 100).toLocaleString("en-IN")} · PF (12%) ₹${(pf / 100).toLocaleString("en-IN")}`
                      : "Salary not set — add it on the employee record."}
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="mt-2 text-xs text-slate-400">
            Indicative breakup for payslips; confirm PF/ESI/TDS with your CA.
            Form 16 helper: export employees + attendance CSV for your accountant.
          </p>
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Org chart &amp; emergency contacts</h2>
          {(() => {
            type Emp = typeof staff[number] & {
              manager_id?: string | null; emergency_contact?: string | null;
            };
            const renderNode = (node: OrgNode<Emp>, depth: number): ReactNode => (
              <li key={node.employee.id}>
                <div className="flex flex-wrap items-baseline gap-x-2 py-1"
                  style={{ marginLeft: depth * 18 }}>
                  {depth > 0 && <span className="text-slate-300">└─</span>}
                  <b className="text-slate-800">{node.employee.full_name}</b>
                  <span className="text-xs text-slate-500">
                    {[node.employee.job_title, node.employee.department]
                      .filter(Boolean).join(" · ")}
                    {node.employee.emergency_contact
                      ? ` · 🚨 ${node.employee.emergency_contact}` : ""}
                  </span>
                </div>
                {node.children.length > 0 && (
                  <ul>{node.children.map((c) => renderNode(c, depth + 1))}</ul>
                )}
              </li>
            );
            const roots = buildOrgChart(staff as Emp[]);
            return staff.length === 0
              ? <p className="mt-2 text-sm text-slate-500">Add employees and set “Reports to” to build the chart.</p>
              : <ul className="mt-3 text-sm text-slate-600">{roots.map((r) => renderNode(r, 0))}</ul>;
          })()}
        </Card>
      </div>
    </div>
  );
}