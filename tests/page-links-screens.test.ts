import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyNavLinksToBlocks, autoSectionNav, buildStoredNav, decodeLinkTarget,
  encodeLinkTarget, mergeNavLinks, otherPages, resolveNavLinks,
  resolvePageLink, sanitizeNavLinks, storedNavPageRows, withSelfNavRow,
} from "../src/lib/page-links.ts";
import {
  filterRecords, groupApps, lookupLinks, parseScreen, relatedRecords,
  screenHref, siblingModules, type ScreenModule, type ScreenRecord,
} from "../src/lib/custom-apps/screens.ts";
import { planCustomApp, type AppField } from "../src/lib/custom-apps/plan.ts";

/**
 * Page-to-page linking + Power Apps screens acceptance:
 * multi-page nav/buttons resolve to sibling pages, forms and app
 * actions (public + draft preview), dead/unsafe links drop; custom
 * apps get home tiles -> list (search/filter) -> detail (lookup +
 * related) -> form navigation, role-aware, test mode carried through.
 */

const CTX = {
  orgSlug: "charan-coco",
  pageSlugs: ["home", "menu", "about"],
  formSlugs: ["catering-enquiry"],
  blockTypes: ["hero", "live-menu", "order", "reservation", "support", "footer"],
  currentSlug: "home",
};

test("page links: page:/slug/bare/public-path all resolve to the sibling", () => {
  for (const raw of ["page:menu", "/menu", "menu", "/p/charan-coco/menu"]) {
    assert.equal(resolvePageLink(raw, CTX)?.href, "/p/charan-coco/menu", raw);
    assert.equal(resolvePageLink(raw, CTX)?.kind, "page", raw);
  }
  // Dead sibling + another workspace's page drop, never guess.
  assert.equal(resolvePageLink("page:gone", CTX), null);
  assert.equal(resolvePageLink("/p/other-org/menu", CTX), null);
  assert.equal(resolvePageLink("randomword", CTX), null);
});

test("form, action, WhatsApp, phone, email, URL targets resolve", () => {
  assert.equal(resolvePageLink("form:catering-enquiry", CTX)?.href, "/f/catering-enquiry");
  assert.equal(resolvePageLink("form:missing", CTX), null);
  assert.equal(resolvePageLink("action:order", CTX)?.href, "#section-order");
  assert.equal(resolvePageLink("action:reserve", CTX)?.href, "#section-reservation");
  assert.equal(resolvePageLink("action:support", CTX)?.href, "#section-support");
  // Action to a section this page does not have drops.
  assert.equal(resolvePageLink("action:catering", CTX), null);
  assert.equal(resolvePageLink("whatsapp:+91 98765 43210", CTX)?.href,
    "https://wa.me/919876543210");
  assert.equal(resolvePageLink("tel:+91 98765-43210", CTX)?.href, "tel:+919876543210");
  assert.equal(resolvePageLink("mailto:hi@example.com", CTX)?.kind, "email");
  assert.equal(resolvePageLink("www.example.com/x", CTX)?.href, "https://www.example.com/x");
});

test("unsafe hrefs never resolve", () => {
  for (const raw of ["javascript:alert(1)", "data:text/html,x", "//evil.example",
    "http://insecure.example", "#section-gone", "", "  ", null, 42])
    assert.equal(resolvePageLink(raw, CTX), null, String(raw));
});

test("enquiry action falls back to legacy #enquire form anchor", () => {
  const legacy = { ...CTX, blockTypes: ["hero", "form"] };
  assert.equal(resolvePageLink("action:enquiry", legacy)?.href, "#enquire");
  assert.equal(resolvePageLink("#enquire", legacy)?.href, "#enquire");
  const functional = { ...CTX, blockTypes: ["hero", "enquiry"] };
  assert.equal(resolvePageLink("#enquire", functional)?.href, "#section-enquiry");
});

test("nav config: order kept, dead/dup dropped, current flagged", () => {
  const nav = resolveNavLinks([
    { label: "Home", href: "/home", slug: "home" },
    { label: "Menu", href: "/menu", slug: "menu" },
    { label: "Gone", href: "/gone", slug: "gone" },
    { label: "Menu again", href: "page:menu" },
    { label: "Order", href: "#section-order" },
    { href: "/about" }, // no label -> dropped
  ], CTX);
  assert.deepEqual(nav.map((n) => [n.label, n.href, n.current]), [
    ["Home", "/p/charan-coco/home", true],
    ["Menu", "/p/charan-coco/menu", false],
    ["Order", "#section-order", false],
  ]);
});

