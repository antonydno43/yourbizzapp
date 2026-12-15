import { NextResponse } from "next/server";
import { isPaidPlanId } from "@/lib/plans";
import { activatePlan, hmacHex, signatureMatches } from "@/lib/billing";

/**
 * Razorpay webhook (payment.captured). Verified with
 * RAZORPAY_WEBHOOK_SECRET using a constant-time comparison.
 * Idempotent by payment id via the payments ledger, so replays and
 * the checkout-verify path can never double-apply a plan.
 * If the secret is not configured we return 503 so Razorpay retries
 * later instead of silently dropping a paying customer's upgrade.
 */
export async function POST(request: Request) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) {
    console.error("Razorpay webhook received but RAZORPAY_WEBHOOK_SECRET is not set.");
    return NextResponse.json({ error: "webhook not configured" }, { status: 503 });
  }
  const signature = request.headers.get("x-razorpay-signature") ?? "";
  const raw = await request.text();
  if (!signatureMatches(hmacHex(secret, raw), signature)) {
    return NextResponse.json({ error: "invalid signature" }, { status: 403 });
  }

  let event: {
    event?: string;
    payload?: {
      payment?: {
        entity?: {
          id?: string;
          order_id?: string;
          amount?: number;
          notes?: { org_id?: string; plan?: string };
        };
      };
    };
  };
  try {
    event = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  if (event.event === "payment.captured") {
    const entity = event.payload?.payment?.entity;
    const orgId = entity?.notes?.org_id;
    const plan = entity?.notes?.plan;
    if (orgId && entity?.id && isPaidPlanId(plan)) {
      try {
        await activatePlan({
          orgId,
          plan,
          paymentId: entity.id,
          orderId: entity.order_id ?? null,
          amountPaise: entity.amount ?? 0,
        });
      } catch (err) {
        console.error(
          "Razorpay webhook activation failed:",
          err instanceof Error ? err.message : "unknown error"
        );
        return NextResponse.json({ error: "activation failed" }, { status: 500 });
      }
    }
  }
  return NextResponse.json({ received: true });
}
