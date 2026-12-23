import { NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { isPaidPlanId, monthlyChargePaise, planById } from "@/lib/plans";
import { rateLimitRequest } from "@/lib/rate-limit";

/**
 * Start a recurring Razorpay subscription for the workspace plan.
 * Creates (or reuses) a monthly Razorpay plan at the exact price
 * from lib/plans, then a subscription the checkout can authorize.
 * Activation happens in the webhook (subscription.activated/charged)
 * so a closed browser tab can never lose a paying customer.
 * Nothing about the workspace's entitlement is written here: the old
 * code upserted plan/status/razorpay_subscription_id BEFORE payment,
 * so abandoning checkout rewrote the current subscription (orphaning
 * a still-renewing Razorpay subscription and pointing Cancel at the
 * unpaid one). Only the Razorpay plan-id cache is stored; the webhook
 * activation writes plan/status/subscription-id atomically.
 */
export async function POST(request: Request) {
  const org = await getOrgContext();
  if (!org) return NextResponse.json({ error: "not signed in" }, { status: 401 });
  if (!["owner", "admin"].includes(org.role)) {
    return NextResponse.json({ error: "Only owners and admins can manage billing." }, { status: 403 });
  }
  if (!(await rateLimitRequest("billing-subscribe", 10, 10 * 60 * 1000))) {
    return NextResponse.json({ error: "Too many attempts. Try again in a few minutes." }, { status: 429 });
  }
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) {
    return NextResponse.json({ error: "billing_not_configured" }, { status: 503 });
  }
  const body = (await request.json().catch(() => ({}))) as { plan?: string };
  if (!isPaidPlanId(body.plan)) {
    return NextResponse.json({ error: "Invalid plan." }, { status: 400 });
  }
  const plan = planById(body.plan);
  const auth = "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64");
  const headers = { Authorization: auth, "Content-Type": "application/json" };

  const svc = await createServiceClient();
  const { data: sub, error: subError } = await svc
    .from("subscriptions")
    .select("razorpay_plan_id, razorpay_subscription_id, plan, status, cancel_at_period_end")
    .eq("org_id", org.orgId)
    .maybeSingle();
  if (subError) {
    return NextResponse.json(
      { error: "Could not load your current subscription. Nothing was charged." },
      { status: 500 }
    );
  }
  // A live recurring subscription that is not already cancelling must
  // be cancelled first — otherwise both subscriptions keep charging
  // and their webhooks fight over the workspace plan.
  if (sub?.razorpay_subscription_id && sub.status === "active" && !sub.cancel_at_period_end) {
    return NextResponse.json(
      {
        error:
          "This workspace already has an active auto-renewing subscription. Cancel it first (access continues to the period end), then subscribe to the new plan — otherwise both would charge you.",
      },
      { status: 409 }
    );
  }

  let razorpayPlanId = sub?.plan === plan.id ? sub.razorpay_plan_id : null;
  if (razorpayPlanId) {
    // A cached Razorpay plan from before GST charging carries the
    // ex-GST amount; reusing it would charge an amount activation
    // now rejects. Verify the cached plan's amount, else recreate.
    const check = await fetch(
      `https://api.razorpay.com/v1/plans/${razorpayPlanId}`,
      { headers }
    ).catch(() => null);
    const checkJson = (await check?.json().catch(() => ({}))) as {
      item?: { amount?: number };
    };
    if (!check?.ok || checkJson.item?.amount !== monthlyChargePaise(plan)) {
      razorpayPlanId = null;
    }
  }
  if (!razorpayPlanId) {
    const planRes = await fetch("https://api.razorpay.com/v1/plans", {
      method: "POST",
      headers,
      body: JSON.stringify({
        period: "monthly",
        interval: 1,
        item: {
          name: `YourBizz ${plan.name}`,
          // Price + 18% GST, as advertised ("+ GST") — see plans.ts.
          amount: monthlyChargePaise(plan),
          currency: "INR",
          description: `YourBizz ${plan.name} plan incl. GST, billed monthly`,
        },
        notes: { plan: plan.id },
      }),
    });
    const planJson = (await planRes.json().catch(() => ({}))) as {
      id?: string; error?: { description?: string };
    };
    if (!planRes.ok || !planJson.id) {
      return NextResponse.json(
        { error: planJson.error?.description ?? "Could not create billing plan." },
        { status: 502 }
      );
    }
    razorpayPlanId = planJson.id;
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const subRes = await fetch("https://api.razorpay.com/v1/subscriptions", {
    method: "POST",
    headers,
    body: JSON.stringify({
      plan_id: razorpayPlanId,
      total_count: 120,
      quantity: 1,
      customer_notify: 1,
      notes: { org_id: org.orgId, plan: plan.id },
    }),
  });
  const subJson = (await subRes.json().catch(() => ({}))) as {
    id?: string; error?: { description?: string };
  };
  if (!subRes.ok || !subJson.id) {
    return NextResponse.json(
      { error: subJson.error?.description ?? "Could not start subscription." },
      { status: 502 }
    );
  }

  // Cache only the Razorpay plan id (price template). Entitlement
  // fields are written by webhook activation after real payment; a
  // cache-write failure must not block checkout.
  const { error: cacheError } = await svc.from("subscriptions").upsert(
    { org_id: org.orgId, razorpay_plan_id: razorpayPlanId },
    { onConflict: "org_id" }
  );
  if (cacheError) {
    console.error("Razorpay plan-id cache write failed:", cacheError.message);
  }

  return NextResponse.json({
    keyId,
    subscriptionId: subJson.id,
    plan: plan.id,
    email: user?.email ?? undefined,
  });
}
