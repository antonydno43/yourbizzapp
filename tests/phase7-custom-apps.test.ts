import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  evaluateExpression, evaluateFormula, evaluateFormulaValue,
  parseFormula, validateFormula,
} from "../src/lib/custom-apps/expressions.ts";
import {
  canEditField, diffSchema, isFieldRequired, planCustomApp,
  planErrors, publishDecision, validateAppPlan, validateRecordValues,
  type AppEntity, type AppField,
} from "../src/lib/custom-apps/plan.ts";
import {
  approvalNeeded, approvalStatusValue, buildReport, canDecideApproval,
  customFileName, defaultReports, isCustomFilePath, linksForRecord,
  reportToCsv, reverseLinks, schemaHash, schemaSnapshot,
  validateFileUpload, verifySampleIsolation,
} from "../src/lib/custom-apps/phase7.ts";
import {
  evaluateComputedValue, parseManualModuleFields,
  recordValuesFromFormData, stripHiddenFieldValues,
  validatePowerAppRecord, type RecordField,
} from "../src/lib/custom-apps/service.ts";
import {
  computeWidgets, lookupLinks, relatedRecords, sanitizeEditorPayload,
} from "../src/lib/custom-apps/screens.ts";

const ORG = "11111111-1111-4111-8111-111111111111";
const MOD = "22222222-2222-4222-8222-222222222222";
const FILE_PATH = `${ORG}/custom/${MOD}/33333333-3333-4333-8333-333333333333-invoice.pdf`;

const F = (key: string, type: AppField["type"],
  extra: Partial<AppField> = {}): AppField =>
  ({ key, label: key, type, ...extra });

test("formulas: date/text/IF functions, comparisons, concat", () => {
  const values = {
    start_date: "2027-01-01", due_date: "2027-01-11",
    status: "Paid", amount: "500", first_name: "Ada", last_name: "Lovelace",
  };
  assert.equal(evaluateFormula("DAYS_BETWEEN(start_date, due_date)", values), 10);
  assert.equal(evaluateFormulaValue("DATE_ADD(due_date, 7)", values), "2027-01-18");
  assert.equal(evaluateFormulaValue("due_date - start_date", values), 10);
  assert.equal(evaluateFormulaValue("due_date + 1", values), "2027-01-12");
  assert.equal(evaluateFormula('IF(status = "Paid", amount, 0)', values), 500);
  assert.equal(evaluateFormula('IF(status <> "Paid", amount, 0)', values), 0);
  assert.equal(
    evaluateFormulaValue('UPPER(CONCAT(first_name, " ", last_name))', values),
    "ADA LOVELACE");
  assert.equal(evaluateFormulaValue('first_name & " " & last_name', values),
    "Ada Lovelace");
  assert.equal(evaluateFormula("LEN(first_name) + ROUND(amount / 3, 2)", values), 169.67);
  assert.equal(evaluateFormulaValue("TODAY()", {}, {
    today: new Date("2027-06-15T00:00:00Z"),
  }), "2027-06-15");
  assert.equal(evaluateFormula("YEAR(due_date)", values), 2027);
  assert.equal(evaluateFormulaValue('COALESCE(missing, "fallback")', values), "fallback");
  // Junk / unknown functions / code paths still rejected.
  for (const junk of ["EVIL(amount)", "amount; process.exit()",
    "IF(status, amount)", 'LOOKUP("x", "y") + "unterminated'])
    assert.ok("error" in parseFormula(junk) ||
      validateFormula(junk, [F("amount", "currency"), F("status", "select")]).length,
      junk);
});

