import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  canModuleAccess, diffSchema, moduleAnalytics, planCustomApp,
  recordMatchesQuery, applyAppEditIntent,
} from "../src/lib/custom-apps/plan.ts";
import { evaluateExpression } from "../src/lib/custom-apps/expressions.ts";
import {
  createCustomRecordChecked, deleteCustomRecordChecked,
  listCustomRecordsChecked, normalizePermissionsInput,
  parseManualModuleFields, stripHiddenFieldValues,
  updateCustomRecordChecked, validatePowerAppRecord,
  type ModuleRow, type RecordActor,
} from "../src/lib/custom-apps/service.ts";
import {
  canOpenModule, filterRecords, permissionsOf, relatedRecords,
  sanitizeEditorPayload,
} from "../src/lib/custom-apps/screens.ts";
import {
  loadPublicModule, normalizeModuleFields, publicDisplayFields,
  publicFormFields, validateCustomRecordValues,
} from "../src/lib/page-flows/custom-module.ts";

/**
 * QA D+5 security: custom_modules/custom_records isolation across
 * every access path that can be exercised without a live DB —
 * checked CRUD (UI/Urbis tool share it), screens, search/analytics
 * helpers, public page embeds — plus source pins for the RLS
 * migration and the manager gate. Direct-PostgREST behaviour is
 * enforced by the migration and cannot run here (no Postgres).
 */

/* ---------- tiny fake Supabase query builder ---------- */
type Row = Record<string, unknown>;
class QB {
  op: "select" | "insert" | "update" | "delete" = "select";
  filters: [string, string, unknown][] = [];
  payload: Row | null = null;
  limitN: number | null = null;
  db: Record<string, Row[]>;
  table: string;
  constructor(db: Record<string, Row[]>, table: string) {
    this.db = db; this.table = table;
  }
  select() { return this; }
  insert(row: Row) { this.op = "insert"; this.payload = row; return this; }
  update(row: Row) { this.op = "update"; this.payload = row; return this; }
  delete() { this.op = "delete"; return this; }
  eq(c: string, v: unknown) { this.filters.push(["eq", c, v]); return this; }
  neq(c: string, v: unknown) { this.filters.push(["neq", c, v]); return this; }
  in(c: string, v: unknown[]) { this.filters.push(["in", c, v]); return this; }
  order() { return this; }
  limit(n: number) { this.limitN = n; return this; }
  private match(r: Row): boolean {
    return this.filters.every(([op, c, v]) => {
      const actual = c.startsWith("values->>")
        ? (r.values as Row | undefined)?.[c.slice(9)] : r[c];
      if (op === "eq") return String(actual ?? "") === String(v ?? "");
      if (op === "neq") return String(actual ?? "") !== String(v ?? "");
      return (v as unknown[]).map(String).includes(String(actual ?? ""));
    });
  }
  private run(): { data: Row[] | Row | null; error: null } {
    const rows = (this.db[this.table] ??= []);
    if (this.op === "insert") {
      const row = { id: `id-${rows.length + 1}-${Math.random()}`, ...this.payload };
      rows.push(row);
      return { data: [row], error: null };
    }
    const hit = rows.filter((r) => this.match(r));
    if (this.op === "update") hit.forEach((r) => Object.assign(r, this.payload));
    if (this.op === "delete")
      this.db[this.table] = rows.filter((r) => !hit.includes(r));
    return { data: this.limitN ? hit.slice(0, this.limitN) : hit, error: null };
  }
  async maybeSingle() {
    const { data } = this.run();
    return { data: (data as Row[])[0] ?? null, error: null };
  }
  async single() {
    const { data } = this.run();
    return { data: (data as Row[])[0] ?? null, error: null };
  }
  then<T>(resolve: (v: { data: Row[] | null; error: null }) => T) {
    return Promise.resolve(this.run() as { data: Row[]; error: null })
      .then(resolve);
  }
}
const fakeClient = (db: Record<string, Row[]>) =>
  ({ from: (t: string) => new QB(db, t) }) as never;

