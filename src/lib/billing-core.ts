import crypto from "crypto";
import {
  annualChargePaise, isPaidPlanId, monthlyChargePaise, planById,
  type PlanId,
} from "./plans.ts";

/**
 * Pure billing decisions + the activation orchestration, split from
 * lib/billing.ts so node:test can import it without Next/Supabase
 * aliases. lib/billing.ts is the thin wrapper that supplies the
 * service-role client.
 *
 * Money rules enforced here (never trust the browser):
 *  - amount must EXACTLY equal the server-side monthly or annual
 *    charge (plan price + 18% GST, as advertised "+ GST") for the
 *    plan named in Razorpay's own notes — paying
 *    Starter can never activate Scale, an over/under-payment or a
 *    foreign-currency amount can never activate anything;
 *  - payment entity must be `captured`, INR, and bound to the order /
 *    subscription it claims;
 *  - activation is ONE Postgres RPC (ledger insert + subscription +
 *    organization plan + audit in a single transaction), idempotent
 *    by razorpay_payment_id, with recovery for legacy partial
 *    activations. A checked sequential fallback runs only while the
 *    RPC migration has not been applied yet.
 */

export function signatureMatches(expectedHex: string, actual: string): boolean {
  const expected = Buffer.from(expectedHex, "utf8");
  const given = Buffer.from(actual ?? "", "utf8");
  if (expected.length !== given.length) return false;
  return crypto.timingSafeEqual(expected, given);
}

export function hmacHex(secret: string, payload: string): string {
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

export type PaidPlanId = Exclude<PlanId, "free">;

export interface ActivationInput {
  orgId: string;
  plan: PaidPlanId;
  paymentId: string;
  orderId: string | null;
  amountPaise: number;
  currency?: string;
  /** Authoritative period end (Razorpay subscription current_end). */
  currentPeriodEnd?: string | null;
  razorpaySubscriptionId?: string | null;
}

export interface ActivationTerms {
  interval: "monthly" | "annual";
  periodDays: 30 | 365;
}

/** Exact-price terms, or null when the amount/currency is not a price we sell. */
export function activationTerms(
  plan: PaidPlanId,
  amountPaise: number,
  currency: string | undefined
): ActivationTerms | null {
  if (currency !== "INR") return null;
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) return null;
  const p = planById(plan);
  // GST-inclusive charges only: the bare ex-GST price no longer
  // activates (it was the "+GST advertised, GST never charged" bug).
  if (amountPaise === monthlyChargePaise(p)) return { interval: "monthly", periodDays: 30 };
  if (amountPaise === annualChargePaise(p)) return { interval: "annual", periodDays: 365 };
  return null;
}

export class BillingValidationError extends Error {}

/** Validate an activation before any DB write. Throws BillingValidationError. */
export function validateActivation(input: ActivationInput): ActivationTerms {
  if (!input.orgId || typeof input.orgId !== "string") {
    throw new BillingValidationError("missing workspace");
  }
  if (!isPaidPlanId(input.plan)) throw new BillingValidationError("unknown plan");
  if (!input.paymentId || typeof input.paymentId !== "string") {
    throw new BillingValidationError("missing payment id");
  }
  const terms = activationTerms(input.plan, input.amountPaise, input.currency ?? "INR");
  if (!terms) {
    throw new BillingValidationError(
      "paid amount/currency does not match the plan price"
    );
  }
  // A recurring subscription is monthly-only in this product; an
  // annual-sized subscription charge is not something we sold.
  if (input.razorpaySubscriptionId && terms.interval !== "monthly") {
    throw new BillingValidationError("subscription charge is not the monthly price");
  }
  if (input.currentPeriodEnd) {
    const end = Date.parse(input.currentPeriodEnd);
    if (!Number.isFinite(end)) throw new BillingValidationError("bad period end");
  }
  return terms;
}

/* ---------------- Razorpay entity validation (pure) ---------------- */

export interface RazorpayNotes {
  org_id?: string;
  plan?: string;
  invoice_id?: string;
  interval?: string;
}

export interface RazorpayPaymentEntity {
  id?: string;
  order_id?: string | null;
  subscription_id?: string | null;
  amount?: number;
  currency?: string;
  status?: string;
  notes?: RazorpayNotes;
}

