import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { Badge, Card, Field, inputCls, DoneErrorBanner } from "@/components/ui";
import { RecordFiles } from "@/components/record-files";
import { recordInvoicePayment } from "../../phase2-actions";
import { voidInvoice } from "../../suite-actions";
import { SubmitButton } from "@/components/submit-button";
import { inr, fmtDate } from "@/lib/utils";
import { resolvePlaceOfSupply, splitGst, GST_STATE_NAMES } from "@/lib/gst";
import { PrintButton } from "./print-button";

/**
 * Printable GST tax invoice. "Download PDF" uses the browser's
 * print-to-PDF with a print stylesheet that shows only the invoice.
 */
const LABELS: Record<string, Record<string, string>> = {
  en: { taxInvoice: "Tax Invoice", billedTo: "Billed to", description: "Description", qty: "Qty", rate: "Rate", amount: "Amount", subtotal: "Subtotal", total: "Total", paid: "Paid", issued: "Issued", due: "Due" },
  hi: { taxInvoice: "कर चालान", billedTo: "बिल किसे", description: "विवरण", qty: "मात्रा", rate: "दर", amount: "राशि", subtotal: "उप-योग", total: "कुल", paid: "भुगतान किया", issued: "जारी", due: "देय" },
  ta: { taxInvoice: "வரி விலைப்பட்டியல்", billedTo: "பில் செய்யப்பட்டவர்", description: "விவரம்", qty: "அளவு", rate: "விலை", amount: "தொகை", subtotal: "துணை மொத்தம்", total: "மொத்தம்", paid: "செலுத்தப்பட்டது", issued: "வழங்கப்பட்டது", due: "செலுத்த வேண்டியது" },
};

