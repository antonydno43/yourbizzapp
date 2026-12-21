import { test } from "node:test";
import assert from "node:assert/strict";
import {
  generatePageDraft, generateGuidedPage, coherenceContextFor,
  PAGE_THEMES, FONT_CHOICES, ARCHETYPES, FONT_PAIRINGS, type PageDraft,
} from "../src/lib/urbis/generate.ts";
import { extraCopy } from "../src/lib/urbis/variety.ts";
import { buildSitePlan, generateSiteFromPlan } from "../src/lib/urbis/site-plan.ts";
import { validateSite } from "../src/lib/urbis/validate-site.ts";

/**
 * Generation variety: ram's "same prompt = same website model"
 * complaint. Five consecutive generations of one prompt must be
 * five visibly different designs (layout + theme + copy), while
 * brief specifics stay exact and explicit seeds stay reproducible.
 */
const hero = (d: PageDraft) => d.blocks.find((b) => b.type === "hero")!;
const distinct = (values: unknown[]) => new Set(values.map(String)).size;

test("variety space: archetypes, themes, fonts, pairings, copy banks", () => {
  assert.ok(ARCHETYPES.length >= 24, `${ARCHETYPES.length} archetypes`);
  assert.equal(distinct(ARCHETYPES.map((a) => a.id)), ARCHETYPES.length);
  assert.ok(Object.keys(PAGE_THEMES).length >= 24,
    `${Object.keys(PAGE_THEMES).length} themes`);
  assert.ok(FONT_CHOICES.length >= 18, `${FONT_CHOICES.length} fonts`);
  assert.ok(FONT_PAIRINGS.length >= 24, `${FONT_PAIRINGS.length} pairings`);
  for (const industry of ["salon", "cafe", "gym", "clinic", "generic"]) {
    const extra = extraCopy(industry);
    assert.ok(extra.headlines.length >= 32, `${industry} headlines`);
    assert.ok(extra.subs.length >= 20, `${industry} subs`);
    assert.ok(extra.abouts.length >= 15, `${industry} abouts`);
  }
  // Consecutive archetypes differ in most composition traits.
  for (let i = 1; i < ARCHETYPES.length; i++) {
    const a = ARCHETYPES[i - 1], b = ARCHETYPES[i];
    const diffs = [a.radius !== b.radius, a.spacing !== b.spacing,
      a.panel !== b.panel, a.buttonStyle !== b.buttonStyle,
      a.variants.services !== b.variants.services,
      a.variants.gallery !== b.variants.gallery].filter(Boolean).length;
    assert.ok(diffs >= 3, `${a.id} -> ${b.id}: ${diffs} trait diffs`);
  }
});

test("same open prompt 5x: 5 different layouts, themes and copy", () => {
  const drafts = Array.from({ length: 5 }, () =>
    generatePageDraft(
      "create website for my salon in Chennai to get bookings", "Glow Studio"));
  assert.equal(distinct(drafts.map((d) => d.meta.layout)), 5, "layouts");
  assert.equal(distinct(drafts.map((d) => d.theme)), 5, "themes");
  assert.equal(distinct(drafts.map((d) => hero(d).heading)), 5, "headlines");
  assert.equal(distinct(drafts.map((d) => hero(d).sub)), 5, "subs");
  assert.equal(distinct(drafts.map((d) => d.meta.archetype)), 5, "archetypes");
  assert.equal(distinct(drafts.map((d) => d.design.radius)), 5, "radii");
  assert.ok(distinct(drafts.map((d) => d.design.headingFont)) >= 3, "fonts");
  assert.ok(distinct(drafts.map((d) =>
    d.blocks.map((b) => `${b.type}:${b.variant ?? ""}`).join(">"))) >= 4,
    "section composition");
  for (const d of drafts) {
    const errors = validateSite([{
      slug: "home", title: d.title, seoTitle: d.meta.seoTitle,
      seoDescription: d.meta.seoDescription, blocks: d.blocks,
    }], coherenceContextFor(
      "create website for my salon in Chennai to get bookings", "Glow Studio"))
      .filter((i) => i.severity === "error");
    assert.deepEqual(errors, [], JSON.stringify(errors));
  }
});

test("same prompt 5x across industries: pairwise-distinct signatures", () => {
  const cases: [string, string][] = [
    ["budget gym website with free trial bookings", "FitZone"],
    ["dental clinic website in Kochi for appointments", "Sri Dental"],
    ["website for a pet grooming van in Bengaluru", "Pawsome"],
    ["premium marketing agency website to generate leads", "PixelWorks"],
  ];
  for (const [prompt, name] of cases) {
    const drafts = Array.from({ length: 5 }, () =>
      generatePageDraft(prompt, name));
    assert.equal(distinct(drafts.map((d) => d.meta.layout)), 5,
      `${name} layouts: ${drafts.map((d) => d.meta.layout)}`);
    assert.equal(distinct(drafts.map((d) => d.theme)), 5,
      `${name} themes: ${drafts.map((d) => d.theme)}`);
    assert.equal(distinct(drafts.map((d) => hero(d).heading)), 5,
      `${name} headlines`);
    assert.equal(distinct(drafts.map((d) => [
      d.meta.layout, d.theme, d.design.headingFont, d.design.radius,
      hero(d).heading, hero(d).sub].join("|"))), 5, `${name} signatures`);
  }
});

