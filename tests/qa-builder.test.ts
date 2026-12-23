import { test } from "node:test";
import assert from "node:assert/strict";
import {
  diffSchema, isLiveRecord, planCustomApp, planErrors, publishDecision,
  sampleRecordsFor, validateAppPlan, validateRecordValues,
} from "../src/lib/custom-apps/plan.ts";
import {
  appSnapshot, buildDraftModules, publishCustomApp, rollbackToSnapshot,
  seedSampleRecords, validatePowerAppRecord,
} from "../src/lib/custom-apps/service.ts";
import {
  destructiveFieldChanges, environmentRecords, paginate, parseScreen,
  sanitizeEditorPayload, screenHref, sortRecords,
} from "../src/lib/custom-apps/screens.ts";
import {
  autoSectionNav, decodeLinkTarget, encodeLinkTarget, mergeNavLinks,
  resolveNavLinks, resolvePageLink,
} from "../src/lib/page-links.ts";
import { siteErrors, validateSite } from "../src/lib/urbis/validate-site.ts";

/**
 * QA D+5 builder: custom-app entities/relationships/formulas/
 * required/conditional visibility/draft-preview isolation/publish-
 * rollback/schema approval/sample isolation, and Pages multi-page
 * nav/SEO/forms/images/links/embeds/publish validation. Pure cores
 * + a fake DB shell; live publish/render needs the deployed app.
 */

type Row = Record<string, unknown>;
class QB {
  op: "select" | "insert" | "update" | "delete" = "select";
  filters: [string, string, unknown][] = [];
  payload: Row | null = null;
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
  limit() { return this; }
  private match(r: Row): boolean {
    return this.filters.every(([op, c, v]) => op === "in"
      ? (v as unknown[]).map(String).includes(String(r[c] ?? ""))
      : String(r[c] ?? "") === String(v ?? ""));
  }
  private run(): { data: Row[]; error: null } {
    const rows = (this.db[this.table] ??= []);
    if (this.op === "insert") {
      const row = { id: `${this.table}-${rows.length + 1}`, ...this.payload };
      rows.push(row);
      return { data: [row], error: null };
    }
    const hit = rows.filter((r) => this.match(r));
    if (this.op === "update") hit.forEach((r) => Object.assign(r, this.payload));
    if (this.op === "delete")
      this.db[this.table] = rows.filter((r) => !hit.includes(r));
    return { data: hit, error: null };
  }
  async maybeSingle() {
    const { data } = this.run();
    return { data: data[0] ?? null, error: null };
  }
  async single() {
    const { data } = this.run();
    return { data: data[0] ?? null, error: null };
  }
  then<T>(resolve: (v: { data: Row[]; error: null }) => T) {
    return Promise.resolve(this.run()).then(resolve);
  }
}
const fakeClient = (db: Record<string, Row[]>) =>
  ({ from: (t: string) => new QB(db, t) }) as never;

test("custom app plan: entities, relationships, screens, valid schema", () => {
  const plan = planCustomApp(
    "Build an app to manage my rental properties, tenants and rent collection");
  assert.deepEqual(planErrors(plan), []);
  assert.ok(plan.entities.length >= 3);
  for (const e of plan.entities) {
    assert.ok(e.config.screens?.some((s) => s.kind === "list"));
    assert.ok(e.config.screens?.some((s) => s.kind === "form"));
    for (const rel of e.config.relationships)
      assert.ok(plan.entities.some((x) => x.slug === rel.toEntity));
  }
  const bad = structuredClone(plan);
  bad.entities[0].slug = "Bad Slug!";
  bad.entities[0].fields[0].key = "is_test";
  bad.entities[0].config.views.listColumns.push("ghost");
  bad.entities[0].config.permissions.edit.push("viewer");
  const errors = validateAppPlan(bad).filter((i) => i.severity === "error");
  assert.ok(errors.length >= 4, JSON.stringify(errors));
});

test("formulas, required, conditional visibility, defaults", () => {
  const fields = [
    { key: "price", label: "Price", type: "currency" as const, required: true },
    { key: "qty", label: "Qty", type: "number" as const, defaultValue: "2" },
    { key: "total", label: "Total", type: "computed" as const,
      formula: "price * qty" },
    { key: "tax", label: "Tax", type: "computed" as const,
      formula: "total * 0.18" },
    { key: "kind", label: "Kind", type: "select" as const,
      options: ["A", "B"] },
    { key: "detail", label: "Detail", type: "text" as const, required: true,
      visibleIf: { op: "eq" as const, left: { ref: "$field.kind" },
        right: { value: "B" } } },
  ];
  const ok = validatePowerAppRecord(fields,
    { price: "100", kind: "A", total: "999999" },
    { role: "rep", applyDefaults: true });
  assert.ok(ok.ok, ok.errors.join(" "));
  assert.equal(ok.clean.total, "200"); // submitted computed ignored
  assert.equal(ok.clean.tax, "36");
  assert.equal(validatePowerAppRecord(fields, { kind: "B" },
    { role: "rep" }).ok, false); // price + detail required
  const cycle = validateRecordValues([
    { key: "a", label: "A", type: "computed", formula: "b + 1" },
    { key: "b", label: "B", type: "computed", formula: "a + 1" },
  ], {});
  assert.equal(cycle.clean.a, undefined);
});