test("formulas: LOOKUP and related/linked aggregates need context, never guess", () => {
  const fields = [
    F("customer", "lookup", { lookupEntity: "customers" }),
    F("tags", "many-to-many", { lookupEntity: "tags" }),
    F("amount", "currency"),
  ];
  assert.deepEqual(validateFormula('LOOKUP(customer, "credit_limit")', fields), []);
  assert.deepEqual(validateFormula('SUM_RELATED("rent-payments", "amount")', fields), []);
  assert.deepEqual(validateFormula('SUM_LINKED(tags, "weight")', fields), []);
  assert.ok(validateFormula('LOOKUP(amount, "x")', fields)
    .some((e) => e.includes("not a lookup")));
  assert.ok(validateFormula("SUM_RELATED(amount, \"x\")", fields).length);
  const ctx = {
    lookupValues: { customer: { credit_limit: "10000" } },
    related: { "rent-payments": [{ amount: 100 }, { amount: "250" }, { amount: "x" }] },
    linkedValues: { tags: [{ weight: 2 }, { weight: 3 }] },
  };
  assert.equal(evaluateFormula('LOOKUP(customer, "credit_limit")', {}, ctx), 10000);
  assert.equal(evaluateFormula('SUM_RELATED("rent-payments", "amount")', {}, ctx), 350);
  assert.equal(evaluateFormula('COUNT_RELATED("rent-payments")', {}, ctx), 3);
  assert.equal(evaluateFormula('AVG_RELATED("rent-payments", "amount")', {}, ctx), 175);
  assert.equal(evaluateFormula('SUM_LINKED(tags, "weight")', {}, ctx), 5);
  // No context = blank, not zero.
  assert.equal(evaluateFormula('SUM_RELATED("rent-payments", "amount")', {}), null);
  assert.equal(evaluateComputedValue('IF(amount > 10, "big", "small")',
    { amount: 20 }), "big");
});

test("file fields: upload rules + stored-path validation", () => {
  const field = F("invoice", "file", { fileAccept: ["pdf"], fileMaxMb: 2 });
  assert.equal(validateFileUpload(field, { name: "a.pdf", size: 100 }), null);
  assert.match(validateFileUpload(field, { name: "a.exe", size: 100 })!, /not allowed/);
  assert.match(validateFileUpload(field, { name: "a.png", size: 100 })!, /accepts only/);
  assert.match(validateFileUpload(field, { name: "a.pdf", size: 3 * 1024 * 1024 })!, /at most 2 MB/);
  assert.equal(isCustomFilePath(FILE_PATH, ORG), true);
  assert.equal(isCustomFilePath(FILE_PATH, MOD), false); // other workspace
  assert.equal(isCustomFilePath(`${ORG}/custom/${MOD}/../secret.pdf`, ORG), false);
  assert.equal(isCustomFilePath("https://evil.example/x.pdf", ORG), false);
  assert.equal(customFileName(FILE_PATH), "invoice.pdf");
  const checked = validateRecordValues([field], { invoice: FILE_PATH });
  assert.equal(checked.ok, true);
  assert.equal(validateRecordValues([field], { invoice: "invoice.pdf" }).ok, false);
  const svc = validatePowerAppRecord(
    [field as RecordField], { invoice: FILE_PATH }, { orgId: ORG });
  assert.equal(svc.ok, true);
  assert.equal(validatePowerAppRecord(
    [field as RecordField], { invoice: FILE_PATH }, { orgId: MOD }).ok, false);
});

