/**
 * Urbis generation variety — the anti-template engine.
 *
 * Ram's complaint (Dec 2026): repeating the same prompt returned the
 * same website model, which reads as hardcoded next to Wix/Youform.
 * The old rotation stepped through 2-3 layouts / 3 themes / 3 fonts
 * per industry with correlated offsets, so the design cycle had
 * period 2-3. This module supplies the expanded design space —
 * 24 composition archetypes, wider theme/font pools, compositional
 * copy banks — plus stratified sampling: each design dimension is
 * indexed by (prompt offset + generation counter x coprime stride),
 * so consecutive generations of the same prompt are guaranteed to
 * differ in layout, theme and copy, while an explicit seed stays
 * perfectly reproducible (plan and build agree).
 *
 * Every trait here maps onto fields the public renderer and page
 * builder already honour (hero layout, section variants, align,
 * bg panel, paddingY, imageWidth, design colours/fonts/radius) —
 * variety that only exists in metadata would not be visible.
 */
import type { GoalKey, ToneKey } from "./knowledge.ts";

/* ---------------- stratified sampling ---------------- */
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
/** Smallest stride >= preferred that is coprime with poolSize, so
 *  stepping by it visits every pool entry before repeating. */
export function coprimeStride(poolSize: number, preferred: number): number {
  if (poolSize <= 1) return 1;
  let s = Math.max(1, preferred % poolSize || 1);
  while (gcd(s, poolSize) !== 1) s = (s % poolSize) + 1;
  return s;
}
/**
 * Index into a pool for this generation. Consecutive variantIndex
 * values land on distinct entries until the whole pool is exhausted
 * (stride is coprime with the pool size), which is the guarantee
 * behind "same prompt 5x = 5 different designs".
 */
export function stratifiedIndex(
  variantIndex: number, offset: number, poolSize: number, preferredStride = 1,
): number {
  if (poolSize <= 1) return 0;
  const stride = coprimeStride(poolSize, preferredStride);
  return (((offset + variantIndex * stride) % poolSize) + poolSize) % poolSize;
}
export function stratifiedPick<T>(
  pool: readonly T[], variantIndex: number, offset: number, preferredStride = 1,
): T {
  return pool[stratifiedIndex(variantIndex, offset, pool.length, preferredStride)];
}

/* ---------------- composition archetypes ---------------- */
export type HeroLayout = "center" | "left" | "split" | "banner" | "minimal" | "grid";
export interface Archetype {
  id: string;
  label: string;
  /** Copy voice: shapes eyebrow/CTA-heading flavour. */
  voice: "warm" | "bold" | "elegant" | "playful" | "direct" | "editorial";
  /** Button corner radius (renderer clamps 0-40; 40 reads as pill). */
  radius: number;
  /** solid = brand button; accent = accent button, brand text;
   *  ink = text-colour button, bg text. */
  buttonStyle: "solid" | "accent" | "ink";
  /** Section vertical padding (paddingY) base, px. */
  spacing: number;
  /** Which sections sit on a tinted panel (block bg). */
  panel: "none" | "alternate" | "surface-mid" | "accent-mid" | "accent-cta";
  /** Heading alignment pattern for non-hero sections. */
  align: "left" | "center" | "mixed";
  /** Hero/about/gallery image width cap, % (100 = full). */
  imageWidth: number;
  variants: {
    services: string; pricing: string; gallery: string;
    testimonials: string; faq: string; about: string; products: string;
  };
  /** Middle-section reorder pattern (non-brief pages only). */
  orderPattern: number;
  /** Optional-section inclusion flavour (goal rules still win). */
  include: { gallery: boolean; pricing: boolean; cta: boolean };
}

const ARCHETYPE_NAMES: [string, Archetype["voice"]][] = [
  ["Editorial Split", "editorial"], ["Bold Banner", "bold"],
  ["Warm Welcome", "warm"], ["Gallery Grid", "playful"],
  ["Quiet Minimal", "elegant"], ["Story First", "warm"],
  ["Modern Cards", "direct"], ["Immersive Hero", "bold"],
  ["Classic Centre", "elegant"], ["Photo Mosaic", "playful"],
  ["Left Ledger", "direct"], ["Soft Studio", "warm"],
  ["Magazine", "editorial"], ["Full-Bleed", "bold"],
  ["Friendly Focus", "playful"], ["Tile Showcase", "direct"],
  ["Understated", "elegant"], ["Neighbourhood", "warm"],
  ["Sharp Commerce", "direct"], ["Cinematic", "elegant"],
  ["Open & Airy", "warm"], ["Collage", "playful"],
  ["Columnist", "editorial"], ["Boutique", "elegant"],
];
const RADIUS_CYCLE = [10, 4, 28, 18, 2, 24, 14, 6, 32, 20, 8, 40,
  12, 0, 36, 16, 4, 26, 6, 10, 30, 22, 2, 18];
