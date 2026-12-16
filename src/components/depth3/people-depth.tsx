import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { Card, Badge, Field, inputCls } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { inr } from "@/lib/utils";
import { runPayroll, finalizePayroll, assignShift } from "@/app/dashboard/depth3-actions";

/** People depth: India payroll run (PF/ESI/PT/TDS/LOP), payslips, shifts. */
export async function PeopleDepth({ orgId }: { orgId: string }) {
  const supabase = await createClient();
  const month = new Date().toISOString().slice(0, 7);
  const [{ data: runs }, { data: employees }, { data: shifts }] = await Promise.all([
    supabase.from("payroll_runs").select("*").eq("org_id", orgId)
      .order("month", { ascending: false }).limit(6)
      .then((r) => r, () => ({ data: null })),
    supabase.from("employees").select("id, full_name, salary_paise")
      .eq("org_id", orgId).eq("status", "active").order("full_name").limit(200),
    supabase.from("shifts").select("*, employees(full_name)")
      .eq("org_id", orgId).gte("work_date", new Date().toISOString().slice(0, 10))
      .order("work_date").limit(30).then((r) => r, () => ({ data: null })),
  ]);
  const latest = (runs ?? [])[0];
  const { data: slips } = latest
    ? await supabase.from("payslips").select("*").eq("run_id", latest.id)
        .order("employee_name").then((r) => r, () => ({ data: null }))
    : { data: null };

  return (
    <>
      <Card className="overflow-hidden">
        <div className="bg-gradient-to-r from-fuchsia-700 via-purple-600 to-indigo-600 px-5 py-4 text-white">
          <h2 className="font-bold">💸 Payroll — PF, ESI, PT, TDS, LOP</h2>
          <p className="text-sm text-white/85">
            One run for the month: statutory deductions + loss-of-pay from attendance, payslip per employee.
          </p>
        </div>
        <div className="p-5">
          <form action={runPayroll} className="flex flex-wrap items-end gap-3">
            <Field label="Month">
              <input name="month" type="month" defaultValue={month} className={inputCls} />
            </Field>
            <SubmitButton pendingText="Running payroll…"
              className="rounded-xl bg-fuchsia-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-fuchsia-700">
              Run payroll
            </SubmitButton>
            <p className="text-xs text-slate-400">
              {(employees ?? []).length} active employees · PF 12% (₹15k cap) · ESI 0.75% ≤₹21k · PT ₹200 · TDS new-regime estimate
            </p>
          </form>

          {(runs ?? []).length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2">
              {(runs ?? []).map((run) => (
                <span key={run.id} className="flex items-center gap-2 rounded-full bg-purple-50 py-1.5 pl-4 pr-2 text-sm font-semibold text-purple-900">
                  {run.month} · net {inr(run.total_net_paise)}
                  <Badge tone={run.status === "finalized" ? "green" : "amber"}>{run.status}</Badge>
                  {run.status === "draft" && (
                    <form action={finalizePayroll}>
                      <input type="hidden" name="run_id" value={run.id} />
                      <button className="rounded-full bg-white px-2.5 py-1 text-xs font-bold text-emerald-700 ring-1 ring-emerald-200">
                        Finalize
                      </button>
                    </form>
                  )}
                </span>
              ))}
            </div>
          )}

          {(slips ?? []).length > 0 && (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-400">
                    <th className="py-2 pr-3">Employee</th>
                    <th className="py-2 pr-3">Gross</th>
                    <th className="py-2 pr-3">PF</th>
                    <th className="py-2 pr-3">ESI</th>
                    <th className="py-2 pr-3">PT</th>
                    <th className="py-2 pr-3">TDS</th>
                    <th className="py-2 pr-3">LOP</th>
                    <th className="py-2 pr-3">Net pay</th>
                    <th className="py-2">Payslip</th>
                  </tr>
                </thead>
                <tbody>
                  {(slips ?? []).map((slip) => (
                    <tr key={slip.id} className="border-b border-slate-100 last:border-0">
                      <td className="py-2.5 pr-3 font-semibold">{slip.employee_name}</td>
                      <td className="py-2.5 pr-3">{inr(slip.gross_paise)}</td>
                      <td className="py-2.5 pr-3 text-slate-500">{inr(slip.pf_paise)}</td>
                      <td className="py-2.5 pr-3 text-slate-500">{inr(slip.esi_paise)}</td>
                      <td className="py-2.5 pr-3 text-slate-500">{inr(slip.pt_paise)}</td>
                      <td className="py-2.5 pr-3 text-slate-500">{inr(slip.tds_paise)}</td>
                      <td className="py-2.5 pr-3 text-slate-500">
                        {Number(slip.lop_days) > 0 ? `${slip.lop_days}d · ${inr(slip.lop_paise)}` : "—"}
                      </td>
                      <td className="py-2.5 pr-3 font-extrabold text-emerald-700">{inr(slip.net_paise)}</td>
                      <td className="py-2.5">
                        <Link href={`/dashboard/people/payslip/${slip.id}`}
                          className="font-bold text-fuchsia-600 hover:underline">View →</Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Card>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">🕐 Shift roster</h2>
        <form action={assignShift} className="mt-3 grid gap-3 sm:grid-cols-5">
          <Field label="Employee">
            <select name="employee_id" required className={inputCls} defaultValue="">
              <option value="" disabled>Choose</option>
              {(employees ?? []).map((e) => <option key={e.id} value={e.id}>{e.full_name}</option>)}
            </select>
          </Field>
          <Field label="Date">
            <input name="work_date" type="date" required
              defaultValue={new Date().toISOString().slice(0, 10)} className={inputCls} />
          </Field>
          <Field label="Shift">
            <select name="shift_name" className={inputCls} defaultValue="General">
              {["General", "Morning", "Evening", "Night", "Week off"].map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="From"><input name="start_time" type="time" defaultValue="09:00" className={inputCls} /></Field>
            <Field label="To"><input name="end_time" type="time" defaultValue="18:00" className={inputCls} /></Field>
          </div>
          <div className="flex items-end">
            <SubmitButton pendingText="Assigning…"
              className="w-full rounded-xl bg-purple-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-purple-700">
              Assign shift
            </SubmitButton>
          </div>
        </form>
        {(shifts ?? []).length > 0 && (
          <ul className="mt-4 grid gap-2 sm:grid-cols-2">
            {(shifts ?? []).map((shift) => (
              <li key={shift.id} className="flex justify-between rounded-xl bg-purple-50 px-4 py-2.5 text-sm">
                <span>
                  <b>{(shift.employees as unknown as { full_name: string } | null)?.full_name ?? "Employee"}</b>
                  <span className="text-slate-500"> · {shift.shift_name} {shift.start_time}–{shift.end_time}</span>
                </span>
                <span className="font-semibold text-purple-700">{shift.work_date}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
