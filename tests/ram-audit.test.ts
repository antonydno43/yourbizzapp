import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractBriefSpec } from "../src/lib/urbis/brief-spec.ts";
import {
  coherenceContextFor, generateGuidedPage, guidedQuestions, type PageBlock,
} from "../src/lib/urbis/generate.ts";
import { buildSitePlan, generateSiteFromPlan } from "../src/lib/urbis/site-plan.ts";
import { improveCopy, improveLayout, applyPagePrompt } from "../src/lib/urbis/page-ai.ts";
import { validateSite } from "../src/lib/urbis/validate-site.ts";

/**
 * Ram-audit regression suite: one test per audit row, against the
 * verbatim screenshot coffee brief (same fixture as urbis-brief).
 * Rows whose fix has not landed yet FAIL here on purpose — the
 * failure message lists exactly what is missing. No network: image
 * URLs are inert strings, generation is the deterministic engine.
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

const CTX = {
  orgName: "Charan Coco",
  phone: "9876543210",
  email: "hello@example.com",
  address: "12 MG Road, Kochi",
};
const VERIFIED = Array.from({ length: 10 }, (_, i) =>
  `https://images.example.com/coffee-${i}.jpg`);

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec =>
  v && typeof v === "object" ? (v as Rec) : {};
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const blockOf = (blocks: PageBlock[], type: string): PageBlock =>
  blocks.find((b) => b.type === type)!;

const draft = () => generateGuidedPage(SCREENSHOT_BRIEF, "Charan Coco", {}, CTX);
const site = () => generateSiteFromPlan(
  buildSitePlan({ prompt: SCREENSHOT_BRIEF, fallbackName: "Charan Coco" }),
  { ...CTX, verifiedImages: VERIFIED });

/** Public-page renderer source (page + its extracted components).
 *  NOTE: rows 6-7 are source-string tests — the renderer is a server
 *  component needing Supabase, so presence of the nav/animation/map/
 *  badge/newsletter wiring is asserted on source, not rendered DOM. */
function publicPageSource(): string {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const files = [join(root, "src/app/p/[orgSlug]/[pageSlug]/page.tsx")];
  const componentsDir = join(root, "src/components/public-page");
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(tsx?|css)$/.test(name)) files.push(path);
    }
  };
  walk(componentsDir);
  return files.filter((f) => existsSync(f))
    .map((f) => readFileSync(f, "utf8")).join("\n");
}

/* Row 1 — café menu items carry dietary badges (vegan, gluten-free). */
test("ram-audit 1: cafe menu items carry dietary badges incl. vegan & gluten-free", () => {
  const menu = blockOf(draft().blocks, "services");
  const categoryItems = arr(menu.categories)
    .flatMap((c) => arr(rec(c).items).map(rec));
  const flatItems = arr(menu.items).map(rec);
  assert.ok(categoryItems.length >= 8,
    `menu categories carry items, got ${categoryItems.length}`);

  // Badge field name is the devs' choice (badges/dietary/…); the
  // contract is badge DATA on the items, not a word in the desc.
  const badgesOf = (item: Rec): string[] => {
    for (const key of ["badges", "dietary", "dietaryBadges", "tags", "labels"]) {
      const value = item[key];
      if (Array.isArray(value) && value.length)
        return value.map((b) =>
          typeof b === "string" ? b : str(rec(b).label) || str(rec(b).name) || str(rec(b).value))
          .filter(Boolean);
      if (typeof value === "string" && value.trim()) return [value];
    }
    return [];
  };
  const coverage = (items: Rec[]) =>
    items.length ? items.filter((i) => badgesOf(i).length).length / items.length : 0;
  const allBadges = [...categoryItems, ...flatItems]
    .flatMap(badgesOf).map((b) => b.toLowerCase());

  const problems: string[] = [];
  if (Math.max(coverage(categoryItems), coverage(flatItems)) < 0.5)
    problems.push(
      `fewer than half the menu items carry dietary badges ` +
      `(categories ${Math.round(coverage(categoryItems) * 100)}%, ` +
      `flat items ${Math.round(coverage(flatItems) * 100)}%)`);
  if (!allBadges.some((b) => /\bvegan\b/.test(b)))
    problems.push("no menu item is badged vegan");
  if (!allBadges.some((b) => /gluten[-\s]?free|\bgf\b/.test(b)))
    problems.push("no menu item is badged gluten-free");
  assert.deepEqual(problems, [],
    `dietary badges missing: ${problems.join("; ")}`);
});

