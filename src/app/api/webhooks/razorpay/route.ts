import { NextResponse } from "next/server";
import { isPaidPlanId } from "@/lib/plans";
import { activatePlan, hmacHex, signatureMatches } from "@/lib/billing";
import { createServiceClient } from "@/lib/supabase/server";
import { emitAndProcess } from "@/lib/integration/events";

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
          notes?: { org_id?: string; plan?: string; invoice_id?: string };
        };
      };
      subscription?: {
        entity?: {
          id?: string;
          status?: string;
          current_end?: number;
          notes?: { org_id?: string; plan?: string };
        };
      };
      payment_link?: {
        entity?: {
          id?: string;
          amount?: number;
          notes?: { org_id?: string; invoice_id?: string };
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
  // Recurring subscription: first authorization and every renewal.
  if (event.event === "subscription.activated" || event.event === "subscription.charged") {
    const sub = event.payload?.subscription?.entity;
    const payment = event.payload?.payment?.entity;
    const orgId = sub?.notes?.org_id;
    const plan = sub?.notes?.plan;
    if (orgId && payment?.id && isPaidPlanId(plan)) {
      try {
        await activatePlan({
          orgId,
          plan,
          paymentId: payment.id,
          orderId: payment.order_id ?? null,
          amountPaise: payment.amount ?? 0,
          currentPeriodEnd: sub?.current_end
            ? new Date(sub.current_end * 1000).toISOString()
            : null,
        });
        const svc = await createServiceClient();
        await svc.from("subscriptions")
          .update({ razorpay_subscription_id: sub?.id ?? null, cancel_at_period_end: false })
          .eq("org_id", orgId);
      } catch (err) {
        console.error("Razorpay subscription activation failed:",
          err instanceof Error ? err.message : "unknown error");
        return NextResponse.json({ error: "activation failed" }, { status: 500 });
      }
    }
  }

  // Subscription cancelled/halted: keep the plan until period end;
  // the daily cron downgrades expired workspaces to Free.
  if (event.event === "subscription.cancelled" || event.event === "subscription.halted") {
    const sub = event.payload?.subscription?.entity;
    const orgId = sub?.notes?.org_id;
    if (orgId) {
      const svc = await createServiceClient();
      await svc.from("subscriptions")
        .update({
          status: event.event === "subscription.halted" ? "past_due" : "cancelled",
          cancel_at_period_end: true,
        })
        .eq("org_id", orgId);
    }
  }

  // Invoice payment link paid by the customer.
  if (event.event === "payment_link.paid") {
    const link = event.payload?.payment_link?.entity;
    const payment = event.payload?.payment?.entity;
    const orgId = link?.notes?.org_id ?? payment?.notes?.org_id;
    const invoiceId = link?.notes?.invoice_id ?? payment?.notes?.invoice_id;
    if (orgId && invoiceId) {
      const svc = await createServiceClient();
      const { data: invoice } = await svc.from("invoices")
        .select("total_paise").eq("id", invoiceId).eq("org_id", orgId).maybeSingle();
      if (invoice) {
        await svc.from("invoices").update({
          status: "paid",
          amount_paid_paise: invoice.total_paise,
          paid_at: new Date().toISOString(),
        }).eq("id", invoiceId).eq("org_id", orgId);
        await svc.from("audit_events").insert({
          org_id: orgId, actor_id: null, action: "invoice.paid_via_link",
          target_type: "invoice", target_id: invoiceId,
          detail: { payment_id: payment?.id ?? null },
        });
        // Domain event via outbox (Phase 6); idempotency key dedupes
        // webhook replays and the manual mark-paid path.
        await emitAndProcess(svc, {
          orgId, eventType: "invoice.paid",
          aggregateType: "invoice", aggregateId: invoiceId,
          idempotencyKey: `invoice-paid:${invoiceId}`,
          payload: { total_paise: invoice.total_paise, via: "payment_link" },
        }).catch(() => null);
      }
    }
  }

  return NextResponse.json({ received: true });
}
