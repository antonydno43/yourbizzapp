import crypto from "crypto";
import { redirect } from "next/navigation";
import { createServiceClient } from "@/lib/supabase/server";
import { formatMoney, fmtDate } from "@/lib/utils";
import { computeQuoteTotals } from "@/lib/integration/quote-totals";
import { createInvoiceFromQuote } from "@/lib/integration/quote-invoice";

export const dynamic = "force-dynamic";
export const metadata = { title: "Quote — YourBizz" };

interface QuoteRow {
  id: string;
  org_id: string;
  status: string;
  valid_until: string | null;
  customer_name: string | null;
  customer_email: string | null;
  total_paise: number;
  discount_percent?: number;
  quote_items: { description: string; qty: number; unit_price_paise: number }[] | null;
}

const QUOTE_SELECT =
  "id, org_id, status, valid_until, customer_name, customer_email, total_paise, discount_percent, quote_items(description, qty, unit_price_paise)";

async function acceptQuote(token: string) {
  "use server";
  const svc = await createServiceClient().catch(() => null);
  if (!svc) redirect(`/quote/${token}?error=unavailable`);
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  const { data } = await svc.from("quotes")
    .select(QUOTE_SELECT)
    .eq("accept_token_hash", hash).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const quote = data as unknown as QuoteRow | null;
  if (!quote) redirect(`/quote/${token}?error=invalid`);
  if (quote!.status === "accepted") redirect(`/quote/${token}?accepted=1`);
  if (quote!.valid_until && new Date(quote!.valid_until).getTime() < Date.now()) {
    await svc.from("quotes").update({ status: "expired" }).eq("id", quote!.id);
    redirect(`/quote/${token}?error=expired`);
  }
  // ONE quote→invoice path (P0): the same service manual convert and
  // sales-order invoicing use — items, discount, GST, account/contact
  // links, idempotent per quote. It also marks the quote accepted and
  // re-syncs total_paise to the computed total. If it fails (e.g. a
  // legacy quote with no line items) nothing is marked accepted and
  // the customer sees an honest error instead of a fake success.
  let invoice: { invoiceId: string; number: string; totalPaise: number };
  try {
    invoice = await createInvoiceFromQuote(svc, {
      orgId: quote!.org_id,
      userId: null,
      quoteId: quote!.id,
      status: "sent",
    });
  } catch {
    redirect(`/quote/${token}?error=invoice_failed`);
  }
  await svc.from("quotes")
    .update({ accepted_at: new Date().toISOString() })
    .eq("id", quote!.id)
    .then(() => undefined, () => undefined);
  // Same quote.accepted event the dashboard status change emits.
  const { emitAndProcess } = await import("@/lib/integration/events");
  await emitAndProcess(svc, {
    orgId: quote!.org_id,
    eventType: "quote.accepted",
    aggregateType: "quote",
    aggregateId: quote!.id,
    idempotencyKey: `quote-accepted:${quote!.id}`,
    payload: {
      invoice_id: invoice!.invoiceId,
      invoice_number: invoice!.number,
      total_paise: invoice!.totalPaise,
      via: "acceptance_link",
    },
  }).catch(() => undefined);
  redirect(`/quote/${token}?accepted=1`);
}