/* Row 2 — "Gallery: a grid of 6 to 8 photos" reaches spec and plan. */
test("ram-audit 2: brief gallery count 6-8 reflected in spec, plan and built gallery", () => {
  const problems: string[] = [];
  const spec = extractBriefSpec(SCREENSHOT_BRIEF);
  if (spec.galleryCount?.min !== 6 || spec.galleryCount?.max !== 8)
    problems.push(`spec.galleryCount=${JSON.stringify(spec.galleryCount)}, want {min:6,max:8}`);
  const plan = buildSitePlan({ prompt: SCREENSHOT_BRIEF, fallbackName: "Charan Coco" });
  if (plan.briefSpec?.galleryCount?.min !== 6 || plan.briefSpec?.galleryCount?.max !== 8)
    problems.push(
      `plan.briefSpec.galleryCount=${JSON.stringify(plan.briefSpec?.galleryCount)}, want {min:6,max:8}`);
  if (!plan.pages[0].sections.some((s) => s.type === "gallery"))
    problems.push("plan home page has no gallery section");
  const gallery = blockOf(site().pages[0].blocks, "gallery");
  const count = arr(gallery?.images).length;
  if (count < 6 || count > 8)
    problems.push(`built gallery has ${count} photos with 10 verified available, brief asked 6-8`);
  assert.deepEqual(problems, [], problems.join("; "));
});

/* Row 3 — contact block: address/phone/hours/mapQuery/showForm/newsletter. */
test("ram-audit 3: contact block has address/phone/hours/mapQuery/showForm/newsletter", () => {
  const problems: string[] = [];
  const check = (label: string, blocks: PageBlock[]) => {
    const contact = blocks.find((b) => b.type === "contact");
    if (!contact) { problems.push(`${label}: no contact block`); return; }
    if (!str(contact.address).includes("MG Road"))
      problems.push(`${label}: address=${JSON.stringify(contact.address)}`);
    if (str(contact.phone) !== CTX.phone)
      problems.push(`${label}: phone=${JSON.stringify(contact.phone)}`);
    if (!/\d/.test(str(contact.hours)))
      problems.push(`${label}: hours=${JSON.stringify(contact.hours)}`);
    if (!/MG Road|Charan Coco|Kochi/i.test(str(contact.mapQuery)))
      problems.push(`${label}: mapQuery=${JSON.stringify(contact.mapQuery)} (want a maps query for the address/business)`);
    if (contact.showForm !== true)
      problems.push(`${label}: showForm=${JSON.stringify(contact.showForm)}, want true (brief asks contact form)`);
    if (contact.newsletter !== true)
      problems.push(`${label}: newsletter=${JSON.stringify(contact.newsletter)}, want true (brief asks newsletter signup)`);
  };
  check("guided draft", draft().blocks);
  check("built site", site().pages[0].blocks);
  assert.deepEqual(problems, [], problems.join("; "));
});

/* Row 4 — café about copy mentions bean origin. */
test("ram-audit 4: cafe about copy mentions bean origin", () => {
  for (const [label, blocks] of [
    ["guided draft", draft().blocks],
    ["built site", site().pages[0].blocks],
  ] as const) {
    const text = str(blockOf(blocks, "about")?.text);
    assert.match(text, /bean/i, `${label} about mentions beans: ${text}`);
    assert.match(text,
      /estate|origin|single[-\s]origin|grown|sourc\w+ from|coorg|chikmagalur|wayanad|india/i,
      `${label} about mentions bean origin: ${text}`);
  }
});