export interface RazorpayOrderEntity {
  id?: string;
  amount?: number;
  amount_paid?: number;
  currency?: string;
  status?: string;
  notes?: RazorpayNotes;
}

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Checkout verification: the order AND the payment are fetched
 * server-to-server from Razorpay; the browser only supplies ids +
 * signature. Plan/org/amount come from the order notes + entities,
 * cross-checked against each other and the exact price list.
 */
export function validateOrderPayment(args: {
  order: RazorpayOrderEntity;
  payment: RazorpayPaymentEntity;
  expectedOrderId: string;
  expectedPaymentId: string;
  /** Signed-in workspace that must own the order. */
  expectedOrgId: string;
}): Validation<ActivationInput> {
  const { order, payment } = args;
  const fail = (error: string): Validation<ActivationInput> => ({ ok: false, error });
  if (order.id !== args.expectedOrderId) return fail("order not recognised");
  if (payment.id !== args.expectedPaymentId) return fail("payment not recognised");
  if (payment.order_id !== order.id) return fail("payment does not belong to this order");
  if (payment.status !== "captured") return fail("payment not captured");
  if (order.status !== "paid") return fail("order not paid");
  const orgId = order.notes?.org_id;
  const plan = order.notes?.plan;
  if (!orgId || !isPaidPlanId(plan)) return fail("order not recognised");
  if (orgId !== args.expectedOrgId) return fail("order belongs to another workspace");
  if (payment.notes?.org_id && payment.notes.org_id !== orgId) {
    return fail("payment workspace mismatch");
  }
  if (payment.notes?.plan && payment.notes.plan !== plan) {
    return fail("payment plan mismatch");
  }
  if (order.currency !== "INR" || payment.currency !== "INR") {
    return fail("currency mismatch");
  }
  if (
    typeof order.amount !== "number" ||
    typeof order.amount_paid !== "number" ||
    order.amount_paid < order.amount ||
    payment.amount !== order.amount
  ) {
    return fail("amount mismatch");
  }
  if (!activationTerms(plan, payment.amount, payment.currency)) {
    return fail("paid amount does not match the plan price");
  }
  return {
    ok: true,
    value: {
      orgId,
      plan,
      paymentId: payment.id,
      orderId: order.id,
      amountPaise: payment.amount,
      currency: "INR",
    },
  };
}

/**
 * Webhook payment.captured. Returns:
 *  - { kind: "ignore" }  not a plan payment (invoice link, subscription
 *    charge without plan notes, …) — ack and move on;
 *  - { kind: "invalid" } claims to be a plan payment but fails
 *    status/currency/exact-amount checks — ack (retrying cannot fix
 *    it) but log loudly; never activate;
 *  - { kind: "activate" } safe to hand to activatePlan.
 */
export function classifyCapturedPayment(
  entity: RazorpayPaymentEntity | undefined
):
  | { kind: "ignore" }
  | { kind: "invalid"; error: string }
  | { kind: "activate"; input: ActivationInput } {
  const plan = entity?.notes?.plan;
  if (!entity || !plan) return { kind: "ignore" };
  if (!isPaidPlanId(plan)) return { kind: "invalid", error: "unknown plan in notes" };
  const orgId = entity.notes?.org_id;
  if (!orgId || !entity.id) return { kind: "invalid", error: "missing org/payment id" };
  if (entity.status !== "captured") {
    return { kind: "invalid", error: `payment status is ${entity.status ?? "unknown"}` };
  }
  if (!activationTerms(plan, entity.amount ?? 0, entity.currency)) {
    return { kind: "invalid", error: "amount/currency does not match plan price" };
  }
  return {
    kind: "activate",
    input: {
      orgId,
      plan,
      paymentId: entity.id,
      orderId: entity.order_id ?? null,
      amountPaise: entity.amount as number,
      currency: "INR",
    },
  };
}

export interface RazorpaySubscriptionEntity {
  id?: string;
  plan_id?: string;
  status?: string;
  current_end?: number | null;
  notes?: RazorpayNotes;
}