const MOD: ModuleRow = {
  id: "mod-1", org_id: "org-a", name: "Deals2", slug: "deals2", icon: "x",
  status: "published",
  fields: [
    { key: "name", label: "Name", type: "text", required: true },
    { key: "salary", label: "Salary", type: "currency",
      visibleRoles: ["owner", "admin", "manager"] },
    { key: "double_salary", label: "Double", type: "computed",
      formula: "salary * 2" },
    { key: "status", label: "Status", type: "select",
      options: ["Open", "Closed"] },
  ],
  config: {
    permissions: {
      view: ["owner", "admin", "manager", "rep"],
      edit: ["owner", "admin", "manager", "rep"],
      delete: ["owner", "admin", "manager"],
    },
    recordScope: "own",
  },
};
const rep: RecordActor = { orgId: "org-a", userId: "rep-1", role: "rep" };
const viewer: RecordActor = { orgId: "org-a", userId: "view-1", role: "viewer" };

test("privilege: viewer cannot view/edit/delete; edit/delete require view", () => {
  assert.equal(canModuleAccess({
    permissions: MOD.config!.permissions as never, role: "viewer",
    action: "view" }), false);
  // Blind edit/delete (edit granted, view withheld) is refused.
  const blind = { view: ["manager"], edit: ["rep"], delete: ["rep"] };
  assert.equal(canModuleAccess({ permissions: blind, role: "rep", action: "edit" }), false);
  assert.equal(canModuleAccess({ permissions: blind, role: "rep", action: "delete" }), false);
  const norm = normalizePermissionsInput(
    { permissions: blind }, MOD.fields);
  assert.ok(norm.ok && !norm.value.permissions.edit.includes("rep"));
});

test("field visibility: restricted + computed-derived values stripped", () => {
  const out = stripHiddenFieldValues(MOD.fields,
    { name: "A", salary: "9000", double_salary: "18000", status: "Open",
      injected: "x" }, "rep", MOD.config as never);
  assert.deepEqual(out, { name: "A", status: "Open" });
  const mgr = stripHiddenFieldValues(MOD.fields,
    { salary: "9000", double_salary: "18000" }, "manager",
    MOD.config as never);
  assert.equal(mgr.salary, "9000");
});

test("search/analytics helpers do not oracle restricted values", () => {
  const rec = { title: "Alpha", values: { salary: "98765", name: "Beta" } };
  assert.equal(recordMatchesQuery(rec, "98765"), false);
  assert.equal(recordMatchesQuery(rec, "beta"), false);
  assert.equal(recordMatchesQuery(rec, "beta", ["name"]), true);
  assert.equal(recordMatchesQuery(rec, "alpha"), true);
  const a = moduleAnalytics(MOD.fields as never, [
    { title: "x", values: { salary: 5000, status: "Open" } },
  ]);
  assert.equal(a.sums.salary, undefined);
});

test("screens: draft permissions do not govern a published module", () => {
  const m = {
    id: "1", name: "M", slug: "m", icon: "x", status: "published",
    config: { permissions: { view: ["manager"], edit: [], delete: [] } },
    draft_config: { permissions: { view: ["rep"], edit: ["rep"], delete: [] } },
  };
  assert.deepEqual(permissionsOf(m)?.view, ["manager"]);
  assert.equal(canOpenModule(m, { role: "rep" }), false);
  const draft = { ...m, status: "draft" };
  assert.deepEqual(permissionsOf(draft)?.view, ["rep"]);
  assert.equal(canOpenModule(draft, { role: "rep" }), false); // draft=manager
});

test("screens: list search only matches handed-in visible fields", () => {
  const records = [{ id: "1", module_id: "m", title: "Alpha",
    values: { salary: "98765", name: "Beta" } }];
  const visible = [{ key: "name", label: "Name", type: "text" as const }];
  assert.equal(filterRecords(records, visible, { q: "98765" }).length, 0);
  assert.equal(filterRecords(records, visible, { q: "beta" }).length, 1);
});

