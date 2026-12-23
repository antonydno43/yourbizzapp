import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Btn, EmptyState } from "@/components/ui";
import { fmtDate } from "@/lib/utils";
import { SavedViewsBar } from "@/components/saved-views-bar";
import { CrmDedupePanel } from "@/components/crm-dedupe-panel";
import { hiddenFields, visibleColumns } from "@/lib/crm-depth";
import { loadFieldAccess, loadMembers } from "@/lib/crm-permissions";
import { recalculateLeadScores } from "../crm-depth-actions";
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
  // Field-level permissions: hidden columns never leave the DB.
  const hidden = hiddenFields(await loadFieldAccess(supabase, org.orgId, "leads", org.role));
  const members = await loadMembers(supabase, org.orgId);
  const leadColumns = visibleColumns(
    ["id", "first_name", "last_name", "company", "email", "phone", "source", "status", "rating", "score", "created_at"],
    hidden
  ).join(", ");
  const buildQuery = () => {
    let q = supabase
      .from("leads")
      .select(leadColumns, { count: "exact" })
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
  type LeadRow = {
    id: string; first_name: string; last_name: string;
    company: string | null; email: string | null; phone: string | null;
    source: string; status: string; rating: string; score: number;
    created_at: string;
  };
  let { data: leads, count: leadTotal, error: leadsError } =
    (await buildQuery().is("archived_at", null)) as unknown as {
      data: LeadRow[] | null; count: number | null; error: unknown;
    };
  if (leadsError) {
    // archived_at arrives with a later migration; degrade gracefully.
    ({ data: leads, count: leadTotal } =
      (await buildQuery()) as unknown as { data: LeadRow[] | null; count: number | null });
  }
  const currentQuery = [params.q && `q=${encodeURIComponent(params.q)}`, params.status && `status=${encodeURIComponent(params.status)}`, params.sort && `sort=${encodeURIComponent(params.sort)}`].filter(Boolean).join("&");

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

      <SavedViewsBar orgId={org.orgId} userId={org.userId} entity="leads" currentQuery={currentQuery} />
      <CrmDedupePanel orgId={org.orgId} role={org.role} entity="leads" hidden={hidden} />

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
            <option value="assign_to">Assign to teammate…</option>
            <option value="set_territory">Set territory…</option>
            <option value="set_source">Set source…</option>
            <option value="delete">Delete selected</option>
          </select>
          <input name="bulk_value" form="bulk-leads" placeholder="Territory / source (website, referral…)"
            className="rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium" />
          <select name="assignee_id" form="bulk-leads" aria-label="Assign to teammate"
            className="rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium">
            {members.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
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
                      <span className="block text-xs text-slate-500">{hidden.has("email") && hidden.has("phone") ? "Hidden for your role" : (l.email ?? l.phone ?? "—")}</span>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{hidden.has("company") ? "Hidden" : (l.company ?? "—")}</td>
                    <td className="px-4 py-3">{hidden.has("source") ? <span className="text-xs text-slate-400">Hidden</span> : <Badge tone="slate">{l.source}</Badge>}</td>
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
                      {hidden.has("score") ? (
                        <span className="text-xs text-slate-400">Hidden</span>
                      ) : (
                        <>
                          <span className={`font-bold ${(l.score ?? 0) >= 70 ? "text-red-600" : (l.score ?? 0) >= 40 ? "text-amber-600" : "text-slate-500"}`}>
                            {l.score}
                          </span>
                          <span className="ml-1 text-xs text-slate-400">({l.rating})</span>
                        </>
                      )}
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
      <div className="flex flex-wrap justify-end gap-2">
        <form action={recalculateLeadScores}>
          <SubmitButton pendingText="Recalculating…" className="rounded-full border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
            Recalculate lead scores
          </SubmitButton>
        </form>
        <form action={mergeDuplicateLeads}>
          <SubmitButton pendingText="Merging…" className="rounded-full border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
            Merge all duplicate leads (history kept)
          </SubmitButton>
        </form>
      </div>
      <Pagination basePath="/dashboard/leads" page={paging.page} pageSize={paging.pageSize} total={leadTotal ?? 0} params={{ q: params.q, status: params.status, sort: params.sort }} />
    </div>
  );
}