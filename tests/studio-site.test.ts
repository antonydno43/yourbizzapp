import { test } from "node:test";
import assert from "node:assert/strict";
import {
  analyzePrompt, generateGuidedPage, coherenceContextFor, type PageBlock,
} from "../src/lib/urbis/generate.ts";
import { buildSitePlan, generateSiteFromPlan } from "../src/lib/urbis/site-plan.ts";
import { applyEditIntent } from "../src/lib/urbis/edit-intents.ts";
import { applyPagePrompt } from "../src/lib/urbis/page-ai.ts";
import {
  validateSite, headlineCoherence, isCoherentHeadline,
} from "../src/lib/urbis/validate-site.ts";
import { verifyImageUrls, pruneDraftImages } from "../src/lib/urbis/images.ts";

/**
 * Phase 2 Studio website slice: generation quality, follow-up edits,
 * validation. Covers the screenshot failures (nonsense photography
 * headline, gallery letter tiles, dead follow-up button edit) and
 * acceptance §18.2 (plan/refine), §18.3 (coherent multi-page),
 * §18.4 (follow-up chat preserves accepted sections) at logic level.
 */

const heroOf = (blocks: PageBlock[]) => blocks.find((b) => b.type === "hero")!;
const VERIFIED = [
  "https://images.example.com/studio-1.jpg",
  "https://images.example.com/studio-2.jpg",
  "https://images.example.com/studio-3.jpg",
  "https://images.example.com/studio-4.jpg",
];

/* ---------------- screenshot failure 1: nonsense headline ---------------- */

test("photography studio with light/dark theme: subject + headline are coherent", () => {
  const prompt = "create a website for a photography studio with light and dark theme";
  const a = analyzePrompt(prompt, "LensCraft");
  assert.equal(a.industry, "photography");
  assert.ok(a.subject?.includes("photography"), `subject=${a.subject}`);
  assert.ok(!/theme|light|dark/.test(a.subject ?? ""), `subject=${a.subject}`);

  const draft = generateGuidedPage(prompt, "LensCraft", {});
  const heading = String(heroOf(draft.blocks).heading);
  assert.ok(!/neighbourhood with|theme experts/.test(heading), heading);
  assert.ok(isCoherentHeadline(heading, coherenceContextFor(prompt, "LensCraft")), heading);
  assert.match(
    `${heading} ${heroOf(draft.blocks).sub}`.toLowerCase(),
    /photo|moment|frame|light|studio|lenscraft/,
  );
});

test("headline coherence rejects template-slot gibberish, accepts real headlines", () => {
  const ctx = coherenceContextFor("photography studio website", "LensCraft");
  const nonsense = headlineCoherence(
    "Your neighbourhood with light and dark theme experts", ctx);
  assert.equal(nonsense.ok, false);
  assert.ok(nonsense.reason);
  assert.equal(isCoherentHeadline("Moments, kept beautifully by LensCraft", ctx), true);
  assert.equal(isCoherentHeadline("Photography with patience and light", ctx), true);
  // Cross-industry slot mixing: a salon headline for a photography studio.
  assert.equal(isCoherentHeadline("Great hair days, every day", ctx), false);
  assert.equal(isCoherentHeadline("Welcome to our website", ctx), false);
  assert.equal(isCoherentHeadline("{name} — done right", ctx), false);
});

test("headline coherence sweep across industries and style clauses", () => {
  const prompts = [
    "website for a photography studio with light and dark theme",
    "dark theme website for my salon", "website for a dental clinic with blue theme",
    "premium website for a wedding planner", "website for a gym with bold look",
    "website for a cafe in Kochi", "website for a real estate agency",
    "website for a software company", "website for a jewellery shop with rose theme",
    "website for pet grooming van", "website for tiffin subscription for hostel students",
    "website for an interior design company with premium editorial style",
  ];
  for (const prompt of prompts) {
    const draft = generateGuidedPage(prompt, "TestBiz", {});
    const heading = String(heroOf(draft.blocks).heading);
    assert.ok(isCoherentHeadline(heading, coherenceContextFor(prompt, "TestBiz")),
      `${prompt} -> ${heading}`);
    assert.ok(!/\{[a-z]+\}|\btheme experts\b|\bneighbourhood with\b/.test(
      JSON.stringify(draft.blocks)), prompt);
  }
});

