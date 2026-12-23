import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildProjectSpec, classifyProjectPrompt, materializeSpecPageBlocks,
  specErrors, validateProjectSpec, type ProjectSpecType,
} from "../src/lib/urbis/project-spec.ts";
import { buildSitePlan, generateSiteFromPlan } from "../src/lib/urbis/site-plan.ts";
import { APP_INTEGRATIONS } from "../src/lib/page-flows/app-blocks.ts";

/**
 * Phase 5 Pages own-engine: prompt -> structured project spec ->
 * sitemap/data model/components. 24 substantially different prompts
 * across the nine functional types (+ generic fallback), asserting
 * type, sitemap, sections, data model and real-app wiring, plus
 * variety, validation and the existing plan->build flow.
 * Own-engine only: no external LLM is involved or claimed.
 */

interface Case {
  prompt: string;
  name: string;
  type: ProjectSpecType;
  slugs: string[];
  blocks: string[];
  entities: string[];
  wiringApps: string[];
}

const CASES: Case[] = [
  { prompt: "Build a restaurant website for Spice Route with online ordering, a live menu and table reservations",
    name: "Spice Route", type: "restaurant-ordering",
    slugs: ["home", "menu", "contact"], blocks: ["live-menu", "order", "reservation"],
    entities: ["menu-items", "orders", "reservations"], wiringApps: ["Inventory", "Orders/POS/Books"] },
  { prompt: "Cloud kitchen site with food ordering and home delivery, no table booking",
    name: "CloudNine Kitchen", type: "restaurant-ordering",
    slugs: ["home", "menu"], blocks: ["live-menu", "order"],
    entities: ["menu-items", "orders"], wiringApps: ["Inventory"] },
  { prompt: "Cafe website where guests can reserve a table and see the menu with prices",
    name: "Bean Story", type: "restaurant-ordering",
    slugs: ["home", "menu"], blocks: ["live-menu", "reservation"],
    entities: ["menu-items", "reservations"], wiringApps: ["Reservations"] },
  { prompt: "Real estate website with searchable listings for flats for sale and rent, filter by budget, location and BHK",
    name: "NestFind", type: "real-estate-listings",
    slugs: ["home", "listings", "sell-or-rent", "contact"],
    blocks: ["custom-list", "enquiry"],
    entities: ["property-listings", "property-enquiries"], wiringApps: ["Custom modules", "CRM"] },
  { prompt: "Property portal listing villas and plots for sale with search and filter by location",
    name: "PlotPoint", type: "real-estate-listings",
    slugs: ["home", "listings"], blocks: ["custom-list"],
    entities: ["property-listings"], wiringApps: ["Custom modules"] },
  { prompt: "Rental homes site: apartments for rent with searchable listings and BHK filters",
    name: "RentEasy", type: "real-estate-listings",
    slugs: ["home", "listings"], blocks: ["custom-list", "enquiry"],
    entities: ["property-listings"], wiringApps: ["CRM"] },
  { prompt: "School portal for Greenwood School with admissions form, parent portal, notices and fee payment enquiry",
    name: "Greenwood School", type: "school-portal",
    slugs: ["home", "admissions", "portal", "contact"],
    blocks: ["form", "custom-list", "support", "app-screen"],
    entities: ["students", "notices-events"], wiringApps: ["Forms", "Desk"] },
  { prompt: "College website with student portal, timetable notices and admissions open",
    name: "City College", type: "school-portal",
    slugs: ["home", "admissions", "portal"], blocks: ["custom-list", "form"],
    entities: ["students", "notices-events"], wiringApps: ["Custom modules"] },
  { prompt: "Kindergarten school website with parent login, announcements and enquiry form",
    name: "LittleSteps", type: "school-portal",
    slugs: ["home", "portal", "contact"], blocks: ["support", "enquiry"],
    entities: ["students"], wiringApps: ["Desk", "CRM"] },
  { prompt: "SaaS landing page for FlowDesk with pricing plans, free trial signup and a customer dashboard",
    name: "FlowDesk", type: "saas-landing-dashboard",
    slugs: ["home", "pricing", "signup", "dashboard", "contact"],
    blocks: ["pricing", "form", "app-screen", "support", "newsletter"],
    entities: ["trial-signups", "support-tickets"], wiringApps: ["CRM", "Desk", "Campaigns"] },
  { prompt: "Software product website with pricing, book a demo and user dashboard",
    name: "Metricly", type: "saas-landing-dashboard",
    slugs: ["home", "pricing", "dashboard"], blocks: ["pricing", "support"],
    entities: ["trial-signups"], wiringApps: ["Desk"] },
  { prompt: "E-commerce online store to sell shoes online with cart, checkout and home delivery",
    name: "StrideKart", type: "ecommerce-store",
    slugs: ["home", "shop", "support", "contact"],
    blocks: ["products", "order", "newsletter", "support"],
    entities: ["products", "orders"], wiringApps: ["Inventory", "Orders/POS/Books"] },
  { prompt: "Online shop for handmade candles: product catalogue, add to cart and checkout",
    name: "WickAndCo", type: "ecommerce-store",
    slugs: ["home", "shop"], blocks: ["products", "order"],
    entities: ["products", "orders"], wiringApps: ["Inventory"] },
  { prompt: "Booking platform where customers book appointments with multiple doctors and see provider availability",
    name: "CareSlots", type: "booking-platform",
    slugs: ["home", "providers", "join", "contact"],
    blocks: ["custom-list", "appointment", "enquiry"],
    entities: ["providers", "booking-requests"], wiringApps: ["Custom modules", "CRM"] },
  { prompt: "Marketplace for booking fitness classes with different instructors, provider profiles and availability",
    name: "FitBook", type: "booking-platform",
    slugs: ["home", "providers", "join"], blocks: ["appointment", "custom-list"],
    entities: ["providers", "booking-requests"], wiringApps: ["CRM"] },
  { prompt: "CRM app for my sales team to track leads, deals and pipeline stages with WhatsApp follow-ups",
    name: "SalesNest", type: "crm-app",
    slugs: ["home", "pipeline", "contacts", "contact"],
    blocks: ["app-screen", "form", "whatsapp-cta"],
    entities: ["leads", "deals", "contacts"], wiringApps: ["Forms", "CRM"] },
  { prompt: "Lead tracking and deal pipeline board for a small agency, manage customers in one place",
    name: "AgencyCRM", type: "crm-app",
    slugs: ["home", "pipeline", "contacts"], blocks: ["form", "enquiry"],
    entities: ["leads", "deals"], wiringApps: ["CRM"] },
  { prompt: "Photographer portfolio with paid membership, members only galleries and subscription content",
    name: "LensAndLight", type: "portfolio-membership",
    slugs: ["home", "work", "membership", "members", "contact"],
    blocks: ["custom-list", "pricing", "form", "support"],
    entities: ["portfolio-works", "members"], wiringApps: ["Custom modules", "Forms"] },
  { prompt: "Artist portfolio site with free membership and member area for exclusive work",
    name: "StudioMira", type: "portfolio-membership",
    slugs: ["home", "work", "membership", "members"],
    blocks: ["custom-list", "form"],
    entities: ["portfolio-works", "members"], wiringApps: ["Custom modules"] },
  { prompt: "Internal staff portal with announcements, policy documents, leave requests and IT helpdesk tickets",
    name: "Acme Intranet", type: "internal-portal",
    slugs: ["home", "documents", "requests", "leave", "contact"],
    blocks: ["app-screen", "custom-list", "support", "form"],
    entities: ["documents-policies", "staff-requests", "leave-requests"],
    wiringApps: ["Desk", "Custom modules"] },
  { prompt: "Employee intranet hub for HR policies, documents and staff requests",
    name: "PeopleHub", type: "internal-portal",
    slugs: ["home", "documents", "requests"], blocks: ["custom-list", "support"],
    entities: ["documents-policies", "staff-requests"], wiringApps: ["Desk"] },
  { prompt: "Website for a coffee shop called Bean Story in Kochi",
    name: "Bean Story", type: "business-website",
    slugs: ["home", "about", "services", "contact"], blocks: ["hero", "enquiry"],
    entities: ["enquiries"], wiringApps: ["CRM"] },
  { prompt: "Premium salon website in Chennai to get bookings",
    name: "Sri Salon", type: "business-website",
    slugs: ["home", "about", "services", "contact"], blocks: ["hero", "services"],
    entities: ["enquiries"], wiringApps: ["CRM"] },
  { prompt: "Bakery website with catering and bulk orders plus online ordering for cakes",
    name: "CrumbTrail", type: "restaurant-ordering",
    slugs: ["home", "menu", "contact"], blocks: ["live-menu", "order", "catering"],
    entities: ["menu-items", "orders"], wiringApps: ["CRM", "Inventory"] },
];

