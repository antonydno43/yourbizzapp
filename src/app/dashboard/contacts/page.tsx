import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Btn, EmptyState, DoneErrorBanner } from "@/components/ui";
import { fmtDate } from "@/lib/utils";
import { Pagination, pageParams } from "@/components/pagination";
import { SavedViewsBar } from "@/components/saved-views-bar";
import { bulkContactAction } from "../batch-actions";
import { SubmitButton } from "@/components/submit-button";
import { NoResults } from "@/components/list-toolbar";

export default async function ContactsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; page?: string; done?: string; error?: string; stage?: string; sort?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const params = await searchParams;
  const supabase = await createClient();
  const paging = pageParams(params.page);
  const sortCol = params.sort === "name" ? "first_name" : "created_at";
  let query = supabase
    .from("contacts")
    .select("id, first_name, last_name, email, phone, title, lifecycle_stage, created_at, accounts(name)", { count: "exact" })
    .eq("org_id", org.orgId)
    .order(sortCol, { ascending: params.sort === "name" })
    .range(paging.from, paging.to);
  if (params.stage) query = query.eq("lifecycle_stage", params.stage);
  if (params.q) {
    const q = params.q.replace(/[%_,()]/g, " ").trim();
    if (q) query = query.or(`first_name.ilike.%${q}%,last_name.ilike.%${q}%,email.ilike.%${q}%`);
  }
  const { data: contacts, count: total } = await query;

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHeader title="Contacts" sub="Everyone you do business with." action={<Btn href="/dashboard/contacts/new">+ New contact</Btn>} />
      <DoneErrorBanner done={params.done} error={params.error} />
      <form className="flex flex-wrap gap-3">
        <input name="q" defaultValue={params.q ?? ""} placeholder="Search name or email…" aria-label="Search contacts" className="min-w-52 flex-1 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20" />
        <select name="stage" defaultValue={params.stage ?? ""} aria-label="Lifecycle stage" className="rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none">
          <option value="">Stage: all</option>
          {["lead", "mql", "sql", "customer", "churned"].map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <select name="sort" defaultValue={params.sort ?? ""} aria-label="Sort by" className="rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none">
          <option value="">Sort: newest first</option>
          <option value="name">Sort: name A–Z</option>
        </select>
        <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white">Apply</button>
        {(params.q || params.stage || params.sort) && (
          <Link href="/dashboard/contacts" className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">Clear filters</Link>
        )}
      </form>
      <p role="status" className="text-xs text-slate-500">{total ?? 0} contact{(total ?? 0) === 1 ? "" : "s"}{params.q || params.stage ? " matching your filters" : ""}</p>
      <SavedViewsBar orgId={org.orgId} userId={org.userId} entity="contacts" currentQuery={[params.q && `q=${encodeURIComponent(params.q)}`, params.stage && `stage=${encodeURIComponent(params.stage)}`, params.sort && `sort=${encodeURIComponent(params.sort)}`].filter(Boolean).join("&")} />
      {(contacts ?? []).length === 0 && (params.q || params.stage) ? (
        <NoResults noun="contacts" clearHref="/dashboard/contacts" />
      ) : (contacts ?? []).length === 0 ? (
        <Card><EmptyState icon="contacts" title="No contacts yet" sub="Contacts are created from converted leads or added manually." action={<Btn href="/dashboard/contacts/new">+ New contact</Btn>} /></Card>
      ) : (
        <form action={bulkContactAction}>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold uppercase tracking-widest text-slate-400">Bulk</span>
          <select name="bulk_action" className="rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium" defaultValue="customer">
            <option value="customer">Mark customer</option>
            <option value="lead">Mark lead</option>
            <option value="churned">Mark churned</option>
            <option value="whatsapp_opt_out">WhatsApp opt-out</option>
            <option value="delete">Delete selected</option>
          </select>
          <SubmitButton pendingText="Applying…" className="rounded-full bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800">
            Apply to selected
          </SubmitButton>
        </div>
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-3"><span className="sr-only">Select</span></th>
                  <th className="px-4 py-3">Contact</th>
                  <th className="px-4 py-3">Account</th>
                  <th className="px-4 py-3">Title</th>
                  <th className="px-4 py-3">Stage</th>
                  <th className="px-4 py-3">Added</th>
                </tr>
              </thead>
              <tbody>
                {(contacts ?? []).map((c) => (
                  <tr key={c.id} className="border-b border-slate-100 transition last:border-0 hover:bg-indigo-50/40">
                    <td className="px-4 py-3">
                      <input type="checkbox" name="contact_ids" value={c.id} aria-label={`Select ${c.first_name} ${c.last_name}`} className="h-4 w-4 rounded" />
                    </td>
                    <td className="px-4 py-3">
                      <Link href={`/dashboard/contacts/${c.id}`} className="font-medium text-slate-900 hover:text-indigo-700">{c.first_name} {c.last_name}</Link>
                      <span className="block text-xs text-slate-500">{c.email ?? c.phone ?? "—"}</span>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{(c.accounts as unknown as { name: string } | null)?.name ?? "—"}</td>
                    <td className="px-4 py-3 text-slate-600">{c.title ?? "—"}</td>
                    <td className="px-4 py-3"><Badge tone={c.lifecycle_stage === "customer" ? "green" : c.lifecycle_stage === "sql" ? "indigo" : "slate"}>{c.lifecycle_stage}</Badge></td>
                    <td className="px-4 py-3 text-slate-500">{fmtDate(c.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        </form>
      )}
      <Pagination basePath="/dashboard/contacts" page={paging.page} pageSize={paging.pageSize} total={total ?? 0} params={{ q: params.q, stage: params.stage, sort: params.sort }} />
    </div>
  );
}