import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, Field, Avatar, inputCls } from "@/components/ui";
import { fmtDate } from "@/lib/utils";
import { createEmployee, createLeaveRequest, decideLeaveRequest } from "../suite-actions";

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
    </div>
  );
}
