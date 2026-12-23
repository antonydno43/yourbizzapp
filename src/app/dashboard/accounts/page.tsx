import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Btn, EmptyState, DoneErrorBanner } from "@/components/ui";
import { fmtDate } from "@/lib/utils";
import { Pagination, pageParams } from "@/components/pagination";
import { SavedViewsBar } from "@/components/saved-views-bar";
import { NoResults } from "@/components/list-toolbar";
import { CrmDedupePanel } from "@/components/crm-dedupe-panel";
import { SubmitButton } from "@/components/submit-button";
import { hiddenFields, visibleColumns } from "@/lib/crm-depth";
import { loadFieldAccess, loadMembers } from "@/lib/crm-permissions";
import { bulkAccountAction } from "../crm-depth-actions";

export default async function AccountsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; type?: string; page?: string; done?: string; error?: string; sort?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const params = await searchParams;
  const supabase = await createClient();
  const paging = pageParams(params.page);
  const hidden = hiddenFields(await loadFieldAccess(supabase, org.orgId, "accounts", org.role));
  const members = await loadMembers(supabase, org.orgId);
  const accountColumns = visibleColumns(
    ["id", "name", "type", "industry", "website", "phone", "created_at"], hidden
  ).join(", ");
  let query = supabase
    .from("accounts")
    .select(accountColumns, { count: "exact" })
    .eq("org_id", org.orgId)
    .order(params.sort === "name" ? "name" : "created_at", { ascending: params.sort === "name" })
    .range(paging.from, paging.to);
  if (params.type) query = query.eq("type", params.type);
  if (params.q) {
    const q = params.q.replace(/[%_,()]/g, " ").trim();
    if (q) query = query.ilike("name", `%${q}%`);
  }
  type AccountRow = {
    id: string; name: string; type: string; industry: string | null;
    website: string | null; phone: string | null; created_at: string;
  };
  const { data: accounts, count: total } =
    (await query) as unknown as { data: AccountRow[] | null; count: number | null };

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHeader title="Accounts" sub="Companies you sell to and partner with." action={<Btn href="/dashboard/accounts/new">+ New account</Btn>} />
      <DoneErrorBanner done={params.done} error={params.error} />
      <form className="flex flex-wrap gap-3">
        <input name="q" defaultValue={params.q ?? ""} placeholder="Search company…" className="min-w-52 flex-1 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20" />
        <select name="type" defaultValue={params.type ?? ""} className="rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none">
          <option value="">All types</option>
          <option value="customer">Customer</option>
          <option value="prospect">Prospect</option>
          <option value="partner">Partner</option>
          <option value="vendor">Vendor</option>
        </select>
        <select name="sort" defaultValue={params.sort ?? ""} aria-label="Sort by" className="rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none">
          <option value="">Sort: newest first</option>
          <option value="name">Sort: name A–Z</option>
        </select>
        <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white">Apply</button>
        {(params.q || params.type || params.sort) && (
          <Link href="/dashboard/accounts" className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">Clear filters</Link>
        )}
      </form>
      <SavedViewsBar orgId={org.orgId} userId={org.userId} entity="accounts" currentQuery={[params.q && `q=${encodeURIComponent(params.q)}`, params.type && `type=${encodeURIComponent(params.type)}`, params.sort && `sort=${encodeURIComponent(params.sort)}`].filter(Boolean).join("&")} />
      <CrmDedupePanel orgId={org.orgId} role={org.role} entity="accounts" hidden={hidden} />
      <p role="status" className="text-xs text-slate-500">{total ?? 0} account{(total ?? 0) === 1 ? "" : "s"}{params.q || params.type ? " matching your filters" : ""}</p>
      {(accounts ?? []).length === 0 && (params.q || params.type) ? (
        <NoResults noun="accounts" clearHref="/dashboard/accounts" />
      ) : (accounts ?? []).length === 0 ? (
        <Card><EmptyState icon="accounts" title="No accounts yet" sub="Accounts group contacts and deals by company." action={<Btn href="/dashboard/accounts/new">+ New account</Btn>} /></Card>
      ) : (
        <form action={bulkAccountAction}>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold uppercase tracking-widest text-slate-400">Bulk</span>
            <select name="bulk_action" className="rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium" defaultValue="assign_me">
              <option value="assign_me">Assign to me</option>
              <option value="assign_to">Assign to teammate…</option>
              <option value="set_type">Set type…</option>
              <option value="delete">Delete selected</option>
            </select>
            <select name="bulk_value" aria-label="Account type" className="rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium">
              <option value="customer">Customer</option>
              <option value="prospect">Prospect</option>
              <option value="partner">Partner</option>
              <option value="vendor">Vendor</option>
            </select>
            <select name="assignee_id" aria-label="Assign to teammate" className="rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium">
              {members.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
            <SubmitButton pendingText="Applying…" className="rounded-full bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800">
              Apply to selected
            </SubmitButton>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {(accounts ?? []).map((a) => (
              <Card key={a.id} className="p-5 transition hover:-translate-y-0.5 hover:border-indigo-200 hover:shadow-lg">
                <div className="flex items-start justify-between gap-3">
                  <span className="flex items-center gap-2">
                    <input type="checkbox" name="account_ids" value={a.id} aria-label={`Select ${a.name}`} className="h-4 w-4 rounded" />
                    <Link href={`/dashboard/accounts/${a.id}`} className="font-bold text-slate-900 hover:text-indigo-700">{a.name}</Link>
                  </span>
                  {hidden.has("type")
                    ? <span className="text-xs text-slate-400">Hidden</span>
                    : <Badge tone={a.type === "customer" ? "green" : a.type === "partner" ? "violet" : "slate"}>{a.type}</Badge>}
                </div>
                <p className="mt-1 text-sm text-slate-500">
                  {hidden.has("industry") ? "Industry hidden" : (a.industry ?? "No industry")} · {hidden.has("website") ? "Website hidden" : (a.website ?? "No website")}
                </p>
                <p className="mt-3 text-xs text-slate-400">Added {fmtDate(a.created_at)}</p>
              </Card>
            ))}
          </div>
        </form>
      )}
      <Pagination basePath="/dashboard/accounts" page={paging.page} pageSize={paging.pageSize} total={total ?? 0} params={{ q: params.q, type: params.type, sort: params.sort }} />
    </div>
  );
}