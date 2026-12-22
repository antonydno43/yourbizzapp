"use client";

/**
 * Live menu + ordering for public pages.
 *
 * CartProvider wraps the whole page so a live-menu block and a
 * separate order block share one cart. Menu data (categories, prices,
 * dietary tags, sold-out) is resolved server-side from live products
 * merged with the block config; the order flow re-prices server-side,
 * so the totals here are display-only. Beacons: view_menu on first
 * sight, add_to_cart per add, checkout_start on first checkout
 * interaction, order_paid only when payment is confirmed paid
 * (never at checkout for an unpaid/pending order).
 *
 * Payment honesty: Card/UPI are labelled pay-at-counter /
 * UPI-on-pickup unless Razorpay is configured (then UPI/online
 * create a payment link and stay pending until the webhook
 * confirms). The success banner states payment due when unpaid.
 */

import {
  createContext, useContext, useEffect, useMemo, useRef, useState,
} from "react";
import { submitOrderFlow } from "@/app/p/actions";
import { FlowForm, FlowSection } from "./FlowForm";
import { ConsentField, DietaryBadges, SelectField, TextAreaField, TextField } from "./fields";
import { firePageEvent } from "./Analytics";
import { contactError, inr, isValidGstin } from "./validate";
import type {
  CartLine, FlowBlockContext, MenuCategoryData, MenuItemData,
} from "./types";

interface CartState {
  lines: CartLine[];
  add: (item: MenuItemData) => void;
  setQty: (id: string, qty: number) => void;
  clear: () => void;
  total: number;
  count: number;
}

const CartContext = createContext<CartState | null>(null);
const useCart = () => {
  const cart = useContext(CartContext);
  if (!cart) throw new Error("Menu/order blocks need CartProvider");
  return cart;
};