const COFFEE_BRIEF =
  'Design and build a responsive, single-page website for a coffee shop called [Shop Name] in [City]. ' +
  'Vibe: [warm and cozy / modern minimalist / rustic / playful]. ' +
  'Use a palette of [e.g. espresso brown, cream and a sage green accent]. ' +
  'Pair a serif heading font with a clean sans-serif body font. ' +
  'Use large, high-quality food and drink photography. ' +
  'Sections, in order: Hero: a full-width photo, the tagline "[your tagline]", and two buttons, "View Menu" and "Visit Us". ' +
  'About: a short story of the shop... ' +
  'Menu: categories for Coffee, Tea, Pastries and Seasonal Specials, each item with a name, short description and price. ' +
  'Gallery: a grid of 6 to 8 photos. Reviews: 3 customer testimonials. ' +
  'Location and hours: address, opening hours, phone. ' +
  'Contact and newsletter: simple form and email signup. ' +
  'Footer: social media links (Instagram, Facebook) and copyright. ' +
  'Tone: friendly, welcoming and a little witty.';
const CTX = { orgName: "Charan Coco", phone: "9876543210",
  email: "hello@example.com", address: "12 MG Road, Kochi" };

test("same detailed brief 5x: design varies, brief specifics exact", () => {
  const drafts = Array.from({ length: 5 }, () =>
    generateGuidedPage(COFFEE_BRIEF, "Charan Coco", {}, CTX));
  // Variety: layout/copy/radius/shade/composition all move even
  // though palette + fonts are brief-pinned.
  assert.equal(distinct(drafts.map((d) => d.meta.layout)), 5, "layouts");
  assert.equal(distinct(drafts.map((d) => hero(d).sub)), 5, "hero subs");
  assert.equal(distinct(drafts.map((d) => d.design.radius)), 5, "radii");
  assert.equal(distinct(drafts.map((d) => d.meta.archetype)), 5, "archetypes");
  assert.equal(distinct(drafts.map((d) =>
    `${d.design.surface}|${d.design.accent}`)), 5, "palette shades");
  assert.ok(distinct(drafts.map((d) =>
    d.blocks.map((b) => `${b.type}:${b.variant ?? ""}:${b.bg ?? ""}:${b.paddingY ?? ""}`)
      .join(">"))) >= 4, "section composition");
  assert.ok(distinct(drafts.map((d) =>
    String(d.blocks.find((b) => b.type === "about")?.text))) >= 4, "about copy");

  // Fidelity: structure, menu, buttons, palette, fonts, gallery.
  const structure = (d: PageDraft) =>
    d.blocks.map((b) => `${b.type}:${b.heading ?? ""}`).join(">");
  const menuShape = (d: PageDraft) => {
    const menu = d.blocks.find((b) => b.type === "services")!;
    return (menu.categories as { name: string;
      items: { name: string; price: number; dietary?: string[] }[] }[])
      .map((c) => `${c.name}[${c.items.map((i) =>
        `${i.name}@${i.price}:${(i.dietary ?? []).join("+")}`).join(",")}]`)
      .join(">");
  };
  for (const d of drafts) {
    assert.equal(structure(d), structure(drafts[0]), "sections preserved");
    assert.equal(menuShape(d), menuShape(drafts[0]), "menu preserved");
    assert.deepEqual(
      (hero(d).buttons as { label: string }[]).map((b) => b.label),
      ["View Menu", "Visit Us"], "named buttons preserved");
    assert.equal(d.design.bg, drafts[0].design.bg, "brief bg preserved");
    assert.equal(d.design.brand, drafts[0].design.brand, "brief brand preserved");
    assert.equal(d.design.headingFont, "serif", "brief heading font preserved");
    assert.equal(d.design.bodyFont, "instrument", "brief body font preserved");
    const gallery = d.blocks.find((b) => b.type === "gallery")!;
    assert.equal(gallery.requestedCount, 8, "gallery count preserved");
    assert.equal(gallery.minCount, 6);
    const errors = validateSite([{
      slug: "home", title: d.title, seoTitle: d.meta.seoTitle,
      seoDescription: d.meta.seoDescription, blocks: d.blocks,
    }], coherenceContextFor(COFFEE_BRIEF, "Charan Coco"))
      .filter((i) => i.severity === "error");
    assert.deepEqual(errors, [], JSON.stringify(errors));
  }
});

test("explicit seed reproducible; neighbouring seeds differ", () => {
  const prompt = "create website for my salon in Chennai to get bookings";
  const strip = (d: PageDraft) => d.blocks.map(({ id, ...rest }) => rest);
  const a = generatePageDraft(prompt, "Glow Studio", { seed: 42 });
  const b = generatePageDraft(prompt, "Glow Studio", { seed: 42 });
  assert.deepEqual(strip(a), strip(b));
  assert.deepEqual(a.design, b.design);
  const seeded = [1, 2, 3, 4, 5].map((seed) =>
    generatePageDraft(prompt, "Glow Studio", { seed }));
  assert.equal(distinct(seeded.map((d) => d.meta.layout)), 5, "seeded layouts");
  assert.equal(distinct(seeded.map((d) => d.theme)), 5, "seeded themes");
});

test("site-plan path: repeating a brief steps to a new design, plan=build", () => {
  const plans = Array.from({ length: 5 }, () =>
    buildSitePlan({ prompt: COFFEE_BRIEF, fallbackName: "Charan Coco" }));
  assert.equal(distinct(plans.map((p) => p.design.archetype)), 5,
    `archetypes: ${plans.map((p) => p.design.archetype)}`);
  assert.equal(distinct(plans.map((p) => p.design.radius)), 5, "radii");
  const site = generateSiteFromPlan(plans[0], {
    ...CTX,
    verifiedImages: Array.from({ length: 10 }, (_, i) =>
      `https://images.example.com/coffee-${i}.jpg`),
  });
  assert.deepEqual(site.design, plans[0].design, "build uses plan design");
  const homeHero = site.pages[0].blocks.find((b) => b.type === "hero")!;
  assert.ok(["center", "left", "split", "banner", "minimal", "grid"]
    .includes(String(homeHero.layout)), "renderer-known hero layout");
});