test("known-industry restatement keeps industry copy; niche keeps subject copy", () => {
  const salon = generateGuidedPage("website for my hair salon", "Sri Salon", {});
  assert.match(JSON.stringify(salon.blocks).toLowerCase(), /haircut|facial|stylist/);
  const drone = generateGuidedPage(
    "create website for drone photography for weddings", "SkyLens", {});
  assert.match(JSON.stringify(drone.blocks).toLowerCase(), /drone/);
});

/* ---------------- plan (§18.2) ---------------- */

test("buildSitePlan: sitemap, theme, brand, assumptions, refinement questions", () => {
  const plan = buildSitePlan({
    prompt: "modern website for a photography studio in Chennai to get bookings",
    businessName: "LensCraft",
  });
  assert.deepEqual(plan.pages.map((p) => p.slug),
    ["home", "about", "services", "contact"]);
  assert.equal(plan.businessName, "LensCraft");
  assert.equal(plan.location, "Chennai");
  assert.ok(plan.theme in { cream: 1, dark: 1, minimal: 1, sunshine: 1, rose: 1, ocean: 1, royal: 1, terracotta: 1, lavender: 1, slate: 1 });
  assert.equal(plan.brand.name, "LensCraft");
  assert.ok(plan.brand.palette.primary.startsWith("#"));
  assert.ok(plan.assumptions.length >= 2);
  assert.ok(plan.pages.every((p) => p.sections.length >= 3 && p.seoTitle && p.seoDescription));
  assert.deepEqual(plan.navLinks.map((n) => n.href),
    ["/home", "/about", "/services", "/contact"]);
  // Plan is JSON-serializable for persistence/refinement.
  assert.deepEqual(JSON.parse(JSON.stringify(plan)).pages.length, 4);
});

test("buildSitePlan honours an explicit page list and single-page briefs", () => {
  const listed = buildSitePlan(
    "website for an interior design company. Include Home, Services, Projects, About, Testimonials and Contact.");
  assert.deepEqual(listed.pages.map((p) => p.slug),
    ["home", "services", "gallery", "about", "testimonials", "contact"]);
  const single = buildSitePlan("single page landing page for my salon");
  assert.deepEqual(single.pages.map((p) => p.slug), ["home"]);
});

/* ---------------- multi-page generation (§18.3) ---------------- */

for (const [prompt, name, needle] of [
  ["website for a photography studio with light and dark theme", "LensCraft", /photo|moment|frame/],
  ["premium salon website in Chennai to get bookings", "Sri Salon", /hair|salon|glow|chair/],
  ["digital marketing agency website to get leads", "GrowthWorks", /marketing|leads|growth|brand/],
] as const) {
  test(`multi-page site is coherent and validates clean: ${name}`, () => {
    const plan = buildSitePlan({ prompt, businessName: name });
    const site = generateSiteFromPlan(plan, {
      orgName: name, phone: "9876543210", email: "hello@example.com",
      verifiedImages: VERIFIED,
    });
    assert.deepEqual(site.pages.map((p) => p.slug),
      ["home", "about", "services", "contact"]);
    const errors = site.validation.filter((i) => i.severity === "error");
    assert.deepEqual(errors, [], JSON.stringify(errors, null, 2));
    // Distinct structure per page, nav wired between slugs, SEO unique.
    const structures = site.pages.map((p) => p.blocks.map((b) => b.type).join(","));
    assert.ok(new Set(structures).size >= 3, structures.join(" | "));
    assert.equal(new Set(site.pages.map((p) => p.seoTitle)).size, 4);
    for (const page of site.pages) {
      const hero = heroOf(page.blocks);
      assert.ok(isCoherentHeadline(String(hero.heading),
        coherenceContextFor(prompt, name)), `${page.slug}: ${hero.heading}`);
      assert.deepEqual(
        (hero.navLinks as { href: string }[]).map((n) => n.href),
        ["/home", "/about", "/services", "/contact"]);
      assert.equal(page.blocks[page.blocks.length - 1].type, "footer");
    }
    assert.match(JSON.stringify(site.pages[0].blocks).toLowerCase(), needle);
    // Gallery uses only the verified URLs, with alt text.
    const gallery = site.pages[0].blocks.find((b) => b.type === "gallery");
    assert.ok(gallery, "home gallery present with verified images");
    for (const url of gallery.images as string[]) assert.ok(VERIFIED.includes(url));
    assert.equal((gallery.alts as string[]).filter(Boolean).length,
      (gallery.images as string[]).length);
    // No invented testimonials.
    assert.ok(!site.pages.some((p) => p.blocks.some((b) => b.type === "testimonials")));
  });
}

