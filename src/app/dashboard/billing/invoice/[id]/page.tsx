import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import {
  planById, subscriptionGstBreakup, SUBSCRIPTION_GST_PERCENT,
} from "@/lib/plans";
import { Card, PageHeader } from "@/components/ui";
import { fmtDate, inr } from "@/lib/utils";

/**
 * Subscription tax invoice (P0 §2.11) — generated from the payments
 * ledger row, workspace-scoped, owner/admin only (same gate as
 * Billing). The GST split is derived from the plan price list, not
 * back-solved from whatever was charged: a legacy payment that does
 * not match a GST-inclusive charge is labelled as such instead of
 * inventing a tax breakup. Seller GSTIN comes from YOURBIZZ_GSTIN;
 * until ram sets it, the invoice says so plainly.
 */
export default async function SubscriptionTaxInvoicePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  if (!["owner", "admin"].includes(org.role)) redirect("/dashboard");
  const supabase = await createClient();
  const { data: payment } = await supabase
    .from("payments")
    .select("id, plan, amount_paise, currency, razorpay_payment_id, status, created_at")
    .eq("id", id)
    .eq("org_id", org.orgId)
    .maybeSingle();
  if (!payment) redirect("/dashboard/billing?error=" + encodeURIComponent(
    "Payment not found in this workspace — no tax invoice to show."));
  const { data: orgRow } = await supabase
    .from("organizations")
    .select("name, gstin")
    .eq("id", org.orgId)
    .maybeSingle()
    .then((r) => r, () => ({ data: null }));

  const plan = planById(payment!.plan);
  const breakup = subscriptionGstBreakup(payment!.plan, payment!.amount_paise);
  const sellerName = process.env.YOURBIZZ_LEGAL_NAME?.trim() || "YourBizz";
  const sellerGstin = process.env.YOURBIZZ_GSTIN?.trim() || null;
  const invoiceNumber =
    `YB-${String(payment!.created_at).slice(0, 7).replace("-", "")}-` +
    String(payment!.id).slice(0, 8).toUpperCase();

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader
        title="Tax invoice"
        sub="Subscription payment invoice — use your browser's Print to save a PDF copy."
        action={
          <Link href="/dashboard/billing" className="text-sm font-semibold text-indigo-600 hover:underline">
            ← Back to Billing
          </Link>
        }
      />
      <Card className="p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-lg font-extrabold text-slate-900">{sellerName}</p>
            <p className="text-sm text-slate-500">
              {sellerGstin
                ? `GSTIN: ${sellerGstin}`
                : "Seller GSTIN not configured yet (set YOURBIZZ_GSTIN) — ask support if you need it for input credit."}
            </p>
          </div>
          <div className="text-right text-sm">
            <p className="font-semibold text-slate-900">Invoice {invoiceNumber}</p>
            <p className="text-slate-500">{fmtDate(payment!.created_at)}</p>
            <p className="text-slate-500">Payment {payment!.razorpay_payment_id}</p>
          </div>
        </div>

        <div className="mt-6 border-t border-slate-100 pt-4 text-sm">
          <p className="text-slate-500">Billed to</p>
          <p className="font-semibold text-slate-900">{orgRow?.name ?? org.orgName}</p>
          {(orgRow as { gstin?: string | null } | null)?.gstin && (
            <p className="text-slate-500">
              GSTIN: {(orgRow as { gstin?: string | null }).gstin}
            </p>
          )}
        </div>

        <table className="mt-6 w-full text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="py-2 font-medium">Description</th>
              <th className="py-2 text-right font-medium">Amount</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-slate-100">
              <td className="py-3 text-slate-900">
                YourBizz {plan.name} plan —{" "}
                {breakup?.interval === "annual" ? "annual (12 months)" : "monthly"} subscription
              </td>
              <td className="py-3 text-right font-medium text-slate-900">
                {inr(breakup?.basePaise ?? payment!.amount_paise)}
              </td>
            </tr>
            {breakup ? (
              <tr className="border-b border-slate-100">
                <td className="py-3 text-slate-600">
                  GST @ {SUBSCRIPTION_GST_PERCENT}%
                </td>
                <td className="py-3 text-right text-slate-900">
                  {inr(breakup.gstPaise)}
                </td>
              </tr>
            ) : (
              <tr className="border-b border-slate-100">
                <td className="py-3 text-amber-700" colSpan={2}>
                  This payment predates GST-inclusive charging, so no GST
                  breakup is shown — the amount charged was the plan price
                  only. New payments include GST and itemise it here.
                </td>
              </tr>
            )}
            <tr>
              <td className="py-3 font-bold text-slate-900">Total paid</td>
              <td className="py-3 text-right font-bold text-slate-900">
                {inr(payment!.amount_paise)}
              </td>
            </tr>
          </tbody>
        </table>
        <p className="mt-4 text-xs text-slate-400">
          Status: {payment!.status} · Currency: {payment!.currency}
        </p>
      </Card>
    </div>
  );
}
