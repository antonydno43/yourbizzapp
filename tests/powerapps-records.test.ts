import { test } from "node:test";
import assert from "node:assert/strict";
import {
  evaluateComputedFormula, isFieldVisible, normalizePermissionsInput,
  parseManualModuleFields, permissionWideningChanges,
  recordValuesFromFormData, scopeAllowsOwner, scopeOwnerIds,
  stripHiddenFieldValues, validatePowerAppRecord,
  visibleFieldsForRole, type RecordField,
} from "../src/lib/custom-apps/service.ts";

/**
 * Phase 2 Power Apps record layer: permissions/field-visibility/
 * scope decisions and record validation are pure helpers in
 * service.ts (DB integrity — unique, lookup target, user member —
 * runs in the *Checked functions). These pin the pure behaviour
 * every server path enforces.
 */

const FIELDS: RecordField[] = [
  { key: "name", label: "Name", type: "text", required: true },
  { key: "email", label: "Email", type: "email", unique: true },
  { key: "phone", label: "Phone", type: "phone" },
  { key: "price", label: "Price", type: "currency", validation: { min: 0, max: 100000 } },
  { key: "qty", label: "Qty", type: "number", validation: { min: 1 }, defaultValue: "1" },
  { key: "code", label: "Code", type: "text", validation: { pattern: "^[A-Z]{3}-\\d+$" } },
  { key: "tags", label: "Tags", type: "multi-select", options: ["New", "Paid", "VIP"] },
  { key: "visit", label: "Visit", type: "datetime" },
  { key: "assignee", label: "Assignee", type: "user" },
  { key: "salary", label: "Salary", type: "currency", visibleRoles: ["owner", "admin", "manager"] },
  { key: "total", label: "Total", type: "computed", formula: "price * qty" },
  { key: "total_tax", label: "Total + tax", type: "computed", formula: "total * 1.18" },
];

test("validation: required, min/max, pattern, email/phone format, options", () => {
  const bad = validatePowerAppRecord(FIELDS, {
    email: "not-an-email", phone: "12", price: "-5", code: "abc",
    tags: ["New", "Nope"], visit: "not a date", qty: "0",
  }, { role: "manager", applyDefaults: true });
  assert.equal(bad.ok, false);
  const joined = bad.errors.join(" ");
  assert.match(joined, /“Name” is required/);
  assert.match(joined, /valid email/);
  assert.match(joined, /valid phone/);
  assert.match(joined, /at least 0/);
  assert.match(joined, /at least 1/);
  assert.match(joined, /required format/);
  assert.match(joined, /must be chosen from/);
  assert.match(joined, /valid date and time/);

  const over = validatePowerAppRecord(FIELDS,
    { name: "A", price: "200000" }, { role: "manager" });
  assert.match(over.errors.join(" "), /at most 100000/);
});

test("validation: normalises email/phone/currency, defaults, multiselect, datetime", () => {
  const ok = validatePowerAppRecord(FIELDS, {
    name: " Acme ", email: "Buyer@Example.COM", phone: "+91 98765-43210",
    price: "₹1,000", tags: ["New", "Paid", "New"],
    visit: "2027-01-10T10:30:00Z", assignee: "user-123",
  }, { role: "rep", applyDefaults: true });
  assert.equal(ok.ok, true, ok.errors.join(" "));
  assert.equal(ok.clean.name, "Acme");
  assert.equal(ok.clean.email, "buyer@example.com");
  assert.equal(ok.clean.phone, "+919876543210");
  assert.equal(ok.clean.price, "1000");
  assert.equal(ok.clean.qty, "1"); // default applied on create
  assert.deepEqual(ok.clean.tags, ["New", "Paid"]);
  assert.equal(ok.clean.visit, "2027-01-10T10:30:00.000Z");
  // Defaults do NOT overwrite on update (applyDefaults off).
  const upd = validatePowerAppRecord(FIELDS, { name: "A" },
    { role: "rep", existingValues: { qty: "7" } });
  assert.equal("qty" in upd.clean, false);
});