export function CartProvider({ children }: { children: React.ReactNode }) {
  const [lines, setLines] = useState<CartLine[]>([]);
  const value = useMemo<CartState>(() => ({
    lines,
    add: (item) => setLines((prev) => {
      const found = prev.find((l) => l.item.id === item.id);
      return found
        ? prev.map((l) => l.item.id === item.id ? { ...l, qty: Math.min(99, l.qty + 1) } : l)
        : [...prev, { item, qty: 1 }];
    }),
    setQty: (id, qty) => setLines((prev) =>
      qty <= 0 ? prev.filter((l) => l.item.id !== id)
        : prev.map((l) => l.item.id === id ? { ...l, qty: Math.min(99, qty) } : l)),
    clear: () => setLines([]),
    total: lines.reduce((sum, l) => sum + l.item.price * l.qty, 0),
    count: lines.reduce((sum, l) => sum + l.qty, 0),
  }), [lines]);
  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

function QtyStepper({ item, theme }: { item: MenuItemData; theme?: FlowBlockContext["theme"] }) {
  const cart = useCart();
  const line = cart.lines.find((l) => l.item.id === item.id);
  if (item.soldOut)
    return <span className="shrink-0 rounded-full bg-black/10 px-3 py-1.5 text-sm font-semibold">Sold out</span>;
  if (!line)
    return (
      <button type="button" onClick={() => cart.add(item)}
        aria-label={`Add ${item.name} to cart`}
        className="shrink-0 px-4 py-2 text-sm font-semibold shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2"
        style={{ borderRadius: 999,
          background: theme?.button, color: theme?.buttonText }}>
        Add +
      </button>
    );
  return (
    <span className="flex shrink-0 items-center gap-2">
      <button type="button" aria-label={`Remove one ${item.name}`}
        onClick={() => cart.setQty(item.id, line.qty - 1)}
        className="h-9 w-9 rounded-full border border-black/15 font-bold focus-visible:outline-2 focus-visible:outline-offset-2">−</button>
      <span aria-live="polite" className="min-w-5 text-center font-bold">{line.qty}</span>
      <button type="button" aria-label={`Add one more ${item.name}`}
        onClick={() => cart.setQty(item.id, line.qty + 1)}
        className="h-9 w-9 rounded-full border border-black/15 font-bold focus-visible:outline-2 focus-visible:outline-offset-2">+</button>
    </span>
  );
}

export function LiveMenuBlock({
  ctx, heading, sub, categories, orderHref, emptyText, variant,
}: {
  ctx: FlowBlockContext; heading: string; sub?: string;
  categories: MenuCategoryData[]; orderHref?: string;
  emptyText?: string; variant?: string;
}) {
  const cart = useCart();
  const ref = useRef<HTMLElement>(null);
  const seen = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || seen.current) return;
    const fire = () => {
      if (seen.current) return;
      seen.current = true;
      firePageEvent(ctx.orgId, ctx.pageId, "view_menu", {
        categories: categories.length,
        items: categories.reduce((n, c) => n + c.items.length, 0),
      });
    };
    if (typeof IntersectionObserver === "undefined") { fire(); return; }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { fire(); io.disconnect(); }
    }, { threshold: 0.15 });
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <section ref={ref}>
      <h2 className="text-2xl font-bold sm:text-3xl"
        style={{ fontFamily: ctx.theme.headingFont }}>{heading}</h2>
      {sub && <p className="mt-2" style={{ color: ctx.theme.muted }}>{sub}</p>}
      {categories.length === 0 ? (
        <p className="mt-5 rounded-2xl p-5" style={{ background: ctx.theme.surface, color: ctx.theme.muted }}>
          {emptyText || "Our menu is being updated — please check back shortly, or contact us to order."}
        </p>
      ) : categories.map((cat) => (
        <div key={cat.name} className="mt-8">
          {cat.name && (
            <h3 className="text-lg font-bold" style={{ fontFamily: ctx.theme.headingFont }}>
              {cat.name}
            </h3>
          )}
          <div className={variant === "grid" || variant === "cards"
            ? "mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2" : "mt-2 divide-y divide-black/10"}>
            {cat.items.map((item) => (
              <div key={item.id}
                className={variant === "grid" || variant === "cards"
                  ? "flex items-start justify-between gap-4 rounded-3xl p-5 shadow-sm"
                  : "flex items-start justify-between gap-4 py-3.5"}
                style={variant === "grid" || variant === "cards"
                  ? { background: ctx.theme.surface } : undefined}>
                <span className={`min-w-0 break-words ${item.soldOut ? "opacity-55" : ""}`}>
                  <span className="font-medium">{item.name}</span>
                  {item.desc && (
                    <span className="block text-sm" style={{ color: ctx.theme.muted }}>
                      {item.desc}
                    </span>
                  )}
                  <DietaryBadges dietary={item.dietary} />
                  <span className="mt-1 block font-bold" style={{ color: ctx.theme.primary }}>
                    {inr(item.price)}
                  </span>
                </span>
                <span onClickCapture={(e) => {
                  // Add button inside QtyStepper adds via cart directly;
                  // beacon only on the initial Add (qty 0 -> 1).
                  const btn = (e.target as HTMLElement).closest("button");
                  if (btn && btn.textContent?.startsWith("Add") &&
                      !cart.lines.some((l) => l.item.id === item.id)) {
                    firePageEvent(ctx.orgId, ctx.pageId, "add_to_cart", {
                      itemId: item.productId ?? item.id, name: item.name, price: item.price,
                    });
                  }
                }}>
                  <QtyStepper item={item} theme={ctx.theme} />
                </span>
              </div>
            ))}
          </div>
        </div>
      ))}
      {cart.count > 0 && orderHref && (
        <a href={orderHref}
          className="sticky bottom-5 z-30 mt-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-4 font-semibold shadow-xl focus-visible:outline-2 focus-visible:outline-offset-2 sm:px-6"
          style={{ background: ctx.theme.button, color: ctx.theme.buttonText,
            borderRadius: ctx.theme.radius }}>
          <span>{cart.count} item{cart.count === 1 ? "" : "s"} · {inr(cart.total)}</span>
          <span>Review &amp; order →</span>
        </a>
      )}
    </section>
  );
}

const ORDER_TYPES = [
  { value: "pickup", label: "Pickup" },
  { value: "dine-in", label: "Dine-in" },
  { value: "delivery", label: "Delivery" },
];
/** Labels depend on whether online payment can actually happen.
 *  Without Razorpay keys, Card/UPI are collected in person — they
 *  must not read as paid-online options, and "Pay online" is hidden. */
