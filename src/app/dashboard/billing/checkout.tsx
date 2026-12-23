"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void };
  }
}

function loadRazorpay(): Promise<boolean> {
  if (window.Razorpay) return Promise.resolve(true);
  return new Promise((resolve) => {
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.onload = () => resolve(true);
    s.onerror = () => resolve(false);
    document.body.appendChild(s);
  });
}

export function CheckoutButton({ plan, label, interval }: { plan: "starter" | "growth" | "scale"; label: string; interval?: "monthly" | "annual" }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  async function checkout() {
    setBusy(true);
    setError(null);
    try {
      const orderRes = await fetch("/api/billing/order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan, interval: interval ?? "monthly" }),
      });
      const order = await orderRes.json();
      if (!orderRes.ok) {
        throw new Error(
          order.error === "billing_not_configured"
            ? "Billing is not configured yet — add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Vercel env vars."
            : order.error ?? "Could not start checkout."
        );
      }
      const ok = await loadRazorpay();
      if (!ok || !window.Razorpay) throw new Error("Could not load Razorpay checkout. Check your connection.");
      const rz = new window.Razorpay({
        key: order.keyId,
        amount: order.amount,
        currency: "INR",
        name: "YourBizz",
        description: `YourBizz ${plan[0].toUpperCase() + plan.slice(1)} plan (30 days)`,
        order_id: order.orderId,
        handler: async (resp: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
          const verifyRes = await fetch("/api/billing/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...resp, plan }),
          });
          if (verifyRes.ok) {
            router.push("/dashboard/billing?upgraded=1");
            router.refresh();
          } else {
            setError("Payment succeeded but verification failed — contact support with your payment ID.");
          }
        },
        theme: { color: "#176b3a" },
      });
      rz.open();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Checkout failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <button
        onClick={checkout}
        disabled={busy}
        className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-sm shadow-indigo-600/30 transition hover:bg-indigo-700 disabled:opacity-60"
      >
        {busy ? "Starting checkout…" : label}
      </button>
      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
    </div>
  );
}

/** Recurring subscription checkout (auto-renews monthly via Razorpay). */
export function SubscribeButton({ plan, label }: { plan: "starter" | "growth" | "scale"; label: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  async function subscribe() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/billing/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          data.error === "billing_not_configured"
            ? "Billing is not configured yet — add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Vercel env vars."
            : data.error ?? "Could not start subscription."
        );
      }
      const ok = await loadRazorpay();
      if (!ok || !window.Razorpay) throw new Error("Could not load Razorpay checkout. Check your connection.");
      const rz = new window.Razorpay({
        key: data.keyId,
        subscription_id: data.subscriptionId,
        name: "YourBizz",
        description: `YourBizz ${plan[0].toUpperCase() + plan.slice(1)} — monthly, auto-renews`,
        prefill: data.email ? { email: data.email } : undefined,
        handler: () => {
          router.push("/dashboard/billing?upgraded=1");
          router.refresh();
        },
        theme: { color: "#176b3a" },
      });
      rz.open();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Subscription failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <button
        onClick={subscribe}
        disabled={busy}
        className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-sm shadow-indigo-600/30 transition hover:bg-indigo-700 disabled:opacity-60"
      >
        {busy ? "Starting subscription…" : label}
      </button>
      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
    </div>
  );
}
