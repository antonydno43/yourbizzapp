import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyAppEditIntent, canModuleAccess, diffSchema, isLiveRecord,
  moduleAnalytics, planCustomApp, planErrors, publishDecision,
  recordMatchesQuery, sampleRecordsFor, validateAppPlan,
  validateRecordValues,
} from "../src/lib/custom-apps/plan.ts";
import { EVENT_DEFS } from "../src/lib/integration/events-core.ts";
import {
  TOOLS, stripIdentityKeys, toolPermissionError, validateToolArgs,
} from "../src/lib/integration/tools.ts";

/**
 * Phase 5 custom-app acceptance (spec §10 + §18.10): describe a small
 * custom app → reviewable plan (entities/fields/relationships/forms/
 * views/dashboard/permissions/workflows) → draft → test with isolated
 * samples → publish (destructive changes only with explicit approval)
 * → rollback source snapshots. DB lifecycle is Postgres-verified
 * separately; these cover the pure decision core every server path runs.
 */

test("18.10 rental brief → multi-entity plan with relationships, views, dashboard, permissions, workflows", () => {
  const plan = planCustomApp("Build an app to manage my rental properties, tenants and rent collection");
  assert.deepEqual(planErrors(plan), []);
  const slugs = plan.entities.map((e) => e.slug);
  assert.ok(slugs.includes("properties") && slugs.includes("tenants") && slugs.includes("rent-payments"));
  const tenants = plan.entities.find((e) => e.slug === "tenants")!;
  assert.ok(tenants.fields.some((f) => f.type === "lookup" && f.lookupEntity === "properties"));
  assert.ok(tenants.config.relationships.length >= 1);
  assert.ok(tenants.config.views.listColumns.length >= 1);
  assert.ok(tenants.config.form.fields.length === tenants.fields.length);
  assert.ok(tenants.config.dashboard.widgets.some((w) => w.kind === "count"));
  assert.ok(tenants.config.permissions.delete.includes("manager"));
  assert.ok(!tenants.config.permissions.edit.includes("viewer"));
  assert.equal(tenants.config.workflows[0].trigger, "custom_record.created");
  assert.ok(plan.assumptions.some((a) => /nothing is live until you publish/i.test(a)));
});

test("different briefs produce genuinely different schemas (no hardcoded template)", () => {
  const library = planCustomApp("Library app to track books, members and loans");
  const clinic = planCustomApp("Clinic app for patients and appointments");
  const generic = planCustomApp("Track orchards, harvest batches and buyer orders");
  assert.notDeepEqual(
    library.entities.map((e) => e.slug), clinic.entities.map((e) => e.slug));
  assert.ok(library.entities.some((e) => e.slug === "loans"));
  assert.ok(clinic.entities.some((e) => e.slug === "appointments"));
  assert.equal(generic.entities.length, 3);
  assert.ok(generic.entities[1].fields.some((f) => f.type === "lookup"));
  for (const p of [library, clinic, generic]) assert.deepEqual(planErrors(p), []);
});

test("plan validation catches duplicate entities, bad lookups, optionless selects, unknown roles", () => {
  const plan = planCustomApp("rental properties and tenants");
  plan.entities.push(structuredClone(plan.entities[0]));
  assert.ok(validateAppPlan(plan).some((i) => i.severity === "error" && /duplicate/i.test(i.message)));
  const bad = planCustomApp("rental properties and tenants");
  bad.entities[0].fields.push({ key: "x", label: "X", type: "lookup", lookupEntity: "nope" });
  bad.entities[0].fields.push({ key: "y", label: "Y", type: "select", options: [] });
  bad.entities[0].config.permissions.view.push("superuser");
  const errors = validateAppPlan(bad).filter((i) => i.severity === "error");
  assert.ok(errors.length >= 3);
});

test("destructive schema changes are blocked without explicit approval, allowed with it", () => {
  const v1 = planCustomApp("rental properties and tenants");
  const published = v1.entities.map((e) => ({ slug: e.slug, fields: e.fields, config: e.config }));
  const v2 = structuredClone(v1);
  // Additive: new field.
  v2.entities[0].fields.push({ key: "furnishing", label: "Furnishing", type: "text" });
  let changes = diffSchema(published, v2.entities);
  assert.ok(changes.every((c) => c.kind === "additive"));
  assert.equal(publishDecision(changes, false).ok, true);
  // Destructive: remove field, change type, drop option, tighten required, remove entity, widen permission.
  v2.entities[0].fields = v2.entities[0].fields.filter((f) => f.key !== "city");
  v2.entities[0].fields.find((f) => f.key === "monthly_rent")!.type = "text";
  const status = v2.entities[0].fields.find((f) => f.key === "status")!;
  status.options = status.options!.filter((o) => o !== "Maintenance");
  v2.entities[1].fields.find((f) => f.key === "email")!.required = true;
  v2.entities[1].config.permissions.delete.push("rep");
  v2.entities = v2.entities.filter((e) => e.slug !== "maintenance-requests");
  changes = diffSchema(published, v2.entities);
  const destructive = changes.filter((c) => c.kind === "destructive");
  assert.ok(destructive.length >= 6, destructive.map((c) => c.detail).join("; "));
  const blocked = publishDecision(changes, false);
  assert.equal(blocked.ok, false);
  assert.match(blocked.reason!, /explicit approval/);
  assert.equal(publishDecision(changes, true).ok, true);
});