test("preview mode rewrites page links to sibling draft previews", () => {
  const preview = {
    ...CTX, mode: "preview" as const,
    previewIdBySlug: { home: "id-home", menu: "id-menu" },
  };
  assert.equal(resolvePageLink("page:menu", preview)?.href,
    "/dashboard/pages/id-menu/preview");
  const nav = resolveNavLinks([{ label: "Menu", href: "/menu", slug: "menu" }], preview);
  assert.equal(nav[0].href, "/dashboard/pages/id-menu/preview");
  // Forms/actions unchanged in preview.
  assert.equal(resolvePageLink("form:catering-enquiry", preview)?.href,
    "/f/catering-enquiry");
  assert.equal(resolvePageLink("action:order", preview)?.href, "#section-order");
});

test("editor encode/decode round-trips every picker kind", () => {
  const cases: [Parameters<typeof encodeLinkTarget>[0], string][] = [
    ["page", "menu"], ["form", "catering-enquiry"], ["action", "order"],
    ["whatsapp", "919876543210"], ["phone", "+919876543210"],
    ["email", "hi@example.com"], ["url", "https://example.com"],
  ];
  for (const [kind, value] of cases) {
    const stored = encodeLinkTarget(kind, value);
    assert.deepEqual(decodeLinkTarget(stored), { kind, value }, stored);
    assert.ok(resolvePageLink(stored, CTX), stored);
  }
  // Legacy stored values classify for the picker too.
  assert.deepEqual(decodeLinkTarget("/menu"), { kind: "page", value: "menu" });
  assert.deepEqual(decodeLinkTarget("#section-order"), { kind: "action", value: "order" });
  assert.deepEqual(decodeLinkTarget("https://wa.me/919876543210"),
    { kind: "whatsapp", value: "919876543210" });
  assert.deepEqual(decodeLinkTarget(""), { kind: "none", value: "" });
});


test("ticking one sibling never nukes auto section nav (merge, dedupe)", () => {
  const blocks = [
    { type: "hero", heading: "Welcome" },
    { type: "about", heading: "Our story" },
    { type: "live-menu", heading: "Menu" },
    { type: "gallery", heading: "A very long gallery heading here" },
    { type: "gallery", heading: "Second gallery" },
    { type: "contact", heading: "Contact", hidden: true },
    { type: "footer" },
  ];
  const sections = autoSectionNav(blocks);
  // Page order, short heading wins, first-of-type only, hidden skipped.
  assert.deepEqual(sections.map((n) => [n.label, n.href]), [
    ["Our story", "#section-about"],
    ["Menu", "#section-live-menu"],
    ["Gallery", "#section-gallery"],
  ]);
  const site = resolveNavLinks([{ label: "Menu page", href: "/menu", slug: "menu" }], CTX);
  const merged = mergeNavLinks(site, sections);
  assert.deepEqual(merged.map((n) => n.href),
    ["/p/charan-coco/menu", "#section-about", "#section-live-menu", "#section-gallery"]);
  // A section already in the stored nav is not duplicated.
  const withAnchor = resolveNavLinks([
    { label: "About", href: "#section-about" },
    { label: "Menu page", href: "/menu", slug: "menu" },
  ], { ...CTX, blockTypes: [...CTX.blockTypes, "about"] });
  assert.deepEqual(mergeNavLinks(withAnchor, sections).map((n) => n.href),
    ["#section-about", "/p/charan-coco/menu", "#section-live-menu", "#section-gallery"]);
  // No stored nav: sections alone (the old fallback, unchanged).
  assert.deepEqual(mergeNavLinks([], sections), sections);
});

test("link targets exclude the page being edited (id and slug)", () => {
  const pages = [
    { id: "1", slug: "home", title: "Home" },
    { id: "2", slug: "menu", title: "Menu" },
    { id: "3", slug: "about", title: "About" },
  ];
  assert.deepEqual(otherPages(pages, { id: "1", slug: "home" }).map((x) => x.slug),
    ["menu", "about"]);
  assert.deepEqual(otherPages(pages, { slug: "menu" }).map((x) => x.slug),
    ["home", "about"]);
});

