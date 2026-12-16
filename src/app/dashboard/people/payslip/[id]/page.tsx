import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { inr } from "@/lib/utils";

export default async function PayslipPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const { id } = await params;
  const supabase = await createClient();
  const { data: slip } = await supabase.from("payslips")
    .select("*, payroll_runs(month, status)")
    .eq("id", id).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!slip) notFound();
  const run = slip.payroll_runs as unknown as { month: string; status: string } | null;
  const earnings = [
    ["Basic", slip.basic_paise], ["HRA", slip.hra_paise],
    ["Allowances", slip.allowances_paise],
  ] as const;
  const deductions = [
    ["Provident Fund (PF)", slip.pf_paise], ["ESI", slip.esi_paise],
    ["Professional Tax", slip.pt_paise], ["TDS", slip.tds_paise],
    [`Loss of pay (${slip.lop_days} days)`, slip.lop_paise],
  ] as const;

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <Link href="/dashboard/people" className="text-sm font-semibold text-fuchsia-600">
        ← People
      </Link>
      <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-lg">
        <div className="bg-gradient-to-r from-fuchsia-700 to-indigo-600 px-6 py-5 text-white">
          <p className="text-xs font-bold uppercase tracking-widest text-white/80">
            {org.orgName} · Payslip {run?.month}
          </p>
          <h1 className="mt-1 text-2xl font-extrabold">{slip.employee_name}</h1>
        </div>
        <div className="grid gap-6 px-6 py-6 sm:grid-cols-2">
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-slate-400">Earnings</p>
            <ul className="mt-2 space-y-1.5 text-sm">
              {earnings.map(([label, value]) => (
                <li key={label} className="flex justify-between">
                  <span className="text-slate-600">{label}</span><b>{inr(value)}</b>
                </li>
              ))}
              <li className="flex justify-between border-t border-slate-200 pt-1.5">
                <span>Gross</span><b>{inr(slip.gross_paise)}</b>
              </li>
            </ul>
          </div>
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-slate-400">Deductions</p>
            <ul className="mt-2 space-y-1.5 text-sm">
              {deductions.map(([label, value]) => (
                <li key={label} className="flex justify-between">
                  <span className="text-slate-600">{label}</span><b>{inr(value)}</b>
                </li>
              ))}
              <li className="flex justify-between border-t border-slate-200 pt-1.5">
                <span>Total deductions</span>
                <b>{inr(slip.gross_paise - slip.net_paise)}</b>
              </li>
            </ul>
          </div>
        </div>
        <div className="flex items-center justify-between bg-emerald-50 px-6 py-4">
          <span className="font-bold text-emerald-900">Net pay</span>
          <span className="text-2xl font-extrabold text-emerald-700">{inr(slip.net_paise)}</span>
        </div>
        <p className="px-6 py-3 text-xs text-slate-400">
          Computer-generated payslip ({run?.status}). Print with Ctrl/Cmd+P.
          Statutory figures are indicative — verify with your CA before filing.
        </p>
      </div>
    </div>
  );
}
