import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Btn, EmptyState } from "@/components/ui";
import { fmtDate } from "@/lib/utils";

export default async function QuotesPage() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const { data: quotes } = await supabase
    .from("quotes")
    .select("id, status, valid_until, created_at, deals(title), accounts(name), contacts(first_name, last_name), quote_items(qty, unit_price_paise)")
    .eq("org_id", org.orgId)
    .order("created_at", { ascending: false })
    .limit(100);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="Quotes" sub="Proposals with line items and totals." action={<Btn href="/dashboard/quotes/new">+ New quote</Btn>} />
      {(quotes ?? []).length === 0 ? (
        <Card><EmptyState icon="quotes" title="No quotes yet" sub="Build a quote from products and link it to a deal." action={<Btn href="/dashboard/quotes/new">+ New quote</Btn>} /></Card>
      ) : (
        <Card className="divide-y divide-slate-100">
          {(quotes ?? []).map((q) => {
            const total = (q.quote_items as unknown as { qty: number; unit_price_paise: number }[]).reduce(
              (s, i) => s + i.qty * i.unit_price_paise, 0
            );
            return (
              <Link key={q.id} href={`/dashboard/quotes/${q.id}`} className="flex items-center justify-between gap-4 px-5 py-4 transition hover:bg-indigo-50/40">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-slate-900">
                    {(q.accounts as unknown as { name: string } | null)?.name ?? (q.deals as unknown as { title: string } | null)?.title ?? "Quote"}
                  </p>
                  <p className="text-xs text-slate-500">
                    {(q.contacts as unknown as { first_name: string; last_name: string } | null)
                      ? `${(q.contacts as unknown as { first_name: string; last_name: string }).first_name} ${(q.contacts as unknown as { first_name: string; last_name: string }).last_name} · `
                      : ""}
                    Valid until {q.valid_until ? fmtDate(q.valid_until) : "—"} · Created {fmtDate(q.created_at)}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <span className="text-sm font-bold text-slate-900">₹{(total / 100).toLocaleString("en-IN")}</span>
                  <Badge tone={q.status === "accepted" ? "green" : q.status === "sent" ? "indigo" : q.status === "rejected" ? "red" : "slate"}>{q.status}</Badge>
                </div>
              </Link>
            );
          })}
        </Card>
      )}
    </div>
  );
}
