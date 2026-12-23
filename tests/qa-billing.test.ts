import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  activationTerms,
  activatePlanWithClient,
  classifyCapturedPayment,
  classifyPaymentLinkPaid,
  classifySubscriptionCharge,
  hmacHex,
  signatureMatches,
  validateActivation,
  validateOrderPayment,
  BillingValidationError,
  type BillingDb,
} from "../src/lib/billing-core.ts";
import {
  effectivePlanId, monthlyChargePaise, planById, trialDaysLeft,
} from "../src/lib/plans.ts";

/**
 * Billing QA: exact-price/currency/status verification, org ownership,
 * atomic-activation orchestration (RPC path + pre-migration fallback
 * recovery), duplicate/concurrent replay behaviour, trials and limits.
 * Mocked DB only — no real payments. The RPC's transactional
 * guarantees are Postgres-verified against the migration itself.
 */

const ORG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
// Charges are price + 18% GST (P0 §2.11); annual charge = 10× monthly
// charge for these price points, which the *10 assertions below use.
const STARTER = monthlyChargePaise(planById("starter"));
const GROWTH = monthlyChargePaise(planById("growth"));
const SCALE = monthlyChargePaise(planById("scale"));

/* ---------------- exact price / currency ---------------- */

test("only exact monthly or annual INR prices activate a plan", () => {
  assert.deepEqual(activationTerms("starter", STARTER, "INR"),
    { interval: "monthly", periodDays: 30 });
  assert.deepEqual(activationTerms("starter", STARTER * 10, "INR"),
    { interval: "annual", periodDays: 365 });
  // Underpay, overpay, and "pay Starter, claim Scale" all fail.
  assert.equal(activationTerms("growth", GROWTH - 100, "INR"), null);
  assert.equal(activationTerms("growth", GROWTH + 100, "INR"), null);
  assert.equal(activationTerms("scale", STARTER, "INR"), null);
  assert.equal(activationTerms("scale", GROWTH * 10, "INR"), null);
  // Foreign currency / missing currency / fractional paise fail.
  assert.equal(activationTerms("starter", STARTER, "USD"), null);
  assert.equal(activationTerms("starter", STARTER, undefined), null);
  assert.equal(activationTerms("starter", STARTER + 0.5, "INR"), null);
  assert.equal(activationTerms("starter", 0, "INR"), null);
});

test("validateActivation rejects annual-sized subscription charges and junk", () => {
  assert.throws(
    () => validateActivation({
      orgId: ORG_A, plan: "growth", paymentId: "pay_1", orderId: null,
      amountPaise: GROWTH * 10, currency: "INR", razorpaySubscriptionId: "sub_1",
    }),
    BillingValidationError
  );
  assert.throws(
    () => validateActivation({
      orgId: "", plan: "growth", paymentId: "pay_1", orderId: null, amountPaise: GROWTH,
    }),
    BillingValidationError
  );
  assert.throws(
    () => validateActivation({
      orgId: ORG_A, plan: "growth", paymentId: "", orderId: null, amountPaise: GROWTH,
    }),
    BillingValidationError
  );
});

/* ---------------- checkout order/payment binding ---------------- */

const goodOrder = {
  id: "order_1", amount: GROWTH, amount_paid: GROWTH, currency: "INR",
  status: "paid", notes: { org_id: ORG_A, plan: "growth" },
};
const goodPayment = {
  id: "pay_1", order_id: "order_1", amount: GROWTH, currency: "INR",
  status: "captured", notes: { org_id: ORG_A, plan: "growth" },
};
const check = (order: object, payment: object, org = ORG_A) =>
  validateOrderPayment({
    order, payment,
    expectedOrderId: "order_1", expectedPaymentId: "pay_1", expectedOrgId: org,
  });

