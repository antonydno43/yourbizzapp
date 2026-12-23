import { NextResponse } from "next/server";
import { getOrgContext } from "@/lib/org";
import { isPaidPlanId, planById, annualChargePaise, monthlyChargePaise } from "@/lib/plans";
import { rateLimitRequest } from "@/lib/rate-limit";

/**
 * Create a Razorpay order for a plan upgrade.
 * The amount always comes from lib/plans on the server — the browser
 * only names the plan. org_id + plan are stored in the order notes,
 * which is what verification later trusts.
 */
export async function POST(request: Request) {
  const org = await getOrgContext();
  if (!org) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!["owner", "admin"].includes(org.role)) {
    return NextResponse.json({ error: "only owner/admin can change billing" }, { status: 403 });
  }
  if (!(await rateLimitRequest("billing-order", 10, 10 * 60 * 1000))) {
    return NextResponse.json({ error: "too many checkout attempts, try again shortly" }, { status: 429 });
  }
  const body = await request.json().catch(() => ({}));
  const planId = (body as { plan?: unknown }).plan;
  if (!isPaidPlanId(planId)) {
    return NextResponse.json({ error: "unknown plan" }, { status: 400 });
  }
  const plan = planById(planId);
  const interval = (body as { interval?: unknown }).interval === "annual" ? "annual" : "monthly";
  // Price + 18% GST, as advertised ("+ GST") — see plans.ts.
  const amount = interval === "annual" ? annualChargePaise(plan) : monthlyChargePaise(plan);
  const keyId = process.env.RAZORPAY_KEY_ID;
  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !secret) {
    return NextResponse.json({ error: "billing_not_configured" }, { status: 503 });
  }
  const res = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${keyId}:${secret}`).toString("base64")}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount,
      currency: "INR",
      // Razorpay receipts are capped at 40 characters.
      receipt: `yb_${org.orgId.slice(0, 8)}_${planId}_${Date.now().toString(36)}`,
      notes: { org_id: org.orgId, plan: planId, interval },
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    return NextResponse.json(
      { error: (json as { error?: { description?: string } }).error?.description ?? "order failed" },
      { status: 502 }
    );
  }
  return NextResponse.json({
    orderId: (json as { id: string }).id,
    amount,
    keyId,
    plan: planId,
  });
}