test("screens: related records respect scope + hidden lookup field", () => {
  const current = { id: "a", name: "A", slug: "a", icon: "x", status: "published" };
  const sibling = { id: "b", name: "B", slug: "b", icon: "x", status: "published",
    fields: [{ key: "parent", label: "Parent", type: "lookup" as const, lookupEntity: "a" }] };
  const byModule = new Map([["b", [
    { id: "r1", module_id: "b", title: "Mine", owner_id: "rep-1",
      values: { parent: "rec-1" } },
    { id: "r2", module_id: "b", title: "Theirs", owner_id: "rep-2",
      values: { parent: "rec-1" } },
  ]]]);
  const rec = { id: "rec-1", module_id: "a", title: "T" };
  const scoped = relatedRecords(rec, current, [current, sibling], byModule,
    { role: "rep" }, { scopeOwnerIdsByModule: new Map([["b", ["rep-1"]]]) });
  assert.deepEqual(scoped[0].records.map((r) => r.id), ["r1"]);
  const hidden = relatedRecords(rec, current, [current, sibling], byModule,
    { role: "rep" }, { visibleFieldKeysByModule: new Map([["b", []]]) });
  assert.equal(hidden.length, 0);
});

test("expressions fail closed on malformed not/and/or", () => {
  assert.equal(evaluateExpression(
    { op: "not", arg: { op: "bogus" } } as never, {}), false);
  assert.equal(evaluateExpression(
    { op: "not", arg: null } as never, {}), false);
  assert.equal(evaluateExpression(
    { op: "or", args: Array(50).fill(
      { op: "eq", left: { value: 1 }, right: { value: 1 } }) } as never,
    {}), false);
});

test("checked CRUD: cross-workspace, scope, role, contact linkage", async () => {
  const db: Record<string, Row[]> = {
    custom_records: [
      { id: "rec-mine", org_id: "org-a", module_id: "mod-1",
        owner_id: "rep-1", title: "Mine", environment: "live",
        values: { name: "Mine", salary: "1" } },
      { id: "rec-theirs", org_id: "org-a", module_id: "mod-1",
        owner_id: "rep-2", title: "Theirs", environment: "live",
        values: { name: "Theirs", salary: "2" } },
      { id: "rec-foreign", org_id: "org-b", module_id: "mod-1",
        owner_id: "rep-1", title: "Foreign", environment: "live",
        values: { name: "Foreign" } },
      { id: "rec-test", org_id: "org-a", module_id: "mod-1",
        owner_id: "rep-1", title: "Sample", environment: "test",
        is_sample: true, values: { name: "Sample" } },
    ],
    contacts: [{ id: "contact-b", org_id: "org-b" }],
    accounts: [],
    organization_members: [],
  };
  const client = fakeClient(db);
  // List: own scope only, live only, salary stripped for rep.
  const listed = await listCustomRecordsChecked(client, rep, MOD);
  assert.ok(listed.ok);
  assert.deepEqual(listed.records.map((r) => r.id), ["rec-mine"]);
  assert.equal(listed.records[0].values.salary, undefined);
  // Viewer: no view permission.
  assert.equal((await listCustomRecordsChecked(client, viewer, MOD)).ok, false);
  // Test env: rep refused.
  assert.equal((await listCustomRecordsChecked(
    client, rep, MOD, { environment: "test" })).ok, false);
  // Cross-workspace update/delete: not found, row untouched.
  const updForeign = await updateCustomRecordChecked(
    client, null, rep, MOD, "rec-foreign",
    { title: "Hacked", values: { name: "Hacked" } });
  assert.equal(updForeign.ok, false);
  assert.equal(db.custom_records.find((r) => r.id === "rec-foreign")!.title,
    "Foreign");
  // Out-of-scope update/delete refused.
  assert.equal((await updateCustomRecordChecked(
    client, null, rep, MOD, "rec-theirs",
    { title: "Hacked", values: { name: "Hacked" } })).ok, false);
  assert.equal((await deleteCustomRecordChecked(
    client, null, rep, MOD, "rec-theirs")).ok, false);
  // Viewer create refused; rep create with foreign contact refused.
  assert.equal((await createCustomRecordChecked(client, null, viewer, MOD,
    { title: "X", values: { name: "X" } })).ok, false);
  const foreignContact = await createCustomRecordChecked(
    client, null, rep, MOD,
    { title: "X", values: { name: "X" }, contactId: "contact-b" });
  assert.equal(foreignContact.ok, false);
  assert.match(foreignContact.ok ? "" : foreignContact.error,
    /not found in this workspace/);
  // Hidden field cannot be overwritten by a crafted submit.
  const upd = await updateCustomRecordChecked(client, null, rep, MOD,
    "rec-mine", { title: "Mine2", values: { name: "Mine2", salary: "999" } });
  assert.ok(upd.ok);
  assert.equal(
    (db.custom_records.find((r) => r.id === "rec-mine")!.values as Row).salary,
    "1");
  // Draft module: live create refused; archived: any create refused.
  assert.equal((await createCustomRecordChecked(client, null, rep,
    { ...MOD, status: "draft" },
    { title: "X", values: { name: "X" } })).ok, false);
  assert.equal((await createCustomRecordChecked(client, null,
    { orgId: "org-a", userId: "mgr", role: "manager" },
    { ...MOD, status: "archived" },
    { title: "X", values: { name: "X" }, environment: "test" })).ok, false);
});