test("checkout verification accepts only the exact captured payment for this workspace", () => {
  const ok = check(goodOrder, goodPayment);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value.plan, "growth");
    assert.equal(ok.value.amountPaise, GROWTH);
    assert.equal(ok.value.orgId, ORG_A);
  }
  // Another workspace replaying this order+payment+signature.
  assert.equal(check(goodOrder, goodPayment, ORG_B).ok, false);
  // Payment from a different (cheaper) order.
  assert.equal(check(goodOrder, { ...goodPayment, order_id: "order_2" }).ok, false);
  // Not captured / order not paid / partial amount_paid.
  assert.equal(check(goodOrder, { ...goodPayment, status: "authorized" }).ok, false);
  assert.equal(check({ ...goodOrder, status: "attempted" }, goodPayment).ok, false);
  assert.equal(check({ ...goodOrder, amount_paid: GROWTH - 1 }, goodPayment).ok, false);
  // Amount tampering between order and payment, foreign currency.
  assert.equal(check(goodOrder, { ...goodPayment, amount: STARTER }).ok, false);
  assert.equal(check({ ...goodOrder, currency: "USD" }, { ...goodPayment, currency: "USD" }).ok, false);
  // Notes claiming Scale on a Growth-priced order.
  assert.equal(
    check({ ...goodOrder, notes: { org_id: ORG_A, plan: "scale" } }, goodPayment).ok,
    false
  );
  // Annual order activates annual terms.
  const annual = check(
    { ...goodOrder, amount: GROWTH * 10, amount_paid: GROWTH * 10 },
    { ...goodPayment, amount: GROWTH * 10 }
  );
  assert.equal(annual.ok, true);
});

/* ---------------- webhook classification ---------------- */

test("payment.captured: invoice payments ignored, invalid plan payments rejected", () => {
  assert.equal(
    classifyCapturedPayment({
      id: "pay_9", amount: 50000, currency: "INR", status: "captured",
      notes: { org_id: ORG_A, invoice_id: "inv_1" },
    }).kind,
    "ignore"
  );
  const base = {
    id: "pay_9", order_id: "order_9", amount: STARTER, currency: "INR",
    status: "captured", notes: { org_id: ORG_A, plan: "starter" },
  };
  assert.equal(classifyCapturedPayment(base).kind, "activate");
  assert.equal(classifyCapturedPayment({ ...base, status: "failed" }).kind, "invalid");
  assert.equal(classifyCapturedPayment({ ...base, currency: "USD" }).kind, "invalid");
  assert.equal(classifyCapturedPayment({ ...base, amount: STARTER - 1 }).kind, "invalid");
  assert.equal(
    classifyCapturedPayment({ ...base, notes: { org_id: ORG_A, plan: "scale" } }).kind,
    "invalid"
  );
  assert.equal(
    classifyCapturedPayment({ ...base, notes: { plan: "starter" } }).kind,
    "invalid"
  );
});

test("subscription charge: binds payment to subscription, exact monthly INR only", () => {
  const sub = {
    id: "sub_1", status: "active",
    current_end: Math.floor(Date.now() / 1000) + 30 * 86400,
    notes: { org_id: ORG_A, plan: "growth" },
  };
  const payment = {
    id: "pay_2", order_id: "order_2", subscription_id: "sub_1",
    amount: GROWTH, currency: "INR", status: "captured",
  };
  const ok = classifySubscriptionCharge(sub, payment);
  assert.equal(ok.kind, "activate");
  if (ok.kind === "activate") {
    assert.equal(ok.input.razorpaySubscriptionId, "sub_1");
    assert.ok(ok.input.currentPeriodEnd);
  }
  assert.equal(
    classifySubscriptionCharge(sub, { ...payment, subscription_id: "sub_other" }).kind,
    "invalid"
  );
  assert.equal(
    classifySubscriptionCharge(sub, { ...payment, amount: GROWTH * 10 }).kind,
    "invalid"
  );
  assert.equal(
    classifySubscriptionCharge({ ...sub, status: "cancelled" }, payment).kind,
    "invalid"
  );
  assert.equal(
    classifySubscriptionCharge(sub, { ...payment, status: "authorized" }).kind,
    "invalid"
  );
});