test("draft → sample isolation → publish gate → rollback to draft", async () => {
  const plan = planCustomApp("library books members loans");
  const db: Record<string, Row[]> = { custom_modules: [], custom_records: [],
    workflows: [] };
  const client = fakeClient(db);
  const built = await buildDraftModules(client, "org-a", plan);
  assert.ok(built.ok);
  const moduleIds = built.ok ? built.moduleIds : {};
  assert.ok(db.custom_modules.every((m) => m.status === "draft"));
  assert.ok(db.custom_modules.every((m) => m.org_id === "org-a"));

  const seeded = await seedSampleRecords(
    client, "org-a", "mgr-1", plan, moduleIds);
  assert.ok(seeded.ok && seeded.created > 0);
  assert.ok(db.custom_records.every(
    (r) => r.environment === "test" && r.is_sample === true));
  assert.ok(db.custom_records.every((r) => !isLiveRecord(r as never)));
  assert.equal(environmentRecords(db.custom_records as never, false).length, 0);
  assert.ok(environmentRecords(db.custom_records as never, true).length > 0);
  for (const e of plan.entities)
    for (const s of sampleRecordsFor(e))
      assert.equal(s.environment, "test");

  const published = await publishCustomApp(
    client, "org-a", plan, moduleIds, false);
  assert.ok(published.ok, published.ok ? "" : published.error);
  assert.ok(db.custom_modules.every((m) => m.status === "published"));
  assert.ok(db.workflows.every((w) => w.is_active === false));

  // Destructive republish (remove a field) blocked without approval.
  const smaller = structuredClone(plan);
  smaller.entities[0].fields = smaller.entities[0].fields.slice(1);
  const changes = diffSchema(plan.entities.map((e) => ({
    slug: e.slug, fields: e.fields, config: e.config })), smaller.entities);
  assert.equal(publishDecision(changes, false).ok, false);
  assert.equal(publishDecision(changes, true).ok, true);
  const blocked = await publishCustomApp(
    client, "org-a", smaller, moduleIds, false);
  assert.equal(blocked.ok, false);

  // Rollback restores into DRAFT only; live schema untouched.
  const snapshot = appSnapshot(plan, db.custom_modules as never);
  const rolled = await rollbackToSnapshot(client, "org-a",
    snapshot.customApp as never);
  assert.ok(rolled.ok);
  assert.ok(db.custom_modules.every((m) => m.status === "published"));
  assert.ok(db.custom_modules.every((m) => m.draft_fields));
});

test("editor payload + destructive changes + screens nav/pagination", () => {
  const ok = sanitizeEditorPayload({ fields: [
    { key: "name", label: "Name", type: "text", required: true },
    { key: "parent", label: "Parent", type: "lookup", lookupEntity: "Bad Slug" },
  ] });
  assert.equal(ok.ok, false);
  const changes = destructiveFieldChanges(
    [{ key: "salary", label: "Salary", type: "currency",
       visibleRoles: ["manager"] }],
    [{ key: "salary", label: "Salary", type: "currency" }]);
  assert.ok(changes.some((c) => /visible to every role/.test(c)));
  assert.deepEqual(parseScreen({ record: "r1" }),
    { kind: "detail", recordId: "r1" });
  assert.equal(screenHref("items", { kind: "detail", recordId: "r 1" },
    { testMode: true }), "/dashboard/modules/items?test=1&record=r+1");
  const rows = Array.from({ length: 30 }, (_, i) => ({
    id: String(i), module_id: "m", title: `T${i}`, values: {},
  }));
  const page = paginate(sortRecords(rows, [], "title", "asc"), "99", "10");
  assert.equal(page.page, 3);
  assert.equal(page.rows.length, 10);
});

