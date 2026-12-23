import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { PageHeader, Card, Field, inputCls, Badge } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { STATUSES, DEFAULT_SLA } from "@/lib/desk";
import {
  createDepartment, deleteDepartment, updateSlaPolicies,
  createMacro, deleteMacro, createCaseView, deleteCaseView,
} from "../../desk-actions";

export default async function DeskSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; error?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const query = await searchParams;
  const supabase = await createClient();
  const manager = canManage(org.role);
  const [
    { data: departments }, { data: policies }, { data: macros },
    { data: views },
  ] = await Promise.all([
    supabase.from("departments").select("*").eq("org_id", org.orgId).order("name")
      .then((r) => r, () => ({ data: null })),
    supabase.from("sla_policies").select("*").eq("org_id", org.orgId)
      .then((r) => r, () => ({ data: null })),
    supabase.from("macros").select("*").eq("org_id", org.orgId).order("name")
      .then((r) => r, () => ({ data: null })),
    supabase.from("case_views").select("*").eq("org_id", org.orgId).order("name")
      .then((r) => r, () => ({ data: null })),
  ]);
  const policyBy = new Map((policies ?? []).map((p) => [p.priority, p]));
  const needsMigration = departments === null;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="Desk settings"
        sub="Departments, SLA policies, macros and saved views — like Zoho Desk + Zendesk."
        action={
          <Link href="/dashboard/cases"
            className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            ← Desk queue
          </Link>
        }
      />
      {query.done && <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">{query.done}</p>}
      {query.error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{query.error}</p>}
      {needsMigration && (
        <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
          Run migration <b>20261216190000_desk_depth.sql</b> in Supabase to switch on
          departments, SLA policies, macros, views and the ticket thread.
        </p>
      )}

      {/* Departments */}
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">🏢 Departments</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          {(departments ?? []).map((d) => (
            <span key={d.id} className="flex items-center gap-2 rounded-full bg-indigo-50 py-1.5 pl-4 pr-2 text-sm font-semibold text-indigo-900">
              {d.name}
              {d.support_email && <span className="font-normal text-indigo-500">{d.support_email}</span>}
              {manager && (
                <form action={deleteDepartment}>
                  <input type="hidden" name="department_id" value={d.id} />
                  <button aria-label={`Delete ${d.name}`}
                    className="rounded-full bg-white px-1.5 text-xs font-bold text-red-500 hover:bg-red-50">✕</button>
                </form>
              )}
            </span>
          ))}
          {(departments ?? []).length === 0 && (
            <p className="text-sm text-slate-400">Support, Billing and Technical are seeded by the migration.</p>
          )}
        </div>
        {manager && (
          <form action={createDepartment} className="mt-4 grid gap-3 sm:grid-cols-4">
            <Field label="Name"><input name="name" required placeholder="Returns" className={inputCls} /></Field>
            <Field label="Description"><input name="description" placeholder="Exchanges & refunds" className={inputCls} /></Field>
            <Field label="Support email"><input name="support_email" type="email" placeholder="returns@yourbiz.in" className={inputCls} /></Field>
            <div className="flex items-end">
              <SubmitButton pendingText="Adding…"
                className="w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                Add department
              </SubmitButton>
            </div>
          </form>
        )}
      </Card>

      {/* SLA policies */}
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">⏱ SLA policies</h2>
        <p className="mt-1 text-sm text-slate-500">
          First-response and resolution targets per priority. New tickets get these
          clocks automatically; breached tickets escalate to urgent and notify admins daily.
          With business hours on, clocks only tick inside working hours/days (IST),
          skipping People holidays. Mail to a department support email becomes a
          ticket in that department automatically.
        </p>
        <form action={updateSlaPolicies} className="mt-4">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-400">
                  <th className="py-2 pr-3">Priority</th>
                  <th className="py-2 pr-3">First response (hours)</th>
                  <th className="py-2">Resolution (hours)</th>
                </tr>
              </thead>
              <tbody>
                {(["urgent", "high", "medium", "low"] as const).map((priority) => (
                  <tr key={priority} className="border-b border-slate-100 last:border-0">
                    <td className="py-3 pr-3">
                      <Badge tone={priority === "urgent" ? "red" : priority === "high" ? "amber" : "slate"}>
                        {priority}
                      </Badge>
                    </td>
                    <td className="py-3 pr-3">
                      <input name={`frt_${priority}`} type="number" min="0.25" step="0.25"
                        defaultValue={Number(policyBy.get(priority)?.first_response_hours ?? DEFAULT_SLA[priority].frt)}
                        className={`${inputCls} w-32`} />
                    </td>
                    <td className="py-3">
                      <input name={`res_${priority}`} type="number" min="1" step="1"
                        defaultValue={Number(policyBy.get(priority)?.resolution_hours ?? DEFAULT_SLA[priority].res)}
                        className={`${inputCls} w-32`} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-4 grid gap-3 rounded-xl bg-slate-50 p-4 sm:grid-cols-3">
            <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
              <input type="checkbox" name="business_hours_only"
                defaultChecked={!!(policies ?? [])[0]?.business_hours_only}
                className="h-4 w-4 rounded" />
              Business-hours SLA clocks
            </label>
            <Field label="Work starts (IST hour)">
              <input name="work_start_hour" type="number" min={0} max={23}
                defaultValue={(policies ?? [])[0]?.work_start_hour ?? 9} className={inputCls} />
            </Field>
            <Field label="Work ends (IST hour)">
              <input name="work_end_hour" type="number" min={1} max={24}
                defaultValue={(policies ?? [])[0]?.work_end_hour ?? 18} className={inputCls} />
            </Field>
            <div className="flex flex-wrap items-center gap-3 sm:col-span-3">
              <span className="text-xs font-bold uppercase tracking-wide text-slate-400">Working days</span>
              {[["1","Mon"],["2","Tue"],["3","Wed"],["4","Thu"],["5","Fri"],["6","Sat"],["0","Sun"]].map(([d, label]) => (
                <label key={d} className="flex items-center gap-1.5 text-sm text-slate-700">
                  <input type="checkbox" name="work_day" value={d}
                    defaultChecked={String((policies ?? [])[0]?.work_days ?? "1,2,3,4,5,6").split(",").includes(d)}
                    className="h-4 w-4 rounded" /> {label}
                </label>
              ))}
            </div>
          </div>
          {manager && (
            <SubmitButton pendingText="Saving…"
              className="mt-4 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Save SLA policies
            </SubmitButton>
          )}
        </form>
      </Card>

      {/* Macros */}
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">⚡ Macros</h2>
        <p className="mt-1 text-sm text-slate-500">
          One click on a ticket: post the reply and set status / priority / tags / assignee.
        </p>
        {(macros ?? []).length > 0 && (
          <ul className="mt-3 space-y-2">
            {(macros ?? []).map((m) => (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-violet-50 px-4 py-2.5 text-sm">
                <span>
                  <b>{m.name}</b>
                  <span className="text-slate-500">
                    {m.set_status ? ` → ${m.set_status}` : ""}
                    {m.set_priority ? ` · ${m.set_priority}` : ""}
                    {m.add_tags ? ` · tags: ${m.add_tags}` : ""}
                    {m.assign_to_me ? " · assign to me" : ""}
                  </span>
                </span>
                {manager && (
                  <form action={deleteMacro}>
                    <input type="hidden" name="macro_id" value={m.id} />
                    <button className="text-xs font-semibold text-red-600">Delete</button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
        {manager && (
          <form action={createMacro} className="mt-4 grid gap-3 lg:grid-cols-3">
            <div className="space-y-3">
              <Field label="Macro name">
                <input name="name" required placeholder="Refund approved" className={inputCls} />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Set status">
                  <select name="set_status" className={inputCls} defaultValue="">
                    <option value="">keep</option>
                    {STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                  </select>
                </Field>
                <Field label="Set priority">
                  <select name="set_priority" className={inputCls} defaultValue="">
                    <option value="">keep</option>
                    {["low", "medium", "high", "urgent"].map((p) => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                </Field>
              </div>
              <Field label="Add tags">
                <input name="add_tags" placeholder="refund, vip" className={inputCls} />
              </Field>
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" name="assign_to_me" className="h-4 w-4 rounded" />
                Assign ticket to me
              </label>
            </div>
            <div className="lg:col-span-2">
              <Field label="Reply text posted to the customer">
                <textarea name="body" rows={6} className={inputCls}
                  placeholder={"Hi! Your refund is approved and will reach your account in 3–5 working days. Sorry for the trouble 🙏"} />
              </Field>
              <SubmitButton pendingText="Saving…"
                className="mt-3 rounded-xl bg-violet-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-violet-700">
                Save macro
              </SubmitButton>
            </div>
          </form>
        )}
      </Card>

      {/* Views */}
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">👁 Saved views</h2>
        <p className="mt-1 text-sm text-slate-500">Shared queues your team works from, shown as pills on the Desk queue.</p>
        {(views ?? []).length > 0 && (
          <ul className="mt-3 flex flex-wrap gap-2">
            {(views ?? []).map((v) => (
              <li key={v.id} className="flex items-center gap-2 rounded-full bg-cyan-50 py-1.5 pl-4 pr-2 text-sm font-semibold text-cyan-900">
                {v.name}
                <span className="font-normal text-cyan-600">
                  {Object.entries(v.filter ?? {}).map(([k, val]) => `${k}=${val}`).join(" · ")}
                </span>
                {manager && (
                  <form action={deleteCaseView}>
                    <input type="hidden" name="view_id" value={v.id} />
                    <button aria-label={`Delete ${v.name}`}
                      className="rounded-full bg-white px-1.5 text-xs font-bold text-red-500 hover:bg-red-50">✕</button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
        {manager && (
          <form action={createCaseView} className="mt-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Field label="View name">
              <input name="name" required placeholder="Urgent unassigned" className={inputCls} />
            </Field>
            <Field label="Status">
              <select name="status" className={inputCls} defaultValue="">
                <option value="">any</option>
                {STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
              </select>
            </Field>
            <Field label="Priority">
              <select name="priority" className={inputCls} defaultValue="">
                <option value="">any</option>
                {["low", "medium", "high", "urgent"].map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
            </Field>
            <Field label="Department">
              <select name="department_id" className={inputCls} defaultValue="">
                <option value="">any</option>
                {(departments ?? []).map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Assignee">
              <select name="assignee" className={inputCls} defaultValue="">
                <option value="">anyone</option>
                <option value="me">me</option>
                <option value="unassigned">unassigned</option>
              </select>
            </Field>
            <div className="flex items-end gap-3">
              <label className="flex items-center gap-2 pb-2.5 text-sm text-slate-700">
                <input type="checkbox" name="breaching" className="h-4 w-4 rounded" />
                SLA breaching
              </label>
              <SubmitButton pendingText="Saving…"
                className="rounded-xl bg-cyan-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-cyan-700">
                Save view
              </SubmitButton>
            </div>
          </form>
        )}
      </Card>
    </div>
  );
}