test("first publish (nothing live yet) is purely additive — no approval tick needed", () => {
  const plan = planCustomApp("fleet vehicles and service jobs");
  const changes = diffSchema([], plan.entities);
  assert.ok(changes.length > 0 && changes.every((c) => c.kind === "additive"));
  assert.equal(publishDecision(changes, false).ok, true);
});

test("per-entity permissions: viewer read-only, custom role only narrows, owner/admin never locked out", () => {
  const perms = { view: ["owner", "admin", "manager"], edit: ["owner", "admin", "manager"], delete: ["owner", "admin"] };
  assert.equal(canModuleAccess({ permissions: perms, role: "rep", action: "view" }), false);
  assert.equal(canModuleAccess({ permissions: perms, role: "manager", action: "edit" }), true);
  assert.equal(canModuleAccess({ permissions: perms, role: "manager", action: "delete" }), false);
  assert.equal(canModuleAccess({ permissions: perms, role: "owner", action: "delete" }), true);
  assert.equal(canModuleAccess({ role: "viewer", action: "edit" }), false);
  assert.equal(canModuleAccess({ role: "rep", action: "edit", crmAccess: "view" }), false);
  assert.equal(canModuleAccess({ role: "rep", action: "view", crmAccess: "none" }), false);
  assert.equal(canModuleAccess({ role: "admin", action: "view", crmAccess: "none" }), true);
});

test("sample records are clearly marked and test-only; analytics/search exclude them", () => {
  const plan = planCustomApp("library books and members");
  const books = plan.entities.find((e) => e.slug === "books")!;
  const samples = sampleRecordsFor(books);
  assert.equal(samples.length, 3);
  for (const s of samples) {
    assert.match(s.title, /^\[Sample\]/);
    assert.equal(s.environment, "test");
    assert.equal(s.is_sample, true);
    assert.equal(isLiveRecord(s), false);
  }
  const records = [
    { title: "Real Book", values: { status: "Available", copies: "4" }, environment: "live", is_sample: false },
    ...samples.map((s) => ({ title: s.title, values: s.values, environment: s.environment, is_sample: s.is_sample })),
  ];
  const a = moduleAnalytics(books.fields, records);
  assert.equal(a.total, 1);
  assert.equal(a.testCount, 3);
  assert.equal(a.sums.copies, 4);
  assert.equal(recordMatchesQuery(records[0], "real"), true);
});

test("record validation enforces required, select options, numbers, email, date", () => {
  const plan = planCustomApp("clinic patients and appointments");
  const patients = plan.entities.find((e) => e.slug === "patients")!;
  const bad = validateRecordValues(patients.fields, { email: "nope", blood_group: "Z+" });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => /Phone.*required/.test(e)));
  assert.ok(bad.errors.some((e) => /valid email/.test(e)));
  assert.ok(bad.errors.some((e) => /must be one of/.test(e)));
  const good = validateRecordValues(patients.fields, { phone: "9876543210", email: "a@b.in" });
  assert.equal(good.ok, true);
});

test("chat edits refine the plan as proposals (add/remove field, add entity, required)", () => {
  const plan = planCustomApp("rental properties and tenants");
  const added = applyAppEditIntent(plan, "add a furnishing field to Properties");
  assert.ok("plan" in added && added.plan.entities[0].fields.some((f) => f.key === "furnishing"));
  const removed = applyAppEditIntent(plan, "remove the address field from Properties");
  assert.ok("plan" in removed && !removed.plan.entities[0].fields.some((f) => f.key === "address"));
  assert.ok("summary" in removed && /destructive/i.test(removed.summary[0]));
  const entityAdded = applyAppEditIntent(plan, "add a Brokers entity");
  assert.ok("plan" in entityAdded && entityAdded.plan.entities.some((e) => e.slug === "brokers"));
  const clarify = applyAppEditIntent(plan, "make it nicer please");
  assert.ok("clarification" in clarify);
  // Original plan untouched (proposal, not applied).
  assert.ok(!plan.entities[0].fields.some((f) => f.key === "furnishing"));
});

test("custom records exposed to automation triggers + Urbis tools with permissions", () => {
  assert.equal(EVENT_DEFS["custom_record.created"].workflowEvent, "custom_record.created");
  assert.ok(EVENT_DEFS["custom_record.created"].consumers.includes("workflows"));
  assert.equal(TOOLS["custom.search_records"].requiresApproval, false);
  assert.equal(TOOLS["custom.create_record"].requiresApproval, true);
  const clean = validateToolArgs("custom.create_record", {
    module_slug: "properties", title: "2BHK", org_id: "evil", role: "owner",
    values: { city: "Chennai", monthly_rent: 25000 },
  }).clean;
  assert.equal(clean.org_id, undefined);
  assert.equal(clean.role, undefined);
  assert.deepEqual(stripIdentityKeys({ orgId: "x", a: 1 }), { a: 1 });
  assert.throws(() => validateToolArgs("custom.create_record",
    { module_slug: "../etc", title: "x", values: {} }));
  const viewer = { role: "viewer" as const, customPermissions: null };
  assert.ok(toolPermissionError(viewer, TOOLS["custom.create_record"]));
  assert.equal(toolPermissionError(viewer, TOOLS["custom.search_records"]), null);
  const noCrm = { role: "rep" as const, customPermissions: { crm: "none" } };
  assert.ok(toolPermissionError(noCrm, TOOLS["custom.search_records"]));
});
