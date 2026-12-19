import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePrompt } from "../src/lib/urbis/parser.ts";
import { routePrompt } from "../src/lib/urbis/route.ts";
import { semanticEntityScores, tokenize, stem } from "../src/lib/urbis/semantics.ts";
import {
  extractBriefSpec, stripBracketPlaceholders,
} from "../src/lib/urbis/brief-spec.ts";
import { generateGuidedPage, guidedQuestions } from "../src/lib/urbis/generate.ts";
import { buildSitePlan, generateSiteFromPlan } from "../src/lib/urbis/site-plan.ts";
import {
  clearImageCache, imageMatchesQuery, imageRelevance, searchLiveImages,
  type LiveImage,
} from "../src/lib/urbis/images.ts";
import {
  detectContinuationIntent, projectNameFromBrief, resolveContinuationAction,
} from "../src/lib/studio/types.ts";

/**
 * Regression suite for the long-brief audit: a full coffee-shop design
 * brief clarified "What should I create?", the project title mangled
 * to "Nd build…", the plan ignored the brief (org name, hardcoded
 * sections, no palette/fonts/menu), "ok build it" dead-ended, and a
 * cocktail photo could win a coffee query on size bonus alone.
 */
const COFFEE_BRIEF =
  "Create a warm and welcoming website for a coffee shop called [Shop Name] in [City]. " +
  "Vibe: cozy / modern / rustic. Colour palette: espresso brown, cream and sage green. " +
  "Typography: elegant serif headings with clean sans-serif body text. " +
  "Sections: hero with tagline [Your Tagline] and buttons 'View Menu' and 'Visit Us', " +
  "our story, menu with categories Coffee, Tea, Pastries and Seasonal, gallery, " +
  "customer reviews, location and opening hours, contact and newsletter signup, " +
  "footer with social links. Make it feel like a neighbourhood place people " +
  "return to every morning, with honest prices and a calm corner to work from.";

test("long coffee brief routes to page generate, full prompt preserved", () => {
  assert.ok(COFFEE_BRIEF.length > 500, "brief exceeds the old 500-char slice");
  const parsed = parsePrompt(COFFEE_BRIEF);
  assert.equal(parsed.kind, "generate");
  assert.equal(parsed.entity, "page");
  assert.equal(parsed.prompt, COFFEE_BRIEF, "tail of the brief is not truncated");
  assert.equal(parsed.fields.name, undefined, "[Shop Name] is not a name");
  assert.ok(!parsed.clarify, "no 'What should I create?' clarify");
});

test("stem-to-stem exactness: correctly spelled 'website' is exact", () => {
  assert.equal(stem("website"), "websit");
  const ranked = semanticEntityScores(
    "Create a warm and welcoming website for our coffee shop with a hero, menu and gallery");
  assert.equal(ranked[0].entity, "page");
  assert.ok(ranked[0].score >= 1.8, `score=${ranked[0].score}`);
  assert.equal(ranked[0].via, "exact");
});

test("hyphenated tokens split for lexicon matching", () => {
  const tokens = tokenize("coffee-shop e-commerce website").map((t) => t.token);
  assert.deepEqual(tokens, ["coffee", "shop", "e", "commerce", "website"]);
});

test("clarify options include page and form", () => {
  const parsed = parsePrompt("create something");
  assert.equal(parsed.kind, "clarify");
  assert.ok(parsed.clarify?.options.includes("Create page"));
  assert.ok(parsed.clarify?.options.includes("Create form"));
});

test("project title: verb chains, called name, industry fallback, cap", () => {
  assert.equal(
    projectNameFromBrief(`Create and build ${COFFEE_BRIEF.slice(7)}`, "Charan Coco"),
    "Coffee shop website");
  assert.ok(!/^Nd\b/.test(projectNameFromBrief(
    "Create and build a website for a coffee shop with hero menu gallery sections",
    "Charan Coco")));
  assert.equal(
    projectNameFromBrief(
      "Create a website for a coffee shop called Bean Story in Kochi with hero, menu, gallery and reviews sections",
      "Charan Coco"),
    "Bean Story");
  const long = projectNameFromBrief(
    "Build a modern website for a dental clinic with online booking, pricing, gallery, reviews and contact sections included",
    "Charan Coco");
  assert.ok(long.length <= 48, long);
  assert.equal(projectNameFromBrief("Create a website for my salon", "Co"),
    "Website for my salon");
});

