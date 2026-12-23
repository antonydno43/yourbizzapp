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

/* ---------------- GST on subscriptions (P0 §2.11) ----------------
 * Prices above are ex-GST and advertised "+ GST", so the amount
 * actually charged is price + 18% GST. Checkout, Razorpay
 * subscriptions and activation validation all use these helpers —
 * charging the bare price while advertising "+GST" was the defect. */
export const SUBSCRIPTION_GST_PERCENT = 18;

export function gstOnPaise(exGstPaise: number): number {
  return Math.round((exGstPaise * SUBSCRIPTION_GST_PERCENT) / 100);
}

/** What Razorpay charges for one month: price + GST. */
export function monthlyChargePaise(plan: Plan): number {
  return plan.pricePaise + gstOnPaise(plan.pricePaise);
}

/** What Razorpay charges for a year (10 months ex-GST) + GST. */
export function annualChargePaise(plan: Plan): number {
  const base = annualPricePaise(plan);
  return base + gstOnPaise(base);
}

/**
 * GST breakup of a GST-inclusive charge, for the tax invoice.
 * Returns null when the amount is not a GST-inclusive plan charge
 * (e.g. a legacy pre-GST payment) so the invoice can say so honestly
 * instead of inventing a tax split.
 */
export function subscriptionGstBreakup(
  planId: string | null | undefined,
  chargedPaise: number
): { basePaise: number; gstPaise: number; totalPaise: number; interval: "monthly" | "annual" } | null {
  const plan = planById(planId);
  if (plan.id === "free") return null;
  if (chargedPaise === monthlyChargePaise(plan)) {
    return {
      basePaise: plan.pricePaise,
      gstPaise: gstOnPaise(plan.pricePaise),
      totalPaise: chargedPaise,
      interval: "monthly",
    };
  }
  if (chargedPaise === annualChargePaise(plan)) {
    const base = annualPricePaise(plan);
    return {
      basePaise: base,
      gstPaise: gstOnPaise(base),
      totalPaise: chargedPaise,
      interval: "annual",
    };
  }
  return null;
}

/* ---------------- Per-plan app gating (P0 §2.11) ----------------
 * Only apps the plan features above explicitly advertise as a higher
 * tier are gated — no invented pricing for unadvertised apps:
 *   Starter+: Books, Projects, People, Campaigns
 *   Growth+:  WhatsApp, Automation, Inventory
 * Everything else (CRM, Quotes, Forms, Desk, Pages, Urbis, reports…)
 * is on every plan, matching "Desk tickets & basic reports" on Free.
 * Trial workspaces use their effective (Growth) plan, so nothing is
 * locked during the trial. Enforced in proxy.ts (route level) and
 * reflected in the sidebar nav. */
export const PLAN_APP_MIN_PLAN: Record<string, PlanId> = {
  books: "starter",
  projects: "starter",
  people: "starter",
  campaigns: "starter",
  whatsapp: "growth",
  automation: "growth",
  inventory: "growth",
};

const PLAN_RANK: Record<PlanId, number> = {
  free: 0, starter: 1, growth: 2, scale: 3,
};

export function planAllowsApp(plan: PlanId, appId: string): boolean {
  const min = PLAN_APP_MIN_PLAN[appId];
  if (!min) return true;
  return PLAN_RANK[plan] >= PLAN_RANK[min];
}

/** Dashboard path → gated app id, or null when not gated. */
export function gatedAppForPath(pathname: string): string | null {
  const m = /^\/dashboard\/([a-z-]+)(?:\/|$)/.exec(pathname);
  if (!m) return null;
  return m[1] in PLAN_APP_MIN_PLAN ? m[1] : null;
}

export function planAllowsPath(plan: PlanId, pathname: string): boolean {
  const app = gatedAppForPath(pathname);
  return app === null || planAllowsApp(plan, app);
}

/* ---------------- Limit decisions (pure, test-pinned) ---------------- */

export interface LimitDecision {
  allowed: boolean;
  limit: number;
  used: number;
  /** User-facing reason when blocked; null when allowed. */
  message: string | null;
}

export function workflowLimitDecision(
  plan: PlanId,
  currentWorkflows: number
): LimitDecision {
  const p = planById(plan);
  const allowed = currentWorkflows < p.workflows;
  return {
    allowed,
    limit: p.workflows,
    used: currentWorkflows,
    message: allowed
      ? null
      : `Your ${p.name} plan includes ${p.workflows} workflow${p.workflows === 1 ? "" : "s"} and ${currentWorkflows} already exist. Delete a workflow or upgrade in Billing — nothing was created.`,
  };
}

export function recordLimitDecision(
  plan: PlanId,
  currentRecords: number,
  adding = 1
): LimitDecision {
  const p = planById(plan);
  const allowed = currentRecords + adding <= p.records;
  return {
    allowed,
    limit: p.records,
    used: currentRecords,
    message: allowed
      ? null
      : `Your ${p.name} plan includes ${p.records.toLocaleString("en-IN")} records (leads + contacts) and ${currentRecords.toLocaleString("en-IN")} already exist. Upgrade in Billing to add more — nothing was created.`,
  };
}
