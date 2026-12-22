import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { Card, Badge, Btn, DoneErrorBanner } from "@/components/ui";
import { fmtDate, inr } from "@/lib/utils";
import { updateQuoteStatus, deleteQuote } from "../../actions";
import { convertQuoteToInvoice } from "../../suite-actions";
import { SubmitButton } from "@/components/submit-button";

export default async function QuoteDetailPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ done?: string; error?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const { id } = await params;
  const query = await searchParams;
  const supabase = await createClient();
  const { data: quote } = await supabase
    .from("quotes")
    .select("*, deals(title), accounts(name), contacts(first_name, last_name, email), quote_items(*, products(name))")
    .eq("id", id)
    .eq("org_id", org.orgId)
    .single();
  if (!quote) notFound();
  const items = (quote.quote_items as unknown as { id: string; description: string; qty: number; unit_price_paise: number; products: { name: string } | null }[]);
  const gross = items.reduce((s, i) => s + i.qty * i.unit_price_paise, 0);
  const discountPercent = Math.min(90, Math.max(0,
    Number((quote as { discount_percent?: number }).discount_percent ?? 0) || 0));
  const total = Math.round(gross * (1 - discountPercent / 100));

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/dashboard/quotes" className="text-sm font-medium text-indigo-600 hover:text-indigo-800">← All quotes</Link>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
            Quote for {(quote.accounts as unknown as { name: string } | null)?.name ?? (quote.deals as unknown as { title: string } | null)?.title ?? "—"}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {(quote.contacts as unknown as { first_name: string; last_name: string; email: string } | null)
              ? `${(quote.contacts as unknown as { first_name: string; last_name: string }).first_name} ${(quote.contacts as unknown as { first_name: string; last_name: string }).last_name} · `
              : ""}
            Valid until {quote.valid_until ? fmtDate(quote.valid_until) : "—"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={quote.status === "accepted" ? "green" : quote.status === "sent" ? "indigo" : quote.status === "rejected" ? "red" : "slate"}>{quote.status}</Badge>
          <form action={convertQuoteToInvoice.bind(null, quote.id)}>
            <SubmitButton
              pendingText="Creating invoice…"
              className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm shadow-emerald-600/30 hover:bg-emerald-700"
            >
              Convert to invoice →
            </SubmitButton>
          </form>
        </div>
      </div>

      <DoneErrorBanner done={query.done} error={query.error} />
      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <th className="px-5 py-3">Item</th>
              <th className="px-5 py-3">Qty</th>
              <th className="px-5 py-3">Unit price</th>
              <th className="px-5 py-3 text-right">Amount</th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.id} className="border-b border-slate-100 last:border-0">
                <td className="px-5 py-3 font-medium text-slate-900">{i.description}</td>
                <td className="px-5 py-3 text-slate-600">{i.qty}</td>
                <td className="px-5 py-3 text-slate-600">{inr(i.unit_price_paise)}</td>
                <td className="px-5 py-3 text-right font-semibold text-slate-900">{inr(i.qty * i.unit_price_paise)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
        {discountPercent > 0 && (
          <div className="flex items-center justify-between px-5 py-2 text-sm text-slate-600">
            <span>Subtotal</span><span>{inr(gross)}</span>
          </div>
        )}
        {discountPercent > 0 && (
          <div className="flex items-center justify-between px-5 py-2 text-sm font-medium text-emerald-700">
            <span>Discount ({discountPercent}%)</span><span>−{inr(gross - total)}</span>
          </div>
        )}
        <div className="flex items-center justify-between bg-slate-50 px-5 py-4">
          <span className="text-sm font-medium text-slate-600">Total</span>
          <span className="text-xl font-extrabold text-slate-900">{inr(total)}</span>
        </div>
      </Card>

      {quote.notes && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Notes</h2>
          <p className="mt-2 text-sm text-slate-600">{quote.notes}</p>
        </Card>
      )}

      <Card className="p-5">
        <h2 className="font-semibold text-red-700">Danger zone</h2>
        <details className="mt-3">
          <summary className="cursor-pointer rounded-xl bg-red-600 px-4 py-2 text-center text-sm font-semibold text-white hover:bg-red-700">Delete quote</summary>
          <form action={deleteQuote.bind(null, quote.id)} className="mt-3">
            <p className="text-sm text-slate-600">Are you sure? This permanently deletes this quote and its line items. Any invoice already created from it stays.</p>
            <button className="mt-2 rounded-xl bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800">Yes, delete quote</button>
          </form>
        </details>
      </Card>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Change status</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          {(["draft", "sent", "accepted", "rejected", "expired"] as const).map((s) => (
            <form key={s} action={updateQuoteStatus.bind(null, quote.id, s)}>
              <button className={`rounded-xl px-4 py-2 text-sm font-semibold transition ${quote.status === s ? "bg-indigo-600 text-white" : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"}`}>
                {s}
              </button>
            </form>
          ))}
        </div>
      </Card>
    </div>
  );
}