for (const c of CASES) {
  test(`spec: ${c.type} — ${c.name}`, () => {
    const spec = buildProjectSpec(c.prompt, { businessName: c.name, seed: 11 });
    assert.equal(spec.type, c.type,
      `prompt classified ${spec.type}, signals=${spec.matchedSignals}`);
    assert.equal(spec.engine, "urbis-own-engine");
    assert.match(spec.engineNote, /no external LLM/);
    const slugs = spec.sitemap.map((p) => p.slug);
    for (const s of c.slugs) assert.ok(slugs.includes(s), `missing page ${s} in ${slugs}`);
    assert.equal(new Set(slugs).size, slugs.length, "duplicate slugs");
    const blocks = spec.sitemap.flatMap((p) => p.components.map((x) => x.blockType));
    for (const b of c.blocks) assert.ok(blocks.includes(b), `missing block ${b} in ${blocks}`);
    const entities = spec.dataModel.map((e) => e.slug);
    for (const e of c.entities) assert.ok(entities.includes(e), `missing entity ${e}`);
    const apps = spec.wiring.map((w) => w.app);
    for (const a of c.wiringApps) assert.ok(apps.includes(a), `missing wiring app ${a} in ${apps}`);
    assert.deepEqual(specErrors(spec), [],
      JSON.stringify(spec.validation, null, 2));
    assert.ok(spec.clarifyingQuestions.length <= 3, "essential questions only");
    assert.ok(spec.limits.length >= 2, "honest limits stated");
    assert.ok(spec.lifecycle.map((l) => l.stage).join(",")
      .includes("preview,approve,edit,publish"));
    // JSON-serializable for plan persistence/review.
    assert.equal(JSON.parse(JSON.stringify(spec)).type, c.type);
  });
}