test("brief-spec extractor reads the whole coffee brief", () => {
  const spec = extractBriefSpec(COFFEE_BRIEF);
  assert.equal(spec.explicit, true);
  assert.equal(spec.businessType, "coffee shop");
  assert.equal(spec.industry, "cafe");
  assert.equal(spec.businessName, null);
  assert.deepEqual(spec.placeholders, ["Shop Name", "City", "Your Tagline"]);
  assert.equal(spec.city, null);
  assert.equal(spec.vibe, "cozy", "first vibe option wins");
  assert.deepEqual(spec.palette.map((c) => [c.name, c.role]), [
    ["espresso brown", "primary"], ["cream", "bg"], ["sage green", "accent"],
  ]);
  assert.equal(spec.design.bg, "#FAF3E3");
  assert.equal(spec.design.brand, "#3B2314");
  assert.equal(spec.fonts.heading, "serif");
  assert.equal(spec.fonts.body, "instrument");
  assert.deepEqual(spec.sections.map((s) => s.type), [
    "hero", "about", "menu", "gallery", "testimonials", "location",
    "contact-newsletter", "footer",
  ]);
  assert.deepEqual(spec.menuCategories.map((c) => c.name),
    ["Coffee", "Tea", "Pastries", "Seasonal"]);
  for (const cat of spec.menuCategories) {
    assert.ok(cat.items.length >= 3, cat.name);
    assert.ok(cat.items.every((i) => i.price > 0), cat.name);
  }
  assert.deepEqual(spec.buttons, ["View Menu", "Visit Us"]);
  assert.equal(spec.taglineWasPlaceholder, true);
  assert.ok(spec.tagline && !spec.tagline.includes("["));
  assert.equal(spec.newsletter, true);
  assert.equal(spec.reviews, true);
  assert.deepEqual(spec.social, ["Instagram", "Facebook"]);
  assert.equal(stripBracketPlaceholders("Welcome to [Shop Name] in [City]"),
    "Welcome to in".replace(" to in", " to"));
});

test("guided questions ask only for bracket slots", () => {
  const questions = guidedQuestions(COFFEE_BRIEF);
  assert.deepEqual(questions.map((q) => q.id), ["businessName", "location"]);
});

test("plan honours the brief; org name is fallback only", () => {
  const plan = buildSitePlan({ prompt: COFFEE_BRIEF, fallbackName: "Charan Coco" });
  assert.equal(plan.businessName, "Charan Coco", "workspace fills [Shop Name]");
  assert.equal(plan.location, null, "[City] stays location-neutral");
  assert.equal(plan.tone, "cozy");
  assert.equal(plan.brand.palette.bg, "#FAF3E3");
  assert.equal(plan.brand.palette.primary, "#3B2314");
  assert.equal(plan.brand.palette.accent, "#8FA98F");
  assert.equal(plan.brand.headingFont, "serif");
  assert.equal(plan.brand.bodyFont, "instrument");
  assert.equal(plan.design.bg, "#FAF3E3");
  const home = plan.pages.find((p) => p.slug === "home")!;
  assert.deepEqual(home.sections.map((s) => s.heading), [
    "Charan Coco", "Our story", "Our menu", "Gallery", "Customer reviews",
    "Location & hours", "Contact & newsletter", "Footer",
  ]);
  const menuPurpose = home.sections.find((s) => s.heading === "Our menu")!.purpose;
  for (const needle of ["Coffee", "Tea", "Pastries", "Seasonal", "Espresso ₹99", "Masala chai"])
    assert.ok(menuPurpose.includes(needle), needle);
  assert.ok(home.sections[0].purpose.includes("View Menu"));
  assert.ok(home.sections[0].purpose.includes("Slow mornings, honest coffee."));
  assert.ok(plan.assumptions.some((a) => /palette from brief/i.test(a)));
  assert.ok(plan.assumptions.some((a) => /sample-labelled/i.test(a)));
  // A real brief name beats even an explicit businessName/org override.
  const named = buildSitePlan({
    prompt: COFFEE_BRIEF.replace("[Shop Name]", "Bean Story").replace("[City]", "Kochi"),
    businessName: "Charan Coco", fallbackName: "Charan Coco",
  });
  assert.equal(named.businessName, "Bean Story");
  assert.equal(named.location, "Kochi");
});