test("pages: multi-page nav, preview links, unsafe links dropped", () => {
  const ctx = { orgSlug: "acme", pageSlugs: ["home", "menu", "about"],
    formSlugs: ["enquiry"], blockTypes: ["hero", "order", "contact"],
    currentSlug: "menu" };
  assert.equal(resolvePageLink("page:about", ctx)?.href, "/p/acme/about");
  assert.equal(resolvePageLink("/p/other/about", ctx), null);
  assert.equal(resolvePageLink("page:missing", ctx), null);
  assert.equal(resolvePageLink("javascript:alert(1)", ctx), null);
  assert.equal(resolvePageLink("//evil.example/x", ctx), null);
  assert.equal(resolvePageLink("https://exa mple.com", ctx), null);
  assert.equal(resolvePageLink("action:order", ctx)?.href, "#section-order");
  assert.equal(resolvePageLink("action:reserve", ctx), null);
  const nav = resolveNavLinks([
    { label: "Home", href: "/home" }, { label: "Menu", href: "/menu" },
    { label: "Menu again", href: "page:menu" },
    { label: "Dead", href: "/nope" },
  ], ctx);
  assert.deepEqual(nav.map((n) => [n.label, n.current]),
    [["Home", false], ["Menu", true]]);
  const preview = resolveNavLinks(
    [{ label: "Menu", href: "/menu" }],
    { ...ctx, mode: "preview", previewIdBySlug: { menu: "pg-2" } });
  assert.equal(preview[0].href, "/dashboard/pages/pg-2/preview");
  assert.equal(preview[0].current, true);
  const merged = mergeNavLinks(nav, autoSectionNav([
    { type: "order", heading: "Order" }, { type: "contact", hidden: true },
  ]));
  assert.ok(merged.some((n) => n.href === "#section-order"));
  assert.ok(!merged.some((n) => n.href === "#section-contact"));
  assert.equal(encodeLinkTarget("whatsapp", "+91 98765 43210"),
    "whatsapp:919876543210");
  assert.deepEqual(decodeLinkTarget("page:menu"),
    { kind: "page", value: "menu" });
});

test("pages publish validation: SEO, forms, images, links, embeds", () => {
  const good = [{
    slug: "home", title: "Home",
    seoTitle: "Acme Coffee — Fresh Brews",
    seoDescription: "Fresh coffee and bakes in Indiranagar.",
    blocks: [
      { id: "h", type: "hero", heading: "Acme Coffee, brewed fresh",
        sub: "Beans roasted in-house every morning for you.",
        cta: "Order", ctaHref: "action:order",
        buttons: [{ label: "Menu", href: "/menu" }],
        navLinks: [{ label: "Menu", href: "/menu" }] },
      { id: "o", type: "order", heading: "Order", cart: true,
        checkout: true, source: "inventory",
        fields: [{ key: "name", label: "Name", type: "text" }] },
      { id: "g", type: "gallery", heading: "Gallery",
        images: ["https://images.example.com/a.jpg"],
        alts: ["Coffee cup"] },
      { id: "f", type: "footer", heading: "Acme" },
    ],
  }, {
    slug: "menu", title: "Menu", seoTitle: "Menu — Acme Coffee",
    seoDescription: "Our menu.",
    blocks: [
      { id: "h2", type: "hero", heading: "Acme Coffee menu",
        sub: "Everything we brew and bake, all day long." },
      { id: "c", type: "custom-list", heading: "Specials",
        liveRecords: true, moduleSlug: "specials",
        items: [{ name: "Filter coffee" }] },
    ],
  }];
  assert.deepEqual(siteErrors(good as never,
    { businessName: "Acme Coffee" }), []);

  const bad = structuredClone(good) as typeof good;
  bad[0].slug = "Bad Slug";
  bad[0].seoTitle = "x".repeat(80);
  (bad[0].blocks[0] as Row).buttons = [{ label: "Dead", href: "/nope" }];
  (bad[0].blocks[2] as Row).images = ["https://placehold.co/600x400"];
  (bad[1].blocks[1] as Row).moduleSlug = "";
  const issues = validateSite(bad as never, { businessName: "Acme Coffee" });
  const codes = issues.map((i) => i.code);
  for (const code of ["invalid-slug", "seo-title-long", "invalid-link",
                      "placeholder-image", "custom-list-unbound"])
    assert.ok(codes.includes(code), `${code} in ${codes.join(",")}`);

  const dupForm = [{
    slug: "home", title: "Home", blocks: [
      { id: "h", type: "hero", heading: "Acme Coffee",
        sub: "Fresh brews every single morning here." },
      { id: "f", type: "form", heading: "Enquire", fields: [
        { key: "email", label: "Email", type: "email" },
        { key: "email", label: "Email again", type: "email" },
      ] },
    ],
  }];
  assert.ok(validateSite(dupForm as never)
    .some((i) => i.code === "form-field-duplicate"));
});
