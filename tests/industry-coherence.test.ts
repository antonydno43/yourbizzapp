import { test } from "node:test";
import assert from "node:assert/strict";
import {
  generatePageDraft, generateGuidedPage, analyzePrompt, detectIndustry,
  coherenceContextFor, type PageBlock,
} from "../src/lib/urbis/generate.ts";
import {
  INDUSTRIES, findForeignIndustryTerms,
} from "../src/lib/urbis/knowledge.ts";
import { validateSite } from "../src/lib/urbis/validate-site.ts";

/**
 * Industry coherence (ram screenshot): a page named "sri/srii" with
 * coffee-shop copy in Mannai shipped salon services ("Haircut &
 * styling, Beard trim & shape, Signature facial"), a salon CTA
 * ("Book my chair") and a "SPA & WELLNESS" eyebrow. Root causes:
 * substring industry matching ("spa" inside "spacious"), pure
 * earliest-keyword detection (a stray adjective outranked the
 * business phrase), a split-brain business-type list, and no gate
 * checking services/CTA/eyebrow/FAQ/testimonials against the
 * detected industry. These tests pin all four shut.
 */

const SALON_LEAK = /\b(haircut|beard trim|beard shaping|facial|keratin|manicure|pedicure|book my chair|spa & wellness|stylist)\b/i;
const block = (blocks: PageBlock[], type: string) =>
  blocks.find((b) => b.type === type);
const items = (blocks: PageBlock[], type: string) =>
  (block(blocks, type)?.items ?? []) as Record<string, unknown>[];
const coherenceTexts = (blocks: PageBlock[]): string[] => [
  String(block(blocks, "hero")?.eyebrow ?? ""),
  String(block(blocks, "hero")?.cta ?? ""),
  ...items(blocks, "services").map((i) => `${i.name} ${i.desc ?? ""}`),
  ...items(blocks, "pricing").map((i) => `${i.name} ${i.desc ?? ""}`),
  ...items(blocks, "faq").map((i) => `${i.q} ${i.a}`),
  ...items(blocks, "testimonials").map((i) => `${i.quote}`),
  ...items(blocks, "reviews").map((i) => `${i.quote}`),
];

test("coffee shop briefs (sri/srii, mannai) never leak salon catalogue", () => {
  const prompts = [
    "create website for sri coffee shop in mannai",
    "create a spacious website for sri coffee shop in mannai",
    "website for srii, a coffee shop in Mannai with a spacious, spa-like calm space to relax",
    "create website for my coffee shop called sri in mannai, cosy space for students",
    "spa-like ambience coffee shop website for sri in mannai",
    "website for a coffee shop in mannai named srii with space for working",
    "coffee shop website to get bookings, spacious seating, spa music in the background",
  ];
  for (const prompt of prompts) {
    for (const seed of [1, 7, 42]) {
      const d = generatePageDraft(prompt, "srii", { seed });
      assert.equal(d.meta.industry, "cafe", prompt);
      if (/mannai/i.test(prompt)) assert.equal(d.meta.location, "Mannai", prompt);
      const whole = JSON.stringify(d.blocks);
      assert.doesNotMatch(whole, SALON_LEAK, `${prompt} seed ${seed}`);
      const services = items(d.blocks, "services").map((i) => String(i.name));
      assert.ok(services.some((n) =>
        /coffee|cappuccino|latte|chai|croissant|sourdough|cake/i.test(n)),
        `${prompt}: café services, got ${services.join(", ")}`);
      assert.notEqual(block(d.blocks, "form")?.purpose, "salon-booking",
        `${prompt}: form purpose`);
      const issues = validateSite(
        [{ slug: "home", title: d.title, blocks: d.blocks,
           seoTitle: d.meta.seoTitle, seoDescription: d.meta.seoDescription }],
        coherenceContextFor(prompt, "srii", services));
      assert.deepEqual(
        issues.filter((i) => i.code === "industry-mismatch"), [],
        `${prompt}: validator clean`);
    }
  }
});

test("stale guided answers from a salon build cannot leak into a café build", () => {
  const d = generateGuidedPage(
    "create website for sri coffee shop in mannai", "srii",
    { variant: "spa", goal: "booking", formPurpose: "salon-booking",
      city: "Mannai" },
    undefined, { seed: 3 });
  assert.equal(d.meta.industry, "cafe");
  assert.doesNotMatch(JSON.stringify(d.blocks), SALON_LEAK);
  assert.notEqual(block(d.blocks, "form")?.purpose, "salon-booking");
});