/* Row 5 — same brief, default seed, 3 generations: design varies,
 * structure/menu/buttons preserved. */
test("ram-audit 5: 3 generations of same brief vary design, preserve sections/menu/buttons", () => {
  const drafts = [draft(), draft(), draft()];
  const signature = (d: ReturnType<typeof draft>) => {
    const hero = blockOf(d.blocks, "hero");
    return [
      d.theme, d.design.bg, d.design.brand, d.design.button, d.design.radius,
      d.design.headingFont, d.design.bodyFont, d.meta.layout, hero.layout,
      hero.heading, hero.sub, hero.tagline,
    ].join("|");
  };
  const signatures = new Set(drafts.map(signature));
  assert.ok(signatures.size >= 2,
    `3 generations produced ${signatures.size} distinct design signature(s), want >= 2 ` +
    `(theme/layout/font/hero copy): ${[...signatures].join(" ;; ")}`);

  const structure = (d: ReturnType<typeof draft>) =>
    d.blocks.map((b) => `${b.type}:${b.heading ?? ""}`).join(">");
  const menuShape = (d: ReturnType<typeof draft>) =>
    arr(blockOf(d.blocks, "services").categories)
      .map((c) => `${rec(c).name}[${arr(rec(c).items)
        .map((i) => `${rec(i).name}@${rec(i).price}`).join(",")}]`)
      .join(">");
  const buttons = (d: ReturnType<typeof draft>) =>
    arr(blockOf(d.blocks, "hero").buttons).map((b) => str(rec(b).label));
  for (const d of drafts.slice(1)) {
    assert.equal(structure(d), structure(drafts[0]), "sections preserved across generations");
    assert.equal(menuShape(d), menuShape(drafts[0]), "menu categories/items/prices preserved");
    assert.deepEqual(buttons(d), buttons(drafts[0]), "hero buttons preserved");
  }
  assert.deepEqual(buttons(drafts[0]), ["View Menu", "Visit Us"]);
  for (const d of drafts) {
    const errors = validateSite([{
      slug: "home", title: d.title,
      seoTitle: d.meta.seoTitle, seoDescription: d.meta.seoDescription,
      blocks: d.blocks,
    }], coherenceContextFor(SCREENSHOT_BRIEF, "Charan Coco"))
      .filter((i) => i.severity === "error");
    assert.deepEqual(errors, [], `generated page validates clean: ${JSON.stringify(errors)}`);
  }
});

/* Row 6 — sticky nav + hamburger + scroll animation + reduced motion.
 * Source-string test (see publicPageSource note). */
test("ram-audit 6: public page source has sticky nav, hamburger, IntersectionObserver, reduced-motion", () => {
  const src = publicPageSource();
  const missing: string[] = [];
  if (!/\bsticky\b/.test(src) || !/top-0|position:\s*sticky/.test(src))
    missing.push("sticky nav (sticky + top-0)");
  if (!(/aria-expanded/.test(src) && /aria-label=\{?[^}]*[Mm]enu/.test(src))
      && !/hamburger/i.test(src))
    missing.push("hamburger menu button (aria-expanded + menu aria-label)");
  if (!/IntersectionObserver/.test(src))
    missing.push("IntersectionObserver scroll-reveal animation");
  if (!/prefers-reduced-motion/.test(src))
    missing.push("prefers-reduced-motion handling");
  assert.deepEqual(missing, [], `public page source missing: ${missing.join("; ")}`);
});

/* Row 7 — dietary badges, map iframe, newsletter field render.
 * Source-string test (see publicPageSource note). */
test("ram-audit 7: public page source renders dietary badges, map iframe, newsletter field", () => {
  const src = publicPageSource();
  const missing: string[] = [];
  if (!/badges|dietary/i.test(src))
    missing.push("dietary badge rendering (badges/dietary in renderer)");
  if (!(/<iframe/.test(src)
      && /maps\.google|google\.com\/maps|output=embed|mapQuery/i.test(src)))
    missing.push("map iframe (iframe + Google Maps embed/mapQuery)");
  if (!/newsletter/i.test(src))
    missing.push("newsletter field/label in renderer");
  assert.deepEqual(missing, [], `public page source missing: ${missing.join("; ")}`);
});