test("computed: calculated server-side, chains, submitted value ignored", () => {
  const ok = validatePowerAppRecord(FIELDS, {
    name: "A", price: "500", qty: "3", total: "999999", total_tax: "1",
  }, { role: "rep" });
  assert.equal(ok.ok, true, ok.errors.join(" "));
  assert.equal(ok.clean.total, "1500");
  assert.equal(ok.clean.total_tax, "1770");

  assert.equal(evaluateComputedFormula("price * qty + 10", { price: "2", qty: "3" }), 16);
  assert.equal(evaluateComputedFormula("(a + b) / 2", { a: "4", b: "9" }), 6.5);
  // expressions.ts semantics: division by zero / missing input = null.
  assert.equal(evaluateComputedFormula("a / 0", { a: "1" }), null);
  assert.equal(evaluateComputedFormula("a + missing", { a: "1" }), null);

  const cyclic = validatePowerAppRecord([
    { key: "a", label: "A", type: "computed", formula: "b + 1" },
    { key: "b", label: "B", type: "computed", formula: "a + 1" },
  ], {}, { role: "owner" });
  assert.equal(cyclic.ok, false);
  assert.match(cyclic.errors.join(" "), /circular/);

  const typo = validatePowerAppRecord([
    { key: "a", label: "A", type: "computed", formula: "prce * 2" },
  ], {}, { role: "owner" });
  assert.match(typo.errors.join(" "), /unknown field “prce”/);
});

test("field visibility: strip on read, ignore+preserve on write, owner/admin see all", () => {
  assert.equal(isFieldVisible(FIELDS[9], "rep"), false);
  assert.equal(isFieldVisible(FIELDS[9], "manager"), true);
  assert.equal(isFieldVisible(FIELDS[9], "owner"), true);
  assert.ok(!visibleFieldsForRole(FIELDS, "viewer").some((f) => f.key === "salary"));

  const stripped = stripHiddenFieldValues(FIELDS,
    { name: "A", salary: "50000", junk: "x" }, "rep");
  assert.deepEqual(stripped, { name: "A" });

  // A crafted submit cannot set a hidden field; the stored value survives.
  const write = validatePowerAppRecord(FIELDS,
    { name: "A", salary: "999999" },
    { role: "rep", existingValues: { salary: "50000" } });
  assert.equal(write.clean.salary, "50000");
  const create = validatePowerAppRecord(FIELDS,
    { name: "A", salary: "999999" }, { role: "rep", applyDefaults: true });
  assert.equal("salary" in create.clean, false);

  // Config fieldVisibility (permissions editor) overrides the field list;
  // [] means owner/admin only.
  const config = { fieldVisibility: { name: [] as string[], salary: ["rep"] } };
  assert.equal(isFieldVisible(FIELDS[0], "manager", config), false);
  assert.equal(isFieldVisible(FIELDS[0], "admin", config), true);
  assert.equal(isFieldVisible(FIELDS[9], "rep", config), true);
});

test("record scope: own/team/org, owner-admin bypass, team degrades to own", () => {
  const rep = { userId: "u1", role: "rep" };
  assert.equal(scopeOwnerIds(rep, "org"), null);
  assert.deepEqual(scopeOwnerIds(rep, "own"), ["u1"]);
  assert.deepEqual(scopeOwnerIds(rep, "team"), ["u1"]); // no team ids supplied
  assert.deepEqual(
    scopeOwnerIds({ ...rep, teamUserIds: ["u2", "u1"] }, "team"), ["u1", "u2"]);
  assert.equal(scopeOwnerIds({ userId: "u9", role: "admin" }, "own"), null);
  assert.equal(scopeAllowsOwner(rep, "own", "u2"), false);
  assert.equal(scopeAllowsOwner(rep, "org", "u2"), true);
  assert.equal(scopeAllowsOwner({ ...rep, teamUserIds: ["u2"] }, "team", "u2"), true);
});

