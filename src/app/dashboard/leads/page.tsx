import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Btn, EmptyState } from "@/components/ui";
import { fmtDate } from "@/lib/utils";
import { saveView, deleteView } from "../growth-actions";
import { Pagination, pageParams } from "@/components/pagination";
import { bulkLeadAction, mergeDuplicateLeads } from "../phase-actions";
import { inlineLeadStatus } from "../phase3-actions";
import { SubmitButton } from "@/components/submit-button";
import { NoResults } from "@/components/list-toolbar";

const STATUSES = ["new", "contacted", "qualified", "unqualified", "converted"];

export default async function LeadsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; page?: string; done?: string; error?: string; sort?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const params = await searchParams;
  const supabase = await createClient();

  const paging = pageParams(params.page);
  const buildQuery = () => {
    let q = supabase
      .from("leads")
      .select("id, first_name, last_name, company, email, phone, source, status, rating, score, created_at", { count: "exact" })
      .eq("org_id", org.orgId)
      .order(params.sort === "score" ? "score" : params.sort === "name" ? "first_name" : "created_at",
        { ascending: params.sort === "name", nullsFirst: false })
      .range(paging.from, paging.to);
    if (params.status && STATUSES.includes(params.status)) q = q.eq("status", params.status);
    if (params.q) {
      const term = params.q.replace(/[%_,()]/g, " ").trim();
      if (term) q = q.or(`first_name.ilike.%${term}%,last_name.ilike.%${term}%,company.ilike.%${term}%,email.ilike.%${term}%`);
    }
    return q;
  };
  let { data: leads, count: leadTotal, error: leadsError } = await buildQuery().is("archived_at", null);
  if (leadsError) {
    // archived_at arrives with a later migration; degrade gracefully.
    ({ data: leads, count: leadTotal } = await buildQuery());
  }
  const { data: views } = await supabase
    .from("saved_views")
    .select("id, name, query")
    .eq("org_id", org.orgId)
    .eq("entity", "leads")
    .order("created_at");
  const currentQuery = new URLSearchParams(
    Object.entries(params).filter(([, v]) => v) as [string, string][]
  ).toString();

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHeader
        title="Leads"
        sub={`${leadTotal ?? (leads ?? []).length} leads${params.q || params.status ? " matching your filters" : ""} · scores refresh automatically`}
        action={<Btn href="/dashboard/leads/new">+ New lead</Btn>}
      />

      <form className="flex flex-wrap gap-3">
        <input
          name="q"
          defaultValue={params.q ?? ""}
          placeholder="Search name, company, email…"
          className="min-w-52 flex-1 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
        />
        <select
          name="status"
          defaultValue={params.status ?? ""}
          className="rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none"
        >
          <option value="">All statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
        <select name="sort" defaultValue={params.sort ?? ""} aria-label="Sort by"
          className="rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none">
          <option value="">Sort: newest first</option>
          <option value="score">Sort: highest score</option>
          <option value="name">Sort: name A–Z</option>
        </select>
        <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white">Apply</button>
        {(params.q || params.status || params.sort) && (
          <Link href="/dashboard/leads" className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">Clear filters</Link>
        )}
        <Link href="/dashboard/import" className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
          Import / Export
        </Link>
      </form>

      {params.done && <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{params.done}</p>}
      {params.error && <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{params.error}</p>}

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-bold uppercase tracking-widest text-slate-400">Views</span>
        <Link href="/dashboard/leads" className="rounded-full bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-200">All leads</Link>
        {(views ?? []).map((v) => (
          <span key={v.id} className="flex items-center gap-1 rounded-full bg-indigo-50 py-1 pl-3 pr-1.5 text-xs font-semibold text-indigo-700">
            <Link href={`/dashboard/leads${v.query ? `?${v.query}` : ""}`}>{v.name}</Link>
            <form action={deleteView.bind(null, v.id, "leads")}>
              <button aria-label={`Delete view ${v.name}`} className="rounded-full px-1 text-indigo-400 hover:text-red-600">×</button>
            </form>
          </span>
        ))}
        <form action={saveView} className="flex items-center gap-1.5">
          <input type="hidden" name="entity" value="leads" />
          <input type="hidden" name="query" value={currentQuery} />
          <input name="name" required placeholder="Save current filter as…" className="w-44 rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs outline-none focus:border-indigo-500" />
          <button className="rounded-full bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700">Save view</button>
        </form>
      </div>

      {(leads ?? []).length === 0 && (params.q || params.status) ? (
        <NoResults noun="leads" clearHref="/dashboard/leads" />
      ) : (leads ?? []).length === 0 ? (
        <Card>
          <EmptyState
            icon="leads"
            title="No leads yet"
            sub="Add your first lead manually, or import a CSV from Excel, Zoho or Tally."
            action={<Btn href="/dashboard/leads/new">+ New lead</Btn>}
          />
        </Card>
      ) : (
        <>
        <form id="bulk-leads" action={bulkLeadAction} className="mb-3" />
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold uppercase tracking-widest text-slate-400">Bulk</span>
          <select name="bulk_action" form="bulk-leads" className="rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium" defaultValue="contacted">
            <option value="contacted">Mark contacted</option>
            <option value="qualified">Mark qualified</option>
            <option value="unqualified">Mark unqualified</option>
            <option value="assign_me">Assign to me</option>
            <option value="set_territory">Set territory…</option>
            <option value="set_source">Set source…</option>
            <option value="delete">Delete selected</option>
          </select>
          <input name="bulk_value" form="bulk-leads" placeholder="Territory / source value"
            className="rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium" />
          <SubmitButton form="bulk-leads" pendingText="Applying…" className="rounded-full bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800">
            Apply to selected
          </SubmitButton>
        </div>
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-3"><span className="sr-only">Select</span></th>
                  <th className="px-4 py-3">Lead</th>
                  <th className="px-4 py-3">Company</th>
                  <th className="px-4 py-3">Source</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Score</th>
                  <th className="px-4 py-3">Created</th>
                </tr>
              </thead>
              <tbody>
                {(leads ?? []).map((l) => (
                  <tr key={l.id} className="border-b border-slate-100 transition last:border-0 hover:bg-indigo-50/40">
                    <td className="px-4 py-3">
                      <input type="checkbox" name="lead_ids" form="bulk-leads" value={l.id} aria-label={`Select ${l.first_name} ${l.last_name}`} className="h-4 w-4 rounded" />
                    </td>
                    <td className="px-4 py-3">
                      <Link href={`/dashboard/leads/${l.id}`} className="font-medium text-slate-900 hover:text-indigo-700">
                        {l.first_name} {l.last_name}
                      </Link>
                      <span className="block text-xs text-slate-500">{l.email ?? l.phone ?? "—"}</span>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{l.company ?? "—"}</td>
                    <td className="px-4 py-3"><Badge tone="slate">{l.source}</Badge></td>
                    <td className="px-4 py-3">
                      <form action={inlineLeadStatus} className="flex items-center gap-1.5">
                        <input type="hidden" name="lead_id" value={l.id} />
                        <select name="status" defaultValue={l.status} aria-label="Lead status" className="rounded-full border border-slate-300 bg-white px-2 py-1 text-xs font-medium capitalize">
                          {["new", "contacted", "qualified", "unqualified", "converted"].map((st) => (
                            <option key={st} value={st}>{st}</option>
                          ))}
                        </select>
                        <button className="text-xs font-semibold text-indigo-700" title="Save status">✓</button>
                      </form>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`font-bold ${l.score >= 70 ? "text-red-600" : l.score >= 40 ? "text-amber-600" : "text-slate-500"}`}>
                        {l.score}
                      </span>
                      <span className="ml-1 text-xs text-slate-400">({l.rating})</span>
                    </td>
                    <td className="px-4 py-3 text-slate-500">
                      {fmtDate(l.created_at)}
                      {(() => {
                        const days = Math.floor((Date.now() - new Date(l.created_at).getTime()) / 86400000);
                        return days >= 7 && !["converted", "unqualified"].includes(l.status) ? (
                          <span className="ml-2 rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-bold text-red-700">
                            {days}d untouched
                          </span>
                        ) : null;
                      })()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        </>
      )}
      <div className="flex justify-end">
        <form action={mergeDuplicateLeads}>
          <SubmitButton pendingText="Merging…" className="rounded-full border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
            Merge duplicate leads (same email)
          </SubmitButton>
        </form>
      </div>
      <Pagination basePath="/dashboard/leads" page={paging.page} pageSize={paging.pageSize} total={leadTotal ?? 0} params={{ q: params.q, status: params.status, sort: params.sort }} />
    </div>
  );
}