test("no verified images: text-led heroes, no gallery, no letter tiles", () => {
  const plan = buildSitePlan({
    prompt: "website for a photography studio", businessName: "LensCraft" });
  const site = generateSiteFromPlan(plan, { orgName: "LensCraft", phone: "9876543210" });
  assert.deepEqual(site.validation.filter((i) => i.severity === "error"), []);
  for (const page of site.pages) {
    assert.ok(!page.blocks.some((b) => b.type === "gallery"), page.slug);
    const hero = heroOf(page.blocks);
    assert.ok(!["split", "banner", "grid"].includes(String(hero.layout)),
      `${page.slug} hero layout ${hero.layout} would show a letter tile`);
    assert.ok(!hero.image);
  }
  assert.ok(site.assumptions.some((a) => /verified photos/i.test(a)));
});

test("real testimonials appear only when supplied", () => {
  const plan = buildSitePlan({ prompt: "salon website", businessName: "Sri Salon" });
  const site = generateSiteFromPlan(plan, {
    orgName: "Sri Salon", phone: "9876543210",
    testimonials: [{ name: "Priya", quote: "Best haircut in years.", role: "Regular" }],
  });
  const block = site.pages[0].blocks.find((b) => b.type === "testimonials");
  assert.ok(block);
  assert.match(JSON.stringify(block.items), /Priya/);
});

/* ---------------- validation catches the failure classes ---------------- */

test("validateSite catches nonsense headline, placeholder gallery, empty section", () => {
  const ctx = coherenceContextFor("photography studio website", "LensCraft");
  const issues = validateSite([{
    slug: "home", title: "Home", seoTitle: "LensCraft", seoDescription: "Photos",
    blocks: [
      { id: "h", type: "hero",
        heading: "Your neighbourhood with light and dark theme experts",
        sub: "Welcome", cta: "Book", layout: "grid", images: [] },
      { id: "g", type: "gallery", heading: "Gallery",
        images: ["", "https://via.placeholder.com/400"] },
      { id: "s", type: "services", heading: "Services", items: [] },
      { id: "f", type: "form", heading: "Enquire", formSlug: "" },
      { id: "c", type: "cta", heading: "Go", cta: "Click", ctaHref: "#",
        buttons: [{ id: "b1", label: "Dead", href: "#" }] },
      { id: "ft", type: "footer", text: "© LensCraft" },
    ],
  }], ctx);
  const codes = new Set(issues.map((i) => i.code));
  for (const code of ["incoherent-headline", "placeholder-gallery",
    "placeholder-image", "empty-section", "unbound-form", "invalid-link"]) {
    assert.ok(codes.has(code), `expected ${code}, got ${[...codes].join(",")}`);
  }
  assert.ok(issues.every((i) => i.pageSlug === "home"));
  assert.ok(issues.some((i) => i.sectionId === "g"));
});

test("validateSite flags duplicate headings/copy, missing SEO, broken nav", () => {
  const issues = validateSite([{
    slug: "home", title: "Home",
    blocks: [
      { id: "h", type: "hero", heading: "LensCraft photography", sub: "Photos",
        cta: "Book", layout: "center",
        navLinks: [{ label: "Nope", href: "/nope" }] },
      { id: "a", type: "about", heading: "About us",
        text: "We shoot weddings and portraits with patience and honest light every time." },
      { id: "a2", type: "about", heading: "About us",
        text: "We shoot weddings and portraits with patience and honest light every time." },
      { id: "ft", type: "footer", text: "© LensCraft" },
    ],
  }], coherenceContextFor("photography studio", "LensCraft"));
  const codes = new Set(issues.map((i) => i.code));
  assert.ok(codes.has("duplicate-heading"), [...codes].join(","));
  assert.ok(codes.has("duplicate-copy"), [...codes].join(","));
  assert.ok(codes.has("missing-seo-title"));
  assert.ok(codes.has("invalid-link"));
});

