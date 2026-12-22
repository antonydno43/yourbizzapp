import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BLOCK_PALETTE, BLOCK_VARIANTS, SECTION_BGS, SECTION_CARD_STYLES,
  carouselAutoplayMs, carouselSlidesFor, createPaletteBlock,
  generatePageDraft, nextCarouselIndex, paletteEntry, sectionStyleFor,
  type PageBlock,
} from "../src/lib/urbis/generate.ts";
import {
  extractBriefSpec, navTargetForLabel,
} from "../src/lib/urbis/brief-spec.ts";

const theme = {
  bg: "#FAF6EC", surface: "#FFFDF7", text: "#1B1C19", muted: "#6B675C",
  primary: "#14532D", accent: "#FFD964", button: "#14532D",
  buttonText: "#FFD964", radius: 999, headingFont: "Georgia,serif",
};
const fieldsOf = (b: PageBlock) =>
  (b.fields as { key: string }[]).map((f) => f.key);

test("palette catalogue covers every embed + content block, uniquely", () => {
  const keys = BLOCK_PALETTE.map((e) => e.key);
  assert.equal(new Set(keys).size, keys.length, "no duplicate palette keys");
  for (const required of [
    "form", "enquiry", "quote", "appointment", "support", "newsletter",
    "reviews", "reviews-submit", "whatsapp", "custom-list",
    "live-menu", "order", "products", "reservation", "catering",
    "pricing", "services", "hero", "about", "faq", "testimonials",
    "location", "contact", "cta", "footer", "carousel", "gallery",
  ]) assert.ok(keys.includes(required), `palette has ${required}`);
  for (const e of BLOCK_PALETTE) {
    assert.ok(e.label && e.description && e.app, `${e.key} is described`);
    const block = createPaletteBlock(e.key, { businessName: "Bean Story" });
    assert.ok(block, `${e.key} creates a block`);
    assert.equal(block!.type, e.blockType, `${e.key} emits ${e.blockType}`);
    assert.ok(block!.id, `${e.key} block has an id`);
  }
  assert.equal(createPaletteBlock("nope"), null);
  assert.equal(paletteEntry("carousel")?.blockType, "carousel");
});

test("palette blocks are really wired, not placeholders", () => {
  const form = createPaletteBlock("form", {})!;
  assert.equal(form.formSlug, "");
  assert.equal(form.binding, "inline-enquiry");
  assert.deepEqual(fieldsOf(form), ["name", "phone", "email", "message"]);
  const connected = createPaletteBlock("form", { formSlug: "lead-form" })!;
  assert.equal(connected.formSlug, "lead-form");
  assert.equal(connected.binding, "forms");
  assert.deepEqual(connected.fields, [], "connected form carries no snapshot");

  const menu = createPaletteBlock("live-menu", {})!;
  assert.equal(menu.source, "inventory");
  assert.deepEqual(menu.items, [], "live menu never hard-codes items");
  const order = createPaletteBlock("order", {})!;
  assert.equal(order.cart, true);
  assert.equal(order.binding, "orders");
  const products = createPaletteBlock("products", {})!;
  assert.equal(products.live, true);
  assert.equal(products.source, "inventory");

  const support = createPaletteBlock("support", {})!;
  assert.equal(support.binding, "support-ticket");
  assert.equal(support.tracking, true);
  const news = createPaletteBlock("newsletter", {})!;
  assert.equal(news.binding, "newsletter");
  assert.ok(fieldsOf(news).includes("email"));
  const reviews = createPaletteBlock("reviews", {})!;
  assert.equal(reviews.source, "approved-reviews");
  assert.deepEqual(reviews.items, [], "no invented reviews");
  const submit = createPaletteBlock("reviews-submit", {})!;
  assert.equal(submit.moderation, true);
  assert.ok(fieldsOf(submit).includes("stars"));

  const wa = createPaletteBlock("whatsapp", {})!;
  assert.equal(wa.phonePlaceholder, true, "honest until a number is added");
  const waReal = createPaletteBlock("whatsapp", { phone: "+91 98765 43210" })!;
  assert.equal(waReal.href, "https://wa.me/919876543210");

  const quote = createPaletteBlock("quote", { businessName: "X" })!;
  assert.equal(quote.type, "quote");
  assert.equal(quote.binding, "crm-lead");
  assert.ok(fieldsOf(quote).includes("service"));
  assert.ok(fieldsOf(quote).includes("budget"));
  const appt = createPaletteBlock("appointment", {})!;
  assert.equal(appt.type, "appointment");
  assert.ok(fieldsOf(appt).includes("date"));
  assert.ok(fieldsOf(appt).includes("time"));

  const list = createPaletteBlock("custom-list",
    { moduleName: "Classes", moduleSlug: "classes" })!;
  assert.equal(list.moduleSlug, "classes");
  assert.ok((list.items as unknown[]).length >= 3);
  assert.ok((list.items as { sample?: boolean }[]).every((i) => i.sample),
    "starter items are sample-labelled");

  const carousel = createPaletteBlock("carousel", {})!;
  assert.equal(carousel.autoplay, true);
  assert.equal(carouselSlidesFor(carousel).length, 3);
  assert.ok(carouselSlidesFor(carousel).every((s) => s.sample));
});