/** Webhook subscription.activated / subscription.charged. */
export function classifySubscriptionCharge(
  sub: RazorpaySubscriptionEntity | undefined,
  payment: RazorpayPaymentEntity | undefined
):
  | { kind: "ignore" }
  | { kind: "invalid"; error: string }
  | { kind: "activate"; input: ActivationInput } {
  const plan = sub?.notes?.plan;
  const orgId = sub?.notes?.org_id;
  if (!sub || !plan || !orgId) return { kind: "ignore" };
  if (!isPaidPlanId(plan)) return { kind: "invalid", error: "unknown plan in notes" };
  if (!sub.id || !payment?.id) return { kind: "invalid", error: "missing subscription/payment id" };
  if (payment.status !== "captured") {
    return { kind: "invalid", error: `payment status is ${payment.status ?? "unknown"}` };
  }
  if (payment.subscription_id && payment.subscription_id !== sub.id) {
    return { kind: "invalid", error: "payment belongs to another subscription" };
  }
  if (sub.status && !["active", "authenticated"].includes(sub.status)) {
    return { kind: "invalid", error: `subscription status is ${sub.status}` };
  }
  const terms = activationTerms(plan, payment.amount ?? 0, payment.currency);
  if (!terms || terms.interval !== "monthly") {
    return { kind: "invalid", error: "charge is not the exact monthly plan price in INR" };
  }
  return {
    kind: "activate",
    input: {
      orgId,
      plan,
      paymentId: payment.id,
      orderId: payment.order_id ?? null,
      amountPaise: payment.amount as number,
      currency: "INR",
      currentPeriodEnd: sub.current_end
        ? new Date(sub.current_end * 1000).toISOString()
        : null,
      razorpaySubscriptionId: sub.id,
    },
  };
}

/** Webhook payment_link.paid: amount actually captured, INR only. */
export function classifyPaymentLinkPaid(
  link: { id?: string; amount?: number; currency?: string; status?: string; notes?: RazorpayNotes } | undefined,
  payment: RazorpayPaymentEntity | undefined
):
  | { kind: "ignore" }
  | { kind: "invalid"; error: string }
  | { kind: "record"; orgId: string; invoiceId: string; paymentId: string; amountPaise: number } {
  const orgId = link?.notes?.org_id ?? payment?.notes?.org_id;
  const invoiceId = link?.notes?.invoice_id ?? payment?.notes?.invoice_id;
  if (!orgId || !invoiceId) return { kind: "ignore" };
  if (!payment?.id) return { kind: "invalid", error: "missing payment id" };
  if (payment.status !== "captured") {
    return { kind: "invalid", error: `payment status is ${payment.status ?? "unknown"}` };
  }
  if (payment.currency !== "INR" || !Number.isInteger(payment.amount) || (payment.amount ?? 0) <= 0) {
    return { kind: "invalid", error: "amount/currency invalid" };
  }
  return {
    kind: "record",
    orgId,
    invoiceId,
    paymentId: payment.id,
    amountPaise: payment.amount as number,
  };
}

/* ---------------- Activation orchestration ---------------- */