const SPACING_CYCLE = [16, 28, 12, 20, 36, 16, 8, 32, 24, 16, 12, 28,
  20, 40, 14, 18, 36, 12, 6, 30, 24, 16, 20, 28];
const PANEL_CYCLE: Archetype["panel"][] = [
  "alternate", "none", "surface-mid", "accent-mid", "none", "alternate",
  "surface-mid", "accent-cta", "alternate", "none", "accent-mid", "surface-mid",
  "alternate", "none", "accent-cta", "surface-mid", "none", "alternate",
  "accent-mid", "none", "surface-mid", "alternate", "none", "accent-cta",
];
const ALIGN_CYCLE: Archetype["align"][] = [
  "left", "center", "center", "left", "left", "mixed",
  "left", "center", "center", "mixed", "left", "center",
  "mixed", "center", "center", "left", "left", "mixed",
  "left", "center", "center", "mixed", "left", "center",
];
const BUTTON_CYCLE: Archetype["buttonStyle"][] = [
  "solid", "ink", "solid", "accent", "ink", "solid",
  "accent", "solid", "ink", "solid", "solid", "accent",
  "ink", "accent", "solid", "ink", "solid", "accent",
  "ink", "solid", "accent", "solid", "ink", "solid",
];
const IMAGE_WIDTH_CYCLE = [100, 100, 88, 100, 76, 92, 100, 100, 84, 100, 72, 96,
  88, 100, 80, 100, 68, 94, 100, 100, 86, 100, 78, 90];
const VARIANT_CYCLES = {
  services: ["cards", "list", "grid"],
  pricing: ["grid", "cards", "list"],
  gallery: ["grid", "masonry", "list"],
  testimonials: ["quotes", "grid", "list"],
  faq: ["accordion", "open", "grid"],
  about: ["image-right", "image-left"],
  products: ["grid", "cards"],
} as const;

/**
 * 24 archetypes. Trait cycles use different periods/offsets so the
 * full composition (variants + radius + panels + spacing + align +
 * button + image width) does not repeat within any realistic run of
 * regenerations, and consecutive archetypes differ in most traits.
 */
export const ARCHETYPES: Archetype[] = ARCHETYPE_NAMES.map(([label, voice], i) => ({
  id: label.toLowerCase().replace(/[^a-z]+/g, "-"),
  label,
  voice,
  radius: RADIUS_CYCLE[i],
  buttonStyle: BUTTON_CYCLE[i],
  spacing: SPACING_CYCLE[i],
  panel: PANEL_CYCLE[i],
  align: ALIGN_CYCLE[i],
  imageWidth: IMAGE_WIDTH_CYCLE[i],
  variants: {
    services: VARIANT_CYCLES.services[i % 3],
    pricing: VARIANT_CYCLES.pricing[(i + 1) % 3],
    gallery: VARIANT_CYCLES.gallery[(i + 2) % 3],
    testimonials: VARIANT_CYCLES.testimonials[(i + 1) % 3],
    faq: VARIANT_CYCLES.faq[(i + 2) % 3],
    about: VARIANT_CYCLES.about[i % 2],
    products: VARIANT_CYCLES.products[(i + 1) % 2],
  },
  orderPattern: i % 6,
  include: {
    gallery: i % 5 !== 4,
    pricing: i % 4 !== 3,
    cta: i % 3 !== 2,
  },
}));

/** Hero layouts a tone may use — wide enough that 5 consecutive
 *  generations still get 5 different heroes, narrow enough that a
 *  premium brief never lands on a shouty grid (and vice versa). */
export const TONE_HERO_POOLS: Record<string, HeroLayout[]> = {
  premium: ["minimal", "split", "banner", "left", "center"],
  budget: ["grid", "center", "split", "banner", "left"],
  bold: ["banner", "grid", "split", "center", "left"],
  traditional: ["center", "split", "left", "banner", "minimal"],
  modern: ["minimal", "left", "split", "grid", "center", "banner"],
  friendly: ["center", "split", "banner", "grid", "left", "minimal"],
  neutral: ["split", "banner", "center", "grid", "left", "minimal"],
};