/* Row 8 — guided question for the shop name allows a real answer.
 * TODO: GuidedQuestion (generate.ts) has no freeText/inputType field
 * yet, so per contract this asserts free-text capability OR >= 2
 * options; once the shape grows a freeText flag, the first branch
 * is the one that must hold. */
test("ram-audit 8: guided shop-name question allows free text or offers >1 option", () => {
  const questions = guidedQuestions(SCREENSHOT_BRIEF);
  const q = questions.find((x) => x.id === "businessName");
  assert.ok(q, `businessName question asked, got ids ${questions.map((x) => x.id).join(",")}`);
  assert.match(q.question, /name/i);
  const shape = rec(q);
  const freeText = shape.freeText === true || shape.allowFreeText === true
    || shape.inputType === "text" || shape.type === "text";
  assert.ok(freeText || q.options.length >= 2,
    `shop-name question must allow typing the name (freeText) or offer >= 2 options; ` +
    `got freeText=${JSON.stringify(shape.freeText)} options=${JSON.stringify(q.options)}`);
});

/* Row 9 — form block generated with fields. */
test("ram-audit 9: form block generated with fields (incl. newsletter email)", () => {
  for (const [label, blocks] of [
    ["guided draft", draft().blocks],
    ["built site", site().pages[0].blocks],
  ] as const) {
    const form = blockOf(blocks, "form");
    assert.ok(form, `${label}: form block present`);
    const fields = arr(form.fields).map(rec);
    assert.ok(fields.length >= 2,
      `${label}: form has ${fields.length} fields, want >= 2`);
    for (const f of fields)
      assert.ok(str(f.key) && str(f.label) && str(f.type),
        `${label}: field has key/label/type: ${JSON.stringify(f)}`);
    assert.ok(fields.some((f) => f.key === "email" && f.type === "email"),
      `${label}: newsletter email field present, got ${fields.map((f) => f.key).join(",")}`);
  }
});

/* Row 10 — improve copy/layout actually change the blocks. */
test("ram-audit 10: improve copy and improve layout change blocks (preview-safe)", () => {
  const blocks = draft().blocks;
  const before = JSON.stringify(blocks);

  const copy = improveCopy(blocks);
  assert.ok(copy.summary.length > 0, "improveCopy reports a summary");
  assert.notEqual(JSON.stringify(copy.blocks), before,
    `improveCopy changed the blocks (summary: ${copy.summary.join("; ")})`);
  assert.ok(!/no changes needed/i.test(copy.summary.join(" ")),
    `improveCopy made a real change: ${copy.summary.join("; ")}`);

  const layout = improveLayout(blocks);
  assert.ok(layout.summary.length > 0, "improveLayout reports a summary");
  assert.notEqual(JSON.stringify(layout.blocks), before,
    `improveLayout changed the blocks (summary: ${layout.summary.join("; ")})`);
  assert.equal(layout.blocks[0].type, "hero", "hero stays first after improveLayout");
  assert.equal(layout.blocks[layout.blocks.length - 1].type, "footer",
    "footer stays last after improveLayout");

  // Same transforms reachable by prompt in the editor.
  for (const prompt of ["improve the copy", "improve the layout"]) {
    const viaPrompt = applyPagePrompt(blocks, prompt);
    assert.ok(viaPrompt, `applyPagePrompt(${JSON.stringify(prompt)}) recognised`);
    assert.notEqual(JSON.stringify(viaPrompt.blocks), before,
      `applyPagePrompt(${JSON.stringify(prompt)}) changed the blocks`);
  }
  assert.equal(JSON.stringify(blocks), before, "original blocks untouched (preview semantics)");
});