test("salon briefs keep salon services, CTA and eyebrow", () => {
  const d = generatePageDraft(
    "create website for my salon in Chennai to get bookings", "Glow Studio",
    { seed: 7 });
  assert.equal(d.meta.industry, "salon");
  const services = items(d.blocks, "services").map((i) => String(i.name));
  assert.ok(services.some((n) => /haircut|facial|beard|keratin|colour/i.test(n)),
    services.join(", "));
  assert.doesNotMatch(JSON.stringify(d.blocks),
    /\b(cappuccino|croissant|sourdough|biryani|thali)\b/i);
  const spa = generatePageDraft(
    "website for a spa and wellness centre in Salem", "Serenity", { seed: 7 });
  assert.equal(spa.meta.industry, "salon");
  assert.equal(spa.meta.variant, "spa");
});

test("detection traps: substrings and stray keywords do not hijack industry", () => {
  const cases: [string, string][] = [
    ["spacious coffee shop website", "cafe"],
    ["spa-like ambience, coffee shop website", "cafe"],
    ["salon website, we serve coffee to clients", "salon"],
    ["bridal makeup studio website", "salon"],
    ["modular kitchen studio website", "construction"],
    ["kitchen renovation website", "construction"],
    ["of course, a website for my gym", "gym"],
    ["parents love our school website", "school"],
    ["dance classes website", "gym"],
    ["accounting software for traders", "software"],
    ["marketing software product page", "software"],
    ["cake shop website", "cafe"],
    ["gold shop website", "jewellery"],
    ["book shop website", "trader"],
    ["kirana grocery store page", "grocery"],
    ["wedding photography page", "wedding"],
    ["car repair workshop page", "automobile"],
    ["website for a dental clinic", "clinic"],
  ];
  for (const [prompt, key] of cases)
    assert.equal(detectIndustry(prompt), key, prompt);
  // Name + city are not a niche subject.
  const a = analyzePrompt("create website for sri coffee shop in mannai", "srii");
  assert.equal(a.subject, "coffee shop");
  assert.equal(a.location, "Mannai");
});

test("every industry generates only its own catalogue (pairwise no leakage)", () => {
  const prompts: Record<string, string> = {
    salon: "website for my salon in Chennai to get bookings",
    clinic: "website for a dental clinic in Chennai",
    cafe: "website for a coffee shop in Chennai",
    restaurant: "website for a restaurant in Chennai for table reservations",
    gym: "website for a gym in Chennai with free trial bookings",
    coaching: "website for NEET coaching in Chennai",
    school: "website for a school in Chennai, admissions open",
    agency: "website for a marketing agency to generate leads",
    software: "website for a saas software product",
    trader: "website for a wholesale textile trader",
    grocery: "website for a kirana grocery store",
    realestate: "website for real estate plots and flats",
    wedding: "website for a wedding planner",
    photography: "website for a portrait photography studio",
    repair: "website for an appliance repair service",
    automobile: "website for a car service workshop",
    hotel: "website for a resort hotel",
    jewellery: "website for a gold jewellery showroom",
    boutique: "website for a women boutique fashion store",
    construction: "website for home interiors and construction",
    finance: "website for a chartered accountant firm",
  };
  for (const [key, prompt] of Object.entries(prompts)) {
    const d = generatePageDraft(prompt, "Test Co", { seed: 11 });
    assert.equal(d.meta.industry, key, prompt);
    for (const text of coherenceTexts(d.blocks)) {
      const foreign = findForeignIndustryTerms(text, key,
        { subject: d.meta.subject });
      assert.deepEqual(foreign, [],
        `${key}: "${text.slice(0, 70)}" leaks ${JSON.stringify(foreign)}`);
    }
    const services = items(d.blocks, "services").map((i) => String(i.name));
    const issues = validateSite(
      [{ slug: "home", title: d.title, blocks: d.blocks,
         seoTitle: d.meta.seoTitle, seoDescription: d.meta.seoDescription }],
      coherenceContextFor(prompt, "Test Co", services));
    assert.deepEqual(
      issues.filter((i) => i.code === "industry-mismatch"), [], key);
  }
});