test("built page contains the brief, no bracket placeholders", () => {
  const plan = buildSitePlan({ prompt: COFFEE_BRIEF, fallbackName: "Charan Coco" });
  const verified = Array.from({ length: 6 }, (_, i) =>
    `https://images.example.com/coffee-${i}.jpg`);
  const site = generateSiteFromPlan(plan, {
    orgName: "Charan Coco", verifiedImages: verified,
  });
  assert.deepEqual(site.validation.filter((i) => i.severity === "error"), []);
  const home = site.pages.find((p) => p.slug === "home")!;
  assert.deepEqual(home.blocks.map((b) => `${b.type}:${b.heading ?? ""}`), [
    "hero:Charan Coco", "about:Our story", "services:Our menu",
    "gallery:Gallery", "testimonials:Customer reviews (sample)",
    "contact:Location & hours", "form:Contact & newsletter", "footer:",
  ]);
  const hero = home.blocks[0];
  assert.equal(hero.tagline, "Slow mornings, honest coffee.");
  assert.deepEqual(
    (hero.buttons as { label: string; href: string }[]).map((b) => [b.label, b.href]),
    [["View Menu", "#section-services"], ["Visit Us", "#section-contact"]]);
  const menu = home.blocks.find((b) => b.type === "services")!;
  const categories = menu.categories as { name: string; items: { name: string; price: number }[] }[];
  assert.deepEqual(categories.map((c) => c.name),
    ["Coffee", "Tea", "Pastries", "Seasonal"]);
  assert.ok(categories.every((c) => c.items.length >= 3 && c.items.every((i) => i.price > 0)));
  const reviews = home.blocks.find((b) => b.type === "testimonials")!;
  assert.equal(reviews.sample, true);
  assert.ok((reviews.items as { role: string }[])
    .every((i) => /sample review/i.test(i.role)));
  const location = home.blocks.find((b) => b.heading === "Location & hours")!;
  assert.match(String(location.hours), /8:00 AM/);
  const newsletter = home.blocks.find((b) => b.type === "form")!;
  assert.ok((newsletter.fields as { key: string }[]).some((f) => f.key === "email"));
  const footer = home.blocks[home.blocks.length - 1];
  assert.deepEqual(footer.social, ["Instagram", "Facebook"]);
  assert.match(String(footer.text), /Instagram/);
  assert.equal(site.design.bg, "#FAF3E3");
  assert.equal(site.design.headingFont, "serif");
  assert.ok(!/\[(Shop Name|City|Your Tagline)\]/.test(JSON.stringify(site.pages)),
    "bracket placeholders never render literally");
  // Without verified photos the gallery is omitted, not faked.
  const textLed = generateSiteFromPlan(plan, { orgName: "Charan Coco" });
  assert.ok(!textLed.pages[0].blocks.some((b) => b.type === "gallery"));
  assert.deepEqual(
    textLed.validation.filter((i) => i.severity === "error"), []);
});

test("direct page generation also honours the brief", () => {
  const draft = generateGuidedPage(COFFEE_BRIEF, "Charan Coco", {},
    { orgName: "Charan Coco" });
  assert.equal(draft.title, "Charan Coco");
  assert.equal(draft.design.bg, "#FAF3E3");
  assert.equal(draft.design.headingFont, "serif");
  assert.ok(draft.blocks.some((b) => b.heading === "Our menu"));
  assert.ok(!/\[(Shop Name|City|Your Tagline)\]/.test(JSON.stringify(draft.blocks)));
});

test("'ok build it' state machine: build / plan / apply / continue", () => {
  assert.equal(detectContinuationIntent("ok build it").kind, "build");
  assert.equal(detectContinuationIntent("yes").kind, "build");
  assert.equal(resolveContinuationAction("ok build it",
    { hasPlan: true, planInReview: true, hasPendingProposal: false }), "build");
  assert.equal(resolveContinuationAction("ok build it",
    { hasPlan: false, planInReview: false, hasPendingProposal: false }),
    "generate_plan");
  assert.equal(resolveContinuationAction("yes",
    { hasPlan: true, planInReview: false, hasPendingProposal: true }),
    "apply_proposal");
  assert.equal(resolveContinuationAction("continue",
    { hasPlan: true, planInReview: true, hasPendingProposal: false }), "build");
  assert.equal(resolveContinuationAction("continue",
    { hasPlan: false, planInReview: false, hasPendingProposal: false }),
    "generate_plan");
  assert.equal(resolveContinuationAction("change the header to green",
    { hasPlan: true, planInReview: true, hasPendingProposal: false }), "none");
});

