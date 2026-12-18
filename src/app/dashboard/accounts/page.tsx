import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Btn, EmptyState, DoneErrorBanner } from "@/components/ui";
import { fmtDate } from "@/lib/utils";
import { Pagination, pageParams } from "@/components/pagination";
import { SavedViewsBar } from "@/components/saved-views-bar";

export default async function AccountsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; type?: string; page?: string; done?: string; error?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const params = await searchParams;
  const supabase = await createClient();
  const paging = pageParams(params.page);
  let query = supabase
    .from("accounts")
    .select("id, name, type, industry, website, phone, created_at", { count: "exact" })
    .eq("org_id", org.orgId)
    .order("created_at", { ascending: false })
    .range(paging.from, paging.to);
  if (params.type) query = query.eq("type", params.type);
  if (params.q) query = query.ilike("name", `%${params.q.trim()}%`);
  const { data: accounts, count: total } = await query;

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
        <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white">Filter</button>
      </form>
      {(accounts ?? []).length === 0 ? (
        <Card><EmptyState icon="accounts" title="No accounts yet" sub="Accounts group contacts and deals by company." action={<Btn href="/dashboard/accounts/new">+ New account</Btn>} /></Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {(accounts ?? []).map((a) => (
            <Link key={a.id} href={`/dashboard/accounts/${a.id}`}>
              <Card className="p-5 transition hover:-translate-y-0.5 hover:border-indigo-200 hover:shadow-lg">
                <div className="flex items-start justify-between gap-3">
                  <h3 className="font-bold text-slate-900">{a.name}</h3>
                  <Badge tone={a.type === "customer" ? "green" : a.type === "partner" ? "violet" : "slate"}>{a.type}</Badge>
                </div>
                <p className="mt-1 text-sm text-slate-500">{a.industry ?? "No industry"} · {a.website ?? "No website"}</p>
                <p className="mt-3 text-xs text-slate-400">Added {fmtDate(a.created_at)}</p>
              </Card>
            </Link>
          ))}
        </div>
      )}
      <SavedViewsBar orgId={org.orgId} userId={org.userId} entity="accounts" currentQuery={[params.q && `q=${encodeURIComponent(params.q)}`, params.type && `type=${encodeURIComponent(params.type)}`].filter(Boolean).join("&")} />
      <Pagination basePath="/dashboard/accounts" page={paging.page} pageSize={paging.pageSize} total={total ?? 0} params={{ q: params.q, type: params.type }} />
    </div>
  );
}