/* ---------------- theme pools ---------------- */
/** Tone-compatible theme pools (keys into PAGE_THEMES in
 *  generate.ts). Industry-preferred themes are merged in front of
 *  these by the caller; the pool is fixed per prompt so stratified
 *  stepping can guarantee distinct themes across regenerations. */
export const TONE_THEME_POOLS: Record<string, string[]> = {
  premium: ["dark", "royal", "rose", "burgundy", "plum", "charcoal", "ink", "navy", "forest"],
  budget: ["sunshine", "cream", "ocean", "amber", "mint", "sky", "peach", "matcha", "sand"],
  bold: ["dark", "terracotta", "sunshine", "coral", "charcoal", "royal", "amber", "ink"],
  traditional: ["cream", "terracotta", "rose", "sand", "burgundy", "forest", "peach", "matcha"],
  modern: ["minimal", "slate", "ocean", "navy", "sky", "teal", "ink", "lavender"],
  friendly: ["cream", "sunshine", "rose", "peach", "mint", "sky", "amber", "matcha", "coral"],
  neutral: ["cream", "ocean", "minimal", "terracotta", "rose", "slate", "forest",
    "amber", "navy", "mint", "plum", "teal", "sand", "sky"],
};

/* ---------------- font pairings ---------------- */
export const FONT_FAMILIES: Record<string, string> = {
  instrument: "sans", serif: "serif", display: "serif", rounded: "rounded",
  geometric: "sans", humanist: "sans", condensed: "condensed", mono: "mono",
  book: "serif", classic: "sans", editorial: "serif", slab: "serif",
  grotesk: "sans", avenir: "sans", open: "sans", lato: "sans",
  merriweather: "serif", oswald: "condensed",
};
export interface FontPairing { heading: string; body: string; mood: string }
export const FONT_PAIRINGS: FontPairing[] = [
  { heading: "display", body: "instrument", mood: "premium" },
  { heading: "serif", body: "humanist", mood: "premium" },
  { heading: "editorial", body: "open", mood: "premium" },
  { heading: "merriweather", body: "lato", mood: "traditional" },
  { heading: "book", body: "humanist", mood: "traditional" },
  { heading: "slab", body: "open", mood: "traditional" },
  { heading: "geometric", body: "instrument", mood: "modern" },
  { heading: "grotesk", body: "grotesk", mood: "modern" },
  { heading: "mono", body: "instrument", mood: "modern" },
  { heading: "avenir", body: "avenir", mood: "modern" },
  { heading: "instrument", body: "instrument", mood: "modern" },
  { heading: "rounded", body: "humanist", mood: "friendly" },
  { heading: "lato", body: "open", mood: "friendly" },
  { heading: "geometric", body: "humanist", mood: "friendly" },
  { heading: "condensed", body: "instrument", mood: "bold" },
  { heading: "oswald", body: "open", mood: "bold" },
  { heading: "geometric", body: "geometric", mood: "bold" },
  { heading: "classic", body: "classic", mood: "budget" },
  { heading: "rounded", body: "open", mood: "budget" },
  { heading: "humanist", body: "humanist", mood: "budget" },
  { heading: "serif", body: "instrument", mood: "elegant" },
  { heading: "display", body: "humanist", mood: "elegant" },
  { heading: "editorial", body: "lato", mood: "elegant" },
  { heading: "slab", body: "instrument", mood: "direct" },
];
export const TONE_FONT_MOODS: Record<string, string[]> = {
  premium: ["premium", "elegant"],
  budget: ["budget", "friendly"],
  bold: ["bold", "modern"],
  traditional: ["traditional", "elegant"],
  modern: ["modern", "direct"],
  friendly: ["friendly", "budget"],
  neutral: ["modern", "friendly", "elegant", "direct", "traditional"],
};

/* ---------------- copy banks ---------------- */
/** Per-industry hooks/benefits/details composed with the patterns
 *  below: 4 hooks x 8 headline patterns, 3 benefits x 8 sub
 *  patterns, 3 details x 6 about patterns — on top of each
 *  industry's own knowledge-base copy. Templates keep the
 *  {name}/{location}/{audience} slots generate.ts fills. */
