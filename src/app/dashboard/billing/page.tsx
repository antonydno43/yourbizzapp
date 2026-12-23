import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { monthlyChargePaise, PLANS, planById, trialDaysLeft } from "@/lib/plans";
import { PageHeader, Card, Badge, DoneErrorBanner } from "@/components/ui";
import { Icon } from "@/components/icons";
import { fmtDate, inr } from "@/lib/utils";
import { CheckoutButton, SubscribeButton } from "./checkout";
import { cancelSubscription } from "../growth-actions";
import { SubmitButton } from "@/components/submit-button";
import { ensureReferralCode } from "../phase2-actions";
import { redeemTrialCoupon, recordAffiliatePayout } from "../batch2-actions";
import { submitExitSurvey } from "../batch3-actions";
import { Field, inputCls } from "@/components/ui";

export default async function BillingPage({
  searchParams,
}: {
  searchParams: Promise<{ upgraded?: string; done?: string; error?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const params = await searchParams;
  if (!["owner", "admin"].includes(org.role)) redirect("/dashboard");
  const supabase = await createClient();
  const [{ data: sub }, { count: memberCount }, { count: leadCount }, { count: contactCount }, { count: workflowCount }, { data: payments }] =
    await Promise.all([
      supabase.from("subscriptions").select("*").eq("org_id", org.orgId).maybeSingle(),
      supabase.from("organization_members").select("id", { count: "exact", head: true }).eq("org_id", org.orgId),
      supabase.from("leads").select("id", { count: "exact", head: true }).eq("org_id", org.orgId),
      supabase.from("contacts").select("id", { count: "exact", head: true }).eq("org_id", org.orgId),
      supabase.from("workflows").select("id", { count: "exact", head: true }).eq("org_id", org.orgId),
      supabase.from("payments").select("*").eq("org_id", org.orgId)
        .order("created_at", { ascending: false }).limit(10),
    ]);
  const [{ data: orgRow }, { count: referralCount }] = await Promise.all([
    supabase.from("organizations").select("referral_code").eq("id", org.orgId).maybeSingle(),
    supabase.from("referrals").select("id", { count: "exact", head: true }).eq("org_id", org.orgId),
  ]);
  const { data: affiliatePayouts } = await supabase.from("affiliate_payouts")
    .select("id, amount_paise, status, note, created_at")
    .eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(30)
    .then((r) => r, () => ({ data: null }));
  const referralCode = orgRow?.referral_code ?? null;
  const appUrl = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "");

  const currentPlan = planById(org.plan);
  const effective = planById(org.effectivePlan);
  const trialLeft = org.plan === "free" ? trialDaysLeft(org.trialEndsAt) : 0;
  const records = (leadCount ?? 0) + (contactCount ?? 0);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="Billing"
        sub={`Current plan: ${currentPlan.name} · Status: ${sub?.status ?? (trialLeft > 0 ? "trialing" : "active")}${
          sub?.current_period_end ? ` · Renews ${fmtDate(sub.current_period_end)}` : ""
        }`}
      />
      <DoneErrorBanner done={params.done} error={params.error} />
      {params.upgraded && (
        <Card className="border-emerald-200 bg-emerald-50 p-5">
          <p className="font-semibold text-emerald-800">Welcome to your new plan!</p>
          <p className="mt-1 text-sm text-emerald-700">
            Payment verified and your workspace plan is active for the next 30 days.
          </p>
        </Card>
      )}
      {trialLeft > 0 && (
        <Card className="border-indigo-200 bg-indigo-50 p-5">
          <p className="font-semibold text-indigo-900">
            Growth trial — {trialLeft} day{trialLeft === 1 ? "" : "s"} left
          </p>
          <p className="mt-1 text-sm text-indigo-700">
            Every app is unlocked during the trial. Pick a plan below before it ends
            to keep your limits; your data stays either way.
          </p>
        </Card>
      )}

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Usage on {effective.name}</h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {[
            { label: "Team members", used: memberCount ?? 0, limit: effective.seats },
            { label: "Records (leads + contacts)", used: records, limit: effective.records },
            { label: "Workflows", used: workflowCount ?? 0, limit: effective.workflows },
          ].map((u) => (
            <div key={u.label}>
              <div className="flex justify-between text-sm">
                <span className="text-slate-600">{u.label}</span>
                <span className="font-semibold text-slate-900">
                  {u.used.toLocaleString("en-IN")} / {u.limit.toLocaleString("en-IN")}
                </span>
              </div>
              <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-100">
                <div
                  className={`h-full rounded-full ${u.used >= u.limit ? "bg-rose-500" : u.used >= u.limit * 0.8 ? "bg-amber-500" : "bg-gradient-to-r from-indigo-500 to-cyan-400"}`}
                  style={{ width: `${Math.min(100, Math.max(2, (u.used / u.limit) * 100))}%` }}
                />
              </div>
              {u.used >= u.limit ? (
                <p className="mt-1.5 text-xs font-semibold text-rose-600">
                  Limit reached — upgrade below to keep growing.
                </p>
              ) : u.used >= u.limit * 0.8 ? (
                <p className="mt-1.5 text-xs font-semibold text-amber-600">
                  {Math.round((u.used / u.limit) * 100)}% used — consider upgrading soon.
                </p>
              ) : null}
            </div>
          ))}
        </div>
      </Card>

      <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
        {PLANS.map((p) => {
          const current = org.plan === p.id;
          return (
            <Card key={p.id} className={`flex flex-col p-6 ${current ? "border-indigo-600 ring-2 ring-indigo-600/20" : ""}`}>
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-bold text-slate-900">{p.name}</h3>
                {current && <Badge tone="indigo">Current</Badge>}
                {!current && p.id === "growth" && <Badge tone="green">Popular</Badge>}
              </div>
              <p className="mt-1 text-xs text-slate-500">{p.tagline}</p>
              <p className="mt-4">
                <span className="text-4xl font-extrabold text-slate-900">{p.priceLabel}</span>{" "}
                <span className="text-sm text-slate-500">{p.per}</span>
              </p>
              {p.pricePaise > 0 && (
                <p className="mt-1 text-xs text-slate-400">
                  + 18% GST — {inr(monthlyChargePaise(p))}/month charged in total
                </p>
              )}
              <ul className="mt-6 flex-1 space-y-2.5 text-sm text-slate-600">
                {p.features.map((f) => (
                  <li key={f} className="flex items-start gap-2">
                    <Icon name="check" className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" /> {f}
                  </li>
                ))}
              </ul>
              <div className="mt-7">
                {current ? (
                  <p className="rounded-xl bg-slate-100 py-3 text-center text-sm font-semibold text-slate-500">
                    You are on this plan
                  </p>
                ) : p.id === "free" ? (
                  <p className="rounded-xl border border-slate-300 py-3 text-center text-sm font-semibold text-slate-500">
                    Downgrade via support
                  </p>
                ) : (
                  <div className="space-y-2">
                    <SubscribeButton plan={p.id} label={`Subscribe to ${p.name} · monthly`} />
                    <CheckoutButton plan={p.id} label="Or pay once for 30 days" />
                    <CheckoutButton plan={p.id} interval="annual" label={`Annual: 12 months for the price of 10`} />
                  </div>
                )}
              </div>
            </Card>
          );
        })}
      </div>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Refer & earn</h2>
        <p className="mt-1 text-sm text-slate-500">
          Share YourBizz with another business. When they become a paying
          customer, both workspaces get a free month of Growth.
        </p>
        {referralCode ? (
          <p className="mt-3 rounded-xl bg-slate-50 px-4 py-3 font-mono text-sm">
            {appUrl}/signup?ref={referralCode}
          </p>
        ) : (
          <form action={ensureReferralCode} className="mt-3">
            <SubmitButton pendingText="Creating…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Get my referral link
            </SubmitButton>
          </form>
        )}
        <p className="mt-2 text-xs text-slate-400">{referralCount} referral{referralCount === 1 ? "" : "s"} so far.</p>
      </Card>

      {(payments ?? []).length > 0 && (
        <Card className="overflow-hidden">
          <h2 className="border-b border-slate-100 px-5 py-4 font-semibold text-slate-900">Payment history</h2>
          <div className="divide-y divide-slate-100">
            {(payments ?? []).map((pay) => (
              <div key={pay.id} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
                <span className="min-w-0 flex-1 truncate font-medium capitalize text-slate-900">
                  {pay.plan} plan · {fmtDate(pay.created_at)}
                </span>
                <span className="font-semibold text-slate-900">{inr(pay.amount_paise)}</span>
                <Badge tone="green">{pay.status}</Badge>
                <a
                  href={`/dashboard/billing/invoice/${pay.id}`}
                  className="text-sm font-semibold text-indigo-600 hover:underline"
                >
                  Tax invoice
                </a>
              </div>
            ))}
          </div>
        </Card>
      )}


      {sub?.razorpay_subscription_id && sub.status === "active" && !sub.cancel_at_period_end && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Recurring subscription</h2>
          <p className="mt-1 text-sm text-slate-600">
            Auto-renews monthly{sub.current_period_end ? ` · next renewal ${fmtDate(sub.current_period_end)}` : ""}.
            Cancel anytime — the plan stays active until the period ends.
          </p>
          <form action={cancelSubscription} className="mt-3">
            <SubmitButton pendingText="Cancelling…" className="rounded-xl border border-red-200 bg-white px-4 py-2.5 text-sm font-semibold text-red-700 hover:bg-red-50">
              Cancel subscription
            </SubmitButton>
          </form>
        </Card>
      )}

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">How billing works</h2>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          Checkout runs on Razorpay (UPI, cards, net-banking). Subscriptions auto-renew
          monthly; one-time payments apply the plan for 30 days. Amounts are verified
          server-side, recorded in a payments ledger, and the Razorpay webhook
          re-applies the same state idempotently, so a missed redirect can never
          leave a paying customer on the free plan. See our <a href="/refund" className="font-medium text-indigo-600">refund policy</a>.
        </p>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Trial extension coupon</h2>
          <p className="mt-1 text-sm text-slate-500">
            Got a coupon from our team? Redeem it to extend your Growth trial.
          </p>
          <form action={redeemTrialCoupon} className="mt-4 flex gap-2">
            <input name="code" required placeholder="YOURBIZZ7" aria-label="Coupon code"
              className={inputCls} />
            <button className="shrink-0 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Redeem
            </button>
          </form>
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Referral earnings ledger</h2>
          <p className="mt-1 text-sm text-slate-500">
            Record referral commissions owed and paid.
          </p>
          <form action={recordAffiliatePayout} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Amount (₹)"><input name="amount_rupees" type="number" min={1} step="0.01" required className={inputCls} /></Field>
            <Field label="Status">
              <select name="status" className={inputCls} defaultValue="pending">
                <option value="pending">Pending</option>
                <option value="paid">Paid</option>
              </select>
            </Field>
            <Field label="Note"><input name="note" placeholder="Referral: Acme Traders" className={inputCls} /></Field>
            <div className="flex items-end">
              <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">
                Record
              </button>
            </div>
          </form>
          {(affiliatePayouts ?? []).length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">No referral payouts recorded yet.</p>
          ) : (
            <>
              <p className="mt-3 text-sm text-slate-600">
                Pending{" "}
                <b>{inr((affiliatePayouts ?? []).filter((p) => p.status === "pending")
                  .reduce((s, p) => s + p.amount_paise, 0))}</b>
                {" "}· Paid{" "}
                <b>{inr((affiliatePayouts ?? []).filter((p) => p.status === "paid")
                  .reduce((s, p) => s + p.amount_paise, 0))}</b>
              </p>
              <ul className="mt-2 divide-y divide-slate-100 text-sm">
                {(affiliatePayouts ?? []).map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-2 py-2.5">
                    <span className="min-w-0 flex-1 text-slate-700">
                      {p.note ?? "Referral payout"} · {fmtDate(p.created_at)}
                    </span>
                    <b className="text-slate-900">{inr(p.amount_paise)}</b>
                    <Badge tone={p.status === "paid" ? "green" : "amber"}>{p.status}</Badge>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
      </div>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Thinking of leaving?</h2>
        <p className="mt-1 text-sm text-slate-500">
          Tell us why — we will reach out with a save offer (discount, training,
          or a plan that fits better) before anything changes.
        </p>
        <form action={submitExitSurvey} className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field label="Main reason">
            <select name="reason" className={inputCls} defaultValue="price">
              <option value="price">Too expensive</option>
              <option value="missing_feature">Missing a feature</option>
              <option value="hard_to_use">Hard to use</option>
              <option value="switched">Switched to another tool</option>
              <option value="business_closed">Business closed/paused</option>
              <option value="other">Other</option>
            </select>
          </Field>
          <Field label="Anything else?"><input name="comment" className={inputCls} /></Field>
          <div className="sm:col-span-2">
            <button className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              Send feedback
            </button>
          </div>
        </form>
      </Card>
    </div>
  );
}