test("unknown subject: subject-derived services, never a foreign catalogue", () => {
  for (const prompt of [
    "create website for a mobile pet grooming van in Chennai",
    "create website for an aquarium cleaning service in Chennai",
    "create website for a handmade candle studio in Chennai",
  ]) {
    const d = generatePageDraft(prompt, "Test Co", { seed: 5 });
    assert.equal(d.meta.industry, "generic", prompt);
    assert.ok(d.meta.subject, prompt);
    for (const text of coherenceTexts(d.blocks)) {
      const foreign = findForeignIndustryTerms(text, "generic",
        { subject: d.meta.subject });
      assert.deepEqual(foreign, [],
        `${prompt}: "${text.slice(0, 70)}" leaks ${JSON.stringify(foreign)}`);
    }
    const services = items(d.blocks, "services").map((i) => String(i.name));
    assert.ok(services.length >= 3, prompt);
    assert.doesNotMatch(services.join(" "),
      /^(Basic|Standard|Premium) service$/m, prompt);
    const issues = validateSite(
      [{ slug: "home", title: d.title, blocks: d.blocks,
         seoTitle: d.meta.seoTitle, seoDescription: d.meta.seoDescription }],
      coherenceContextFor(prompt, "Test Co", services));
    assert.deepEqual(
      issues.filter((i) => i.code === "industry-mismatch"), [], prompt);
  }
});

test("validator flags the screenshot page; same blocks are clean for a salon", () => {
  const blocks: PageBlock[] = [
    { id: "h", type: "hero", heading: "srii",
      sub: "A cosy coffee shop in Mannai — fresh bakes and slow coffee.",
      eyebrow: "SPA & WELLNESS", cta: "Book my chair",
      buttons: [{ label: "Book my chair", href: "#enquire" }] },
    { id: "s", type: "services", heading: "Our services", items: [
      { name: "Haircut & styling", price: 399, desc: "Precision cut." },
      { name: "Beard trim & shape", price: 199, desc: "Hot-towel shave." },
      { name: "Signature facial", price: 999, desc: "Deep cleanse." },
    ] },
    { id: "f", type: "faq", heading: "FAQs", items: [
      { q: "Do I need an appointment?",
        a: "Booking guarantees your stylist and slot." },
    ] },
    { id: "t", type: "testimonials", heading: "Reviews", items: [
      { name: "Arun", quote: "Same stylist every time, remembers my cut.",
        role: "Haircut + beard" },
    ] },
    { id: "ft", type: "footer", text: "© srii" },
  ];
  const page = { slug: "home", title: "srii", blocks,
    seoTitle: "srii — coffee shop in Mannai",
    seoDescription: "Coffee shop in Mannai." };
  const withCtx = validateSite([page],
    { industry: "cafe", subject: "coffee shop", businessName: "srii" });
  const mismatches = withCtx.filter((i) => i.code === "industry-mismatch");
  assert.ok(mismatches.length >= 4,
    `eyebrow+cta+services+faq/testimonial flagged: ${JSON.stringify(mismatches)}`);
  assert.ok(mismatches.every((i) => i.severity === "error"));
  // No ctx: industry inferred from hero copy, still flagged (warning).
  const inferred = validateSite([page])
    .filter((i) => i.code === "industry-mismatch");
  assert.ok(inferred.length >= 4, "inferred-industry flag");
  assert.ok(inferred.every((i) => i.severity === "warning"));
  // The identical blocks are coherent for an actual salon.
  const salon = validateSite([page],
    { industry: "salon", subject: "salon", businessName: "srii" })
    .filter((i) => i.code === "industry-mismatch");
  assert.deepEqual(salon, []);
});

test("knowledge base is self-coherent: no industry's own copy is foreign to itself", () => {
  for (const ind of INDUSTRIES) {
    const texts = [
      ...ind.services.map((s) => `${s.name} ${s.desc}`),
      ...(ind.menuCategories ?? []).flatMap((c) =>
        c.items.map((s) => `${s.name} ${s.desc}`)),
      ...Object.values(ind.ctas).flat(),
      ...ind.variants.map((v) => v.label),
      ...ind.faqs.map(([q, a]) => `${q} ${a}`),
      ...ind.testimonials.map((t) => `${t.quote} ${t.role}`),
    ];
    for (const text of texts)
      assert.deepEqual(findForeignIndustryTerms(text, ind.key), [],
        `${ind.key}: "${text.slice(0, 70)}"`);
  }
});

test("CTA belongs to the industry: café booking is never 'Book my chair'", () => {
  for (let seed = 0; seed < 12; seed++) {
    const cafe = generatePageDraft(
      "coffee shop website to get bookings", "srii", { seed });
    assert.notEqual(block(cafe.blocks, "hero")?.cta, "Book my chair");
    assert.doesNotMatch(String(block(cafe.blocks, "hero")?.eyebrow),
      /spa|salon/i);
  }
  // User-named services/buttons are intent, not leakage.
  const named = generatePageDraft(
    "coffee shop website, haircut 300, cappuccino 150", "srii",
    { seed: 2 });
  assert.ok(items(named.blocks, "services")
    .some((i) => String(i.name).toLowerCase() === "haircut"),
    "prompt-named service kept");
});