function paymentMethodOptions(razorpayConfigured: boolean) {
  return [
    { value: "cod", label: "Pay at counter / on delivery" },
    { value: "upi", label: razorpayConfigured
        ? "UPI (pay via link after ordering)" : "UPI on pickup / delivery" },
    { value: "card", label: "Card at counter" },
    ...(razorpayConfigured
      ? [{ value: "razorpay", label: "Pay online (UPI / card link)" }] : []),
    { value: "cash", label: "Cash at counter / on delivery" },
    { value: "khata", label: "Khata / credit" },
  ];
}

export function OrderBlock({
  ctx, heading, sub, paymentMethods, fulfillment,
  razorpayConfigured = false,
}: {
  ctx: FlowBlockContext; heading: string; sub?: string;
  paymentMethods?: string[]; fulfillment?: string[];
  /** Server-checked env presence; false = no online payment offered. */
  razorpayConfigured?: boolean;
}) {
  const cart = useCart();
  const orderTypes = ORDER_TYPES.filter((t) =>
    !fulfillment?.length ||
    fulfillment.includes(t.value) ||
    (t.value === "dine-in" && fulfillment.includes("dine_in")));
  const [orderType, setOrderType] = useState(
    (orderTypes[0] ?? ORDER_TYPES[0]).value);
  const checkoutStarted = useRef(false);
  // One idempotency key per checkout attempt-set: retries of the same
  // cart reuse it (no duplicate orders); it rotates after success or
  // when the cart contents change.
  const idempotencyKey = useRef("");
  const cartSignature = cart.lines.map((l) => `${l.item.id}x${l.qty}`).join(",");
  const lastSignature = useRef("");
  if (cartSignature !== lastSignature.current) {
    lastSignature.current = cartSignature;
    idempotencyKey.current =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `ord-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  const allMethods = paymentMethodOptions(razorpayConfigured);
  const methods = allMethods.filter(
    (m) => !paymentMethods?.length || paymentMethods.includes(m.value)
  );

  const startCheckout = () => {
    if (checkoutStarted.current || cart.count === 0) return;
    checkoutStarted.current = true;
    firePageEvent(ctx.orgId, ctx.pageId, "checkout_start", {
      items: cart.count, total: cart.total,
    });
  };

  return (
    <FlowSection ctx={ctx} heading={heading} sub={sub}>
      {cart.count === 0 ? (
        <p className="mt-5 rounded-2xl border border-dashed border-black/15 p-5 text-center"
          style={{ color: ctx.theme.muted }}>
          Your cart is empty — add items from the menu above to place an order.
        </p>
      ) : (
        <div className="mt-5 divide-y divide-black/10">
          {cart.lines.map(({ item, qty }) => (
            <div key={item.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
              <span className="min-w-0 break-words">
                <span className="font-medium">{item.name}</span>
                <span className="block text-sm" style={{ color: ctx.theme.muted }}>
                  {inr(item.price)} each
                </span>
              </span>
              <span className="flex items-center gap-3">
                <QtyStepper item={item} theme={ctx.theme} />
                <span className="min-w-16 shrink-0 text-right font-bold">{inr(item.price * qty)}</span>
              </span>
            </div>
          ))}
          <p className="flex justify-between py-3 font-bold">
            <span>Total</span><span>{inr(cart.total)}</span>
          </p>
          <p className="pb-1 text-sm" style={{ color: ctx.theme.muted }}>
            Taxes and any delivery charge are confirmed with your order.
          </p>
        </div>
      )}
      <div onFocusCapture={startCheckout}>
        <FlowForm ctx={ctx} flow="order" submitLabel="Place order"
          action={(fd) => {
            fd.set("items", JSON.stringify(cart.lines.map((l) => ({
              id: l.item.id, productId: l.item.productId ?? null,
              name: l.item.name, price: l.item.price, qty: l.qty,
            }))));
            fd.set("idempotency_key", idempotencyKey.current);
            return submitOrderFlow(ctx.orgId, ctx.pageId, fd);
          }}
          validate={(fd) => {
            if (cart.count === 0) return "Your cart is empty — add items from the menu first.";
            const contact = contactError(
              { name: String(fd.get("name") ?? ""), phone: String(fd.get("phone") ?? ""),
                email: String(fd.get("email") ?? "") },
              { phoneRequired: true, emailRequired: true }
            );
            if (contact) return contact;
            const type = String(fd.get("order_type") ?? "");
            if (type === "dine-in" && !String(fd.get("table_number") ?? "").trim())
              return "Please add your table number for dine-in.";
            if (type === "delivery" && String(fd.get("delivery_address") ?? "").trim().length < 10)
              return "Please add a full delivery address.";
            const gstin = String(fd.get("gstin") ?? "").trim();
            if (gstin && !isValidGstin(gstin))
              return "That GSTIN doesn't look right — please check it, or leave it blank.";
            if (fd.get("consent") !== "on")
              return "Please tick the consent box so we can contact you about your order.";
            return null;
          }}
          onSuccess={(res) => {
            if (res.paid || res.ids?.paymentStatus === "paid")
              firePageEvent(ctx.orgId, ctx.pageId, "order_paid", {
                orderNumber: res.ids?.orderNumber ?? null, total: cart.total,
              });
            cart.clear();
            checkoutStarted.current = false;
          }}
          successExtra={(res) => {
            const num = res.ids?.orderNumber ?? res.ids?.order_number ?? res.ids?.orderId;
            const payLink = res.ids?.paymentLinkUrl;
            const paid = res.paid || res.ids?.paymentStatus === "paid";
            const totalPaise = Number(res.ids?.totalPaise ?? 0);
            const due = totalPaise > 0 ? ` ${inr(totalPaise / 100)}` : "";
            return (
              <>
                {num ? (
                  <span className="mt-1 block">Your order number is <strong>{String(num)}</strong> — please keep it handy.</span>
                ) : null}
                {!paid && (
                  <span className="mt-1 block">
                    {typeof payLink === "string" && payLink.startsWith("https://")
                      ? `Payment${due} is pending — please pay using the link below; your order is not paid yet.`
                      : `Payment${due} is due — please pay at the counter / on delivery. This order is not paid yet.`}
                  </span>
                )}
                {typeof payLink === "string" && payLink.startsWith("https://") ? (
                  <a href={payLink} target="_blank" rel="noreferrer"
                    className="mt-2 inline-block rounded-full bg-white px-5 py-2 font-semibold text-emerald-950 focus-visible:outline-2 focus-visible:outline-offset-2">
                    Pay now →
                  </a>
                ) : null}
              </>
            );
          }}>
          <TextField name="name" label="Your name" required autoComplete="name" />
          <TextField name="phone" label="Mobile / WhatsApp (+91)" required type="tel"
            autoComplete="tel" inputMode="tel" placeholder="+91 98765 43210" />
          <TextField name="email" label="Email (for confirmation & invoice)" required type="email"
            autoComplete="email" className="sm:col-span-2" />
          <SelectField name="order_type" label="Order type" required
            options={orderTypes.length ? orderTypes : ORDER_TYPES} value={orderType} onChange={setOrderType} />
          <SelectField name="payment_method" label="Payment method" required
            options={methods.length ? methods : allMethods} />
          {orderType === "dine-in" && (
            <TextField name="table_number" label="Table number" required
              placeholder="e.g. 12" className="sm:col-span-2" />
          )}
          {orderType === "delivery" && (
            <TextAreaField name="delivery_address" label="Delivery address" required
              placeholder="House / flat, street, area, city, PIN code"
              className="sm:col-span-2" />
          )}
          <TextField name="gstin" label="GSTIN (optional, for a GST invoice)"
            placeholder="22AAAAA0000A1Z5" className="sm:col-span-2" />
          <TextAreaField name="notes" label="Notes (optional)"
            placeholder="Less spicy, no onion, call on arrival…"
            className="sm:col-span-2" />
          <ConsentField muted={ctx.theme.muted}>
            I agree to be contacted about this order on phone/WhatsApp/email.
          </ConsentField>
        </FlowForm>
      </div>
    </FlowSection>
  );
}
