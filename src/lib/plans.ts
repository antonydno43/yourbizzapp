/**
 * YourBizz plans — the single source of truth for pricing and limits.
 * Landing page, billing page, checkout API and limit enforcement all
 * read from here, so a price can never disagree between marketing and
 * the amount Razorpay actually charges.
 *
 * Prices are per workspace / month in INR (paise for Razorpay).
 * GST is extra and stated on the pricing surfaces.
 */

export type PlanId = "free" | "starter" | "growth" | "scale";

export interface Plan {
  id: PlanId;
  name: string;
  pricePaise: number;
  priceLabel: string;
  per: string;
  tagline: string;
  seats: number;
  records: number; // leads + contacts
  forms: number;
  workflows: number;
  features: string[];
}

export const PLANS: Plan[] = [
  {
    id: "free",
    name: "Free",
    pricePaise: 0,
    priceLabel: "₹0",
    per: "forever",
    tagline: "For a founder getting organised",
    seats: 3,
    records: 500,
    forms: 1,
    workflows: 1,
    features: [
      "Up to 3 users",
      "CRM: leads, contacts, deals, tasks",
      "1 web-to-lead form",
      "Desk tickets & basic reports",
      "500 records",
    ],
  },
  {
    id: "starter",
    name: "Starter",
    pricePaise: 49900,
    priceLabel: "₹499",
    per: "per workspace / month",
    tagline: "For small teams that sell every day",
    seats: 10,
    records: 5000,
    forms: 5,
    workflows: 10,
    features: [
      "Up to 10 users",
      "Everything in Free",
      "Books: GST invoices & expenses",
      "Projects & People (HR-lite)",
      "5 web forms · 10 workflows",
      "Email campaigns via Resend",
    ],
  },
  {
    id: "growth",
    name: "Growth",
    pricePaise: 99900,
    priceLabel: "₹999",
    per: "per workspace / month",
    tagline: "For growing companies replacing Zoho One",
    seats: 25,
    records: 50000,
    forms: 25,
    workflows: 50,
    features: [
      "Up to 25 users",
      "Everything in Starter",
      "WhatsApp + automation",
      "Inventory with low-stock alerts",
      "YourBizz Intelligence insights",
      "25 web forms · 50 workflows",
    ],
  },
  {
    id: "scale",
    name: "Scale",
    pricePaise: 249900,
    priceLabel: "₹2,499",
    per: "per workspace / month",
    tagline: "For companies running everything on YourBizz",
    seats: 100,
    records: 500000,
    forms: 100,
    workflows: 500,
    features: [
      "Up to 100 users",
      "Everything in Growth",
      "Advanced reports & forecast",
      "Custom fields & pipelines",
      "Priority support & onboarding",
      "100 web forms · 500 workflows",
    ],
  },
];

export const PAID_PLANS: Plan[] = PLANS.filter((p) => p.id !== "free");

export function planById(id: string | null | undefined): Plan {
  return PLANS.find((p) => p.id === id) ?? PLANS[0];
}

export function isPaidPlanId(id: unknown): id is Exclude<PlanId, "free"> {
  return id === "starter" || id === "growth" || id === "scale";
}

/**
 * The plan whose limits actually apply right now. A free workspace
 * inside its 14-day trial gets Growth limits; a paid workspace always
 * gets what it paid for.
 */
export function effectivePlanId(
  plan: string | null | undefined,
  trialEndsAt: string | null | undefined,
  now: Date = new Date()
): PlanId {
  const base = planById(plan).id;
  if (base !== "free") return base;
  if (trialEndsAt && new Date(trialEndsAt).getTime() > now.getTime()) {
    return "growth";
  }
  return "free";
}

export function trialDaysLeft(
  trialEndsAt: string | null | undefined,
  now: Date = new Date()
): number {
  if (!trialEndsAt) return 0;
  const ms = new Date(trialEndsAt).getTime() - now.getTime();
  return ms <= 0 ? 0 : Math.ceil(ms / 86400000);
}

/** Annual billing: pay for 10 months, get 12 (2 months free). */
export function annualPricePaise(plan: Plan): number {
  return plan.pricePaise * 10;
}
