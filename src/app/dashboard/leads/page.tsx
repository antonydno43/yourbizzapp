import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Btn, EmptyState } from "@/components/ui";
import { fmtDate } from "@/lib/utils";

const STATUSES = ["new", "contacted", "qualified", "unqualified", "converted"];

export default async function LeadsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const params = await searchParams;
  const supabase = await createClient();

  let query = supabase
    .from("leads")
    .select("id, first_name, last_name, company, email, phone, source, status, rating, score, created_at")
    .eq("org_id", org.orgId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (params.status && STATUSES.includes(params.status)) query = query.eq("status", params.status);
  if (params.q) {
    const q = params.q.trim();
    query = query.or(`first_name.ilike.%${q}%,last_name.ilike.%${q}%,company.ilike.%${q}%,email.ilike.%${q}%`);
  }
  const { data: leads } = await query;

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHeader
        title="Leads"
        sub={`${(leads ?? []).length} leads · scores refresh automatically`}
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
        <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white">Filter</button>
      </form>

      {(leads ?? []).length === 0 ? (
        <Card>
          <EmptyState
            icon="leads"
            title="No leads yet"
            sub="Add your first lead manually. CSV import is not available yet."
            action={<Btn href="/dashboard/leads/new">+ New lead</Btn>}
          />
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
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
                      <Link href={`/dashboard/leads/${l.id}`} className="font-medium text-slate-900 hover:text-indigo-700">
                        {l.first_name} {l.last_name}
                      </Link>
                      <span className="block text-xs text-slate-500">{l.email ?? l.phone ?? "—"}</span>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{l.company ?? "—"}</td>
                    <td className="px-4 py-3"><Badge tone="slate">{l.source}</Badge></td>
                    <td className="px-4 py-3"><Badge tone={l.status === "converted" ? "green" : l.status === "qualified" ? "indigo" : l.status === "unqualified" ? "red" : "amber"}>{l.status}</Badge></td>
                    <td className="px-4 py-3">
                      <span className={`font-bold ${l.score >= 70 ? "text-red-600" : l.score >= 40 ? "text-amber-600" : "text-slate-500"}`}>
                        {l.score}
                      </span>
                      <span className="ml-1 text-xs text-slate-400">({l.rating})</span>
                    </td>
                    <td className="px-4 py-3 text-slate-500">{fmtDate(l.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
