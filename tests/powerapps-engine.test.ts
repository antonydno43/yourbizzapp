import { test } from "node:test";
import assert from "node:assert/strict";
import {
  and, cmp, evaluateExpression, evaluateFormula, fieldEq, fieldRef,
  isBlank, lit, not, or, parseFormula, ref, validateExpression,
  validateFormula,
} from "../src/lib/custom-apps/expressions.ts";
import {
  applyAppEditIntent, diffSchema, isFieldVisible, planCustomApp,
  planErrors, sampleRecordsFor, validateAppPlan, validateRecordValues,
  visibleFields, type AppField,
} from "../src/lib/custom-apps/plan.ts";

/**
 * Phase 2 Power Apps engine: declarative expression AST (allowlisted,
 * no eval), computed-field formulas, visibility rules, validation
 * spec, defaults/unique, screens spec in generated plans.
 */

const ctx = {
  field: { status: "Approved", quantity: "3", tags: ["VIP", "Urgent"], note: "" },
  this: { status: "Approved" },
  user: { role: "manager", id: "u1", email: "m@example.in" },
};

test("evaluator: comparisons, logic, refs, blank, contains", () => {
  assert.equal(evaluateExpression(fieldEq("status", "approved"), ctx), true);
  assert.equal(evaluateExpression(fieldEq("status", "Rejected"), ctx), false);
  assert.equal(evaluateExpression(cmp("gt", fieldRef("quantity"), lit(2)), ctx), true);
  assert.equal(evaluateExpression(cmp("lte", fieldRef("quantity"), lit(3)), ctx), true);
  assert.equal(evaluateExpression(cmp("neq", ref("$user.role"), lit("viewer")), ctx), true);
  assert.equal(evaluateExpression(cmp("eq", ref("$this.status"), lit("Approved")), ctx), true);
  assert.equal(evaluateExpression(cmp("contains", fieldRef("tags"), lit("vip")), ctx), true);
  assert.equal(evaluateExpression(cmp("contains", fieldRef("status"), lit("prov")), ctx), true);
  assert.equal(evaluateExpression(cmp("startsWith", fieldRef("status"), lit("app")), ctx), true);
  assert.equal(evaluateExpression(isBlank(fieldRef("note")), ctx), true);
  assert.equal(evaluateExpression(isBlank(fieldRef("missing")), ctx), true);
  assert.equal(evaluateExpression(
    and(fieldEq("status", "Approved"), not(fieldEq("status", "Rejected"))), ctx), true);
  assert.equal(evaluateExpression(
    or(fieldEq("status", "Rejected"), cmp("eq", ref("$user.role"), lit("manager"))), ctx), true);
});

test("evaluator: malformed/unknown trees fail closed, never throw", () => {
  const bad = [
    { op: "eval", arg: { value: "1" } },
    { op: "eq", left: { ref: "$field.__proto__" }, right: { value: "x" } },
    { op: "eq", left: { ref: "$user.password" }, right: { value: "x" } },
    { op: "and", args: [] },
    null, "status == Approved", 42,
  ];
  for (const expr of bad)
    assert.equal(evaluateExpression(expr as never, ctx), false, JSON.stringify(expr));
});

test("validator: rejects unknown ops/refs, accepts allowlisted tree", () => {
  assert.deepEqual(validateExpression(
    and(fieldEq("status", "Approved"), cmp("gt", fieldRef("quantity"), lit(0))),
    { fieldKeys: ["status", "quantity"] }), []);
  assert.ok(validateExpression({ op: "regex", left: fieldRef("status"), right: lit(".*") })
    .some((e) => e.includes("unknown op")));
  assert.ok(validateExpression(fieldEq("nope", "x"), { fieldKeys: ["status"] })
    .some((e) => e.includes("not a field")));
  assert.ok(validateExpression(cmp("eq", ref("$user.password"), lit("x")))
    .some((e) => e.includes("unknown ref")));
  assert.ok(validateExpression(cmp("eq", ref("status"), lit("x")))
    .some((e) => e.includes("unknown ref")));
  assert.ok(validateExpression({ op: "eq", left: { ref: "$field.status", value: 1 }, right: lit(1) })
    .length > 0);
  let deep: unknown = fieldEq("status", "x");
  for (let i = 0; i < 15; i++) deep = { op: "not", arg: deep };
  assert.ok(validateExpression(deep).some((e) => e.includes("too deep")));
});