interface IndustryCopySeed { hooks: string[]; benefits: string[]; details: string[] }
export const INDUSTRY_COPY_SEEDS: Record<string, IndustryCopySeed> = {
  salon: { hooks: ["great hair days", "a fresh new look", "a look that turns heads", "bridal-ready styling"],
    benefits: ["Senior stylists, honest advice before we pick up the scissors", "Walk in tired, walk out glowing", "Transparent package prices, no surprise add-ons"],
    details: ["our stylists train on the latest cuts and colour every season", "we remember your preferences from visit to visit", "hygiene is non-negotiable — fresh tools, fresh towels, every chair"] },
  clinic: { hooks: ["gentle, honest dental care", "a healthier smile", "treatment without the fear", "clear, gentle treatment"],
    benefits: ["We explain every option and cost before treatment begins", "Sterilised instruments and unhurried appointments", "Follow-up calls after every procedure"],
    details: ["our doctors believe an informed patient heals faster", "we keep digital records so your history is never lost", "children and seniors get extra time, never rushed slots"] },
  cafe: { hooks: ["slow mornings and honest coffee", "fresh bakes through the day", "your corner-table ritual", "coffee worth crossing town for"],
    benefits: ["Small-batch beans, roasted for flavour not shelf life", "Baked in-house every morning", "Fast Wi-Fi, plug points and no rush to leave"],
    details: ["we source beans from estates we have visited ourselves", "the menu changes with the season, not with trends", "regulars get their usual started when they walk in"] },
  restaurant: { hooks: ["food that tastes like home, only better", "a table worth booking", "recipes our family guards", "dinner plans, sorted"],
    benefits: ["Fresh ingredients from the morning market, daily", "Generous portions at honest prices", "Family seating and quick service at peak hours"],
    details: ["our chefs cook the way they were taught at home", "spice levels are adjusted to your table, not the kitchen's mood", "we would rather close a dish than serve it below standard"] },
  gym: { hooks: ["strength you can measure", "your first pull-up and beyond", "training that fits your life", "no-judgement fitness"],
    benefits: ["Coaches who track your progress every week", "Clean equipment, no waiting for racks at peak time", "Diet plans that use food you actually eat"],
    details: ["members stay because results are reviewed, not promised", "beginners get a proper foundation before heavy weights", "we cap batch sizes so coaches can actually coach"] },
  coaching: { hooks: ["concepts that finally click", "ranks built on basics", "small batches, big attention", "exam confidence, earned daily"],
    benefits: ["Weekly tests with honest feedback to parents", "Teachers who stay after class for doubts", "Study material written by our own faculty"],
    details: ["we track every student's weak chapters, not just marks", "parents get a progress call every month", "revision is scheduled before the exam panic starts"] },
  school: { hooks: ["a childhood full of curiosity", "learning beyond textbooks", "teachers who know every child", "strong foundations, happy kids"],
    benefits: ["Small classes and personal attention", "Sports, arts and academics in real balance", "Safe campus with transparent parent communication"],
    details: ["our teachers are trained to spot how each child learns", "reading is a daily habit here, not a period", "parents are partners, with open doors and honest updates"] },
  agency: { hooks: ["growth you can point to", "marketing that pays for itself", "a brand people remember", "leads, not just likes"],
    benefits: ["Strategy first, creatives second, reports always", "Senior people on your account, not interns", "Monthly reviews in plain language, no jargon"],
    details: ["we have grown brands in crowded categories before", "every campaign is tied to a number you care about", "we say no to work we cannot move the needle on"] },
  software: { hooks: ["work that runs itself", "software your team will actually use", "hours saved every week", "clarity for growing teams"],
    benefits: ["Set up in days, not months", "Support from people who built the product", "Pricing that stays predictable as you grow"],
    details: ["we built this after living the problem ourselves", "every feature earns its place or gets removed", "your data is exportable anytime — no lock-in games"] },
  trader: { hooks: ["wholesale prices, retail manners", "stock when you need it", "deals worth repeating", "supply without the chase"],
    benefits: ["Genuine stock with proper GST billing", "Same-day dispatch on confirmed orders", "Credit terms for regular buyers"],
    details: ["three generations of traders have trusted our word", "we quote once and honour it", "our godown is stocked before the season, not during it"] },
  grocery: { hooks: ["fresh stock, fair prices", "your monthly list, handled", "kirana warmth, supermarket range", "essentials without the queue"],
    benefits: ["Home delivery in the neighbourhood", "Monthly account for regular families", "Fresh vegetables every morning"],
    details: ["we know our regulars by name and by list", "prices are checked against the market every week", "if it is not fresh, it does not go on the shelf"] },
  realestate: { hooks: ["homes with clear titles", "plots that appreciate honestly", "your address, upgraded", "buying without the anxiety"],
    benefits: ["Verified documents shown before any advance", "Site visits arranged around your schedule", "Loan assistance from application to disbursal"],
    details: ["we only list properties we have walked ourselves", "legal checks are shared, not summarised away", "after-sale support continues past registration"] },
  wedding: { hooks: ["the day you imagined, delivered", "celebrations without the stress", "details guests still talk about", "your story, staged beautifully"],
    benefits: ["One team for decor, food, photo and flow", "Transparent packages, no last-week surprises", "A coordinator with you from muhurtham to vidaai"],
    details: ["we plan backwards from your rituals, not our checklist", "vendors are people we have worked with for years", "backup plans exist for weather, power and traffic"] },
  photography: { hooks: ["moments kept forever", "photos that feel like the day", "stories told in frames", "portraits with soul"],
    benefits: ["Edited gallery delivered on the promised date", "Candid and traditional coverage in one team", "Albums printed to last generations"],
    details: ["we shoot quietly and let moments happen", "backup cameras and cards on every assignment", "you meet the actual photographer before booking"] },
  repair: { hooks: ["fixed right, first time", "same-day repairs, honest quotes", "technicians you can trust at home", "appliances back to life"],
    benefits: ["Estimate approved by you before work begins", "Genuine spares with warranty on the job", "Service history maintained for every visit"],
    details: ["our technicians are background-verified and trained", "old parts are returned to you, always", "if a repair is not worth it, we will tell you"] },
  automobile: { hooks: ["your car, cared for properly", "service without the upsell", "back on the road, sooner", "workshop honesty, finally"],
    benefits: ["Estimate on WhatsApp before we start", "Old parts returned, job card shared", "Pickup and drop within the city"],
    details: ["master technicians, not trial-and-error mechanics", "we service all major brands with OEM-grade parts", "your service record is maintained digitally"] },
  hotel: { hooks: ["a stay that recharges you", "hospitality with a local heart", "rooms you will sleep well in", "your home in a new city"],
    benefits: ["Spotless rooms and honest photos", "Breakfast worth waking up for", "Staff who help you plan the day"],
    details: ["we are family-run and it shows in the details", "local recommendations come from people who live here", "check-in takes minutes, not forms"] },
  jewellery: { hooks: ["gold your family will inherit", "designs for every celebration", "trust measured in generations", "sparkle, certified"],
    benefits: ["BIS-hallmarked gold, transparent making charges", "Old gold exchange at full value", "Custom designs from your reference photos"],
    details: ["our family has served this city for decades", "every piece is weighed and billed in front of you", "bridal sets are planned around your budget honestly"] },
  boutique: { hooks: ["outfits that turn heads", "fits made for real bodies", "new drops every week", "style without the mall prices"],
    benefits: ["Alterations done in-house, quickly", "Honest advice on what suits you", "Festive and everyday collections year-round"],
    details: ["we curate pieces we would wear ourselves", "sizes are stocked for real customers, not mannequins", "regulars hear about new arrivals first"] },
  construction: { hooks: ["homes built to be inherited", "interiors that fit your life", "construction without the chaos", "spaces finished on schedule"],
    benefits: ["Written estimates with material brands named", "Weekly photo updates from site", "Stage-wise payments linked to progress"],
    details: ["our engineers supervise, not just our sales team", "we hand over with warranties in writing", "designs are drawn around how your family lives"] },
  finance: { hooks: ["numbers, finally clear", "compliance without the panic", "advice that saves more than it costs", "your finance team, extended"],
    benefits: ["Filings done before deadlines, every time", "Plain-language explanations of every notice", "Fixed monthly plans for growing businesses"],
    details: ["we have guided businesses through audits calmly", "your books are reviewed monthly, not yearly", "we flag problems while they are still small"] },
  generic: { hooks: ["work done properly", "service you can recommend", "honest prices, clear timelines", "a team that picks up the phone"],
    benefits: ["Clear quotes before we begin", "Updates on WhatsApp at every step", "Support after the job, not just during it"],
    details: ["repeat customers are our main source of work", "we would rather under-promise and over-deliver", "the owner is reachable, not hidden behind a desk"] },
};