test("editor nav rewrite preserves anchors, drops only unticked pages", () => {
  const existing = [
    { label: "About", href: "#section-about" },
    { label: "Home", href: "/home", slug: "home" },
    { label: "Old page", href: "/old", slug: "old" },
    { label: "Order", href: "action:order" },
  ];
  assert.deepEqual(storedNavPageRows(existing), [
    { label: "Home", slug: "home" }, { label: "Old page", slug: "old" },
  ]);
  const rebuilt = buildStoredNav(existing, [
    { label: "Home", slug: "home" }, { label: "Menu", slug: "menu" },
  ]);
  assert.deepEqual(rebuilt, [
    { label: "About", href: "#section-about" },
    { label: "Home", href: "/home", slug: "home" },
    { label: "Menu", href: "/menu", slug: "menu" },
    { label: "Order", href: "action:order" },
  ]);
  // Unticking everything keeps the anchors; page rows clear.
  assert.deepEqual(buildStoredNav(existing, []), [
    { label: "About", href: "#section-about" },
    { label: "Order", href: "action:order" },
  ]);
});

test("self row carried once a sibling is ticked; empty stays empty", () => {
  const self = { label: "Home", slug: "home" };
  assert.deepEqual(withSelfNavRow([{ label: "Menu", slug: "menu" }], self),
    [self, { label: "Menu", slug: "menu" }]);
  // Existing self label/order normalised to first, never duplicated.
  assert.deepEqual(withSelfNavRow(
    [{ label: "Menu", slug: "menu" }, { label: "Start", slug: "home" }], self),
    [{ label: "Start", slug: "home" }, { label: "Menu", slug: "menu" }]);
  assert.deepEqual(withSelfNavRow([self], self), []);
  assert.deepEqual(withSelfNavRow([], self), []);
});

test("menu sync: sanitize to known slugs, apply to hero/footer only", () => {
  const nav = sanitizeNavLinks([
    { label: "Home", href: "/home", slug: "home" },
    { label: "Menu", href: "/menu", slug: "menu" },
    { label: "Menu again", href: "/menu", slug: "menu" },
    { label: "Gone", href: "/gone", slug: "gone" },
    { label: "About", href: "#section-about" },
    { href: "/about", slug: "about" },
  ], ["home", "menu", "about"]);
  assert.deepEqual(nav, [
    { label: "Home", href: "/home", slug: "home" },
    { label: "Menu", href: "/menu", slug: "menu" },
    { label: "about", href: "/about", slug: "about" },
  ]);
  const applied = applyNavLinksToBlocks([
    { id: "h", type: "hero", heading: "Hi" },
    { id: "a", type: "about", heading: "Us" },
    { id: "f", type: "footer", navLinks: [{ label: "Old", href: "/old" }] },
  ], nav);
  assert.equal(applied.touched, true);
  assert.deepEqual(applied.blocks[0].navLinks, nav);
  assert.deepEqual(applied.blocks[2].navLinks, nav);
  assert.equal(applied.blocks[1].navLinks, undefined);
  // No hero/footer: untouched, reported — no surprise section added.
  const skipped = applyNavLinksToBlocks([{ id: "a", type: "about" }], nav);
  assert.equal(skipped.touched, false);
  assert.equal(skipped.blocks.length, 1);
});

/* ---------------- custom app screens ---------------- */

const plan = planCustomApp("Build an app to manage rental properties and tenants");
const modules: ScreenModule[] = plan.entities.map((e, i) => ({
  id: `mod-${e.slug}`, name: e.name, slug: e.slug, icon: e.icon,
  status: "published", app_key: plan.appKey, fields: e.fields,
  config: { ...e.config, logicalSlug: e.slug, appName: plan.appName, appKey: plan.appKey },
  version: 1, ...(i === 0 ? {} : {}),
}));
const standalone: ScreenModule = {
  id: "mod-notes", name: "Notes", slug: "notes", icon: "📝",
  status: "published", fields: [], config: {},
};
const owner = { role: "owner" };

test("app home: entities group under the app, standalone separate", () => {
  const { apps, standalone: solo } = groupApps([...modules, standalone], owner);
  assert.equal(apps.length, 1);
  assert.equal(apps[0].name, plan.appName);
  assert.equal(apps[0].modules.length, plan.entities.length);
  assert.deepEqual(solo.map((m) => m.slug), ["notes"]);
  const siblings = siblingModules(modules, modules[0], owner);
  assert.equal(siblings.length, modules.length);
});