test("formula: precedence, parentheses, $field refs, div-by-zero, junk", () => {
  const values = { quantity: "3", unit_price: 250, discount: "50" };
  assert.equal(evaluateFormula("quantity * unit_price", values), 750);
  assert.equal(evaluateFormula("(unit_price - discount) * quantity", values), 600);
  assert.equal(evaluateFormula("quantity + unit_price * 2", values), 503);
  assert.equal(evaluateFormula("$field.quantity * $field.unit_price", values), 750);
  assert.equal(evaluateFormula("-discount + unit_price", values), 200);
  assert.equal(evaluateFormula("unit_price / 0", values), null);
  assert.equal(evaluateFormula("quantity * missing", values), null);
  for (const junk of ["", "quantity *", "quantity; process.exit()", "quantity ** 2",
    "quantity()", "a b", "(quantity", "quantity * 'x'"])
    assert.ok("error" in parseFormula(junk), junk);
  assert.deepEqual(validateFormula("quantity * unit_price",
    [{ key: "quantity", type: "number" }, { key: "unit_price", type: "currency" }]), []);
  assert.ok(validateFormula("quantity * status",
    [{ key: "quantity", type: "number" }, { key: "status", type: "select" }])
    .some((e) => e.includes("not numeric")));
  assert.ok(validateFormula("quantity * ghost",
    [{ key: "quantity", type: "number" }]).some((e) => e.includes("unknown field")));
});

const orderFields: AppField[] = [
  { key: "quantity", label: "Quantity", type: "number", required: true,
    defaultValue: "1", validation: { min: 0, max: 1000 } },
  { key: "unit_price", label: "Unit price", type: "currency", required: true },
  { key: "total", label: "Total", type: "computed", formula: "quantity * unit_price" },
  { key: "status", label: "Status", type: "select",
    options: ["New", "Approved"], defaultValue: "New" },
  { key: "discount", label: "Discount", type: "currency",
    visibleIf: fieldEq("status", "Approved") },
  { key: "code", label: "Code", type: "text", unique: true,
    validation: { pattern: "^[A-Z]{2}-\\d+$", minLength: 4 } },
  { key: "tags", label: "Tags", type: "multi-select", options: ["VIP", "Urgent"] },
  { key: "scheduled_at", label: "Scheduled at", type: "datetime" },
  { key: "assigned_to", label: "Assigned to", type: "user" },
];

test("records: computed fills itself, submitted computed value ignored", () => {
  const r = validateRecordValues(orderFields,
    { quantity: "4", unit_price: "100", total: "999999" });
  assert.equal(r.ok, true, r.errors.join("; "));
  assert.equal(r.clean.total, "400");
  assert.equal(r.clean.status, "New"); // default applied
});

test("records: defaults, validation spec, multi-select/datetime/user", () => {
  const r = validateRecordValues(orderFields, {
    unit_price: "10", code: "bad code", tags: ["VIP", "Nope"],
    scheduled_at: "not-a-date", assigned_to: "user-123",
  });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes("expected format")));
  assert.ok(r.errors.some((e) => e.includes("must be chosen from")));
  assert.ok(r.errors.some((e) => e.includes("valid date and time")));
  assert.equal(r.clean.quantity, "1"); // default, so required passes
  const over = validateRecordValues(orderFields, { quantity: "2000", unit_price: "1" });
  assert.ok(over.errors.some((e) => e.includes("at most 1000")));
  const good = validateRecordValues(orderFields, {
    quantity: "2", unit_price: "5", code: "AB-12", tags: "VIP, Urgent",
    scheduled_at: "2027-01-10T10:00", assigned_to: "user-123",
  });
  assert.equal(good.ok, true, good.errors.join("; "));
  assert.deepEqual(good.clean.tags, ["VIP", "Urgent"]);
});

