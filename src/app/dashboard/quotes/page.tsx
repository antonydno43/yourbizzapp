import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Btn, EmptyState, Field, inputCls, DoneErrorBanner } from "@/components/ui";
import { createQuoteAcceptLink } from "../batch-actions";
import { createSalesOrder } from "../batch2-actions";
import { reviseQuote, requestDiscountApproval } from "../batch3-actions";
import { updateOrderDelivery } from "../batch4-actions";
import { SubmitButton } from "@/components/submit-button";
import { fmtDate } from "@/lib/utils";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { filterByQuery, sortBy, countBy, expiryState } from "@/lib/list-enhance";
import { computeQuoteTotals } from "@/lib/integration/quote-totals";

export default async function QuotesPage({ searchParams }: { searchParams: Promise<{ accept_token?: string; done?: string; error?: string; q?: string; status?: string; sort?: string }> }) {
  const params = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  let { data: quotes } = await supabase
    .from("quotes")
    .select("id, status, valid_until, created_at, discount_percent, deals(title), accounts(name), contacts(first_name, last_name), quote_items(qty, unit_price_paise)")
    .eq("org_id", org.orgId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (!quotes) {
    // discount_percent arrives with a later migration; degrade gracefully.
    ({ data: quotes } = await supabase
      .from("quotes")
      .select("id, status, valid_until, created_at, deals(title), accounts(name), contacts(first_name, last_name), quote_items(qty, unit_price_paise)")
      .eq("org_id", org.orgId)
      .order("created_at", { ascending: false })
      .limit(100) as typeof quotes extends never ? never : { data: typeof quotes });
  }
  const { data: salesOrders } = await supabase.from("sales_orders")
    .select("*").eq("org_id", org.orgId)
    .order("created_at", { ascending: false }).limit(50)
    .then((r) => r, () => ({ data: null }));

  const allQuotes = quotes ?? [];
  const quoteName = (q: (typeof allQuotes)[number]) =>
    (q.accounts as unknown as { name: string } | null)?.name ??
    (q.deals as unknown as { title: string } | null)?.title ?? "Quote";
  const quoteTotal = (q: (typeof allQuotes)[number]) =>
    (q.quote_items as unknown as { qty: number; unit_price_paise: number }[])
      .reduce((s, i) => s + i.qty * i.unit_price_paise, 0);
  const statusCounts = countBy(allQuotes, (q) => q.status);
  const filteredQuotes = sortBy(
    filterByQuery(allQuotes, params.q ?? "", (q) => [quoteName(q), q.status])
      .filter((q) => !params.status || (params.status === "expired"
        ? expiryState(q.valid_until) === "expired" && q.status !== "accepted"
        : q.status === params.status)),
    (q) => (params.sort === "value" ? quoteTotal(q) : params.sort === "expiry" ? q.valid_until : q.created_at),
    params.sort === "expiry" ? "asc" : "desc",
  );

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="Quotes" sub="Proposals with line items and totals. Send an acceptance link — accepted quotes become invoices automatically." action={<Btn href="/dashboard/quotes/new">+ New quote</Btn>} />
      <DoneErrorBanner done={params.done} error={params.error} />
      {params.accept_token && (
        <div className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <b>Quote acceptance link — shown only once:</b>
          <code className="mt-1 block break-all rounded-lg bg-white px-3 py-2 font-mono text-xs">
            {(process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "")}/quote/{params.accept_token}
          </code>
        </div>
      )}
      {allQuotes.length > 0 && (
        <ListToolbar action="/dashboard/quotes" q={params.q} placeholder="Search quotes by customer or deal…"
          filters={[{ name: "status", label: "Status", value: params.status, options: [...[...statusCounts].map(([s, n]) => ({ value: s, label: `${s} (${n})` })), { value: "expired", label: "expired, not accepted" }] }]}
          sort={{ value: params.sort, options: [{ value: "", label: "newest first" }, { value: "value", label: "value, high first" }, { value: "expiry", label: "expiring soonest" }] }}
          resultCount={filteredQuotes.length} totalCount={allQuotes.length} noun="quotes" />
      )}
      {allQuotes.length === 0 ? (
        <Card><EmptyState icon="quotes" title="No quotes yet" sub="Build a quote from products and link it to a deal." action={<Btn href="/dashboard/quotes/new">+ New quote</Btn>} /></Card>
      ) : filteredQuotes.length === 0 ? (
        <NoResults noun="quotes" clearHref="/dashboard/quotes" />
      ) : (
        <Card className="divide-y divide-slate-100">
          {filteredQuotes.map((q) => {
            const gross = (q.quote_items as unknown as { qty: number; unit_price_paise: number }[]).reduce(
              (s, i) => s + i.qty * i.unit_price_paise, 0
            );
            const discount = Math.min(90, Math.max(0, Number((q as { discount_percent?: number }).discount_percent ?? 0) || 0));
            const total = Math.round(gross * (1 - discount / 100));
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
                  <span className="text-sm font-bold text-slate-900">
                    ₹{(total / 100).toLocaleString("en-IN")}
                    {discount > 0 && <span className="ml-1 text-xs font-semibold text-emerald-600">−{discount}%</span>}
                  </span>
                  {q.status !== "accepted" && expiryState(q.valid_until) === "expired" && <Badge tone="red">expired</Badge>}
                  {q.status !== "accepted" && expiryState(q.valid_until) === "expiring" && <Badge tone="amber">expiring soon</Badge>}
                  <Badge tone={q.status === "accepted" ? "green" : q.status === "sent" ? "indigo" : q.status === "rejected" ? "red" : "slate"}>{q.status}</Badge>
                </div>
              </Link>
            );
          })}
        </Card>
      )}

      {(quotes ?? []).length > 0 && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Send acceptance link</h2>
          <p className="mt-1 text-sm text-slate-500">
            The customer accepts the total computed from the quote&apos;s line
            items, discount and GST — it is never typed in separately.
          </p>
          <form action={createQuoteAcceptLink} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Quote">
              <select name="quote_id" className={inputCls}>
                {(quotes ?? []).map((q) => {
                  const t = computeQuoteTotals(
                    (q.quote_items as unknown as { qty: number; unit_price_paise: number }[]) ?? [],
                    (q as { discount_percent?: number }).discount_percent
                  );
                  return (
                    <option key={q.id} value={q.id}>
                      {(q.accounts as unknown as { name: string } | null)?.name ?? (q.deals as unknown as { title: string } | null)?.title ?? "Quote"} · {q.status} · ₹{(t.totalPaise / 100).toLocaleString("en-IN")} incl. GST
                    </option>
                  );
                })}
              </select>
            </Field>
            <Field label="Customer name"><input name="customer_name" className={inputCls} /></Field>
            <Field label="Customer email"><input name="customer_email" type="email" className={inputCls} /></Field>
            <div className="sm:col-span-2">
              <SubmitButton pendingText="Creating…" className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">
                Create acceptance link
              </SubmitButton>
              <button formAction={createSalesOrder}
                className="ml-2 rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                Create sales order from selected quote
              </button>
            </div>
          </form>
        </Card>
      )}

      {(quotes ?? []).length > 0 && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Revise &amp; discount</h2>
          <p className="mt-1 text-sm text-slate-500">
            Revising bumps the quote version and returns it to draft.
            Discounts over 10% need manager approval.
          </p>
          <form action={requestDiscountApproval} className="mt-4 grid gap-3 sm:grid-cols-3">
            <Field label="Quote">
              <select name="quote_id" className={inputCls}>
                {(quotes ?? []).map((q) => (
                  <option key={q.id} value={q.id}>
                    {(q.accounts as unknown as { name: string } | null)?.name ?? "Quote"} · {q.status}
                    {(q as { version?: number }).version ? ` · v${(q as { version?: number }).version}` : ""}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Discount %"><input name="discount_percent" type="number" min={0} max={90} step="0.5" className={inputCls} /></Field>
            <div className="flex items-end gap-2">
              <SubmitButton pendingText="Saving…" className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                Apply discount
              </SubmitButton>
            </div>
          </form>
          <div className="mt-3 flex flex-wrap gap-2">
            {(quotes ?? []).slice(0, 5).map((q) => (
              <form key={q.id} action={reviseQuote.bind(null, q.id)}>
                <button className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                  Revise {(q.accounts as unknown as { name: string } | null)?.name ?? "quote"}
                </button>
              </form>
            ))}
          </div>
        </Card>
      )}

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Order delivery tracking</h2>
        <form action={updateOrderDelivery} className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field label="Sales order">
            <select name="order_id" className={inputCls}>
              {(salesOrders ?? []).map((o) => (
                <option key={o.id} value={o.id}>
                  {o.customer_name ?? "Order"} · {o.status}
                  {(o as { delivery_status?: string }).delivery_status
                    ? ` · ${(o as { delivery_status?: string }).delivery_status}` : ""}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Delivery status">
            <select name="delivery_status" className={inputCls} defaultValue="packed">
              {["pending", "packed", "shipped", "delivered", "returned"].map((x) => (
                <option key={x} value={x}>{x}</option>
              ))}
            </select>
          </Field>
          <Field label="Courier"><input name="courier" placeholder="Delhivery / Shiprocket / DTDC" className={inputCls} /></Field>
          <Field label="Tracking no"><input name="tracking_no" className={inputCls} /></Field>
          <div className="sm:col-span-2">
            <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">
              Update delivery
            </button>
          </div>
        </form>
        <p className="mt-3 text-xs text-slate-400">
          Returns/RMA: set status “returned”, then issue a credit note in Books.
          Packing slip: print the sales order page.
        </p>
      </Card>
    </div>
  );
}