const img = (over: Partial<LiveImage>): LiveImage => ({
  url: "https://images.example.com/x.jpg", title: "", creator: "A",
  licence: "CC0", licenceUrl: "", source: "openverse",
  sourceUrl: "https://images.example.com/x.jpg", width: 1600, height: 1000,
  attribution: "Photo by A (CC0) via Openverse", ...over,
});

test("image gate: irrelevant large cocktail cannot win a coffee query", async () => {
  const cocktail = img({
    url: "https://images.example.com/cocktail.jpg",
    title: "Cocktail bar neon lights", tags: ["cocktail", "bar"],
    width: 3000, height: 1800,
  });
  const coffee = img({
    url: "https://images.example.com/coffee.jpg",
    title: "Coffee shop counter", tags: ["coffee"], width: 900, height: 700,
  });
  assert.equal(imageMatchesQuery(cocktail, "coffee shop cafe"), false);
  assert.equal(imageRelevance(cocktail, "coffee shop cafe"), -Infinity);
  assert.equal(imageMatchesQuery(coffee, "coffee shop cafe"), true);

  clearImageCache();
  const fetchImpl = (async (url: string) =>
    String(url).includes("openverse")
      ? Response.json({ results: [
          { url: cocktail.url, title: cocktail.title, license: "cc0",
            width: 3000, height: 1800, tags: [{ name: "cocktail" }] },
          { url: coffee.url, title: coffee.title, license: "cc0",
            width: 900, height: 700, tags: [{ name: "coffee" }] },
        ] })
      : Response.json({ query: { pages: {} } })) as typeof fetch;
  const results = await searchLiveImages("coffee shop cafe",
    { fetchImpl, verify: false });
  assert.deepEqual(results.map((r) => r.url), [coffee.url]);
});

test("image gate: no subject/industry terms skips live search", async () => {
  clearImageCache();
  let calls = 0;
  const fetchImpl = (async () => {
    calls++;
    throw new Error("must not be called");
  }) as unknown as typeof fetch;
  assert.deepEqual(
    await searchLiveImages("small business interior", { fetchImpl }), []);
  assert.equal(calls, 0);
});

/**
 * Independent automation-tester pass (screenshot scenarios). The brief
 * below is verbatim from the screenshot — note it differs from
 * COFFEE_BRIEF above: it opens "Design and build…", brackets the vibe
 * and palette slots ("[warm and cozy / …]", "[e.g. espresso brown…]"),
 * quotes a lowercase "[your tagline]", and asks for "Seasonal
 * Specials" as one menu category.
 */
const SCREENSHOT_BRIEF =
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

const PLACEHOLDER_LITERALS = [
  "[Shop Name]", "[City]", "[your tagline]", "[Your Tagline]",
  "[warm and cozy", "[e.g. espresso",
];
const assertNoPlaceholders = (value: unknown, where: string) => {
  const json = JSON.stringify(value);
  for (const literal of PLACEHOLDER_LITERALS)
    assert.ok(!json.includes(literal), `${where} must not contain ${literal}`);
};

test("screenshot brief: routes to page generate (not clarify lead/deal), clean title", () => {
  const parsed = parsePrompt(SCREENSHOT_BRIEF);
  assert.equal(parsed.kind, "generate");
  assert.equal(parsed.entity, "page");
  assert.equal(parsed.prompt, SCREENSHOT_BRIEF, "full brief preserved");
  assert.ok(!parsed.clarify, "no clarify question");
  assert.ok(!String(parsed.fields.name ?? "").includes("["),
    `bracket slot is not a name, got ${JSON.stringify(parsed.fields.name)}`);
  assertNoPlaceholders(parsed.summary, "parse summary");
  const routed = routePrompt(SCREENSHOT_BRIEF, "pages");
  assert.equal(routed.entity, "page");
  assert.equal(routed.kind, "generate");
  const title = projectNameFromBrief(SCREENSHOT_BRIEF, "Charan Coco");
  assert.equal(title, "Coffee shop website");
  assert.ok(!/^Nd\b/.test(title), title);
});

