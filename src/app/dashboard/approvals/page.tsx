import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, Field, inputCls, DoneErrorBanner } from "@/components/ui";
import { inr, fmtDateTime } from "@/lib/utils";
import { requestApproval, decideApproval } from "../phase2-actions";
import { SubmitButton } from "@/components/submit-button";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { filterByQuery, sortBy, countBy, ageLabel, ageDays } from "@/lib/list-enhance";

/** One approval engine for discounts, expenses, leave and anything else. */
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
        sub="Discounts, expenses and leave — one queue, decided by owners, admins and managers."
        action={<Badge tone="amber">{pending.length} pending</Badge>}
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
                      <form action={decideApproval.bind(null, a.id, "approved")}>
                        <button className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">Approve</button>
                      </form>
                      <form action={decideApproval.bind(null, a.id, "rejected")}>
                        <button className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700">Reject</button>
                      </form>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
