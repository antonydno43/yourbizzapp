import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, Field, inputCls, DoneErrorBanner } from "@/components/ui";
import { inr, fmtDateTime } from "@/lib/utils";
import { requestApproval, decideApproval } from "../phase2-actions";
import { assignApprover, decideChangeRequest } from "../service-work-actions";
import { decideLeaveRequest } from "../suite-actions";
import { decideExpenseClaim } from "../batch3-actions";
import { approveTimeEntry } from "../depth2-actions";
import { SubmitButton } from "@/components/submit-button";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { filterByQuery, sortBy, countBy, ageLabel, ageDays } from "@/lib/list-enhance";

/** One approval engine (Phase 3-B): discounts, expenses, leave,
 *  expense claims, timesheets and change requests in one queue.
 *  New source decisions mirror into `approvals`; older pending
 *  source rows without a mirror are listed below and decide
 *  through their canonical actions — never a second engine. */
export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; error?: string; highlight?: string; q?: string; status?: string; kind?: string; sort?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const params = await searchParams;
  const supabase = await createClient();
  const { data: approvals } = await supabase
    .from("approvals")
    .select("*")
    .eq("org_id", org.orgId)
    .order("created_at", { ascending: false })
    .limit(100);
  const list = approvals ?? [];
  const mirrored = new Set(list
    .filter((a) => a.status === "pending" && a.source_id)
    .map((a) => `${a.source_type}:${a.source_id}`));
  const [
    { data: members }, { data: pendingLeave }, { data: pendingClaims },
    { data: pendingTime }, { data: pendingChanges },
  ] = await Promise.all([
    supabase.from("organization_members")
      .select("profile_id, role, profiles(full_name, email)")
      .eq("org_id", org.orgId).then((r) => r, () => ({ data: null })),
    supabase.from("leave_requests")
      .select("id, leave_type, start_date, end_date, employees(full_name)")
      .eq("org_id", org.orgId).eq("status", "pending")
      .order("created_at", { ascending: false }).limit(50)
      .then((r) => r, () => ({ data: null })),
    supabase.from("expense_claims")
      .select("id, description, amount_paise, employees(full_name)")
      .eq("org_id", org.orgId).eq("status", "pending")
      .order("created_at", { ascending: false }).limit(50)
      .then((r) => r, () => ({ data: null })),
    supabase.from("time_entries")
      .select("id, minutes, note, profile_id, projects(name)")
      .eq("org_id", org.orgId).eq("approval_status", "pending")
      .order("created_at", { ascending: false }).limit(50)
      .then((r) => r, () => ({ data: null })),
    supabase.from("change_requests")
      .select("id, title, cost_paise, projects(name)")
      .eq("org_id", org.orgId).eq("status", "pending")
      .order("created_at", { ascending: false }).limit(50)
      .then((r) => r, () => ({ data: null })),
  ]);
  const memberName = new Map((members ?? []).map((mm) => {
    const profile = mm.profiles as unknown as
      { full_name?: string | null; email?: string | null } | null;
    return [mm.profile_id, profile?.full_name || profile?.email || "Team member"];
  }));
  const managers = (members ?? []).filter(
    (mm) => ["owner", "admin", "manager"].includes(mm.role));
  const legacyLeave = (pendingLeave ?? []).filter(
    (l) => !mirrored.has(`leave_request:${l.id}`));
  const legacyClaims = (pendingClaims ?? []).filter(
    (c) => !mirrored.has(`expense_claim:${c.id}`));
  const legacyTime = (pendingTime ?? []).filter(
    (t) => !mirrored.has(`time_entry:${t.id}`));
  const legacyChanges = (pendingChanges ?? []).filter(
    (c) => !mirrored.has(`change_request:${c.id}`));
  const legacyCount = legacyLeave.length + legacyClaims.length
    + legacyTime.length + legacyChanges.length;
  const pending = list.filter((a) => a.status === "pending");
  const statusCounts = countBy(list, (a) => a.status);
  const kindCounts = countBy(list, (a) => a.kind);
  const filteredApprovals = sortBy(
    filterByQuery(list, params.q ?? "", (a) => [a.title, a.detail, a.kind, a.status])
      .filter((a) => (!params.status || a.status === params.status) && (!params.kind || a.kind === params.kind)),
    (a) => (params.sort === "amount" ? (a.amount_paise ?? 0) : a.created_at),
    params.sort === "oldest" ? "asc" : "desc",
  );
  const manager = canManage(org.role);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader
        title="Approvals"
        sub="Discounts, expenses, leave, claims, timesheets and change requests — one queue."
        action={<Badge tone="amber">{pending.length + legacyCount} pending</Badge>}
      />
      <DoneErrorBanner done={params.done} error={params.error} />

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Request approval</h2>
        <form action={requestApproval} className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field label="Type">
            <select name="kind" className={inputCls} defaultValue="discount">
              <option value="discount">Discount</option>
              <option value="expense">Expense</option>
              <option value="leave">Leave</option>
              <option value="other">Other</option>
            </select>
          </Field>
          <Field label="Title"><input name="title" required placeholder="15% discount for Acme renewal" className={inputCls} /></Field>
          <Field label="Amount (₹, optional)"><input name="amount_rupees" type="number" min={0} step="0.01" className={inputCls} /></Field>
          <Field label="Detail"><input name="detail" placeholder="Why is this needed?" className={inputCls} /></Field>
          <Field label="Approver (optional)">
            <select name="approver_id" className={inputCls} defaultValue="">
              <option value="">Any manager</option>
              {managers.filter((mm) => mm.profile_id !== org.userId).map((mm) => (
                <option key={mm.profile_id} value={mm.profile_id}>
                  {memberName.get(mm.profile_id)}
                </option>))}
            </select>
          </Field>
          <div className="sm:col-span-2">
            <SubmitButton pendingText="Sending…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Send for approval
            </SubmitButton>
          </div>
        </form>
      </Card>

      {list.length > 0 && (
        <ListToolbar action="/dashboard/approvals" q={params.q} placeholder="Search approvals by title or detail…"
          filters={[
            { name: "status", label: "Status", value: params.status, options: [...statusCounts].map(([s, n]) => ({ value: s, label: `${s} (${n})` })) },
            { name: "kind", label: "Type", value: params.kind, options: [...kindCounts].map(([k, n]) => ({ value: k, label: `${k} (${n})` })) },
          ]}
          sort={{ value: params.sort, options: [{ value: "", label: "newest first" }, { value: "oldest", label: "waiting longest" }, { value: "amount", label: "amount, high first" }] }}
          resultCount={filteredApprovals.length} totalCount={list.length} noun="approvals" />
      )}
      {list.length === 0 ? (
        <Card><EmptyState icon="tasks" title="No approvals yet" sub="Requests you send will appear here with their decision." /></Card>
      ) : filteredApprovals.length === 0 ? (
        <NoResults noun="approvals" clearHref="/dashboard/approvals" />
      ) : (
        <Card className="overflow-hidden">
          <ul className="divide-y divide-slate-100">
            {filteredApprovals.map((a) => (
              <li key={a.id} data-urbis-highlight={a.id} className={`flex flex-wrap items-center justify-between gap-3 px-5 py-4 ${params.highlight === a.id ? "bg-[#eef6ee] ring-2 ring-inset ring-[#176b3a]" : ""}`}>
                <div className="min-w-0">
                  <p className="font-medium text-slate-900">
                    <Badge tone="slate">{a.kind}</Badge>{" "}
                    {a.title}
                    {a.amount_paise ? <span className="ml-2 font-semibold">{inr(a.amount_paise)}</span> : null}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {a.detail ? `${a.detail} · ` : ""}{fmtDateTime(a.created_at)}
                    {a.requested_by ? ` · requested by ${memberName.get(a.requested_by) ?? "a teammate"}` : ""}
                    {a.approver_id ? ` · approver: ${memberName.get(a.approver_id) ?? "assigned manager"}` : ""}
                    {a.status !== "pending" && a.decided_by
                      ? ` · ${a.status} by ${memberName.get(a.decided_by) ?? "a manager"}${a.decided_at ? ` ${fmtDateTime(a.decided_at)}` : ""}` : ""}
                    {a.decision_note ? ` · “${a.decision_note}”` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {a.status === "pending" && (
                    <Badge tone={ageDays(a.created_at) >= 3 ? "red" : "amber"}>{ageLabel(a.created_at)}</Badge>
                  )}
                  <Badge tone={a.status === "approved" ? "green" : a.status === "rejected" ? "red" : "amber"}>
                    {a.status}
                  </Badge>
                  {a.status === "pending" && manager && (
                    <>
                      {a.requested_by === org.userId ? (
                        <span className="text-xs text-slate-500">Your request — another manager must approve</span>
                      ) : a.approver_id && a.approver_id !== org.userId && org.role !== "owner" ? (
                        <span className="text-xs text-slate-500">
                          Assigned to {memberName.get(a.approver_id) ?? "another manager"}
                        </span>
                      ) : (
                        <form action={decideApproval.bind(null, a.id, "approved")} className="flex items-center gap-1.5">
                          <input name="decision_note" placeholder="Note (optional)" aria-label="Decision note"
                            className="w-32 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs" />
                          <button className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">Approve</button>
                        </form>
                      )}
                      <form action={decideApproval.bind(null, a.id, "rejected")}>
                        <button className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700">Reject</button>
                      </form>
                      <details>
                        <summary className="cursor-pointer text-xs font-semibold text-indigo-700">Assign</summary>
                        <form action={assignApprover} className="mt-2 flex items-center gap-1.5">
                          <input type="hidden" name="approval_id" value={a.id} />
                          <select name="approver_id" aria-label="Approver" defaultValue={a.approver_id ?? ""}
                            className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs">
                            <option value="">Any manager</option>
                            {managers.map((mm) => (
                              <option key={mm.profile_id} value={mm.profile_id}>
                                {memberName.get(mm.profile_id)}
                              </option>))}
                          </select>
                          <button className="rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-white">Save</button>
                        </form>
                      </details>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {legacyCount > 0 && (
        <Card className="overflow-hidden">
          <h2 className="border-b border-slate-100 px-5 py-4 font-semibold text-slate-900">
            Also waiting ({legacyCount}) — leave, claims, timesheets, change requests
          </h2>
          <ul className="divide-y divide-slate-100">
            {legacyLeave.map((l) => (
              <li key={`leave-${l.id}`} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                <span className="text-sm"><Badge tone="slate">leave</Badge>{" "}
                  {(l.employees as unknown as { full_name?: string } | null)?.full_name ?? "Employee"}
                  {" "}· {l.leave_type} {l.start_date} → {l.end_date}</span>
                {manager && <span className="flex gap-1.5">
                  <form action={decideLeaveRequest.bind(null, l.id, "approved")}>
                    <button className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white">Approve</button></form>
                  <form action={decideLeaveRequest.bind(null, l.id, "rejected")}>
                    <button className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white">Reject</button></form>
                </span>}
              </li>
            ))}
            {legacyClaims.map((c) => (
              <li key={`claim-${c.id}`} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                <span className="text-sm"><Badge tone="slate">expense claim</Badge>{" "}
                  {c.description} · {inr(c.amount_paise)}
                  {(c.employees as unknown as { full_name?: string } | null)?.full_name
                    ? ` · ${(c.employees as unknown as { full_name?: string }).full_name}` : ""}</span>
                {manager && <span className="flex gap-1.5">
                  <form action={decideExpenseClaim.bind(null, c.id, "approved")}>
                    <button className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white">Approve</button></form>
                  <form action={decideExpenseClaim.bind(null, c.id, "rejected")}>
                    <button className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white">Reject</button></form>
                </span>}
              </li>
            ))}
            {legacyTime.map((t) => (
              <li key={`time-${t.id}`} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                <span className="text-sm"><Badge tone="slate">timesheet</Badge>{" "}
                  {(t.minutes / 60).toFixed(1)}h on {(t.projects as unknown as { name?: string } | null)?.name ?? "project"}
                  {t.profile_id ? ` · ${memberName.get(t.profile_id) ?? "teammate"}` : ""}
                  {t.note ? ` · ${t.note}` : ""}</span>
                {manager && (t.profile_id === org.userId
                  ? <span className="text-xs text-slate-500">Your timesheet — another manager must approve</span>
                  : <span className="flex gap-1.5">
                    <form action={approveTimeEntry}>
                      <input type="hidden" name="entry_id" value={t.id} />
                      <input type="hidden" name="decision" value="approved" />
                      <button className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white">Approve</button></form>
                    <form action={approveTimeEntry}>
                      <input type="hidden" name="entry_id" value={t.id} />
                      <input type="hidden" name="decision" value="rejected" />
                      <button className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white">Reject</button></form>
                  </span>)}
              </li>
            ))}
            {legacyChanges.map((c) => (
              <li key={`change-${c.id}`} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                <span className="text-sm"><Badge tone="slate">change request</Badge>{" "}
                  {c.title} · {(c.projects as unknown as { name?: string } | null)?.name ?? "project"}
                  {c.cost_paise > 0 ? ` · +${inr(c.cost_paise)}` : ""}</span>
                {manager && <span className="flex gap-1.5">
                  <form action={decideChangeRequest.bind(null, c.id, "approved")}>
                    <button className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white">Approve</button></form>
                  <form action={decideChangeRequest.bind(null, c.id, "rejected")}>
                    <button className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white">Reject</button></form>
                </span>}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