export default async function InvoicePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ lang?: string; done?: string; error?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const { id } = await params;
  const { lang, done, error } = await searchParams;
  const L = LABELS[lang ?? "en"] ?? LABELS.en;
  const supabase = await createClient();
  const [{ data: invoice }, { data: orgRow }, { data: payments }] = await Promise.all([
    supabase
      .from("invoices")
      .select("*, invoice_items(description, qty, unit_price_paise)")
      .eq("id", id)
      .eq("org_id", org.orgId)
      .maybeSingle(),
    supabase
      .from("organizations")
      .select("name, gstin, brand_color, logo_url, custom_brand_name")
      .eq("id", org.orgId)
      .maybeSingle(),
      supabase.from("invoice_payments").select("*").eq("invoice_id", id).eq("org_id", org.orgId).order("paid_on"),
  ]);
  if (!invoice) notFound();
  const items = (invoice.invoice_items ?? []) as unknown as {
    description: string; qty: number; unit_price_paise: number;
  }[];
  const paidPaise = (payments ?? []).reduce((sum, pay) => sum + pay.amount_paise, 0);
  const balancePaise = Math.max(0, invoice.total_paise - paidPaise);
  // Place of supply decides the tax heads (MASTER_AUDIT §2.3):
  // inter-state (buyer state != seller GSTIN state) is IGST for the
  // whole tax; intra-state splits CGST/SGST. Unknown states keep the
  // CGST/SGST display — never claim IGST on a guess.
  const pos = resolvePlaceOfSupply({
    sellerGstin: orgRow?.gstin,
    buyerGstin: (invoice as { customer_gstin?: string | null }).customer_gstin,
    buyerState: (invoice as { customer_state?: string | null }).customer_state,
  });
  const gst = splitGst(invoice.tax_paise, pos.interState);

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link href="/dashboard/books" className="text-sm font-medium text-indigo-600 hover:text-indigo-800">
          ← All invoices
        </Link>
        <div className="flex items-center gap-2">
          <Badge tone={invoice.status === "paid" ? "green" : "indigo"}>{invoice.status}</Badge>
          <span className="flex gap-1 text-xs font-semibold">
            <Link href={`/dashboard/books/${invoice.id}`} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 hover:bg-slate-50">EN</Link>
            <Link href={`/dashboard/books/${invoice.id}?lang=hi`} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 hover:bg-slate-50">हिंदी</Link>
            <Link href={`/dashboard/books/${invoice.id}?lang=ta`} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 hover:bg-slate-50">தமிழ்</Link>
          </span>
          <PrintButton />
        </div>
      </div>

      <div className="print:hidden"><DoneErrorBanner done={done} error={error} /></div>
      {invoice.status !== "paid" && invoice.status !== "cancelled" && (
        <Card className="p-5 print:hidden">
          <h2 className="font-semibold text-red-700">Void invoice</h2>
          <details className="mt-3">
            <summary className="cursor-pointer rounded-xl bg-red-600 px-4 py-2 text-center text-sm font-semibold text-white hover:bg-red-700">Void this invoice</summary>
            <form action={voidInvoice.bind(null, invoice.id)} className="mt-3">
              <p className="text-sm text-slate-600">Void invoice {invoice.number}? It stays on record as cancelled and cannot be paid. Paid invoices cannot be voided.</p>
              <button className="mt-2 rounded-xl bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800">Yes, void invoice</button>
            </form>
          </details>
        </Card>
      )}
      <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-sm print:border-0 print:shadow-none">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-6">
          <div>
            {orgRow?.logo_url && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={orgRow.logo_url} alt="" className="mb-2 h-10 w-auto" />
            )}
            <p className="text-2xl font-extrabold tracking-tight" style={{ color: orgRow?.brand_color ?? "#0f172a" }}>
              {orgRow?.custom_brand_name ?? orgRow?.name ?? org.orgName}
            </p>
            {orgRow?.gstin && (
              <p className="mt-1 text-sm text-slate-500">GSTIN: {orgRow.gstin}</p>
            )}
          </div>
          <div className="text-right">
            <p className="text-lg font-bold uppercase tracking-wide text-slate-900">{L.taxInvoice}</p>
            <p className="mt-1 text-sm text-slate-600">{invoice.number}</p>
            <p className="text-sm text-slate-500">{L.issued} {fmtDate(invoice.issue_date)}</p>
            {invoice.due_date && (
              <p className="text-sm text-slate-500">{L.due} {fmtDate(invoice.due_date)}</p>
            )}
          </div>
        </div>

        <div className="py-6">
          <p className="text-xs font-bold uppercase tracking-widest text-slate-400">{L.billedTo}</p>
          <p className="mt-1 font-semibold text-slate-900">{invoice.customer_name}</p>
          {invoice.customer_email && (
            <p className="text-sm text-slate-500">{invoice.customer_email}</p>
          )}
          {(invoice as { customer_gstin?: string | null }).customer_gstin && (
            <p className="text-sm text-slate-500">
              GSTIN: {(invoice as { customer_gstin?: string }).customer_gstin}
              {(invoice as { customer_state?: string | null }).customer_state
                ? ` · ${(invoice as { customer_state?: string }).customer_state}` : ""}
            </p>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[480px] text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                <th className="py-3 pr-4">{L.description}</th>
                <th className="py-3 pr-4">{L.qty}</th>
                <th className="py-3 pr-4 text-right">{L.rate}</th>
                <th className="py-3 text-right">{L.amount}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item, idx) => (
                <tr key={idx} className="border-b border-slate-100">
                  <td className="py-3 pr-4 font-medium text-slate-900">{item.description}</td>
                  <td className="py-3 pr-4 text-slate-600">{item.qty}</td>
                  <td className="py-3 pr-4 text-right text-slate-600">{inr(item.unit_price_paise)}</td>
                  <td className="py-3 text-right font-semibold text-slate-900">
                    {inr(item.qty * item.unit_price_paise)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="ml-auto mt-6 w-full max-w-xs space-y-2 text-sm">
          <p className="flex justify-between text-slate-600">
            <span>{L.subtotal}</span><span>{inr(invoice.subtotal_paise)}</span>
          </p>
          {pos.interState ? (
            <p className="flex justify-between text-slate-600">
              <span>IGST ({invoice.tax_percent}%)</span><span>{inr(gst.igstPaise)}</span>
            </p>
          ) : (
            <>
              <p className="flex justify-between text-slate-600">
                <span>CGST ({invoice.tax_percent / 2}%)</span><span>{inr(gst.cgstPaise)}</span>
              </p>
              <p className="flex justify-between text-slate-600">
                <span>SGST ({invoice.tax_percent / 2}%)</span><span>{inr(gst.sgstPaise)}</span>
              </p>
            </>
          )}
          {pos.placeOfSupplyCode && (
            <p className="flex justify-between text-xs text-slate-400">
              <span>Place of supply</span>
              <span>{GST_STATE_NAMES[pos.placeOfSupplyCode]} ({pos.placeOfSupplyCode})</span>
            </p>
          )}
          <p className="flex justify-between border-t border-slate-200 pt-2 text-base font-extrabold text-slate-900">
            <span>{L.total}</span><span>{inr(invoice.total_paise)}</span>
          </p>
          {invoice.amount_paid_paise > 0 && (
            <p className="flex justify-between text-emerald-700">
              <span>{L.paid}</span><span>{inr(invoice.amount_paid_paise)}</span>
            </p>
          )}
        </div>

        {invoice.payment_link_url && invoice.status !== "paid" && (
          <div className="mt-8 flex flex-wrap items-center gap-5 rounded-xl bg-indigo-50 px-4 py-3 text-sm text-indigo-800">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`https://api.qrserver.com/v1/create-qr-code/?size=140x140&data=${encodeURIComponent(invoice.payment_link_url)}`}
              alt="Scan to pay (UPI / card)"
              width={140} height={140}
              className="rounded-lg bg-white p-1"
            />
            <p>
              <b>Scan to pay</b> {inr(balancePaise)} via UPI/card, or open:{" "}
              <a href={invoice.payment_link_url} target="_blank" rel="noreferrer" className="font-semibold underline">
                payment link
              </a>
            </p>
          </div>
        )}
        <p className="mt-8 text-xs text-slate-400">
          Generated with YourBizz · This is a computer-generated invoice.
        </p>
      </div>

      <Card className="p-5 print:hidden">
        <h2 className="font-semibold text-slate-900">Payments & receipts</h2>
        <p className="mt-1 text-sm text-slate-500">
          Paid {inr(paidPaise)} of {inr(invoice.total_paise)}
          {balancePaise > 0 ? ` · balance ${inr(balancePaise)}` : " · fully paid ✓"}
        </p>
        {(payments ?? []).length > 0 && (
          <ul className="mt-3 space-y-2 text-sm">
            {(payments ?? []).map((pay) => (
              <li key={pay.id} className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-2.5">
                <span>{fmtDate(pay.paid_on)} · <span className="capitalize">{pay.method}</span>{pay.reference ? ` · ${pay.reference}` : ""}</span>
                <b>{inr(pay.amount_paise)}</b>
              </li>
            ))}
          </ul>
        )}
        {balancePaise > 0 && (
          <form action={recordInvoicePayment} className="mt-4 grid gap-3 sm:grid-cols-4">
            <input type="hidden" name="invoice_id" value={invoice.id} />
            <Field label="Amount (₹)">
              <input name="amount_rupees" type="number" min={1} step="0.01" required defaultValue={balancePaise / 100} className={inputCls} />
            </Field>
            <Field label="Method">
              <select name="method" className={inputCls} defaultValue="upi">
                <option value="upi">UPI</option>
                <option value="bank">Bank transfer</option>
                <option value="cash">Cash</option>
                <option value="card">Card</option>
                <option value="other">Other</option>
              </select>
            </Field>
            <Field label="Reference"><input name="reference" placeholder="UTR / txn id" className={inputCls} /></Field>
            <div className="flex items-end">
              <SubmitButton pendingText="Recording…" className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">
                Record payment
              </SubmitButton>
            </div>
          </form>
        )}
        <a href={`/api/export?entity=statement&customer=${encodeURIComponent(invoice.customer_name)}`} className="mt-4 inline-block text-sm font-semibold text-indigo-700 hover:underline">
          Download customer statement (CSV) →
        </a>
      </Card>

      <RecordFiles orgId={org.orgId} relatedType="invoice" relatedId={invoice.id} back={`/dashboard/books/${invoice.id}`} />
    </div>
  );
}