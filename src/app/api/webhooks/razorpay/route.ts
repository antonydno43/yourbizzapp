import { NextResponse } from "next/server";
import {
  activatePlan,
  hmacHex,
  signatureMatches,
  BillingValidationError,
} from "@/lib/billing";
import {
  classifyCapturedPayment,
  classifyPaymentLinkPaid,
  classifySubscriptionCharge,
  type RazorpayPaymentEntity,
  type RazorpaySubscriptionEntity,
} from "@/lib/billing-core";
import { createServiceClient } from "@/lib/supabase/server";
import { emitAndProcess } from "@/lib/integration/events";

/**
 * Razorpay webhook. Verified with RAZORPAY_WEBHOOK_SECRET using a
 * constant-time comparison over the raw body.
 *
 * Ack policy: 2xx only when the event is durably recorded or
 * permanently invalid (wrong amount/currency/status — retrying can
 * never fix it, and it must never activate). Any DB failure returns
 * 500 so Razorpay retries; activation is atomic + idempotent by
 * payment id, so retries and the checkout-verify race converge
 * instead of double-applying or stranding a captured payment.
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
      payment?: { entity?: RazorpayPaymentEntity };
      subscription?: { entity?: RazorpaySubscriptionEntity };
      payment_link?: {
        entity?: {
          id?: string;
          amount?: number;
          currency?: string;
          status?: string;
          notes?: { org_id?: string; invoice_id?: string };
        };
      };
      refund?: {
        entity?: { id?: string; payment_id?: string; amount?: number; status?: string };
      };
    };
  };
  try {
    event = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  const fail500 = (what: string, err: unknown) => {
    console.error(
      `Razorpay webhook ${what} failed:`,
      err instanceof Error ? err.message : "unknown error"
    );
    return NextResponse.json({ error: `${what} failed` }, { status: 500 });
  };

  if (event.event === "payment.captured") {
    const classified = classifyCapturedPayment(event.payload?.payment?.entity);
    if (classified.kind === "invalid") {
      console.error("Razorpay payment.captured rejected:", classified.error);
    } else if (classified.kind === "activate") {
      try {
        await activatePlan(classified.input);
      } catch (err) {
        if (err instanceof BillingValidationError) {
          console.error("Razorpay payment.captured rejected:", err.message);
        } else {
          return fail500("activation", err);
        }
      }
    }
  }

  // Recurring subscription: first authorization and every renewal.
  // The subscription id + period end are written inside the same
  // atomic activation, not as a separate unchecked update.
  if (event.event === "subscription.activated" || event.event === "subscription.charged") {
    const classified = classifySubscriptionCharge(
      event.payload?.subscription?.entity,
      event.payload?.payment?.entity
    );
    if (classified.kind === "invalid") {
      console.error("Razorpay subscription charge rejected:", classified.error);
    } else if (classified.kind === "activate") {
      try {
        await activatePlan(classified.input);
      } catch (err) {
        if (err instanceof BillingValidationError) {
          console.error("Razorpay subscription charge rejected:", err.message);
        } else {
          return fail500("subscription activation", err);
        }
      }
    }
  }

  // Subscription cancelled/halted/completed: keep the plan until
  // period end; the daily cron downgrades expired workspaces.
  // Matched by razorpay_subscription_id so a stale subscription's
  // cancellation can never clobber the workspace's current one.
  if (
    event.event === "subscription.cancelled" ||
    event.event === "subscription.halted" ||
    event.event === "subscription.completed"
  ) {
    const sub = event.payload?.subscription?.entity;
    const orgId = sub?.notes?.org_id;
    if (orgId && sub?.id) {
      try {
        const svc = await createServiceClient();
        const { data, error } = await svc
          .from("subscriptions")
          .update({
            status: event.event === "subscription.halted" ? "past_due" : "cancelled",
            cancel_at_period_end: true,
          })
          .eq("org_id", orgId)
          .eq("razorpay_subscription_id", sub.id)
          .select("org_id");
        if (error) return fail500("subscription status update", new Error(error.message));
        if (!data?.length) {
          console.error(
            "Razorpay subscription status event for unknown/stale subscription ignored:",
            sub.id
          );
        }
      } catch (err) {
        return fail500("subscription status update", err);
      }
    }
  }

  // Invoice payment link paid by the customer. Recorded through an
  // atomic RPC keyed by payment id: partial payments add up, replays
  // never double-count, and an underpayment never marks the invoice
  // fully paid.
  if (event.event === "payment_link.paid") {
    const classified = classifyPaymentLinkPaid(
      event.payload?.payment_link?.entity,
      event.payload?.payment?.entity
    );
    if (classified.kind === "invalid") {
      console.error("Razorpay payment_link.paid rejected:", classified.error);
    } else if (classified.kind === "record") {
      try {
        const svc = await createServiceClient();
        const { data: outcome, error } = await svc.rpc("record_invoice_link_payment", {
          p_org_id: classified.orgId,
          p_invoice_id: classified.invoiceId,
          p_payment_id: classified.paymentId,
          p_amount_paise: classified.amountPaise,
          p_currency: "INR",
        });
        if (error) {
          const missingRpc =
            error.code === "PGRST202" ||
            error.code === "42883" ||
            /could not find the function|function .* does not exist/i.test(error.message);
          if (!missingRpc) return fail500("invoice payment recording", new Error(error.message));
          // Pre-migration fallback: only a full, first-time payment
          // marks the invoice paid (conditional update); partials are
          // left for manual reconciliation rather than double-counted.
          const { data: invoice, error: readError } = await svc
            .from("invoices")
            .select("total_paise, amount_paid_paise, status")
            .eq("id", classified.invoiceId)
            .eq("org_id", classified.orgId)
            .maybeSingle();
          if (readError) return fail500("invoice payment recording", new Error(readError.message));
          if (invoice && invoice.status !== "paid" && invoice.status !== "cancelled") {
            const due = invoice.total_paise - (invoice.amount_paid_paise ?? 0);
            if (classified.amountPaise >= due) {
              const { data: updated, error: updateError } = await svc
                .from("invoices")
                .update({
                  status: "paid",
                  amount_paid_paise: invoice.total_paise,
                  paid_at: new Date().toISOString(),
                })
                .eq("id", classified.invoiceId)
                .eq("org_id", classified.orgId)
                .neq("status", "paid")
                .select("id");
              if (updateError) {
                return fail500("invoice payment recording", new Error(updateError.message));
              }
              if (updated?.length) {
                await emitInvoicePaid(svc, classified.orgId, classified.invoiceId, invoice.total_paise);
              }
            } else {
              console.error(
                "Razorpay payment_link partial payment needs reconciliation (pre-migration fallback):",
                classified.paymentId
              );
            }
          }
        } else if (outcome === "paid") {
          const { data: invoice } = await svc
            .from("invoices")
            .select("total_paise")
            .eq("id", classified.invoiceId)
            .eq("org_id", classified.orgId)
            .maybeSingle();
          await emitInvoicePaid(
            svc,
            classified.orgId,
            classified.invoiceId,
            invoice?.total_paise ?? classified.amountPaise
          );
        } else if (outcome === "cancelled" || outcome === "not_found" || outcome === "invalid") {
          console.error(
            `Razorpay payment_link.paid outcome=${String(outcome)} payment=${classified.paymentId} — needs manual reconciliation`
          );
        }
      } catch (err) {
        return fail500("invoice payment recording", err);
      }
    }
  }

  // Full refund of a plan payment: mark the ledger row refunded and
  // audit it. Entitlement is NOT auto-revoked (the workspace may have
  // later payments covering the period) — that stays a manual call,
  // now visible instead of silent.
  if (event.event === "refund.created" || event.event === "payment.refunded") {
    const refund = event.payload?.refund?.entity;
    const paymentId = refund?.payment_id ?? event.payload?.payment?.entity?.id;
    const refundAmount = refund?.amount ?? event.payload?.payment?.entity?.amount;
    if (paymentId && typeof refundAmount === "number") {
      try {
        const svc = await createServiceClient();
        const { data: payment, error: readError } = await svc
          .from("payments")
          .select("org_id, amount_paise, status")
          .eq("razorpay_payment_id", paymentId)
          .maybeSingle();
        if (readError) return fail500("refund recording", new Error(readError.message));
        if (payment && payment.status !== "refunded" && refundAmount >= payment.amount_paise) {
          const { error: updateError } = await svc
            .from("payments")
            .update({ status: "refunded" })
            .eq("razorpay_payment_id", paymentId);
          if (updateError) return fail500("refund recording", new Error(updateError.message));
          const { error: auditError } = await svc.from("audit_events").insert({
            org_id: payment.org_id,
            actor_id: null,
            action: "billing.payment_refunded",
            target_type: "subscription",
            detail: { payment_id: paymentId, refund_paise: refundAmount },
          });
          if (auditError) return fail500("refund recording", new Error(auditError.message));
        }
      } catch (err) {
        return fail500("refund recording", err);
      }
    }
  }

  return NextResponse.json({ received: true });
}

async function emitInvoicePaid(
  svc: Awaited<ReturnType<typeof createServiceClient>>,
  orgId: string,
  invoiceId: string,
  totalPaise: number
) {
  // Domain event via outbox; idempotency key dedupes webhook replays
  // and the manual mark-paid path.
  await emitAndProcess(svc, {
    orgId,
    eventType: "invoice.paid",
    aggregateType: "invoice",
    aggregateId: invoiceId,
    idempotencyKey: `invoice-paid:${invoiceId}`,
    payload: { total_paise: totalPaise, via: "payment_link" },
  }).catch(() => null);
}