test("visibility: hidden field not required, submitted value dropped", () => {
  const hidden = validateRecordValues(orderFields,
    { quantity: "1", unit_price: "10", status: "New", discount: "500" });
  assert.equal(hidden.ok, true, hidden.errors.join("; "));
  assert.equal("discount" in hidden.clean, false);
  const shown = validateRecordValues(orderFields,
    { quantity: "1", unit_price: "10", status: "Approved", discount: "500" });
  assert.equal(shown.clean.discount, "500");
  assert.equal(isFieldVisible(orderFields[4], { status: "New" }), false);
  assert.ok(!visibleFields(orderFields, { status: "New" })
    .some((f) => f.key === "discount"));
  // Role-gated visibility via $user.role.
  const adminOnly: AppField = { key: "margin", label: "Margin", type: "currency",
    visibleIf: cmp("eq", ref("$user.role"), lit("admin")) };
  assert.equal(isFieldVisible(adminOnly, {}, { role: "rep" }), false);
  assert.equal(isFieldVisible(adminOnly, {}, { role: "admin" }), true);
});

test("unique + record rules enforced when context supplied", () => {
  const dup = validateRecordValues(orderFields,
    { quantity: "1", unit_price: "1", code: "AB-12" },
    { existingValues: [{ code: "ab-12" }] });
  assert.ok(dup.errors.some((e) => e.includes("must be unique")));
  const rule = {
    id: "discount_cap", message: "Discount cannot exceed the total.",
    mustHold: or(isBlank(fieldRef("discount")),
      cmp("lte", fieldRef("discount"), fieldRef("total"))),
  };
  const broken = validateRecordValues(orderFields,
    { quantity: "1", unit_price: "100", status: "Approved", discount: "150" },
    { rules: [rule] });
  assert.ok(broken.errors.includes("Discount cannot exceed the total."));
  const fine = validateRecordValues(orderFields,
    { quantity: "2", unit_price: "100", status: "Approved", discount: "150" },
    { rules: [rule] });
  assert.equal(fine.ok, true, fine.errors.join("; "));
});

test("plan: prompt-implied computed total + show-if + screens spec", () => {
  const plan = planCustomApp(
    "Build an orders app to track orders, customers and payments. " +
    "Quantity and unit price with a total calculated automatically. " +
    "Show discount only when status is approved.");
  assert.deepEqual(planErrors(plan), []);
  const orders = plan.entities.find((e) =>
    e.fields.some((f) => f.type === "computed"));
  assert.ok(orders, "an entity gained a computed total");
  const total = orders.fields.find((f) => f.type === "computed")!;
  assert.match(total.formula!, /quantity \* unit_price/);
  const discount = orders.fields.find((f) => f.key === "discount");
  assert.ok(discount?.visibleIf, "discount gated by visibleIf");
  assert.equal(isFieldVisible(discount!, { status: "Approved" }), true);
  assert.equal(isFieldVisible(discount!, { status: "Due" }), false);
  for (const e of plan.entities) {
    const kinds = (e.config.screens ?? []).map((s) => s.kind);
    assert.deepEqual(kinds, ["list", "detail", "form", "form", "dashboard"], e.name);
    const form = e.config.screens!.find((s) => s.kind === "form")!;
    assert.ok(!form.fields.includes(total.key) || e !== orders,
      "computed field stays off the form");
    const dash = e.config.screens!.find((s) => s.kind === "dashboard")!;
    assert.ok((dash.widgets ?? []).length >= 1);
  }
});