test("many-to-many: validation, junction shaping, reverse links, screens", () => {
  const field = F("tags", "many-to-many", { lookupEntity: "tags" });
  const checked = validateRecordValues([field], { tags: ["a1", "a1", "b2"] });
  assert.deepEqual(checked.clean.tags, ["a1", "b2"]);
  assert.equal(validateRecordValues([field], { tags: ["bad id!"] }).ok, false);
  assert.deepEqual(
    linksForRecord([field], { tags: ["a1", "b2", "a1"] }),
    [{ field_key: "tags", target_record_id: "a1" },
     { field_key: "tags", target_record_id: "b2" }]);
  const records = new Map([["r1", { id: "r1" }], ["r2", { id: "r2" }]]);
  assert.deepEqual(reverseLinks("t1", [
    { record_id: "r1", field_key: "tags", target_record_id: "t1" },
    { record_id: "r2", field_key: "tags", target_record_id: "t1" },
    { record_id: "r1", field_key: "tags", target_record_id: "t2" },
  ], records), [{ field_key: "tags", records: [{ id: "r1" }, { id: "r2" }] }]);

  const modules = [
    { id: "m1", name: "Orders", slug: "orders", status: "published",
      fields: [{ ...field, label: "Tags" }] },
    { id: "m2", name: "Tags", slug: "tags", status: "published", fields: [] },
  ] as never[];
  const links = lookupLinks(
    { id: "r1", module_id: "m1", title: "O1", values: { tags: ["t1", "t2"] } },
    [{ ...field, label: "Tags" }] as never, modules, { role: "rep" });
  assert.equal(links.length, 2);
  const related = relatedRecords(
    { id: "t1", module_id: "m2", title: "Tag", values: {} },
    modules[1] as never, modules,
    new Map([["m1", [
      { id: "r1", module_id: "m1", title: "O1", values: { tags: ["t1"] } },
      { id: "r2", module_id: "m1", title: "O2", values: { tags: ["t9"] } },
    ]]]), { role: "rep" });
  assert.equal(related[0]?.records.length, 1);
});

test("conditional required + editable roles + extended visibility ops", () => {
  const fields = [
    F("status", "select", { options: ["Open", "Closed"] }),
    F("reason", "text", {
      requiredIf: { op: "eq", left: { ref: "$field.status" },
        right: { value: "Closed" } },
    }),
    F("salary", "currency", { editableRoles: ["manager"] }),
  ];
  assert.equal(isFieldRequired(fields[1], { status: "Closed" }), true);
  assert.equal(isFieldRequired(fields[1], { status: "Open" }), false);
  assert.equal(validateRecordValues(fields, { status: "Closed" }).ok, false);
  assert.equal(validateRecordValues(fields, { status: "Open" }).ok, true);
  assert.equal(canEditField(fields[2], "rep"), false);
  assert.equal(canEditField(fields[2], "manager"), true);
  assert.equal(canEditField(fields[2], "owner"), true);
  // Rep submit cannot overwrite salary; stored value is preserved.
  const svc = validatePowerAppRecord(fields as RecordField[],
    { status: "Open", salary: "999999" },
    { role: "rep", existingValues: { salary: "50000" } });
  assert.equal(svc.clean.salary, "50000");
  assert.equal(evaluateExpression(
    { op: "endsWith", left: { ref: "$field.status" }, right: { value: "sed" } },
    { field: { status: "Closed" } }), true);
});

test("plan validation + destructive gate cover Phase 7 schema", () => {
  const plan = planCustomApp(
    "Build a rental app with file upload attachment and approval");
  assert.deepEqual(planErrors(plan), []);
  assert.ok(plan.entities[0].fields.some((f) => f.type === "file"));
  assert.equal(plan.entities[0].config.approval?.enabled, true);

  const entity = (fields: AppField[], extra = {}): AppEntity => ({
    name: "Orders", slug: "orders", icon: "🧩", fields,
    config: {
      relationships: [], views: { listColumns: [], detailFields: [], searchable: [] },
      form: { fields: [] }, dashboard: { widgets: [] },
      permissions: { view: ["owner"], edit: ["owner"], delete: ["owner"] },
      workflows: [], ...extra,
    },
  });
  const bad = validateAppPlan({
    appName: "X", appKey: "x", purpose: "", assumptions: [], questions: [],
    entities: [entity([
      F("doc", "file", { fileAccept: ["exe"], fileMaxMb: 99 }),
      F("tags", "many-to-many", { lookupEntity: "ghost" }),
    ], {
      workflows: [{ name: "W", trigger: "custom_record.created", action: "rm_rf" }],
      reports: [{ id: "r", title: "R", kind: "sum", groupField: "doc", valueField: "doc" }],
    })],
  });
  assert.ok(bad.filter((i) => i.severity === "error").length >= 4);

  const before = [entity([
    F("doc", "file", { fileAccept: ["pdf"], fileMaxMb: 2 }),
    F("salary", "currency", { editableRoles: ["manager"] }),
  ], { approval: { enabled: true } })];
  const after = [entity([
    F("doc", "file", { fileAccept: ["pdf", "zip"], fileMaxMb: 10 }),
    F("salary", "currency", {}),
  ])];
  const changes = diffSchema(
    before.map((e) => ({ slug: e.slug, fields: e.fields, config: e.config })),
    after);
  assert.ok(changes.every((c) => c.kind === "destructive"));
  assert.equal(publishDecision(changes, false).ok, false);
  assert.equal(publishDecision(changes, true).ok, true);
});