test("classifier: industry word alone is not a functional type", () => {
  assert.equal(classifyProjectPrompt("website for a restaurant").type, "business-website");
  assert.equal(classifyProjectPrompt("website for a real estate agency").type, "business-website");
  assert.equal(classifyProjectPrompt("salon website to get bookings").type, "business-website");
  assert.equal(classifyProjectPrompt("asdf qwer zxcv").type, "business-website");
});

test("feature toggles follow the prompt, not the template", () => {
  const reserveOnly = buildProjectSpec(
    "Restaurant site to reserve a table, menu with prices, no online ordering",
    { businessName: "TableOnly", seed: 1 });
  const blocks = reserveOnly.sitemap.flatMap((p) => p.components.map((c) => c.blockType));
  assert.ok(!blocks.includes("order"), "ordering removed when refused");
  assert.ok(blocks.includes("reservation"));

  const rentOnly = buildProjectSpec(
    "Apartments for rent with searchable listings and BHK filters",
    { businessName: "RentOnly", seed: 1 });
  const listings = rentOnly.dataModel.find((e) => e.slug === "property-listings")!;
  assert.deepEqual(
    listings.fields.find((f) => f.key === "listing_type")?.options, ["Rent"]);
  assert.ok(listings.fields.filter((f) => f.filterable).length >= 4,
    "listings carry real filter facets");

  const noAdmissions = buildProjectSpec(
    "School portal with parent login and notices for enrolled families",
    { businessName: "EnrolledOnly", seed: 1 });
  assert.ok(!noAdmissions.sitemap.some((p) => p.slug === "admissions"));
});