test("validation: required/conditional/pattern safety", () => {
  const fields = [
    { key: "kind", label: "Kind", type: "select" as const,
      options: ["A", "B"], required: true },
    { key: "detail", label: "Detail", type: "text" as const, required: true,
      visibleIf: { op: "eq" as const,
        left: { ref: "$field.kind" }, right: { value: "B" } } },
  ];
  assert.equal(validatePowerAppRecord(fields, { kind: "A" },
    { role: "rep" }).ok, true);
  assert.equal(validatePowerAppRecord(fields, { kind: "B" },
    { role: "rep" }).ok, false);
  const evil = validatePowerAppRecord(
    [{ key: "code", label: "Code", type: "text" as const,
       validation: { pattern: "(a+)+$" } }],
    { code: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaab" }, { role: "rep" });
  assert.equal(evil.ok, false);
  const manual = parseManualModuleFields(
    "Code | text | pattern=(a+)+$\nSecret | text | visible=superuser");
  assert.ok(manual.errors.length >= 2);
});

test("publish gate: visibility/scope/lookup/validation widening is destructive", () => {
  const plan = planCustomApp("rental properties and tenants");
  const published = plan.entities.map((e) => ({
    slug: e.slug, fields: structuredClone(e.fields),
    config: structuredClone(e.config),
  }));
  // Restrict first, then widen back in the draft.
  published[0].fields[0].visibleRoles = ["manager"];
  published[0].config.recordScope = "own";
  const changes = diffSchema(published, plan.entities);
  assert.ok(changes.some((c) => c.kind === "destructive" &&
    /visible to every role/.test(c.detail)));
  assert.ok(changes.some((c) => /record scope own → org/.test(c.detail)));
});

test("chat edit preserves permissions/scope/field visibility", () => {
  const plan = planCustomApp("rental properties and tenants");
  plan.entities[0].config.permissions.view = ["manager"];
  plan.entities[0].config.recordScope = "own";
  plan.entities[0].config.fieldVisibility = { city: ["manager"] };
  const out = applyAppEditIntent(plan, "add a nickname field to Properties");
  assert.ok("plan" in out);
  if ("plan" in out) {
    assert.deepEqual(out.plan.entities[0].config.permissions.view, ["manager"]);
    assert.equal(out.plan.entities[0].config.recordScope, "own");
    assert.deepEqual(out.plan.entities[0].config.fieldVisibility,
      { city: ["manager"] });
  }
});

test("editor sanitize: roles validated, public kept, validation bounded", () => {
  const bad = sanitizeEditorPayload({ fields: [
    { key: "x", label: "X", type: "text", visibleRoles: ["superuser"] },
  ] });
  assert.equal(bad.ok, false);
  const good = sanitizeEditorPayload({ fields: [
    { key: "price", label: "Price", type: "currency", public: true,
      visibleRoles: [], validation: { min: 0, evil: "x",
        pattern: "(a+)+$" } },
  ] });
  assert.equal(good.ok, false); // unsafe pattern rejected
  const ok = sanitizeEditorPayload({ fields: [
    { key: "price", label: "Price", type: "currency", public: true,
      visibleRoles: [], validation: { min: 0, evil: "x" } },
  ] });
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.payload.fields[0].public, true);
    assert.deepEqual(ok.payload.fields[0].visibleRoles, []);
    assert.deepEqual(ok.payload.fields[0].validation, { min: 0 });
  }
});