test("palette style options land on the block; bad variants are dropped", () => {
  const b = createPaletteBlock("gallery",
    { align: "right", bg: "gradient", cardStyle: "outline", variant: "carousel" })!;
  assert.equal(b.align, "right");
  assert.equal(b.bg, "gradient");
  assert.equal(b.cardStyle, "outline");
  assert.equal(b.variant, "carousel");
  const bad = createPaletteBlock("gallery", { variant: "banana" })!;
  assert.equal(bad.variant, "grid", "unknown variant falls back to default");
  for (const type of ["gallery", "testimonials", "reviews", "services",
    "pricing", "products", "custom-list"])
    assert.ok(BLOCK_VARIANTS[type].includes("carousel"),
      `${type} can render as a carousel`);
});

test("sectionStyleFor honours align, bg and card style", () => {
  const center = sectionStyleFor(
    { id: "1", type: "faq", align: "center", bg: "primary", cardStyle: "bold" },
    theme);
  assert.match(center.className, /text-center/);
  assert.match(center.className, /\[&_h2\]:text-center/);
  assert.match(center.className, /\[&_form\]:text-left/,
    "form labels stay readable when the section centres");
  assert.equal(center.style.background, theme.primary);
  assert.equal(center.onDark, true);
  assert.equal(center.cardStyle.background, theme.primary);

  const right = sectionStyleFor(
    { id: "2", type: "about", align: "right", bg: "gradient" }, theme);
  assert.match(right.className, /text-right/);
  assert.match(String(right.style.background), /linear-gradient/);
  assert.equal(right.columnClassName, "ml-auto");

  const plain = sectionStyleFor({ id: "3", type: "about" }, theme);
  assert.equal(plain.align, "left");
  assert.equal(plain.bg, "none");
  assert.deepEqual(plain.style, {});

  const invalid = sectionStyleFor(
    { id: "4", type: "about", align: "sideways", bg: "neon", cardStyle: "x" },
    theme);
  assert.equal(invalid.align, "left");
  assert.equal(invalid.bg, "none");
  assert.equal(invalid.card, "elevated");

  const cardBgs = new Set(SECTION_CARD_STYLES.map((c) =>
    JSON.stringify(sectionStyleFor(
      { id: "5", type: "services", cardStyle: c }, theme).cardStyle)));
  assert.ok(cardBgs.size >= 4, "card styles are visibly distinct");
  assert.deepEqual([...SECTION_BGS],
    ["none", "surface", "accent", "primary", "gradient"]);
});

test("carousel data shape normalises slides/images/items", () => {
  const fromSlides = carouselSlidesFor({ id: "1", type: "carousel",
    slides: [{ image: "a.jpg", title: "One" }, { quote: "Great", name: "Asha" },
      { title: "" }] });
  assert.equal(fromSlides.length, 2, "empty slides drop out");
  assert.equal(fromSlides[1].quote, "Great");

  const fromImages = carouselSlidesFor({ id: "2", type: "gallery",
    variant: "carousel", images: ["a.jpg", "b.jpg"], alts: ["Shop", "Beans"] });
  assert.deepEqual(fromImages.map((s) => s.title), ["Shop", "Beans"]);

  const fromQuotes = carouselSlidesFor({ id: "3", type: "testimonials",
    variant: "carousel",
    items: [{ quote: "Lovely", name: "Meera", sample: true }] });
  assert.equal(fromQuotes[0].name, "Meera");
  assert.equal(fromQuotes[0].sample, true);

  const fromCards = carouselSlidesFor({ id: "4", type: "services",
    variant: "carousel",
    items: [{ name: "Haircut", desc: "30 min", price: 499 }] });
  assert.equal(fromCards[0].title, "Haircut");
  assert.equal(fromCards[0].price, 499);

  assert.equal(nextCarouselIndex(2, 1, 3), 0, "loops forward");
  assert.equal(nextCarouselIndex(0, -1, 3), 2, "loops backward");
  assert.equal(nextCarouselIndex(2, 1, 3, false), 2, "clamps without loop");
  assert.equal(nextCarouselIndex(0, 1, 0), 0);
  assert.equal(carouselAutoplayMs({ id: "5", type: "carousel" }), 5000);
  assert.equal(carouselAutoplayMs(
    { id: "5", type: "carousel", autoplay: false }), 0);
  assert.equal(carouselAutoplayMs(
    { id: "5", type: "carousel", autoplayMs: 100 }), 2500, "clamped");
  assert.equal(carouselAutoplayMs(
    { id: "5", type: "carousel", autoplayMs: 99999 }), 12000, "clamped");
});