test("clarifying questions: essential, suppressed when answered", () => {
  const asked = buildProjectSpec(
    "E-commerce online store to sell shoes online with cart and checkout",
    { businessName: "ShoeKart", seed: 2 });
  assert.ok(asked.clarifyingQuestions.length >= 1);
  for (const q of asked.clarifyingQuestions) {
    assert.ok(q.why && q.defaultAssumption, "question explains why + assumption");
  }
  const answered = buildProjectSpec(
    "E-commerce online store, delivery only in Kochi, pay online with Razorpay, cart and checkout",
    { businessName: "ShoeKart", seed: 2 });
  assert.equal(answered.clarifyingQuestions.length, 0,
    JSON.stringify(answered.clarifyingQuestions));
  const viaAnswers = buildProjectSpec(
    "E-commerce online store to sell shoes online with cart and checkout",
    { businessName: "ShoeKart", seed: 2,
      answers: { fulfilment: "Delivery only", payment: "Online payment" } });
  assert.equal(viaAnswers.clarifyingQuestions.length, 0);
  assert.ok(viaAnswers.assumptions.some((a) => a.includes("Delivery only")));
});

test("variety: same seed reproduces, fresh seeds vary structure, facts stay", () => {
  const prompt = "Real estate website with searchable listings for flats for sale and rent, filter by budget and BHK";
  const a = buildProjectSpec(prompt, { businessName: "NestFind", seed: 42 });
  const b = buildProjectSpec(prompt, { businessName: "NestFind", seed: 42 });
  assert.equal(a.fingerprint, b.fingerprint, "same seed = same spec");
  const prints = new Set<string>();
  for (let seed = 1; seed <= 12; seed++) {
    const s = buildProjectSpec(prompt, { businessName: "NestFind", seed });
    prints.add(s.fingerprint);
    // Asked-for structure never rotates away.
    assert.deepEqual(s.sitemap.map((p) => p.slug),
      ["home", "listings", "sell-or-rent", "contact"]);
    assert.ok(s.sitemap.flatMap((p) => p.components)
      .some((c) => c.blockType === "custom-list" && c.search?.filters.includes("bhk")));
    assert.deepEqual(specErrors(s), []);
  }
  assert.ok(prints.size >= 4, `expected varied fingerprints, got ${prints.size}`);
});

test("wiring truth: every functional component matches the registry", () => {
  for (const c of CASES) {
    const spec = buildProjectSpec(c.prompt, { businessName: c.name, seed: 5 });
    for (const p of spec.sitemap) for (const comp of p.components) {
      const reg = APP_INTEGRATIONS.find((x) => x.blockType === comp.blockType);
      if (reg) {
        assert.equal(comp.wiring.app, reg.app, `${comp.blockType} app`);
        assert.deepEqual(comp.wiring.records, reg.records, `${comp.blockType} records`);
      } else {
        assert.equal(comp.wiring.mode, "content",
          `${comp.blockType} must not claim a destination`);
        assert.deepEqual(comp.wiring.records, []);
      }
      if (comp.wiring.entity) {
        assert.ok(spec.dataModel.some((e) => e.slug === comp.wiring.entity),
          `entity ${comp.wiring.entity} exists in data model`);
      }
    }
    for (const e of spec.dataModel) {
      if (e.owner === "custom-module") {
        assert.deepEqual(e.tables, ["custom_records"]);
        assert.ok(e.setupRequired, "custom entity states setup honestly");
      }
    }
  }
});

test("validation catches broken specs (hand-edited in review)", () => {
  const spec = buildProjectSpec(CASES[3].prompt,
    { businessName: CASES[3].name, seed: 3 });
  const broken = JSON.parse(JSON.stringify(spec));
  broken.sitemap.push(broken.sitemap[0]); // duplicate home
  broken.sitemap[1].components.push({
    id: "x", blockType: "invented-block", heading: "Nope", purpose: "x",
    wiring: { app: "CRM", mode: "submit", flow: "", records: ["leads"] },
  });
  broken.dataModel[0].fields.push({ key: "title", label: "Again", type: "text" });
  const codes = validateProjectSpec(broken).map((i) => i.code);
  assert.ok(codes.includes("duplicate-slug"), codes.join(","));
  assert.ok(codes.includes("unknown-block"), codes.join(","));
  assert.ok(codes.includes("duplicate-field"), codes.join(","));
});