test("public embed: restricted fields never display or collect", async () => {
  const fields = normalizeModuleFields([
    { key: "name", label: "Name", type: "text", public: true },
    { key: "discount", label: "Discount", type: "currency",
      public: true, visibleRoles: ["manager"] },
    { key: "internal_code", label: "Code", type: "text" },
  ], { internal_code: ["manager"] });
  assert.deepEqual(publicDisplayFields(fields).map((f) => f.key), ["name"]);
  assert.deepEqual(publicFormFields(fields).map((f) => f.key), ["name"]);
  const v = validateCustomRecordValues(fields,
    { name: "A", discount: "50", internal_code: "x" });
  assert.deepEqual(Object.keys(v.values), ["name"]);

  const db: Record<string, Row[]> = {
    custom_modules: [{ id: "mod-1", org_id: "org-a", name: "Items",
      slug: "items", status: "published",
      config: { fieldVisibility: { discount: ["manager"] } },
      fields: [
        { key: "name", label: "Name", type: "text", public: true },
        { key: "discount", label: "Discount", type: "currency", public: true },
      ] }],
    custom_records: [
      { id: "r1", org_id: "org-a", module_id: "mod-1", title: "One",
        environment: "live", is_sample: false,
        values: { name: "One", discount: 50, status: "approved" } },
      { id: "r2", org_id: "org-b", module_id: "mod-1", title: "Foreign",
        environment: "live", is_sample: false,
        values: { name: "Foreign", status: "approved" } },
      { id: "r3", org_id: "org-a", module_id: "mod-1", title: "Pending",
        environment: "live", is_sample: false,
        values: { name: "Pending", status: "pending",
          _public_submission: true } },
    ],
  };
  const data = await loadPublicModule(fakeClient(db) as never, "org-a",
    { type: "custom-list", moduleSlug: "items", liveRecords: true });
  assert.deepEqual(data.records.map((r) => r.title), ["One"]);
  assert.deepEqual(data.records[0].values, { name: "One" });
});

test("RLS migration + studio manager gate are pinned in source", () => {
  const sql = readFileSync(new URL(
    "../supabase/migrations/20261223170000_custom_apps_rls_hardening.sql",
    import.meta.url), "utf8");
  for (const needle of [
    "custom_record_access", "custom_module_can", "custom_records_guard",
    "owner_id = auth.uid()", "revoke all on public.custom_records from anon",
    "grant select, insert, update, delete on public.custom_records to authenticated",
    "notify pgrst, 'reload schema'",
  ]) assert.ok(sql.includes(needle), needle);
  const studio = readFileSync(new URL(
    "../src/app/dashboard/studio/app-actions.ts", import.meta.url), "utf8");
  assert.match(studio, /canManage\(org!\.role\)/);
  const slugPage = readFileSync(new URL(
    "../src/app/dashboard/modules/[slug]/page.tsx", import.meta.url), "utf8");
  assert.match(slugPage, /scopeAllowsOwner/);
  assert.match(slugPage, /stripHiddenFieldValues/);
});