test("plan: assignee/tags/datetime when implied; status default; date rules", () => {
  const plan = planCustomApp(
    "Clinic app for patients and appointments with an assignee, tags, " +
    "and a scheduled at date and time");
  assert.deepEqual(planErrors(plan), []);
  const first = plan.entities[0];
  assert.ok(first.fields.some((f) => f.type === "user"));
  assert.ok(first.fields.some((f) => f.type === "multi-select"));
  assert.ok(first.fields.some((f) => f.type === "datetime"));
  const rental = planCustomApp("Rental manager for properties and tenants");
  const tenants = rental.entities.find((e) => e.slug === "tenants")!;
  assert.equal(tenants.fields.find((f) => f.key === "status")?.defaultValue, "Active");
  assert.ok((tenants.config.validationRules ?? [])
    .some((r) => r.id === "lease_end_after_lease_start"));
  const bad = validateRecordValues(tenants.fields,
    { phone: "9000000000", lease_start: "2027-02-01", lease_end: "2027-01-01" },
    { rules: tenants.config.validationRules });
  assert.ok(bad.errors.some((e) => e.includes("cannot be before")));
});

test("plan validation: bad formula/visibleIf/pattern/cycle/screens rejected", () => {
  const plan = planCustomApp("Rental manager for properties and tenants");
  const e = plan.entities[0];
  e.fields.push(
    { key: "bad_total", label: "Bad total", type: "computed", formula: "monthly_rent * ghost" },
    { key: "loop_a", label: "Loop A", type: "computed", formula: "loop_b + 1" },
    { key: "loop_b", label: "Loop B", type: "computed", formula: "loop_a + 1" },
    { key: "secret", label: "Secret", type: "text",
      visibleIf: { op: "eval" } as never },
    { key: "coded", label: "Coded", type: "text", validation: { pattern: "([" } },
  );
  e.config.screens = [{ kind: "form", title: "X", fields: ["bad_total", "ghost"] }];
  const messages = validateAppPlan(plan).map((i) => i.message).join("\n");
  assert.match(messages, /unknown field “ghost”/);
  assert.match(messages, /cycle/);
  assert.match(messages, /visibleIf: expression: unknown op/);
  assert.match(messages, /not a valid regex/);
  assert.match(messages, /form screen includes computed/);
  assert.match(messages, /references unknown field “ghost”/);
});

test("backward compat: old fields JSONB (no Phase 2 keys) still validates", () => {
  const oldFields = [
    { key: "phone", label: "Phone", type: "phone", required: true },
    { key: "status", label: "Status", type: "select", options: ["Active"] },
  ] as AppField[];
  const r = validateRecordValues(oldFields, { phone: "9000000000" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.clean, { phone: "9000000000" });
});

test("diff: adding unique / changing formula is destructive", () => {
  const plan = planCustomApp(
    "Orders app: track orders and customers, quantity and unit price " +
    "with a total calculated automatically");
  const published = plan.entities.map((e) => ({
    slug: e.slug,
    fields: e.fields.map((f) => f.type === "computed"
      ? { ...f, formula: "quantity * unit_price * 2" } : { ...f, unique: false }),
    config: e.config,
  }));
  const draft = structuredClone(plan.entities);
  draft[0].fields[0].unique = true;
  const changes = diffSchema(published, draft);
  assert.ok(changes.some((c) => c.kind === "destructive" && /unique/.test(c.detail)));
  assert.ok(changes.some((c) => c.kind === "destructive" && /formula/.test(c.detail)));
});

test("samples + chat edit: computed sample value, add computed field", () => {
  const plan = planCustomApp(
    "Orders app: track orders and customers, quantity and unit price " +
    "with a total calculated automatically");
  const orders = plan.entities.find((e) =>
    e.fields.some((f) => f.type === "computed"))!;
  const [sample] = sampleRecordsFor(orders);
  const q = Number(sample.values.quantity);
  const p = Number(sample.values.unit_price);
  assert.equal(Number(sample.values.total), q * p);

  const edited = applyAppEditIntent(plan,
    "add a tax field computed as total * 0.18");
  assert.ok("plan" in edited, JSON.stringify(edited));
  if ("plan" in edited) {
    const tax = edited.plan.entities
      .flatMap((e) => e.fields).find((f) => f.key === "tax");
    assert.equal(tax?.type, "computed");
    assert.equal(tax?.formula, "total * 0.18");
    assert.deepEqual(planErrors(edited.plan), []);
  }
  const vague = applyAppEditIntent(plan, "add a computed field");
  assert.ok("clarification" in vague);
});