/** Structural subset of the Supabase service client we depend on. */
export interface BillingDb {
  rpc: (
    fn: string,
    args: Record<string, unknown>
  ) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>;
  from: (table: string) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

function isMissingRpc(error: { message: string; code?: string }): boolean {
  return (
    error.code === "PGRST202" ||
    error.code === "42883" ||
    /could not find the function|function .* does not exist/i.test(error.message)
  );
}

/**
 * Activate a paid plan. Returns true when this call applied the
 * entitlement, false when the payment was already applied (duplicate
 * webhook / checkout-verify race) or superseded. Throws on any DB
 * failure so callers return 5xx and Razorpay retries — a captured
 * payment must never be acked while its entitlement is missing.
 */
export async function activatePlanWithClient(
  svc: BillingDb,
  input: ActivationInput
): Promise<boolean> {
  const terms = validateActivation(input);
  const { data, error } = await svc.rpc("activate_paid_plan", {
    p_org_id: input.orgId,
    p_plan: input.plan,
    p_payment_id: input.paymentId,
    p_order_id: input.orderId,
    p_amount_paise: input.amountPaise,
    p_currency: "INR",
    p_period_days: terms.periodDays,
    p_current_period_end: input.currentPeriodEnd ?? null,
    p_razorpay_subscription_id: input.razorpaySubscriptionId ?? null,
  });
  if (!error) return data === true;
  if (/payment_mismatch/i.test(error.message)) {
    throw new BillingValidationError(
      "payment was already recorded for a different workspace/plan/amount"
    );
  }
  if (!isMissingRpc(error)) throw new Error(error.message);
  // Migration not applied yet: checked sequential fallback with the
  // same duplicate-recovery rules, so a partial failure is retried
  // into completion instead of being acked as done.
  return activatePlanFallback(svc, input, terms);
}

async function activatePlanFallback(
  svc: BillingDb,
  input: ActivationInput,
  terms: ActivationTerms
): Promise<boolean> {
  const { error: paymentError } = await svc.from("payments").insert({
    org_id: input.orgId,
    plan: input.plan,
    amount_paise: input.amountPaise,
    currency: "INR",
    razorpay_order_id: input.orderId,
    razorpay_payment_id: input.paymentId,
    status: "captured",
  });
  let baseTime = Date.now();
  if (paymentError) {
    if (!/duplicate|unique/i.test(paymentError.message)) {
      throw new Error(paymentError.message);
    }
    // Already recorded: either fully applied (no-op) or a legacy
    // partial activation that this retry must finish.
    const { data: existing, error: readError } = await svc
      .from("payments")
      .select("org_id, plan, amount_paise, currency, created_at")
      .eq("razorpay_payment_id", input.paymentId)
      .maybeSingle();
    if (readError) throw new Error(readError.message);
    if (!existing) throw new Error("payment ledger row vanished");
    if (
      existing.org_id !== input.orgId ||
      existing.plan !== input.plan ||
      Number(existing.amount_paise) !== input.amountPaise ||
      existing.currency !== "INR"
    ) {
      throw new BillingValidationError(
        "payment was already recorded for a different workspace/plan/amount"
      );
    }
    baseTime = Date.parse(existing.created_at) || Date.now();
    const { data: newer, error: newerError } = await svc
      .from("payments")
      .select("id")
      .eq("org_id", input.orgId)
      .gt("created_at", existing.created_at)
      .limit(1);
    if (newerError) throw new Error(newerError.message);
    if (newer && newer.length > 0) return false; // superseded by a later payment
  }

  const periodEnd =
    input.currentPeriodEnd ??
    new Date(baseTime + terms.periodDays * 24 * 60 * 60 * 1000).toISOString();
  if (Date.parse(periodEnd) <= Date.now() && paymentError) {
    return false; // replay of a long-expired payment: never resurrect
  }

  const { data: sub, error: subReadError } = await svc
    .from("subscriptions")
    .select("plan, status, current_period_end")
    .eq("org_id", input.orgId)
    .maybeSingle();
  if (subReadError) throw new Error(subReadError.message);
  const { data: org, error: orgReadError } = await svc
    .from("organizations")
    .select("plan")
    .eq("id", input.orgId)
    .maybeSingle();
  if (orgReadError) throw new Error(orgReadError.message);
  if (!org) throw new BillingValidationError("workspace not found");
  if (
    paymentError &&
    org.plan === input.plan &&
    sub?.plan === input.plan &&
    sub?.current_period_end &&
    Date.parse(sub.current_period_end) >= Date.parse(periodEnd) - 2 * 86400000
  ) {
    return false; // already fully applied
  }

  // Early same-plan renewal extends from the current period end.
  let effectiveEnd = periodEnd;
  if (
    !paymentError &&
    !input.currentPeriodEnd &&
    sub?.status === "active" &&
    sub?.plan === input.plan &&
    sub?.current_period_end &&
    Date.parse(sub.current_period_end) > Date.now()
  ) {
    effectiveEnd = new Date(
      Date.parse(sub.current_period_end) + terms.periodDays * 86400000
    ).toISOString();
  }

  const subUpsert: Record<string, unknown> = {
    org_id: input.orgId,
    plan: input.plan,
    status: "active",
    current_period_end: effectiveEnd,
  };
  if (input.razorpaySubscriptionId) {
    subUpsert.razorpay_subscription_id = input.razorpaySubscriptionId;
    subUpsert.cancel_at_period_end = false;
  }
  const { error: subError } = await svc
    .from("subscriptions")
    .upsert(subUpsert, { onConflict: "org_id" });
  if (subError) throw new Error(subError.message);
  const { error: orgError } = await svc
    .from("organizations")
    .update({ plan: input.plan })
    .eq("id", input.orgId);
  if (orgError) throw new Error(orgError.message);
  const { error: auditError } = await svc.from("audit_events").insert({
    org_id: input.orgId,
    actor_id: null,
    action: "billing.plan_changed",
    target_type: "subscription",
    detail: { plan: input.plan, payment_id: input.paymentId, amount_paise: input.amountPaise },
  });
  if (auditError) throw new Error(auditError.message);
  return true;
}