test("permissions editor: normalise roles, viewer stripped, widening detected", () => {
  const normalized = normalizePermissionsInput({
    permissions: {
      view: ["owner", "admin", "manager", "rep"],
      edit: ["owner", "admin", "manager", "viewer"],
      delete: ["owner", "admin"],
    },
    fieldVisibility: { salary: ["owner", "admin", "manager"], name: [] },
    recordScope: "own",
  }, FIELDS);
  assert.equal(normalized.ok, true);
  if (!normalized.ok) return;
  assert.ok(!normalized.value.permissions.edit.includes("viewer"));
  assert.deepEqual(normalized.value.fieldVisibility.name, []);

  assert.equal(normalizePermissionsInput(
    { permissions: { view: ["superuser"] } }, FIELDS).ok, false);
  assert.equal(normalizePermissionsInput(
    { fieldVisibility: { nope: ["rep"] } }, FIELDS).ok, false);

  // Narrowing from defaults is not widening; granting rep delete is.
  const narrowing = permissionWideningChanges({}, FIELDS, normalized.value);
  assert.deepEqual(narrowing, []);
  const widened = normalizePermissionsInput({
    permissions: {
      view: ["owner", "admin", "manager", "rep", "viewer"],
      edit: ["owner", "admin", "manager", "rep"],
      delete: ["owner", "admin", "manager", "rep"],
    },
    fieldVisibility: {}, recordScope: "org",
  }, FIELDS);
  assert.equal(widened.ok, true);
  if (!widened.ok) return;
  const changes = permissionWideningChanges(
    { permissions: normalized.value.permissions, recordScope: "own" },
    FIELDS, widened.value);
  assert.ok(changes.some((c) => /Widen delete permission to role “rep”/.test(c)));
  assert.ok(changes.some((c) => /Widen record scope own → org/.test(c)));
  // Making a restricted field visible to everyone is widening too.
  const unhide = permissionWideningChanges(
    { fieldVisibility: { salary: ["manager"] } }, FIELDS, widened.value);
  assert.ok(unhide.some((c) => /“Salary” visible to every role/.test(c)));
});

test("manual module parity: currency/email/phone/lookup/computed + directives", () => {
  const { fields, errors } = parseManualModuleFields([
    "Property Name* | text",
    "Rent | currency | min=0; max=500000; required",
    "Contact Email | email | unique",
    "Contact Phone | phone",
    "Property | lookup | properties",
    "Deposit | computed | rent * 2",
    "Tags | multi-select | New, Paid, VIP",
    "Visit At | datetime",
    "Assignee | user",
    "Code | text | pattern=^[A-Z]+$; visible=owner,admin,manager",
  ].join("\n"));
  assert.deepEqual(errors, []);
  const byKey = new Map(fields.map((f) => [f.key, f]));
  assert.equal(byKey.get("property_name")?.required, true);
  assert.equal(byKey.get("rent")?.type, "currency");
  assert.equal(byKey.get("rent")?.validation?.min, 0);
  assert.equal(byKey.get("contact_email")?.unique, true);
  assert.equal(byKey.get("property")?.lookupEntity, "properties");
  assert.equal(byKey.get("deposit")?.formula, "rent * 2");
  assert.deepEqual(byKey.get("tags")?.options, ["New", "Paid", "VIP"]);
  assert.equal(byKey.get("visit_at")?.type, "datetime");
  assert.deepEqual(byKey.get("code")?.visibleRoles, ["owner", "admin", "manager"]);

  const bad = parseManualModuleFields("X | banana\nY | select\nX | text");
  assert.ok(bad.errors.some((e) => /unknown type/.test(e)));
  assert.ok(bad.errors.some((e) => /needs options/.test(e)));
  assert.ok(bad.errors.some((e) => /Duplicate field/.test(e)));
});

test("form values: multiselect getAll, checkbox, computed never read", () => {
  const form = new FormData();
  form.append("f_name", "Acme");
  form.append("f_tags", "New");
  form.append("f_tags", "VIP");
  form.append("f_total", "999");
  const values = recordValuesFromFormData(FIELDS, form);
  assert.equal(values.name, "Acme");
  assert.deepEqual(values.tags, ["New", "VIP"]);
  assert.equal("total" in values, false);
});
