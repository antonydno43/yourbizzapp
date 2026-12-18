import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, inputCls } from "@/components/ui";
import { cleanText } from "@/lib/security";

/**
 * Global search across every YourBizz app in the workspace — CRM,
 * Books, Desk, Projects and People in one place. RLS scopes every
 * query to the active workspace.
 */
export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const params = await searchParams;
  const q = cleanText(params.q ?? "", 80).replace(/[%_,()]/g, " ").trim();
  const supabase = await createClient();

  const like = `%${q}%`;
  const empty = Promise.resolve({ data: [] as never[] });
  const [leads, contacts, accounts, deals, invoices, cases, projects, employees] =
    q.length >= 2
      ? await Promise.all([
          supabase.from("leads").select("id, first_name, last_name, company, email")
            .eq("org_id", org.orgId)
            .or(`first_name.ilike.${like},last_name.ilike.${like},company.ilike.${like},email.ilike.${like}`)
            .limit(8),
          supabase.from("contacts").select("id, first_name, last_name, email")
            .eq("org_id", org.orgId)
            .or(`first_name.ilike.${like},last_name.ilike.${like},email.ilike.${like}`)
            .limit(8),
          supabase.from("accounts").select("id, name, industry")
            .eq("org_id", org.orgId).ilike("name", like).limit(8),
          supabase.from("deals").select("id, title, stage")
            .eq("org_id", org.orgId).ilike("title", like).limit(8),
          supabase.from("invoices").select("id, number, customer_name, status")
            .eq("org_id", org.orgId)
            .or(`number.ilike.${like},customer_name.ilike.${like}`)
            .limit(8),
          supabase.from("cases").select("id, subject, status, priority")
            .eq("org_id", org.orgId).ilike("subject", like).limit(8),
          supabase.from("projects").select("id, name, status")
            .eq("org_id", org.orgId).ilike("name", like).limit(8),
          supabase.from("employees").select("id, full_name, department, job_title")
            .eq("org_id", org.orgId).ilike("full_name", like).limit(8),
        ])
      : [empty, empty, empty, empty, empty, empty, empty, empty].map((p) => p) as never;

  type Row = Record<string, string | null>;
  const rows = (r: { data: unknown }) => (r.data ?? []) as Row[];
  const groups: { title: string; items: { href: string; label: string; sub?: string }[] }[] = [
    { title: "Leads", items: rows(leads).map((r) => ({ href: `/dashboard/leads/${r.id}`, label: `${r.first_name} ${r.last_name}`, sub: r.company ?? r.email ?? undefined })) },
    { title: "Contacts", items: rows(contacts).map((r) => ({ href: `/dashboard/contacts/${r.id}`, label: `${r.first_name} ${r.last_name}`, sub: r.email ?? undefined })) },
    { title: "Accounts", items: rows(accounts).map((r) => ({ href: `/dashboard/accounts/${r.id}`, label: r.name ?? "", sub: r.industry ?? undefined })) },
    { title: "Deals", items: rows(deals).map((r) => ({ href: `/dashboard/deals/${r.id}`, label: r.title ?? "", sub: r.stage ?? undefined })) },
    { title: "Invoices (Books)", items: rows(invoices).map((r) => ({ href: `/dashboard/books/${r.id}`, label: `${r.number} · ${r.customer_name}`, sub: r.status ?? undefined })) },
    { title: "Desk tickets", items: rows(cases).map((r) => ({ href: `/dashboard/cases/${r.id}`, label: r.subject ?? "", sub: `${r.status} · ${r.priority}` })) },
    { title: "Projects", items: rows(projects).map((r) => ({ href: `/dashboard/projects/${r.id}`, label: r.name ?? "", sub: r.status ?? undefined })) },
    { title: "People", items: rows(employees).map((r) => ({ href: "/dashboard/people", label: r.full_name ?? "", sub: r.job_title ?? r.department ?? undefined })) },
  ].filter((g) => g.items.length > 0);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title="Search" sub="One search across CRM, Books, Desk, Projects and People." />
      <form action="/dashboard/search" method="get" className="flex gap-2">
        <input
          name="q"
          defaultValue={q}
          autoFocus
          placeholder="Search a customer, invoice, ticket, project…"
          className={`${inputCls} flex-1`}
        />
        <button className="shrink-0 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
          Search
        </button>
      </form>

      {q.length < 2 ? (
        <EmptyState icon="search" title="Type at least 2 characters" sub="Results from every app in this workspace appear here." />
      ) : groups.length === 0 ? (
        <EmptyState icon="search" title={`Nothing found for “${q}”`} sub="Try a name, company, invoice number or ticket subject." />
      ) : (
        groups.map((g) => (
          <Card key={g.title} className="p-5">
            <h2 className="mb-3 flex items-center gap-2 font-semibold text-slate-900">
              {g.title} <Badge tone="slate">{g.items.length}</Badge>
            </h2>
            <ul className="divide-y divide-slate-100">
              {g.items.map((item) => (
                <li key={item.href + item.label}>
                  <Link href={item.href} className="flex items-center justify-between gap-4 py-2.5 text-sm hover:text-indigo-700">
                    <span className="font-medium text-slate-800">{item.label}</span>
                    {item.sub && <span className="shrink-0 text-xs text-slate-400">{item.sub}</span>}
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        ))
      )}
    </div>
  );
}