const HEADLINE_PATTERNS = [
  "{name} — {hook}{location}",
  "{Hook} at {name}",
  "Looking for {hook}? {name} is ready",
  "{name}: {hook}, without the fuss",
  "{Hook} for {audience}{location}",
  "Why {audience} choose {name}",
  "{name} brings you {hook}",
  "{Hook}, done properly — {name}",
  "{name}{location}: {hook}",
  "Start with {hook} at {name}",
];
const SUB_PATTERNS = [
  "{Benefit}. Clear pricing, easy booking, and work we stand behind.",
  "{Benefit} — for {audience}{location} who expect better.",
  "At {name}, {benefitLower}. Enquire in a minute; we respond within working hours.",
  "{Benefit}. Transparent quotes before we begin, no hidden charges — ever.",
  "Built on repeat customers{location}: {benefitLower}.",
  "{Benefit}. Tell us what you need and we will confirm price and next steps first.",
  "{name} for {audience}: {benefitLower}, start to finish.",
  "{Benefit}. That is the whole pitch — the rest is proof.",
];
const ABOUT_PATTERNS = [
  "{name} exists for one reason: {detail}. Everything else — pricing, timings, follow-up — is built around that.",
  "Serving {audience}{location}, {name} grew by word of mouth because {detail}.",
  "When you choose {name}, you deal with people who care: {detail}.",
  "At {name}, {detail}. That accountability shows in every job we take.",
  "{name} started small and stayed personal — {detail}, even as we grew.",
  "Ask our regulars why they stay and you will hear the same thing: {detail}.",
];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Compositional extra copy for an industry (templates with slots). */
export function extraCopy(industry: string): {
  headlines: string[]; subs: string[]; abouts: string[];
} {
  const seed = INDUSTRY_COPY_SEEDS[industry] ?? INDUSTRY_COPY_SEEDS.generic;
  const headlines = HEADLINE_PATTERNS.flatMap((p) =>
    seed.hooks.map((hook) => p
      .replace("{hook}", hook).replace("{Hook}", cap(hook))));
  const subs = SUB_PATTERNS.flatMap((p) =>
    seed.benefits.map((b) => p
      .replace("{Benefit}", cap(b)).replace("{benefitLower}", lowerFirst(b))));
  const abouts = ABOUT_PATTERNS.flatMap((p) =>
    seed.details.map((d) => p.replace("{detail}", d)));
  return { headlines, subs, abouts };
}