test("reports/charts aggregate live records only; CSV export", () => {
  const records = [
    { title: "A", values: { status: "Paid", amount: "100" }, created_at: "2027-01-05" },
    { title: "B", values: { status: "Paid", amount: "300" }, created_at: "2027-01-20" },
    { title: "C", values: { status: "Due", amount: "50" }, created_at: "2027-02-01" },
    { title: "S", values: { status: "Paid", amount: "9999" },
      environment: "test", is_sample: true, created_at: "2027-01-01" },
  ];
  const sum = buildReport(
    { id: "s", title: "Amount by status", kind: "sum",
      groupField: "status", valueField: "amount", chart: "pie" }, records);
  assert.equal(sum.total, 3);
  assert.deepEqual(sum.series.map((x) => [x.key, x.value]),
    [["Paid", 400], ["Due", 50]]);
  assert.ok(Math.abs(sum.series[0].share - 400 / 450) < 1e-9);
  const monthly = buildReport(
    { id: "m", title: "Monthly", kind: "monthly", chart: "line" }, records);
  assert.deepEqual(monthly.series.map((x) => [x.key, x.value]),
    [["2027-01", 2], ["2027-02", 1]]);
  assert.match(reportToCsv(sum), /Paid,400/);
  const defaults = defaultReports("Orders", [
    F("status", "select", { options: ["Paid"] }), F("amount", "currency"),
  ]);
  assert.ok(defaults.some((r) => r.kind === "sum"));
  const widgets = computeWidgets(
    [{ kind: "avg", field: "amount", label: "Avg" },
     { kind: "monthly", label: "Monthly" }],
    [F("amount", "currency")] as never,
    records.slice(0, 3).map((r, i) => ({
      id: String(i), module_id: "m", ...r,
    })) as never);
  assert.equal(widgets[0].value, 150);
  assert.equal(widgets[1].groups?.length, 2);
});

test("approvals: needed/decide/write-back rules", () => {
  const cfg = {
    enabled: true, approverRoles: ["manager"],
    statusField: "status", pendingValue: "Pending approval",
    approvedValue: "Approved", rejectedValue: "Rejected",
    on: "both" as const,
  };
  assert.equal(approvalNeeded(cfg, "create", "live",
    { status: "Pending approval" }), true);
  assert.equal(approvalNeeded(cfg, "update", "live",
    { status: "Approved" }), false);
  assert.equal(approvalNeeded(cfg, "create", "test",
    { status: "Pending approval" }), false);
  assert.equal(canDecideApproval(cfg, "manager", "u1", "u2"), true);
  assert.equal(canDecideApproval(cfg, "manager", "u1", "u1"), false);
  assert.equal(canDecideApproval(cfg, "rep", "u1", "u2"), false);
  assert.equal(canDecideApproval(cfg, "owner", "u1", "u1"), true);
  assert.deepEqual(approvalStatusValue(cfg, "approved"),
    { field: "status", value: "Approved" });
});

