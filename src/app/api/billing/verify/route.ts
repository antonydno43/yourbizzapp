import { NextResponse } from "next/server";
import {
  activatePlan,
  hmacHex,
  signatureMatches,
  BillingValidationError,
} from "@/lib/billing";
import { validateOrderPayment } from "@/lib/billing-core";
import { getOrgContext } from "@/lib/org";
import { rateLimitRequest } from "@/lib/rate-limit";

/**
 * Verify a completed Razorpay checkout and activate the plan.
 * Security: the caller must be an owner/admin of the workspace named
 * in the order notes; plan, workspace and amount are read from the
 * Razorpay order AND payment entities (server-to-server), never from
 * the request body — so paying for Starter can never activate Scale,
 * a foreign-currency or partial payment activates nothing, and one
 * workspace's payment can never be replayed into another. Signature
 * comparison is constant-time; activation is atomic and idempotent
 * by payment id, so racing the webhook is safe. If the session has
 * expired by checkout time this returns 401 and the webhook still
 * activates the plan.
 */
export async function POST(request: Request) {
  if (!(await rateLimitRequest("billing-verify", 20, 10 * 60 * 1000))) {
    return NextResponse.json({ error: "too many attempts" }, { status: 429 });
  }
  const org = await getOrgContext();
  if (!org) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!["owner", "admin"].includes(org.role)) {
    return NextResponse.json(
      { error: "only owner/admin can change billing" },
      { status: 403 }
    );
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
  if (
    !/^order_[A-Za-z0-9]+$/.test(razorpay_order_id) ||
    !/^pay_[A-Za-z0-9]+$/.test(razorpay_payment_id)
  ) {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  const expected = hmacHex(secret, `${razorpay_order_id}|${razorpay_payment_id}`);
  if (!signatureMatches(expected, razorpay_signature)) {
    return NextResponse.json({ error: "invalid signature" }, { status: 403 });
  }

  const headers = {
    Authorization: `Basic ${Buffer.from(`${keyId}:${secret}`).toString("base64")}`,
  };
  let orderRes: Response;
  let paymentRes: Response;
  try {
    [orderRes, paymentRes] = await Promise.all([
      fetch(`https://api.razorpay.com/v1/orders/${razorpay_order_id}`, {
        headers,
        signal: AbortSignal.timeout(10000),
      }),
      fetch(`https://api.razorpay.com/v1/payments/${razorpay_payment_id}`, {
        headers,
        signal: AbortSignal.timeout(10000),
      }),
    ]);
  } catch {
    // Transient: the webhook path will still activate; tell the
    // browser verification is pending rather than failed.
    return NextResponse.json(
      { error: "could not reach Razorpay to verify; activation will complete via webhook" },
      { status: 502 }
    );
  }
  if (!orderRes.ok || !paymentRes.ok) {
    return NextResponse.json({ error: "order not recognised" }, { status: 400 });
  }
  const order = await orderRes.json().catch(() => ({}));
  const payment = await paymentRes.json().catch(() => ({}));
  const checked = validateOrderPayment({
    order,
    payment,
    expectedOrderId: razorpay_order_id,
    expectedPaymentId: razorpay_payment_id,
    expectedOrgId: org.orgId,
  });
  if (!checked.ok) {
    return NextResponse.json({ error: checked.error }, { status: 400 });
  }

  try {
    await activatePlan(checked.value);
  } catch (err) {
    if (err instanceof BillingValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error(
      "Razorpay checkout activation failed:",
      err instanceof Error ? err.message : "unknown error"
    );
    return NextResponse.json(
      { error: "activation failed; the webhook will retry it" },
      { status: 500 }
    );
  }
  return NextResponse.json({ ok: true, plan: checked.value.plan });
}
