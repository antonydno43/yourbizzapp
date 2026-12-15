import crypto from "crypto";
import { createServiceClient } from "@/lib/supabase/server";
import { planById, annualPricePaise, type PlanId } from "@/lib/plans";

/** Constant-time hex signature comparison. */
export function signatureMatches(expectedHex: string, actual: string): boolean {
  const expected = Buffer.from(expectedHex, "utf8");
  const given = Buffer.from(actual ?? "", "utf8");
  if (expected.length !== given.length) return false;
  return crypto.timingSafeEqual(expected, given);
}

export function hmacHex(secret: string, payload: string): string {
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

/**
 * Activate a paid plan after a verified Razorpay payment.
 * Idempotent by razorpay_payment_id: the payments ledger has a unique
 * constraint, so checkout-verify + webhook replays can never extend
 * or double-apply a plan. Returns true when this call applied it.
 */
export async function activatePlan(input: {
  orgId: string;
  plan: Exclude<PlanId, "free">;
  paymentId: string;
  orderId: string | null;
  amountPaise: number;
  currentPeriodEnd?: string | null;
}): Promise<boolean> {
  const expectedAmount = planById(input.plan).pricePaise;
  if (input.amountPaise < expectedAmount) {
    throw new Error("Paid amount is below the plan price.");
  }
  const svc = await createServiceClient();

  const { error: paymentError } = await svc.from("payments").insert({
    org_id: input.orgId,
    plan: input.plan,
    amount_paise: input.amountPaise,
    currency: "INR",
    razorpay_order_id: input.orderId,
    razorpay_payment_id: input.paymentId,
    status: "captured",
  });
  if (paymentError) {
    // Unique violation = this payment was already applied.
    if (/duplicate|unique/i.test(paymentError.message)) return false;
    throw new Error(paymentError.message);
  }

  const isAnnual = input.amountPaise >= annualPricePaise(planById(input.plan));
  const periodEnd = input.currentPeriodEnd ??
    new Date(Date.now() + (isAnnual ? 365 : 30) * 24 * 60 * 60 * 1000).toISOString();
  await svc.from("subscriptions").upsert(
    {
      org_id: input.orgId,
      plan: input.plan,
      status: "active",
      current_period_end: periodEnd,
    },
    { onConflict: "org_id" }
  );
  await svc.from("organizations").update({ plan: input.plan }).eq("id", input.orgId);
  await svc.from("audit_events").insert({
    org_id: input.orgId,
    actor_id: null,
    action: "billing.plan_changed",
    target_type: "subscription",
    detail: { plan: input.plan, payment_id: input.paymentId, amount_paise: input.amountPaise },
  });
  return true;
}