test("payment_link.paid records the captured amount, never assumes full payment", () => {
  const link = { id: "plink_1", notes: { org_id: ORG_A, invoice_id: "inv_1" } };
  const partial = classifyPaymentLinkPaid(link, {
    id: "pay_3", amount: 10000, currency: "INR", status: "captured",
  });
  assert.equal(partial.kind, "record");
  if (partial.kind === "record") assert.equal(partial.amountPaise, 10000);
  assert.equal(
    classifyPaymentLinkPaid(link, { id: "pay_3", amount: 10000, currency: "USD", status: "captured" }).kind,
    "invalid"
  );
  assert.equal(
    classifyPaymentLinkPaid(link, { id: "pay_3", amount: 10000, currency: "INR", status: "failed" }).kind,
    "invalid"
  );
  assert.equal(classifyPaymentLinkPaid({ notes: {} }, { id: "pay_3" }).kind, "ignore");
});

test("signatures are HMAC-SHA256 and compared in constant time shape", () => {
  const sig = hmacHex("secret", "order_1|pay_1");
  assert.equal(signatureMatches(sig, sig), true);
  assert.equal(signatureMatches(sig, hmacHex("secret", "order_1|pay_2")), false);
  assert.equal(signatureMatches(sig, "short"), false);
  assert.equal(signatureMatches(sig, ""), false);
});

/* ---------------- trials & limits ---------------- */

test("trial gives Growth limits only while unexpired and only on Free", () => {
  const now = new Date("2026-12-23T00:00:00Z");
  const future = new Date(now.getTime() + 5 * 86400000).toISOString();
  const past = new Date(now.getTime() - 86400000).toISOString();
  assert.equal(effectivePlanId("free", future, now), "growth");
  assert.equal(effectivePlanId("free", past, now), "free");
  assert.equal(effectivePlanId("free", null, now), "free");
  assert.equal(effectivePlanId("starter", future, now), "starter");
  assert.equal(effectivePlanId("bogus", past, now), "free");
  assert.equal(trialDaysLeft(future, now), 5);
  assert.equal(trialDaysLeft(past, now), 0);
  // Limit ladder is monotonic: paying more never shrinks limits.
  const ladder = ["free", "starter", "growth", "scale"].map(planById);
  for (let i = 1; i < ladder.length; i++) {
    assert.ok(ladder[i].seats > ladder[i - 1].seats);
    assert.ok(ladder[i].records > ladder[i - 1].records);
    assert.ok(ladder[i].forms > ladder[i - 1].forms);
    assert.ok(ladder[i].pricePaise > ladder[i - 1].pricePaise);
  }
});

/* ---------------- activation orchestration (mocked DB) ---------------- */

type Row = Record<string, unknown>;

class FakeDb implements BillingDb {
  payments: Row[] = [];
  subscriptions = new Map<string, Row>();
  organizations = new Map<string, Row>([
    [ORG_A, { id: ORG_A, plan: "free" }],
    [ORG_B, { id: ORG_B, plan: "free" }],
  ]);
  audit: Row[] = [];
  rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  rpcResult: { data: unknown; error: { message: string; code?: string } | null } = {
    data: true, error: null,
  };
  failNextUpsert = false;

  async rpc(fn: string, args: Record<string, unknown>) {
    this.rpcCalls.push({ fn, args });
    return this.rpcResult;
  }