test("role-aware visibility: hidden entity never tiles or tabs", () => {
  const restricted = modules.map((m) => m.slug === "rent-payments"
    ? { ...m, config: { ...m.config,
        permissions: { view: ["owner", "admin"], edit: ["owner"], delete: ["owner"] } } }
    : m);
  const rep = { role: "rep" };
  const { apps } = groupApps(restricted, rep);
  assert.ok(!apps[0].modules.some((m) => m.slug === "rent-payments"));
  assert.ok(!siblingModules(restricted, restricted[0], rep)
    .some((m) => m.slug === "rent-payments"));
  // Draft module: manager-only.
  const draft = { ...standalone, status: "draft" };
  assert.equal(groupApps([draft], rep).standalone.length, 0);
  assert.equal(groupApps([draft], { role: "manager" }).standalone.length, 1);
  // CRM access none hides everything for non-admins.
  assert.equal(groupApps(modules, { role: "rep", crmAccess: "none" }).apps.length, 0);
});

test("screen navigation URLs round-trip, test mode carried through", () => {
  assert.deepEqual(parseScreen({}), { kind: "list" });
  assert.deepEqual(parseScreen({ record: "r1" }), { kind: "detail", recordId: "r1" });
  assert.deepEqual(parseScreen({ edit: "r1" }), { kind: "edit", recordId: "r1" });
  assert.deepEqual(parseScreen({ new: "1" }), { kind: "new" });
  assert.equal(screenHref("tenants", { kind: "list" }), "/dashboard/modules/tenants");
  assert.equal(screenHref("tenants", { kind: "detail", recordId: "r1" }, { testMode: true }),
    "/dashboard/modules/tenants?test=1&record=r1");
  assert.equal(screenHref("tenants", { kind: "new" }, { testMode: true }),
    "/dashboard/modules/tenants?test=1&new=1");
});

const rec = (id: string, title: string, values: Record<string, unknown>): ScreenRecord =>
  ({ id, module_id: "mod-properties", title, values, environment: "live" });

test("list search + select filters combine; bad filters ignored", () => {
  const properties = modules.find((m) => m.slug === "properties")!;
  const fields = properties.fields as AppField[];
  const records = [
    rec("1", "Anna Nagar 2BHK", { city: "Chennai", status: "Available" }),
    rec("2", "Adyar 3BHK", { city: "Chennai", status: "Occupied" }),
    rec("3", "Anna Nagar studio", { city: "Madurai", status: "Available" }),
  ];
  assert.deepEqual(
    filterRecords(records, fields, { q: "anna", filters: { status: "Available" } })
      .map((r) => r.id), ["1", "3"]);
  assert.deepEqual(
    filterRecords(records, fields, { filters: { status: "Nope", bogus: "x" } })
      .map((r) => r.id), ["1", "2", "3"]);
});

test("detail lookup links + related records navigate both ways", () => {
  const properties = modules.find((m) => m.slug === "properties")!;
  const tenants = modules.find((m) => m.slug === "tenants")!;
  const property = rec("p1", "Anna Nagar 2BHK", { city: "Chennai" });
  const tenant: ScreenRecord = {
    id: "t1", module_id: tenants.id, title: "Priya",
    values: { property: "p1", phone: "9876543210" }, environment: "live",
  };
  const links = lookupLinks(tenant, tenants.fields as AppField[], modules, owner);
  assert.equal(links.length, 1);
  assert.equal(links[0].href, "/dashboard/modules/properties?record=p1");

  const byModule = new Map([[tenants.id, [tenant]]]);
  const related = relatedRecords(property, properties, modules, byModule, owner);
  assert.equal(related.length, 1);
  assert.equal(related[0].module.slug, "tenants");
  assert.deepEqual(related[0].records.map((r) => r.id), ["t1"]);

  // Test records never leak into live related lists (and vice versa).
  const sampleTenant = { ...tenant, id: "t2", environment: "test", is_sample: true };
  const liveRelated = relatedRecords(property, properties, modules,
    new Map([[tenants.id, [sampleTenant]]]), owner);
  assert.equal(liveRelated.length, 0);
  const testRelated = relatedRecords(property, properties, modules,
    new Map([[tenants.id, [sampleTenant]]]), owner, { testMode: true });
  assert.equal(testRelated.length, 1);
});
