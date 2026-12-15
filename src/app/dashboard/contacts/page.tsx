import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Btn, EmptyState } from "@/components/ui";
import { fmtDate } from "@/lib/utils";
import { Pagination, pageParams } from "@/components/pagination";

export default async function ContactsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; page?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const params = await searchParams;
  const supabase = await createClient();
  const paging = pageParams(params.page);
  let query = supabase
    .from("contacts")
    .select("id, first_name, last_name, email, phone, title, lifecycle_stage, created_at, accounts(name)", { count: "exact" })
    .eq("org_id", org.orgId)
    .order("created_at", { ascending: false })
    .range(paging.from, paging.to);
  if (params.q) {
    const q = params.q.trim();
    query = query.or(`first_name.ilike.%${q}%,last_name.ilike.%${q}%,email.ilike.%${q}%`);
  }
  const { data: contacts, count: total } = await query;

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHeader title="Contacts" sub="Everyone you do business with." action={<Btn href="/dashboard/contacts/new">+ New contact</Btn>} />
      <form className="flex gap-3">
        <input name="q" defaultValue={params.q ?? ""} placeholder="Search name or email…" className="flex-1 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20" />
        <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white">Search</button>
      </form>
      {(contacts ?? []).length === 0 ? (
        <Card><EmptyState icon="contacts" title="No contacts yet" sub="Contacts are created from converted leads or added manually." action={<Btn href="/dashboard/contacts/new">+ New contact</Btn>} /></Card>
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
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
      )}
      <Pagination basePath="/dashboard/contacts" page={paging.page} pageSize={paging.pageSize} total={total ?? 0} params={{ q: params.q }} />
    </div>
  );
}