test("screenshot brief spec: bracketed vibe/palette and fonts are honoured", () => {
  const spec = extractBriefSpec(SCREENSHOT_BRIEF);
  assert.equal(spec.businessType, "coffee shop");
  assert.equal(spec.businessName, null, "[Shop Name] is a slot, not a name");
  assert.equal(spec.city, null, "[City] is a slot, not a city");
  assert.equal(spec.vibe, "warm and cozy", "first bracketed vibe option, no bracket");
  assert.deepEqual(spec.palette.map((c) => [c.name, c.role]), [
    ["espresso brown", "primary"], ["cream", "bg"], ["sage green", "accent"],
  ]);
  assert.equal(spec.design.bg, "#FAF3E3");
  assert.equal(spec.design.brand, "#3B2314");
  assert.equal(spec.fonts.heading, "serif");
  assert.equal(spec.fonts.body, "instrument");
});

test("screenshot brief spec: section order, menu categories, buttons, tagline", () => {
  const spec = extractBriefSpec(SCREENSHOT_BRIEF);
  assert.deepEqual(spec.sections.map((s) => s.type), [
    "hero", "about", "menu", "gallery", "testimonials", "location",
    "contact-newsletter", "footer",
  ]);
  assert.deepEqual(spec.menuCategories.map((c) => c.name),
    ["Coffee", "Tea", "Pastries", "Seasonal Specials"]);
  for (const cat of spec.menuCategories) {
    assert.ok(cat.items.length >= 3, cat.name);
    assert.ok(cat.items.every((i) => i.name && i.desc && i.price > 0), cat.name);
  }
  assert.deepEqual(spec.buttons, ["View Menu", "Visit Us"]);
  assert.equal(spec.taglineWasPlaceholder, true);
  assert.ok(spec.tagline && !spec.tagline.includes("["),
    `generated tagline, got ${JSON.stringify(spec.tagline)}`);
  assert.deepEqual(spec.social, ["Instagram", "Facebook"]);
  assert.equal(spec.newsletter, true);
  assert.equal(spec.reviews, true);
});

test("screenshot brief plan: order, palette/fonts, buttons, no placeholders", () => {
  const plan = buildSitePlan({ prompt: SCREENSHOT_BRIEF, fallbackName: "Charan Coco" });
  assert.equal(plan.brand.palette.bg, "#FAF3E3");
  assert.equal(plan.brand.palette.primary, "#3B2314");
  assert.equal(plan.brand.palette.accent, "#8FA98F");
  assert.equal(plan.brand.headingFont, "serif");
  assert.equal(plan.brand.bodyFont, "instrument");
  assert.ok(!String(plan.tone).includes("["), `tone=${plan.tone}`);
  const home = plan.pages.find((p) => p.slug === "home")!;
  assert.deepEqual(home.sections.map((s) => s.heading), [
    "Charan Coco", "Our story", "Our menu", "Gallery", "Customer reviews",
    "Location & hours", "Contact & newsletter", "Footer",
  ]);
  const menuPurpose = home.sections.find((s) => s.heading === "Our menu")!.purpose;
  for (const needle of ["Coffee", "Tea", "Pastries", "Seasonal Specials"])
    assert.ok(menuPurpose.includes(needle), needle);
  assert.ok(home.sections[0].purpose.includes("View Menu"));
  assert.ok(home.sections[0].purpose.includes("Visit Us"));
  // plan.prompt / briefSpec.placeholders legitimately record the raw
  // brief; everything user-facing must be placeholder-free.
  assertNoPlaceholders(
    { pages: plan.pages, assumptions: plan.assumptions, tone: plan.tone },
    "plan");
});