/** CTA labels per goal (industry CTAs are merged in front). */
export const GOAL_CTA_BANK: Record<GoalKey, string[]> = {
  booking: ["Book now", "Reserve your slot", "Book an appointment", "Check availability",
    "Pick a time", "Book a visit", "Reserve now", "Schedule a visit"],
  sales: ["See prices & order", "Shop now", "View pricing", "Order online",
    "Browse the range", "See today's offers", "Get the price list", "Start shopping"],
  leads: ["Get a free quote", "Send an enquiry", "Request a callback", "Ask us anything",
    "Get details", "Talk to our team", "Start the conversation", "Enquire now"],
  calls: ["Call / WhatsApp us", "Call now", "Chat on WhatsApp", "Talk to us",
    "Call for details", "Message us", "Reach us fast", "Call the team"],
  visit: ["Plan your visit", "Get directions", "Visit us today", "Find us here",
    "Drop by", "See us in person", "Walk in today", "Visit the store"],
};

export const SECTION_HEADING_BANK: Record<string, string[]> = {
  services: ["What we offer", "Our services", "Services & prices", "Everything under one roof",
    "How we can help", "The full list", "Popular services", "What we do best"],
  pricing: ["Transparent pricing", "Pricing", "Plans & prices", "Honest prices, no surprises",
    "What it costs", "Simple pricing", "Price list", "Packages & pricing"],
  gallery: ["A look inside", "Gallery", "Recent work", "See it for yourself",
    "Inside {name}", "Moments & spaces", "Photo tour", "Take a look around"],
  testimonials: ["What customers say", "Loved by our customers", "Real reviews", "Word of mouth",
    "Customer stories", "Why people return", "Rated by regulars", "Kind words"],
  faq: ["Common questions", "FAQs", "Good to know", "Questions, answered",
    "Before you ask", "Helpful answers", "Everything else", "Quick answers"],
  products: ["Popular picks", "Our products", "Best sellers", "Shop favourites",
    "On the shelves", "Customer favourites", "The range", "Featured products"],
  contact: ["Visit us", "Contact & timings", "Find us here", "Get in touch",
    "Talk to {name}", "Hours & location", "Reach us", "Say hello"],
};
export const CTA_HEADING_BANK = [
  "Ready when you are", "Let's get started", "Your next step is easy",
  "Still thinking it over?", "One message is all it takes",
  "We would love to hear from you", "Start today, thank yourself later",
  "Questions first? Ask away", "Your move — we are ready", "Begin with a hello",
];
export const EYEBROW_BANK = [
  "{variant}", "{variant}{location}", "Welcome to {name}",
  "{name}{location}", "Now serving {audience}", "Trusted{location}",
  "{variant} · {name}", "Made for {audience}",
];
export const FORM_HEADING_BANK = [
  "Send an enquiry", "Get a callback", "Tell us what you need",
  "Start here", "Ask {name}", "Request details",
];
export type { ToneKey };