test("schema versioning hash/snapshot + sample isolation verification", () => {
  const fields = [F("amount", "currency")];
  const snap = schemaSnapshot(3, fields, { a: 1, b: 2 });
  assert.equal(snap.hash, schemaHash(fields, { b: 2, a: 1 }));
  assert.notEqual(snap.hash, schemaHash(fields, { a: 1 }));
  snap.fields[0].label = "mutated";
  assert.equal(fields[0].label, "amount"); // snapshot is a copy

  const violations = verifySampleIsolation([
    { id: "live1", title: "Live", environment: "live", values: {} },
    { id: "sample1", title: "Sample", environment: "live", is_sample: true, values: {} },
    { id: "test1", title: "Test", environment: "test", is_sample: true, values: {} },
  ], [
    { record_id: "live1", field_key: "tags", target_record_id: "test1", environment: "live" },
    { record_id: "test1", field_key: "tags", target_record_id: "test1", environment: "live" },
  ]);
  assert.equal(violations.length, 3);
  assert.deepEqual(verifySampleIsolation([
    { id: "live1", title: "Live", environment: "live", values: {} },
    { id: "test1", title: "Test", environment: "test", is_sample: true, values: {} },
  ], [{ record_id: "test1", field_key: "tags",
        target_record_id: "test1", environment: "test" }]), []);
});

test("editor payload + manual syntax + form data carry Phase 7 fields", () => {
  const checked = sanitizeEditorPayload({
    fields: [
      { key: "doc", label: "Doc", type: "file", fileAccept: ["pdf"], fileMaxMb: 5 },
      { key: "tags", label: "Tags", type: "many-to-many", lookupEntity: "tags" },
      { key: "label_text", label: "Label text", type: "computed",
        formula: 'UPPER(status) & "!"' },
      { key: "status", label: "Status", type: "select", options: ["Open"] },
    ],
    views: { listColumns: [], detailFields: [] },
    form: { fields: ["doc", "tags"] }, dashboard: { widgets: [] },
  });
  assert.equal(checked.ok, true, JSON.stringify(checked));
  if (checked.ok) {
    assert.equal(checked.payload.fields[0].fileMaxMb, 5);
    assert.equal(checked.payload.fields[1].lookupEntity, "tags");
  }
  const manual = parseManualModuleFields(
    "Invoice | file | accept=pdf,png; maxmb=5\nTags | many-to-many | tags");
  assert.deepEqual(manual.errors, []);
  assert.equal(manual.fields[0].type, "file");
  assert.deepEqual(manual.fields[0].fileAccept, ["pdf", "png"]);
  assert.equal(manual.fields[1].lookupEntity, "tags");

  const form = new FormData();
  form.append("f_tags", "t1"); form.append("f_tags", "t2");
  const values = recordValuesFromFormData(
    [{ key: "tags", label: "Tags", type: "many-to-many" } as RecordField], form);
  assert.deepEqual(values.tags, ["t1", "t2"]);
});

test("restricted fields strip from reads incl. computed/file/m2m derivations", () => {
  const fields = [
    F("salary", "currency", { visibleRoles: ["manager"] }),
    F("double_salary", "computed", { formula: "salary * 2" }),
    F("doc", "file", { visibleRoles: [] }),
    F("name", "text"),
  ] as RecordField[];
  const stripped = stripHiddenFieldValues(fields,
    { salary: "10", double_salary: "20", doc: FILE_PATH, name: "Ada" }, "rep",
    { fieldVisibility: { doc: [] } });
  assert.deepEqual(stripped, { name: "Ada" });
});

test("migration: additive tables, RLS, grants, guard, RPC, webhook events", () => {
  const sql = readFileSync(
    "supabase/migrations/20261223261000_phase7_custom_apps.sql", "utf8");
  for (const needle of [
    "create table if not exists public.custom_record_links",
    "create table if not exists public.custom_app_approvals",
    "create table if not exists public.custom_schema_versions",
    "custom_records_field_guard", "custom_records_visible",
    "custom_schema_snapshot", "custom_record_links_guard",
    "custom_app_approvals_guard",
    "grant select, insert, update, delete on public.custom_record_links to authenticated",
    "grant all on public.custom_app_approvals to service_role",
    "grant select on public.custom_schema_versions to authenticated",
    "'custom_record.created'", "notify pgrst, 'reload schema'",
  ]) assert.ok(sql.includes(needle), needle);
  assert.ok(!/drop table|truncate/i.test(sql));
});