/* ---------------- follow-up edits (§18.4) ---------------- */

function salonSite() {
  const plan = buildSitePlan({
    prompt: "premium salon website in Chennai to get bookings",
    businessName: "Sri Salon" });
  return generateSiteFromPlan(plan, {
    orgName: "Sri Salon", phone: "9876543210", verifiedImages: VERIFIED });
}

test("follow-up: 'add another button that opens WhatsApp' works, preserves the rest", () => {
  const site = salonSite();
  const home = site.pages[0];
  const before = JSON.stringify(home.blocks);
  const res = applyEditIntent(home.blocks,
    "add another button that opens WhatsApp", undefined, { phone: "9876543210" });
  assert.equal(res.needsClarification, undefined);
  assert.equal(res.intent, "add-button");
  const hero = heroOf(res.blocks);
  const buttons = hero.buttons as { label: string; href: string; kind: string }[];
  assert.equal(buttons.length, 2, "primary kept + WhatsApp added");
  assert.equal(buttons[1].kind, "whatsapp");
  assert.equal(buttons[1].href, "https://wa.me/9876543210");
  assert.match(buttons[1].label, /whatsapp/i);
  assert.equal(hero.secondaryCta, buttons[1].label);
  // Accepted sections untouched; input not mutated.
  assert.equal(JSON.stringify(home.blocks), before);
  assert.deepEqual(
    res.blocks.filter((b) => b.type !== "hero").map((b) => b.id),
    home.blocks.filter((b) => b.type !== "hero").map((b) => b.id));
  // Same through the editor entry point.
  const viaEditor = applyPagePrompt(home.blocks,
    "add another button that opens WhatsApp", undefined, { phone: "9876543210" });
  assert.ok(viaEditor);
  assert.match(viaEditor.summary.join(" "), /WhatsApp/);
  // No duplicate on repeat.
  const again = applyEditIntent(res.blocks,
    "add another button that opens WhatsApp", undefined, { phone: "9876543210" });
  assert.equal((heroOf(again.blocks).buttons as unknown[]).length, 2);
});