  from(table: string) {
    const db = this;
    const filters: Array<(r: Row) => boolean> = [];
    let op: "select" | "update" = "select";
    let updateRow: Row = {};
    const rows = (): Row[] => {
      const all =
        table === "payments" ? db.payments
        : table === "subscriptions" ? [...db.subscriptions.values()]
        : table === "organizations" ? [...db.organizations.values()]
        : db.audit;
      return all.filter((r) => filters.every((f) => f(r)));
    };
    const builder = {
      insert(row: Row) {
        if (table === "payments") {
          if (db.payments.some((p) => p.razorpay_payment_id === row.razorpay_payment_id)) {
            return Promise.resolve({
              error: { message: "duplicate key value violates unique constraint" },
            });
          }
          db.payments.push({ ...row, created_at: new Date().toISOString() });
        } else if (table === "audit_events") {
          db.audit.push(row);
        }
        return Promise.resolve({ error: null });
      },
      upsert(row: Row) {
        if (db.failNextUpsert) {
          db.failNextUpsert = false;
          return Promise.resolve({ error: { message: "connection reset" } });
        }
        const existing = db.subscriptions.get(row.org_id as string) ?? {};
        db.subscriptions.set(row.org_id as string, { ...existing, ...row });
        return Promise.resolve({ error: null });
      },
      update(row: Row) {
        op = "update";
        updateRow = row;
        return builder;
      },
      select() {
        return builder;
      },
      eq(col: string, val: unknown) {
        filters.push((r) => r[col] === val);
        return builder;
      },
      gt(col: string, val: unknown) {
        filters.push((r) => String(r[col]) > String(val));
        return builder;
      },
      limit() {
        return builder;
      },
      maybeSingle() {
        return Promise.resolve({ data: rows()[0] ?? null, error: null });
      },
      then(resolve: (v: { data: Row[]; error: null }) => void) {
        if (op === "update") {
          for (const r of rows()) Object.assign(r, updateRow);
          resolve({ data: rows(), error: null });
        } else {
          resolve({ data: rows(), error: null });
        }
      },
    };
    return builder;
  }
}

const growthInput = {
  orgId: ORG_A, plan: "growth" as const, paymentId: "pay_1",
  orderId: "order_1", amountPaise: GROWTH, currency: "INR",
};

test("activation goes through the atomic RPC with exact parameters", async () => {
  const db = new FakeDb();
  assert.equal(await activatePlanWithClient(db, growthInput), true);
  assert.equal(db.rpcCalls.length, 1);
  assert.equal(db.rpcCalls[0].fn, "activate_paid_plan");
  assert.deepEqual(db.rpcCalls[0].args, {
    p_org_id: ORG_A, p_plan: "growth", p_payment_id: "pay_1",
    p_order_id: "order_1", p_amount_paise: GROWTH, p_currency: "INR",
    p_period_days: 30, p_current_period_end: null,
    p_razorpay_subscription_id: null,
  });
  // Duplicate webhook: RPC reports already-applied, no error, no re-apply.
  db.rpcResult = { data: false, error: null };
  assert.equal(await activatePlanWithClient(db, growthInput), false);
});

test("RPC DB failure throws (caller 5xx -> Razorpay retries), mismatch is permanent", async () => {
  const db = new FakeDb();
  db.rpcResult = { data: null, error: { message: "deadlock detected" } };
  await assert.rejects(() => activatePlanWithClient(db, growthInput), /deadlock/);
  db.rpcResult = { data: null, error: { message: "payment_mismatch: other workspace" } };
  await assert.rejects(
    () => activatePlanWithClient(db, growthInput),
    BillingValidationError
  );
  // Invalid amount never reaches the DB at all.
  const db2 = new FakeDb();
  await assert.rejects(
    () => activatePlanWithClient(db2, { ...growthInput, amountPaise: STARTER }),
    BillingValidationError
  );
  assert.equal(db2.rpcCalls.length, 0);
});

test("fallback: partial activation is finished by the duplicate retry, then no-ops", async () => {
  const db = new FakeDb();
  db.rpcResult = { data: null, error: { message: "function missing", code: "PGRST202" } };
  db.failNextUpsert = true; // ledger insert lands, subscription write dies
  await assert.rejects(() => activatePlanWithClient(db, growthInput), /connection reset/);
  assert.equal(db.payments.length, 1);
  assert.equal(db.organizations.get(ORG_A)?.plan, "free"); // not yet entitled
  // Razorpay retry / duplicate webhook recovers instead of acking.
  assert.equal(await activatePlanWithClient(db, growthInput), true);
  assert.equal(db.organizations.get(ORG_A)?.plan, "growth");
  assert.equal(db.subscriptions.get(ORG_A)?.status, "active");
  const periodEnd = db.subscriptions.get(ORG_A)?.current_period_end;
  // Third delivery: already applied — period must not extend again.
  assert.equal(await activatePlanWithClient(db, growthInput), false);
  assert.equal(db.subscriptions.get(ORG_A)?.current_period_end, periodEnd);
  assert.equal(db.payments.length, 1);
});