test("screenshot brief built page: order, buttons, menu, palette, no placeholders", () => {
  const plan = buildSitePlan({ prompt: SCREENSHOT_BRIEF, fallbackName: "Charan Coco" });
  const verified = Array.from({ length: 8 }, (_, i) =>
    `https://images.example.com/coffee-${i}.jpg`);
  const site = generateSiteFromPlan(plan, {
    orgName: "Charan Coco", verifiedImages: verified,
  });
  assert.deepEqual(site.validation.filter((i) => i.severity === "error"), []);
  const home = site.pages.find((p) => p.slug === "home")!;
  assert.deepEqual(home.blocks.map((b) => `${b.type}:${b.heading ?? ""}`), [
    "hero:Charan Coco", "about:Our story", "services:Our menu",
    "gallery:Gallery", "testimonials:Customer reviews (sample)",
    "contact:Location & hours", "form:Contact & newsletter", "footer:",
  ]);
  const hero = home.blocks[0];
  assert.ok(hero.tagline && !String(hero.tagline).includes("["),
    `tagline=${JSON.stringify(hero.tagline)}`);
  assert.deepEqual(
    (hero.buttons as { label: string }[]).map((b) => b.label),
    ["View Menu", "Visit Us"]);
  const menu = home.blocks.find((b) => b.type === "services")!;
  const categories = menu.categories as
    { name: string; items: { name: string; desc?: string; price: number }[] }[];
  assert.deepEqual(categories.map((c) => c.name),
    ["Coffee", "Tea", "Pastries", "Seasonal Specials"]);
  assert.ok(categories.every((c) =>
    c.items.length >= 3 && c.items.every((i) => i.name && i.desc && i.price > 0)));
  assert.equal(site.design.bg, "#FAF3E3");
  assert.equal(site.design.brand, "#3B2314");
  assert.equal(site.design.headingFont, "serif");
  assertNoPlaceholders(site.pages, "built page");
});

test("screenshot brief built page: gallery grid of 6-8 photos, 3 reviews", () => {
  const plan = buildSitePlan({ prompt: SCREENSHOT_BRIEF, fallbackName: "Charan Coco" });
  const verified = Array.from({ length: 8 }, (_, i) =>
    `https://images.example.com/coffee-${i}.jpg`);
  const site = generateSiteFromPlan(plan, {
    orgName: "Charan Coco", verifiedImages: verified,
  });
  const gallery = site.pages[0].blocks.find((b) => b.type === "gallery")!;
  const images = gallery.images as string[];
  assert.ok(images.length >= 6 && images.length <= 8,
    `gallery has ${images.length} photos, brief asked for 6 to 8`);
  const reviews = site.pages[0].blocks.find((b) => b.type === "testimonials")!;
  assert.equal((reviews.items as unknown[]).length, 3);
});

test("screenshot brief direct page generation: palette, order, no placeholders", () => {
  const draft = generateGuidedPage(SCREENSHOT_BRIEF, "Charan Coco", {},
    { orgName: "Charan Coco" });
  assert.equal(draft.design.bg, "#FAF3E3");
  assert.equal(draft.design.brand, "#3B2314");
  assert.equal(draft.design.headingFont, "serif");
  const headings = draft.blocks.map((b) => b.heading ?? b.type);
  assert.ok(headings.indexOf("Our story") < headings.indexOf("Our menu"),
    headings.join(" > "));
  assertNoPlaceholders(draft.blocks, "guided page");
});

test("'ok build it' / 'yes' / 'go ahead' all approve a plan in review", () => {
  for (const phrase of ["ok build it", "yes", "go ahead"]) {
    assert.equal(detectContinuationIntent(phrase).kind, "build", phrase);
    assert.equal(resolveContinuationAction(phrase,
      { hasPlan: true, planInReview: true, hasPendingProposal: false }),
      "build", phrase);
  }
});

test("Pages context: form prompt routes form, ticket prompt routes ticket", () => {
  const form = routePrompt("create a feedback form for my website", "pages");
  assert.equal(form.entity, "form");
  assert.equal(form.kind, "generate");
  const ticket = routePrompt("create a ticket printer not working", "pages");
  assert.equal(ticket.entity, "ticket");
  assert.equal(ticket.kind, "create");
  const raised = routePrompt("raise a ticket for printer not working", "pages");
  assert.equal(raised.entity, "ticket");
  assert.equal(raised.kind, "create");
});

test("image gate: cocktail title alone (no tags) is irrelevant to coffee", () => {
  const cocktail = img({
    url: "https://images.example.com/cocktail-only.jpg",
    title: "Cocktail", tags: undefined, width: 4000, height: 2400,
  });
  assert.equal(imageMatchesQuery(cocktail, "coffee shop cafe"), false);
  assert.equal(imageRelevance(cocktail, "coffee shop cafe"), -Infinity);
  const bar = img({
    url: "https://images.example.com/bar.jpg",
    title: "A cocktail on a bar counter", tags: ["cocktail", "bar", "drink"],
    width: 4000, height: 2400,
  });
  assert.equal(imageMatchesQuery(bar, "coffee"), false);
});