test("follow-up button targets: call, contact, pricing, explicit label", () => {
  const home = salonSite().pages[0];
  const call = applyEditIntent(home.blocks, "add a button that calls us",
    undefined, { phone: "9876543210" });
  assert.match(JSON.stringify(heroOf(call.blocks).buttons), /tel:\+9876543210/);
  const contact = applyEditIntent(home.blocks, "add a button that goes to contact");
  assert.match(JSON.stringify(heroOf(contact.blocks).buttons), /#section-contact|#enquire/);
  const labelled = applyEditIntent(home.blocks,
    'add a button saying "Book a demo" that opens the enquiry form');
  assert.match(JSON.stringify(heroOf(labelled.blocks).buttons), /Book a demo/);
  const noPhone = applyEditIntent(
    home.blocks.map((b) => b.type === "contact" ? { ...b, phone: "" } : b),
    "add a WhatsApp button");
  assert.ok(noPhone.needsClarification || /section-contact/.test(
    JSON.stringify(heroOf(noPhone.blocks).buttons)));
});

test("follow-up edits: heading, add/remove/hide section, theme, premium hero, reorder", () => {
  const home = salonSite().pages[0];

  const renamed = applyEditIntent(home.blocks,
    "change the heading to Great hair, honest prices", heroOf(home.blocks).id);
  assert.equal(heroOf(renamed.blocks).heading, "Great hair, honest prices");

  const noFaq = home.blocks.filter((b) => b.type !== "faq");
  const added = applyEditIntent(noFaq, "add a faq section");
  assert.ok(added.blocks.some((b) => b.type === "faq" &&
    Array.isArray(b.items) && (b.items as unknown[]).length > 0));
  const dup = applyEditIntent(added.blocks, "add a faq section");
  assert.equal(dup.blocks.filter((b) => b.type === "faq").length, 1,
    "no duplicate section");

  const formAdded = applyEditIntent(
    home.blocks.filter((b) => b.type !== "form"), "add an enquiry form section");
  const form = formAdded.blocks.find((b) => b.type === "form")!;
  assert.equal(form.bound, true);
  assert.ok(Array.isArray(form.fields) && (form.fields as unknown[]).length >= 3);

  const galleryAdded = applyEditIntent(
    home.blocks.filter((b) => b.type !== "gallery"), "add a gallery section");
  const gallery = galleryAdded.blocks.find((b) => b.type === "gallery")!;
  assert.equal(gallery.hidden, true, "no verified photos -> hidden, no fake tiles");
  assert.deepEqual(gallery.images, []);

  const hidden = applyEditIntent(home.blocks, "hide the gallery");
  assert.equal(hidden.blocks.find((b) => b.type === "gallery")!.hidden, true);
  const removed = applyEditIntent(home.blocks, "remove the faq section");
  assert.ok(!removed.blocks.some((b) => b.type === "faq"));

  const themed = applyEditIntent(home.blocks, "change the theme to dark");
  assert.equal(themed.theme, "dark");
  assert.ok(themed.design?.bg);
  const coloured = applyEditIntent(home.blocks, "make the colour #14532D");
  assert.equal(coloured.design?.brand, "#14532D");

  const premium = applyEditIntent(home.blocks, "make the hero more premium");
  assert.equal(premium.intent, "premium-hero");
  assert.ok(["banner", "minimal"].includes(String(heroOf(premium.blocks).layout)));
  assert.equal(premium.design?.headingFont, "display");

  const moved = applyEditIntent(home.blocks, "move the form before the faq");
  const types = moved.blocks.map((b) => b.type);
  assert.ok(types.indexOf("form") < types.indexOf("faq"), types.join(","));

  const vague = applyEditIntent(home.blocks, "make it pop somehow");
  assert.ok(vague.needsClarification);
  assert.deepEqual(vague.blocks, home.blocks);
  assert.equal(applyPagePrompt(home.blocks, "make it pop somehow"), null);
});

test("edited site still validates (button + premium hero + theme)", () => {
  const site = salonSite();
  let blocks = site.pages[0].blocks;
  blocks = applyEditIntent(blocks, "add another button that opens WhatsApp",
    undefined, { phone: "9876543210" }).blocks;
  blocks = applyEditIntent(blocks, "make the hero premium").blocks;
  const issues = validateSite(
    site.pages.map((p, i) => i === 0 ? { ...p, blocks } : p),
    coherenceContextFor("premium salon website in Chennai", "Sri Salon"));
  assert.deepEqual(issues.filter((i) => i.severity === "error"), [],
    JSON.stringify(issues, null, 2));
});

/* ---------------- image verification / pruning ---------------- */

test("verifyImageUrls: ok vs definitively broken vs placeholder", async () => {
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("good")) {
      return new Response(null, { status: 200, headers: { "content-type": "image/jpeg" } });
    }
    if (u.includes("gone")) return new Response(null, { status: 404 });
    throw new Error("offline");
  }) as typeof fetch;
  const checks = await verifyImageUrls([
    "https://cdn.example.com/good.jpg",
    "https://cdn.example.com/gone.jpg",
    "https://via.placeholder.com/400",
    "https://cdn.example.com/unreachable.jpg",
  ], { fetchImpl });
  assert.equal(checks.get("https://cdn.example.com/good.jpg"), "ok");
  assert.equal(checks.get("https://cdn.example.com/gone.jpg"), "broken");
  assert.equal(checks.get("https://via.placeholder.com/400"), "broken");
  assert.equal(checks.get("https://cdn.example.com/unreachable.jpg"), "unknown");
});

test("pruneDraftImages drops broken gallery/hero images, keeps offline curated", async () => {
  const draft = generateGuidedPage("website for a photography studio", "LensCraft", {});
  const brokenFetch = (async () =>
    new Response(null, { status: 404 })) as unknown as typeof fetch;
  const pruned = await pruneDraftImages(draft, { fetchImpl: brokenFetch });
  assert.ok(!pruned.blocks.some((b) => b.type === "gallery"),
    "gallery omitted rather than letter tiles");
  const hero = heroOf(pruned.blocks);
  assert.ok(!hero.image);
  assert.ok(!["split", "banner", "grid"].includes(String(hero.layout)));

  const offlineFetch = (async () => { throw new Error("down"); }) as unknown as typeof fetch;
  const kept = await pruneDraftImages(draft, { fetchImpl: offlineFetch });
  assert.deepEqual(kept.blocks, draft.blocks, "offline proves nothing; curated kept");
});
