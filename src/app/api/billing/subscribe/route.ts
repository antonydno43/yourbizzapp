import { NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { isPaidPlanId, planById } from "@/lib/plans";
import { rateLimitRequest } from "@/lib/rate-limit";

/**
 * Start a recurring Razorpay subscription for the workspace plan.
 * Creates (or reuses) a monthly Razorpay plan at the exact price
 * from lib/plans, then a subscription the checkout can authorize.
 * Activation happens in the webhook (subscription.activated/charged)
 * so a closed browser tab can never lose a paying customer.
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
  const { data: sub } = await svc
    .from("subscriptions")
    .select("razorpay_plan_id, razorpay_subscription_id, plan, status")
    .eq("org_id", org.orgId)
    .maybeSingle();

  let razorpayPlanId = sub?.plan === plan.id ? sub.razorpay_plan_id : null;
  if (!razorpayPlanId) {
    const planRes = await fetch("https://api.razorpay.com/v1/plans", {
      method: "POST",
      headers,
      body: JSON.stringify({
        period: "monthly",
        interval: 1,
        item: {
          name: `YourBizz ${plan.name}`,
          amount: plan.pricePaise,
          currency: "INR",
          description: `YourBizz ${plan.name} plan, billed monthly`,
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

  await svc.from("subscriptions").upsert(
    {
      org_id: org.orgId,
      plan: plan.id,
      status: sub?.status === "active" ? "active" : "trialing",
      razorpay_plan_id: razorpayPlanId,
      razorpay_subscription_id: subJson.id,
      cancel_at_period_end: false,
    },
    { onConflict: "org_id" }
  );

  return NextResponse.json({
    keyId,
    subscriptionId: subJson.id,
    plan: plan.id,
    email: user?.email ?? undefined,
  });
}