test("fallback: cross-workspace replay of a payment id is rejected", async () => {
  const db = new FakeDb();
  db.rpcResult = { data: null, error: { message: "function missing", code: "42883" } };
  assert.equal(await activatePlanWithClient(db, growthInput), true);
  await assert.rejects(
    () => activatePlanWithClient(db, { ...growthInput, orgId: ORG_B }),
    BillingValidationError
  );
  assert.equal(db.organizations.get(ORG_B)?.plan, "free");
});

test("fallback: replay of a long-expired payment never resurrects the plan", async () => {
  const db = new FakeDb();
  db.rpcResult = { data: null, error: { message: "function missing", code: "PGRST202" } };
  db.payments.push({
    org_id: ORG_A, plan: "growth", amount_paise: GROWTH, currency: "INR",
    razorpay_payment_id: "pay_old",
    created_at: new Date(Date.now() - 90 * 86400000).toISOString(),
  });
  assert.equal(
    await activatePlanWithClient(db, { ...growthInput, paymentId: "pay_old" }),
    false
  );
  assert.equal(db.organizations.get(ORG_A)?.plan, "free");
});

test("fallback: early same-plan renewal extends from period end, not from now", async () => {
  const db = new FakeDb();
  db.rpcResult = { data: null, error: { message: "function missing", code: "PGRST202" } };
  const paidThrough = new Date(Date.now() + 10 * 86400000);
  db.subscriptions.set(ORG_A, {
    org_id: ORG_A, plan: "growth", status: "active",
    current_period_end: paidThrough.toISOString(),
  });
  db.organizations.set(ORG_A, { id: ORG_A, plan: "growth" });
  assert.equal(await activatePlanWithClient(db, growthInput), true);
  const end = Date.parse(db.subscriptions.get(ORG_A)?.current_period_end as string);
  assert.ok(Math.abs(end - (paidThrough.getTime() + 30 * 86400000)) < 5000);
});

/* ---------------- source guards for the wiring ---------------- */

test("subscribe never writes entitlement before payment; webhook cancel matches subscription id", () => {
  const subscribe = readFileSync(
    new URL("../src/app/api/billing/subscribe/route.ts", import.meta.url), "utf8"
  );
  // Every upsert payload in subscribe is the Razorpay plan-id cache
  // only — exactly { org_id, razorpay_plan_id }, no entitlement keys
  // (plan/status/razorpay_subscription_id/cancel_at_period_end are
  // written by webhook activation after payment). Inspect each
  // payload object itself: a lazy [\s\S]*? scan for "plan:" crosses
  // the closing braces and false-matches the response's plan field.
  const upserts = [...subscribe.matchAll(/\.upsert\(\s*\{([^}]*)\}/g)];
  assert.ok(upserts.length >= 1, "subscribe caches the Razorpay plan id");
  for (const [, payload] of upserts) {
    const keys = [...payload.matchAll(/(?:^|,)\s*([a-z_]+)\s*:/g)]
      .map((m) => m[1]).sort();
    assert.deepEqual(keys, ["org_id", "razorpay_plan_id"],
      `subscribe upsert must cache only the plan id, got keys ${keys}`);
  }
  assert.ok(!subscribe.includes("razorpay_subscription_id: subJson.id"),
    "subscribe must not point the workspace at an unpaid subscription");
  const webhook = readFileSync(
    new URL("../src/app/api/webhooks/razorpay/route.ts", import.meta.url), "utf8"
  );
  assert.ok(webhook.includes('.eq("razorpay_subscription_id", sub.id)'),
    "cancel/halt must match the current subscription id");
  const verify = readFileSync(
    new URL("../src/app/api/billing/verify/route.ts", import.meta.url), "utf8"
  );
  assert.ok(verify.includes("expectedOrgId: org.orgId"),
    "checkout verification must bind the order to the signed-in workspace");
});
