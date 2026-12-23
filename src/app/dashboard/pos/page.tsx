import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { PosDepth } from "@/components/depth3/pos-depth";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Field, inputCls, DoneErrorBanner, EmptyState } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { createPosSale, createPosReturn } from "../batch5-actions";
import { khataLedger, posReceiptText } from "@/lib/finance-ops";
import { inr, istDayStartIso } from "@/lib/utils";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { filterByQuery, countBy } from "@/lib/list-enhance";

export default async function PosPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; error?: string; order?: string; q?: string; mode?: string }>;
}) {
  const params = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const todayStart = istDayStartIso();
  const { data: sales } = await supabase.from("pos_sales")
    .select("*").eq("org_id", org.orgId)
    .order("created_at", { ascending: false }).limit(50)
    .then((r) => r, () => ({ data: null }));
  const [{ data: khataInvoices }, { data: returns }] = await Promise.all([
    supabase.from("invoices")
      .select("customer_name, total_paise, amount_paid_paise, status, issue_date, notes")
      .eq("org_id", org.orgId).in("status", ["sent", "overdue", "partially_paid"])
      .like("notes", "pos_source:%").limit(500)
      .then((r) => r, () => ({ data: null })),
    supabase.from("pos_returns").select("*").eq("org_id", org.orgId)
      .order("created_at", { ascending: false }).limit(20)
      .then((r) => r, () => ({ data: null })),
  ]);
  const khataRows = khataLedger(khataInvoices ?? []);
  const todays = (sales ?? []).filter((s) => s.created_at >= todayStart);
  const dayTotal = todays.reduce((sum, s) => sum + s.total_paise, 0);
  const byMode = new Map<string, number>();
  for (const s of todays) byMode.set(s.payment_mode, (byMode.get(s.payment_mode) ?? 0) + s.total_paise);
  const khata = khataRows.reduce((sum, r) => sum + r.outstandingPaise, 0);
  const allSales = sales ?? [];
  const modeCounts = countBy(allSales, (s) => s.payment_mode);
  const filteredSales = filterByQuery(allSales, params.q ?? "", (s) => [
    s.customer_name, s.payment_mode,
    ...(s.items_json as { name: string }[]).map((i) => i.name),
  ]).filter((s) => !params.mode || s.payment_mode === params.mode);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="POS billing"
        sub="Fast counter billing for retail — cash, UPI, card or khata (credit). Day-end tally below." />
      <DoneErrorBanner done={params.done} error={params.error} />
      <PosDepth orgId={org.orgId} selectedOrderId={params.order} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Card className="p-5">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Today&apos;s sales</p>
          <p className="mt-2 text-2xl font-extrabold text-slate-900">{inr(dayTotal)}</p>
          <p className="text-xs text-slate-500">{todays.length} bill(s)</p>
        </Card>
        <Card className="p-5">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">By payment mode</p>
          <p className="mt-2 text-sm text-slate-600">
            {[...byMode.entries()].map(([m, v]) => `${m}: ${inr(v)}`).join(" · ") || "No sales yet"}
          </p>
        </Card>
        <Card className="p-5">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Khata outstanding</p>
          <p className="mt-2 text-2xl font-extrabold text-amber-600">{inr(khata)}</p>
        </Card>
      </div>
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">New bill</h2>
        <form action={createPosSale} className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field label="Item"><input name="item_name" required placeholder="Rice 5kg" className={inputCls} /></Field>
          <Field label="Qty"><input name="qty" type="number" min={1} defaultValue={1} className={inputCls} /></Field>
          <Field label="Price each (₹)"><input name="price_rupees" type="number" min={1} step="0.01" required className={inputCls} /></Field>
          <Field label="Payment">
            <select name="payment_mode" className={inputCls} defaultValue="upi">
              <option value="cash">Cash</option><option value="upi">UPI</option>
              <option value="card">Card</option><option value="khata">Khata (credit)</option>
            </select>
          </Field>
          <Field label="GST % (catalogue rate wins if item matches)">
            <select name="gst_percent" className={inputCls} defaultValue="5">
              {[0, 5, 12, 18, 28].map((r) => <option key={r} value={r}>{r}%</option>)}
            </select>
          </Field>
          <Field label="Customer (optional)"><input name="customer_name" className={inputCls} /></Field>
          <Field label="Customer phone (receipt/khata)"><input name="customer_phone" className={inputCls} /></Field>
          <div className="flex items-end">
            <SubmitButton pendingText="Billing…"
              className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">
              Bill it
            </SubmitButton>
          </div>
        </form>
      </Card>
      {khataRows.length > 0 && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Khata ledger (udhaar)</h2>
          <p className="mt-1 text-xs text-slate-500">
            Open POS credit bills by customer. Collect from Books → the
            invoice → record payment; the balance here drops automatically.
          </p>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {khataRows.map((r) => (
              <li key={r.customerName} className="flex flex-wrap justify-between gap-2 py-2.5">
                <span className="text-slate-700">
                  <b>{r.customerName}</b> · {r.bills} bill(s)
                  {r.oldestDate ? ` · oldest ${r.oldestDate}` : ""}
                </span>
                <b className="text-amber-700">{inr(r.outstandingPaise)}</b>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {(returns ?? []).length > 0 && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Recent returns</h2>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {(returns ?? []).map((r) => (
              <li key={r.id} className="flex flex-wrap justify-between gap-2 py-2.5">
                <span className="text-slate-700">
                  {r.customer_name ?? "Walk-in"} ·{" "}
                  {(r.items_json as { name: string; qty: number }[]).map((i) => `${i.name} ×${i.qty}`).join(", ")}
                  {r.reason ? ` · ${r.reason}` : ""}
                </span>
                <b className="text-red-600">−{inr(r.refund_paise)}</b>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {allSales.length > 0 && (
        <ListToolbar action="/dashboard/pos" q={params.q} placeholder="Search bills by customer or item…"
          preserve={{ order: params.order }}
          filters={[{ name: "mode", label: "Payment", value: params.mode, options: [...modeCounts].map(([m, n]) => ({ value: m, label: `${m} (${n})` })) }]}
          resultCount={filteredSales.length} totalCount={allSales.length} noun="bills" />
      )}
      {allSales.length > 0 && filteredSales.length === 0 ? (
        <NoResults noun="bills" clearHref="/dashboard/pos" />
      ) : (
      <Card className="divide-y divide-slate-100">
        {filteredSales.map((s) => (
          <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 text-sm">
            <span className="text-slate-700">
              {s.customer_name ?? "Walk-in"} ·{" "}
              {(s.items_json as { name: string; qty: number }[]).map((i) => `${i.name} ×${i.qty}`).join(", ")}
            </span>
            <span className="flex flex-wrap items-center gap-2">
              <Badge tone={s.payment_mode === "khata" ? "amber" : "green"}>{s.payment_mode}</Badge>
              <b>{inr(s.total_paise)}</b>
              <details>
                <summary className="cursor-pointer rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700">Receipt</summary>
                <pre className="mt-2 whitespace-pre-wrap rounded-xl bg-slate-50 p-3 font-mono text-xs text-slate-800">
                  {posReceiptText({
                    businessName: org.orgName ?? "YourBizz",
                    billNumber: (s as { bill_number?: string | null }).bill_number,
                    customerName: s.customer_name,
                    lines: s.items_json as { name: string; qty: number; price_paise: number; gst_rate?: number | null }[],
                    discountPaise: (s as { discount_paise?: number }).discount_paise ?? 0,
                    paymentMode: s.payment_mode,
                    date: String(s.created_at).slice(0, 10),
                  })}
                </pre>
                {(s as { customer_phone?: string | null }).customer_phone && (
                  <a
                    href={`https://wa.me/${String((s as { customer_phone?: string }).customer_phone).replace(/[^0-9]/g, "")}?text=${encodeURIComponent(posReceiptText({
                      businessName: org.orgName ?? "YourBizz",
                      billNumber: (s as { bill_number?: string | null }).bill_number,
                      customerName: s.customer_name,
                      lines: s.items_json as { name: string; qty: number; price_paise: number; gst_rate?: number | null }[],
                      discountPaise: (s as { discount_paise?: number }).discount_paise ?? 0,
                      paymentMode: s.payment_mode,
                      date: String(s.created_at).slice(0, 10),
                    }))}`}
                    target="_blank" rel="noreferrer"
                    className="mt-2 inline-block rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white">
                    WhatsApp receipt
                  </a>
                )}
              </details>
              <details>
                <summary className="cursor-pointer rounded-lg border border-red-300 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700">Return</summary>
                <form action={createPosReturn} className="mt-2 grid gap-2 sm:grid-cols-2">
                  <input type="hidden" name="pos_sale_id" value={s.id} />
                  <select name="item_name" className={inputCls} aria-label="Item to return">
                    {(s.items_json as { name: string; qty: number }[]).map((i, idx) => (
                      <option key={idx} value={i.name}>{i.name} (sold ×{i.qty})</option>
                    ))}
                  </select>
                  <input name="qty" type="number" min={1} defaultValue={1} aria-label="Return qty" className={inputCls} />
                  <select name="payment_mode" className={inputCls} defaultValue="cash" aria-label="Refund mode">
                    <option value="cash">Refund cash</option>
                    <option value="upi">Refund UPI</option>
                    <option value="card">Refund card</option>
                    <option value="khata">Adjust khata</option>
                  </select>
                  <input name="reason" placeholder="Reason" aria-label="Return reason" className={inputCls} />
                  <button className="rounded-lg bg-red-600 px-3 py-2 text-xs font-semibold text-white sm:col-span-2">
                    Process return &amp; restock
                  </button>
                </form>
              </details>
            </span>
          </div>
        ))}
        {allSales.length === 0 && (
          <EmptyState icon="billing" title="No POS sales yet"
            sub="Bill your first item above — cash, UPI, card or khata. If billing errors, apply the latest migration first." />
        )}
      </Card>
      )}
    </div>
  );
}