test("brief-spec detects carousel kind, quote and appointment", () => {
  const photos = extractBriefSpec(
    "Website for a coffee shop with hero, a photo carousel, testimonials and footer");
  assert.equal(photos.carousel, true);
  assert.equal(photos.carouselKind, "photos",
    "testimonials after the carousel do not steal its kind");

  const quotes = extractBriefSpec(
    "Website for a salon with hero, services, a testimonial slider and footer");
  assert.equal(quotes.carouselKind, "quotes");

  const cards = extractBriefSpec(
    "Website for a gym with hero, a carousel of our programs, pricing and footer");
  assert.equal(cards.carouselKind, "cards");

  const qa = extractBriefSpec(
    "Website for a clinic: hero, services, book an appointment, request a quote, footer");
  assert.equal(qa.appointment, true);
  assert.equal(qa.quote, true);
  assert.ok(qa.flows.some((f) => f.key === "appointment"));
  assert.ok(qa.flows.some((f) => f.key === "quote"));

  assert.equal(navTargetForLabel("Quote"), "quote");
  assert.equal(navTargetForLabel("Appointments"), "appointment");
  assert.equal(navTargetForLabel("Gallery"), "gallery");
});

test("generation: carousel briefs use a carousel, never a duplicate", () => {
  const photos = generatePageDraft(
    "Create a website for a coffee shop in Kochi with hero, about, a photo carousel, testimonials, contact and footer",
    "Bean Story");
  const gallery = photos.blocks.find((b) => b.type === "gallery");
  assert.equal(gallery?.variant, "carousel");
  assert.ok(!photos.blocks.some((b) => b.type === "carousel"),
    "no second slider beside the gallery");
  assert.equal(gallery?.autoplay, true);
  assert.ok(carouselSlidesFor(gallery!).length >= 2);

  const quotes = generatePageDraft(
    "Create a website for a salon in Pune with hero, services, testimonial slider, enquiry form and footer",
    "Glow Salon");
  const rev = quotes.blocks.find((b) =>
    b.type === "testimonials" || b.type === "reviews");
  assert.equal(rev?.variant, "carousel");
  assert.ok(carouselSlidesFor(rev!).every((s) => s.sample),
    "generated quotes stay sample-labelled in the carousel");

  const cards = generatePageDraft(
    "Website for a gym in Delhi with hero, a carousel of our programs, pricing, faq, footer",
    "Iron Gym");
  const carousel = cards.blocks.find((b) => b.type === "carousel");
  assert.ok(carousel, "generic carousel brief gets a carousel block");
  assert.ok(carouselSlidesFor(carousel!).length >= 3);
  assert.ok(carouselSlidesFor(carousel!).every((s) => !s.sample),
    "card slides come from real services, not samples");
  const types = cards.blocks.map((b) => b.type);
  assert.ok(types.indexOf("carousel") < types.indexOf("footer"));
});

test("generation: quote + appointment briefs get wired submit blocks", () => {
  const draft = generatePageDraft(
    "Website for a dental clinic in Chennai with hero, services, book an appointment, request a quote, support tickets, footer",
    "Smile Clinic");
  const quote = draft.blocks.find((b) => b.type === "quote");
  const appt = draft.blocks.find((b) => b.type === "appointment");
  assert.ok(quote && appt, "both blocks present");
  assert.equal(quote!.binding, "crm-lead");
  assert.ok(fieldsOf(quote!).includes("budget"));
  assert.ok(fieldsOf(appt!).includes("date"));
  assert.ok(fieldsOf(appt!).includes("time"));
});

test("generation: alignment, panels and card styles genuinely vary", () => {
  const aligns = new Set<string>();
  const bgs = new Set<string>();
  const cards = new Set<string>();
  let carouselVariants = 0;
  for (let i = 0; i < 10; i++) {
    const draft = generatePageDraft(
      "Website for a bakery in Kochi with gallery and testimonials",
      "Crumb Bakery");
    for (const b of draft.blocks) {
      if (typeof b.align === "string") aligns.add(b.align);
      if (typeof b.bg === "string") bgs.add(b.bg);
      if (typeof b.cardStyle === "string") cards.add(b.cardStyle);
      if (b.variant === "carousel") carouselVariants++;
      // Forms are never right-aligned; panels are always known values.
      if (["form", "enquiry", "quote", "appointment", "reservation",
        "support", "newsletter"].includes(b.type))
        assert.notEqual(b.align, "right", `${b.type} never right-aligned`);
      if (b.bg !== undefined)
        assert.ok((SECTION_BGS as readonly string[]).includes(String(b.bg)));
      if (b.cardStyle !== undefined)
        assert.ok((SECTION_CARD_STYLES as readonly string[])
          .includes(String(b.cardStyle)));
    }
  }
  assert.ok(aligns.has("left") && aligns.has("center"),
    `alignments vary: ${[...aligns]}`);
  assert.ok(aligns.has("right"), `right alignment appears: ${[...aligns]}`);
  assert.ok(bgs.size >= 3, `panel backgrounds vary: ${[...bgs]}`);
  assert.ok(cards.size >= 3, `card styles vary: ${[...cards]}`);
  assert.ok(carouselVariants >= 1,
    "gallery/testimonials rotate into carousel variant on repeats");
});