export default async function QuoteAcceptPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ accepted?: string; error?: string }>;
}) {
  const { token } = await params;
  const query = await searchParams;
  let quote: QuoteRow | null = null;
  let orgName = "YourBizz";
  let currency = "INR";
  try {
    const svc = await createServiceClient();
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    const { data } = await svc.from("quotes")
      .select(QUOTE_SELECT)
      .eq("accept_token_hash", hash).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    quote = data as unknown as QuoteRow | null;
    if (quote) {
      const { data: orgRow } = await svc.from("organizations")
        .select("name, custom_brand_name, currency").eq("id", quote.org_id).maybeSingle();
      orgName = orgRow?.custom_brand_name ?? orgRow?.name ?? orgName;
      currency = orgRow?.currency ?? "INR";
    }
  } catch { /* invalid below */ }

  const items = quote?.quote_items ?? [];
  // Displayed total is computed from line items, exactly what
  // acceptance will invoice. Legacy item-less quotes fall back to the
  // stored total for display only; accepting one fails honestly.
  const totals = items.length
    ? computeQuoteTotals(items, quote?.discount_percent)
    : null;
  const displayTotal = totals?.totalPaise ?? quote?.total_paise ?? 0;

  return (
    <main className="flex min-h-full items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-8 shadow-xl shadow-slate-900/5">
        {!quote ? (
          <div className="text-center">
            <h1 className="text-xl font-bold text-slate-900">This quote link is invalid</h1>
            <p className="mt-2 text-sm text-slate-500">Ask the business for a fresh link.</p>
          </div>
        ) : query.accepted || quote.status === "accepted" ? (
          <div className="text-center">
            <p className="text-3xl text-emerald-600">✓</p>
            <h1 className="mt-2 text-xl font-bold text-slate-900">Quote accepted</h1>
            <p className="mt-2 text-sm text-slate-500">
              Thank you! {orgName} will take it from here — your invoice is on its way.
            </p>
          </div>
        ) : query.error === "expired" ? (
          <div className="text-center">
            <h1 className="text-xl font-bold text-slate-900">This quote has expired</h1>
            <p className="mt-2 text-sm text-slate-500">Contact {orgName} for an updated quote.</p>
          </div>
        ) : (
          <>
            <p className="text-xs font-bold uppercase tracking-widest text-indigo-600">{orgName}</p>
            <h1 className="mt-1 text-2xl font-extrabold text-slate-900">
              Quote{quote.customer_name ? ` for ${quote.customer_name}` : ""}
            </h1>
            {query.error === "invoice_failed" && (
              <p role="alert" className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">
                We could not create your invoice from this quote, so nothing was
                accepted. Please contact {orgName} for a fresh quote link.
              </p>
            )}
            {items.length > 0 && (
              <ul className="mt-4 divide-y divide-slate-100 text-sm">
                {items.map((i, idx) => (
                  <li key={idx} className="flex items-center justify-between gap-3 py-2">
                    <span className="min-w-0 truncate text-slate-700">
                      {i.description} <span className="text-slate-400">× {i.qty}</span>
                    </span>
                    <span className="shrink-0 font-medium text-slate-900">
                      {formatMoney(i.qty * i.unit_price_paise, currency)}
                    </span>
                  </li>
                ))}
                {totals && totals.discountPercent > 0 && (
                  <li className="flex items-center justify-between gap-3 py-2 text-emerald-700">
                    <span>Discount {totals.discountPercent}%</span>
                    <span>−{formatMoney(totals.grossSubtotalPaise - totals.subtotalPaise, currency)}</span>
                  </li>
                )}
                {totals && (
                  <li className="flex items-center justify-between gap-3 py-2 text-slate-500">
                    <span>GST {totals.taxPercent}%</span>
                    <span>{formatMoney(totals.taxPaise, currency)}</span>
                  </li>
                )}
              </ul>
            )}
            <p className="mt-4 text-4xl font-extrabold text-slate-900">{formatMoney(displayTotal, currency)}</p>
            <p className="mt-1 text-sm text-slate-500">
              Including GST{quote.valid_until ? ` · valid until ${fmtDate(quote.valid_until)}` : ""}
            </p>
            <form action={acceptQuote.bind(null, token)} className="mt-6">
              <button className="w-full rounded-xl bg-emerald-600 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700">
                Accept quote
              </button>
            </form>
            <p className="mt-3 text-center text-xs text-slate-400">
              Accepting creates your invoice automatically. No payment taken now.
            </p>
          </>
        )}
      </div>
    </main>
  );
}
