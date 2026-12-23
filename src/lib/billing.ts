import { createServiceClient } from "@/lib/supabase/server";
import {
  activatePlanWithClient,
  type ActivationInput,
} from "@/lib/billing-core";

export { hmacHex, signatureMatches, BillingValidationError } from "@/lib/billing-core";
export type { ActivationInput } from "@/lib/billing-core";

/**
 * Activate a paid plan after a verified Razorpay payment.
 * Atomic + idempotent by razorpay_payment_id (see billing-core and
 * migration 20261223180000): ledger, subscription, organization plan
 * and audit commit together or not at all, and a duplicate webhook /
 * checkout-verify race finishes a partial activation instead of
 * acking a captured payment whose entitlement is missing.
 * Throws on DB failure so callers 5xx and Razorpay retries.
 */
export async function activatePlan(input: ActivationInput): Promise<boolean> {
  const svc = await createServiceClient();
  return activatePlanWithClient(svc, input);
}
