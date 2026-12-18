import crypto from "crypto";
import { redirect } from "next/navigation";
import { createServiceClient } from "@/lib/supabase/server";
import { formatMoney, fmtDate } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const metadata = { title: "Quote — YourBizz" };

async function acceptQuote(token: string) {
  "use server";
  const svc = await createServiceClient().catch(() => null);
  if (!svc) redirect(`/quote/${token}?error=unavailable`);
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  const { data: quote } = await svc.from("quotes")
    .select("id, org_id, status, valid_until, customer_name, customer_email, total_paise")
    .eq("accept_token_hash", hash).maybeSingle();
  if (!quote) redirect(`/quote/${token}?error=invalid`);
  if (quote.status === "accepted") redirect(`/quote/${token}?accepted=1`);
  if (quote.valid_until && new Date(quote.valid_until).getTime() < Date.now()) {
    await svc.from("quotes").update({ status: "expired" }).eq("id", quote.id);
    redirect(`/quote/${token}?error=expired`);
  }
  await svc.from("quotes")
    .update({ status: "accepted", accepted_at: new Date().toISOString() })
    .eq("id", quote.id);
  // Accepted quote becomes an invoice automatically (existing Books flow).
  if (quote.total_paise > 0) {
    const { count } = await svc.from("invoices")
      .select("id", { count: "exact", head: true }).eq("org_id", quote.org_id);
    const tax = Math.round(quote.total_paise * 18 / 118);
    await svc.from("invoices").insert({
      org_id: quote.org_id,
      quote_id: quote.id,
      number: `INV-${String((count ?? 0) + 1).padStart(4, "0")}`,
      customer_name: quote.customer_name ?? "Customer",
      customer_email: quote.customer_email,
      status: "sent",
      subtotal_paise: quote.total_paise - tax,
      tax_percent: 18,
      tax_paise: tax,
      total_paise: quote.total_paise,
      due_date: new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10),
    }).then(() => undefined, () => undefined);
  }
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
  let quote: {
    status: string; valid_until: string | null; customer_name: string | null;
    total_paise: number; org_id: string;
  } | null = null;
  let orgName = "YourBizz";
  let currency = "INR";
  try {
    const svc = await createServiceClient();
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    const { data } = await svc.from("quotes")
      .select("status, valid_until, customer_name, total_paise, org_id")
      .eq("accept_token_hash", hash).maybeSingle();
    quote = data;
    if (quote) {
      const { data: orgRow } = await svc.from("organizations")
        .select("name, custom_brand_name, currency").eq("id", quote.org_id).maybeSingle();
      orgName = orgRow?.custom_brand_name ?? orgRow?.name ?? orgName;
      currency = orgRow?.currency ?? "INR";
    }
  } catch { /* invalid below */ }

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
            <p className="mt-4 text-4xl font-extrabold text-slate-900">{formatMoney(quote.total_paise, currency)}</p>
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