test("materialised blocks carry real bindings and no invented records", () => {
  const spec = buildProjectSpec(CASES[0].prompt,
    { businessName: CASES[0].name, seed: 9 });
  const home = materializeSpecPageBlocks(spec, "home", { phone: "9876543210" });
  const menu = home.find((b) => b.type === "live-menu")!;
  assert.equal(menu.binding, "inventory");
  assert.deepEqual(menu.items, [], "menu items come from inventory, not samples");
  const order = home.find((b) => b.type === "order")!;
  assert.equal(order.cart, true);
  assert.equal(order.checkout, true);
  assert.ok(Array.isArray(order.fields) && (order.fields as unknown[]).length >= 4);
  const reservation = home.find((b) => b.type === "reservation")!;
  const keys = (reservation.fields as { key: string }[]).map((f) => f.key);
  for (const k of ["date", "time", "partySize"]) assert.ok(keys.includes(k));

  const re = buildProjectSpec(CASES[3].prompt,
    { businessName: CASES[3].name, seed: 9 });
  const listings = materializeSpecPageBlocks(re, "listings", {})
    .find((b) => b.type === "custom-list")!;
  assert.equal(listings.liveRecords, true);
  assert.equal(listings.moduleSlug, "property-listings");
  assert.ok(String(listings.setupRequired).includes("custom module"),
    "setup requirement is explicit until the module exists");
  assert.deepEqual(listings.items, [], "no invented listings");
});

test("existing flow: plan preview -> approve/build draft for typed prompts", () => {
  for (const c of [CASES[0], CASES[3], CASES[6], CASES[9], CASES[11],
    CASES[13], CASES[15], CASES[17], CASES[19]]) {
    const plan = buildSitePlan({ prompt: c.prompt, businessName: c.name, seed: 7 });
    assert.equal(plan.projectSpec?.type, c.type, c.name);
    assert.deepEqual(plan.pages.map((p) => p.slug),
      plan.projectSpec!.sitemap.map((p) => p.slug), `${c.name} sitemap drives plan`);
    for (const link of plan.navLinks) {
      assert.ok(plan.pages.some((p) => p.slug === link.slug),
        `nav ${link.slug} resolves`);
    }
    assert.ok(plan.questions.length <= 3, "essential questions only in plan");
    assert.ok(plan.assumptions.some((a) => a.startsWith("Honest limit:")),
      "limits surfaced in plan assumptions");
    const site = generateSiteFromPlan(plan, { phone: "9876543210" });
    assert.equal(site.pages.length, plan.pages.length);
    const errors = site.validation.filter((i) => i.severity === "error");
    assert.deepEqual(errors, [], `${c.name}: ${JSON.stringify(errors)}`);
    for (const page of site.pages) {
      assert.equal(page.blocks[0].type, "hero", `${c.name}/${page.slug} hero first`);
      assert.equal(page.blocks[page.blocks.length - 1].type, "footer");
    }
    const builtBlocks = site.pages.flatMap((p) => p.blocks.map((b) => b.type));
    for (const b of c.blocks) {
      assert.ok(builtBlocks.includes(b), `${c.name} built site missing ${b}`);
    }
  }
});

test("explicit brief structure still wins over the spec sitemap", () => {
  const plan = buildSitePlan({
    prompt: "E-commerce online store for shoes. Include Home, Services, About and Contact.",
    businessName: "ShoeKart", seed: 4,
  });
  assert.deepEqual(plan.pages.map((p) => p.slug),
    ["home", "services", "about", "contact"]);
  const single = buildSitePlan("single page landing page for my salon");
  assert.deepEqual(single.pages.map((p) => p.slug), ["home"]);
  const generic = buildSitePlan({
    prompt: "modern website for a photography studio in Chennai to get bookings",
    businessName: "LensCraft", seed: 4,
  });
  assert.deepEqual(generic.pages.map((p) => p.slug),
    ["home", "about", "services", "contact"]);
});
