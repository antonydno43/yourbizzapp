import { NextResponse } from "next/server";
import { isPaidPlanId } from "@/lib/plans";
import { activatePlan, hmacHex, signatureMatches } from "@/lib/billing";
import { rateLimitRequest } from "@/lib/rate-limit";

/**
 * Verify a completed Razorpay checkout and activate the plan.
 * Security: the plan, workspace and amount are read from the Razorpay
 * order itself (server-to-server), never from the request body — so
 * paying for Starter can never activate Scale. Signature comparison
 * is constant-time, and activation is idempotent by payment id.
 */
export async function POST(request: Request) {
  if (!(await rateLimitRequest("billing-verify", 20, 10 * 60 * 1000))) {
    return NextResponse.json({ error: "too many attempts" }, { status: 429 });
  }
  const body = await request.json().catch(() => ({}));
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = body as {
    razorpay_order_id?: string;
    razorpay_payment_id?: string;
    razorpay_signature?: string;
  };
  const secret = process.env.RAZORPAY_KEY_SECRET;
  const keyId = process.env.RAZORPAY_KEY_ID;
  if (!secret || !keyId || !razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  const expected = hmacHex(secret, `${razorpay_order_id}|${razorpay_payment_id}`);
  if (!signatureMatches(expected, razorpay_signature)) {
    return NextResponse.json({ error: "invalid signature" }, { status: 403 });
  }

  const orderRes = await fetch(`https://api.razorpay.com/v1/orders/${razorpay_order_id}`, {
    headers: { Authorization: `Basic ${Buffer.from(`${keyId}:${secret}`).toString("base64")}` },
  });
  const order = (await orderRes.json().catch(() => ({}))) as {
    amount?: number;
    amount_paid?: number;
    status?: string;
    notes?: { org_id?: string; plan?: string };
  };
  const orgId = order.notes?.org_id;
  const plan = order.notes?.plan;
  if (!orderRes.ok || !orgId || !isPaidPlanId(plan)) {
    return NextResponse.json({ error: "order not recognised" }, { status: 400 });
  }
  if (order.status !== "paid" && (order.amount_paid ?? 0) < (order.amount ?? 0)) {
    return NextResponse.json({ error: "order not paid" }, { status: 400 });
  }

  try {
    await activatePlan({
      orgId,
      plan,
      paymentId: razorpay_payment_id,
      orderId: razorpay_order_id,
      amountPaise: order.amount_paid || order.amount || 0,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "activation failed" },
      { status: 400 }
    );
  }
  return NextResponse.json({ ok: true, plan });
}