/** Industry-adjacent theme extras: widen each industry's 3 preferred
 *  themes to an 8-theme pool that still suits the business, so
 *  neutral-tone prompts vary widely without landing on a clashing
 *  palette (a sky-blue salon, a blush gym). */
export const INDUSTRY_THEME_EXTRAS: Record<string, string[]> = {
  salon: ["burgundy", "plum", "peach", "sand", "charcoal"],
  clinic: ["sky", "teal", "mint", "navy", "sand"],
  cafe: ["forest", "matcha", "amber", "sand", "burgundy"],
  restaurant: ["burgundy", "forest", "amber", "charcoal", "sand"],
  gym: ["charcoal", "ink", "coral", "forest", "navy"],
  coaching: ["navy", "sky", "mint", "amber", "teal"],
  school: ["sky", "mint", "peach", "amber", "forest"],
  agency: ["ink", "charcoal", "navy", "plum", "teal"],
  software: ["ink", "navy", "teal", "charcoal", "sky"],
  trader: ["forest", "amber", "sand", "navy", "matcha"],
  grocery: ["forest", "matcha", "mint", "amber", "peach"],
  realestate: ["navy", "sand", "forest", "charcoal", "teal"],
  wedding: ["burgundy", "plum", "peach", "sand", "forest"],
  photography: ["charcoal", "ink", "sand", "burgundy", "navy"],
  repair: ["navy", "teal", "amber", "charcoal", "sky"],
  automobile: ["charcoal", "ink", "navy", "coral", "forest"],
  hotel: ["teal", "sand", "forest", "burgundy", "sky"],
  jewellery: ["burgundy", "plum", "charcoal", "forest", "sand"],
  boutique: ["plum", "peach", "burgundy", "sand", "mint"],
  construction: ["sand", "forest", "navy", "amber", "charcoal"],
  finance: ["navy", "forest", "teal", "sand", "charcoal"],
  generic: ["forest", "amber", "navy", "mint", "teal"],
};
/** Extra heading fonts per industry (pairings pool for neutral tone). */
export const INDUSTRY_FONT_EXTRAS: Record<string, string[]> = {
  salon: ["editorial", "lato", "avenir"],
  clinic: ["open", "lato", "avenir"],
  cafe: ["slab", "merriweather", "lato"],
  restaurant: ["editorial", "merriweather", "slab"],
  gym: ["oswald", "grotesk", "avenir"],
  coaching: ["lato", "open", "avenir"],
  school: ["lato", "open", "avenir"],
  agency: ["grotesk", "editorial", "avenir"],
  software: ["grotesk", "open", "avenir"],
  trader: ["slab", "lato", "open"],
  grocery: ["lato", "open", "slab"],
  realestate: ["editorial", "avenir", "merriweather"],
  wedding: ["editorial", "merriweather", "lato"],
  photography: ["editorial", "grotesk", "avenir"],
  repair: ["oswald", "grotesk", "open"],
  automobile: ["oswald", "grotesk", "avenir"],
  hotel: ["editorial", "merriweather", "lato"],
  jewellery: ["editorial", "merriweather", "avenir"],
  boutique: ["editorial", "lato", "avenir"],
  construction: ["oswald", "slab", "grotesk"],
  finance: ["merriweather", "open", "avenir"],
  generic: ["lato", "open", "avenir"],
};
