/**
 * Urbis generation engine — prompt -> page/form/module/workflow drafts.
 * Deterministic own engine (zero external AI calls): the prompt is
 * analysed for industry, variant, goal, tone, location, audience and
 * named services/prices, then composed from the knowledge base with a
 * seeded PRNG. Each generation varies by seed (explicit seed =
 * reproducible; default = fresh nonce + rotation counter) — layout
 * archetype, theme shade, font pairing, copy and section variants
 * rotate while brief specifics (section order, menu, buttons,
 * palette family) are preserved. Repeating a prompt must not return
 * an identical, hardcoded-looking site.
 */
import {
  INDUSTRIES, FORM_PURPOSES, CITIES, getIndustry, detectIndustryKey, detectVariant,
  industryKeywords, inferDietary, findForeignIndustryTerms,
  unsplash, type GoalKey, type ToneKey, type IndustryKB, type FormFieldDef,
  type DietaryTag,
} from "./knowledge.ts";
export type { DietaryTag };
import { headlineCoherence, copyGibberish } from "./validate-site.ts";
import { WORKFLOW_TRIGGERS } from "../integration/events-core.ts";
import {
  extractBriefSpec, stripBracketPlaceholders, FLOW_RANK,
  type BriefSpec, type BriefFlowKey,
} from "./brief-spec.ts";
export type { BriefSpec };
export type { GoalKey, ToneKey };
import {
  ARCHETYPES, TONE_HERO_POOLS, TONE_THEME_POOLS, FONT_PAIRINGS,
  TONE_FONT_MOODS, extraCopy, GOAL_CTA_BANK, SECTION_HEADING_BANK,
  CTA_HEADING_BANK, EYEBROW_BANK, FORM_HEADING_BANK,
  stratifiedIndex, stratifiedPick, INDUSTRY_THEME_EXTRAS,
  INDUSTRY_FONT_EXTRAS, type Archetype,
} from "./variety.ts";
export { ARCHETYPES, FONT_PAIRINGS } from "./variety.ts";

export interface PageBlock { id: string; type: string; [k: string]: unknown }
let seq = 0;
export const blockId = () => `b${Date.now().toString(36)}${(seq++).toString(36)}`;
export const BLOCK_TYPES = ["hero","about","services","pricing","gallery","testimonials","faq","contact","form","products","cta","whatsapp","footer"] as const;
/**
 * Functional integration block types, emitted with these exact type
 * strings when a brief requests the flow (see brief-spec flows).
 * Legacy names map onto them — testimonials -> reviews, whatsapp ->
 * whatsapp-cta, contact -> location, form(purpose) -> enquiry /
 * newsletter, services(menu) -> live-menu — and gallery already had
 * the exact name, so it is reused as-is. Kept separate from
 * BLOCK_TYPES (the page-builder's add-section list) until the
 * renderer/builder know the new types.
 */
export const FUNCTIONAL_BLOCK_TYPES = [
  "live-menu", "order", "reservation", "enquiry", "catering",
  "support", "reviews-submit", "newsletter", "whatsapp-cta",
  "location", "gallery", "reviews",
  // Embed-palette additions (Dec 22): a working carousel, quote and
  // appointment requests (real CRM-lead submits via the enquiry flow,
  // distinct types so they never dedupe against an enquiry block),
  // and a custom-module list (page items, optionally referencing a
  // custom module by slug/name).
  "carousel", "quote", "appointment", "custom-list",
] as const;
export const BLOCK_TYPE_ALIASES: Record<string, string> = {
  testimonials: "reviews", whatsapp: "whatsapp-cta",
  contact: "location", services: "live-menu",
};

/* ---------------- section style variety (align / bg / cards) ----------------
 * One definition of what a section's style fields mean, shared by the
 * public renderer, draft preview and editor canvas. Before this each
 * renderer honoured a different subset (public: text-align + surface/
 * accent only; preview: neither), so alignment "did not work" and
 * every section looked standard. Fields on the block:
 *   align:     "left" | "center" | "right"
 *   bg:        "none" | "surface" | "accent" | "primary" | "gradient"
 *   cardStyle: "elevated" | "flat" | "outline" | "tinted" | "bold"
 *   variant:   per-type layout (see BLOCK_VARIANTS; "carousel" is a
 *              real variant for gallery/testimonials/reviews/services/
 *              pricing/products/custom-list, not just a block type)
 */
export const SECTION_ALIGNS = ["left", "center", "right"] as const;
export type SectionAlign = (typeof SECTION_ALIGNS)[number];
export const SECTION_BGS = ["none", "surface", "accent", "primary", "gradient"] as const;
export type SectionBg = (typeof SECTION_BGS)[number];
export const SECTION_CARD_STYLES =
  ["elevated", "flat", "outline", "tinted", "bold"] as const;
export type SectionCardStyle = (typeof SECTION_CARD_STYLES)[number];

export const SECTION_BG_LABELS: Record<SectionBg, string> = {
  none: "No background", surface: "Card panel", accent: "Accent panel",
  primary: "Brand panel", gradient: "Gradient panel",
};
export const SECTION_CARD_LABELS: Record<SectionCardStyle, string> = {
  elevated: "Elevated cards", flat: "Flat cards", outline: "Outline cards",
  tinted: "Tinted cards", bold: "Brand cards",
};

/** Layout variants each block type can actually render. The builder's
 *  Style picker and both renderers should read this, not local copies. */
export const BLOCK_VARIANTS: Record<string, string[]> = {
  hero: ["center", "left", "split", "banner", "minimal", "grid"],
  about: ["image-right", "image-left", "text"],
  services: ["cards", "list", "grid", "carousel"],
  pricing: ["grid", "cards", "list", "carousel"],
  products: ["grid", "cards", "list", "carousel"],
  gallery: ["grid", "masonry", "list", "carousel"],
  testimonials: ["quotes", "grid", "list", "carousel"],
  reviews: ["quotes", "grid", "list", "carousel"],
  faq: ["accordion", "open", "grid"],
  carousel: ["photos", "quotes", "cards"],
  "custom-list": ["cards", "list", "grid", "carousel"],
  "live-menu": ["list", "cards", "grid"],
  order: ["cart", "list", "cards"],
  quote: ["card", "split"],
  appointment: ["card", "split"],
  enquiry: ["card", "split"],
  form: ["card", "split"],
};
export const blockVariant = (block: PageBlock, fallback = ""): string => {
  const v = typeof block.variant === "string" ? block.variant : "";
  const allowed = BLOCK_VARIANTS[block.type];
  return allowed?.includes(v) ? v : fallback || allowed?.[0] || "";
};

export interface SectionThemeTokens {
  bg: string; surface: string; text: string; muted: string;
  primary: string; accent: string; button?: string; buttonText?: string;
  radius?: number; headingFont?: string;
}
export interface SectionStyle {
  align: SectionAlign; bg: SectionBg; card: SectionCardStyle;
  /** Wrapper classes: alignment that reaches headings, copy and
   *  action rows — while form labels/inputs stay left-aligned. */
  className: string;
  /** Wrapper inline style (panel background + readable text colour). */
  style: Record<string, string | number>;
  headingClassName: string;
  /** Constrain-and-align class for a max-width content column. */
  columnClassName: string;
  /** Apply to each card in the section (class + style together). */
  cardClassName: string;
  cardStyle: Record<string, string | number>;
  /** True when the panel is dark/brand: muted copy needs lightening. */
  onDark: boolean;
}
const ALIGN_CLASS: Record<SectionAlign, string> = {
  left: "text-left [&_h2]:text-left [&_.yb-actions]:justify-start",
  center: "text-center [&_h2]:text-center [&_.yb-actions]:justify-center [&_p]:mx-auto",
  right: "text-right [&_h2]:text-right [&_.yb-actions]:justify-end [&_p]:ml-auto",
};
export function sectionStyleFor(
  block: PageBlock, theme: SectionThemeTokens,
): SectionStyle {
  const align: SectionAlign = SECTION_ALIGNS.includes(block.align as SectionAlign)
    ? (block.align as SectionAlign) : "left";
  const bg: SectionBg = SECTION_BGS.includes(block.bg as SectionBg)
    ? (block.bg as SectionBg) : "none";
  const card: SectionCardStyle =
    SECTION_CARD_STYLES.includes(block.cardStyle as SectionCardStyle)
      ? (block.cardStyle as SectionCardStyle) : "elevated";
  const onDark = bg === "primary" || bg === "gradient";
  const style: Record<string, string | number> =
    bg === "surface" ? { background: theme.surface }
    : bg === "accent" ? { background: theme.accent }
    : bg === "primary" ? { background: theme.primary, color: theme.accent }
    : bg === "gradient" ? {
        background: `linear-gradient(135deg, ${theme.primary}, ${theme.accent})`,
        color: theme.accent,
      }
    : {};
  const cardStyle: Record<string, string | number> =
    card === "flat" ? { background: theme.surface }
    : card === "outline" ? {
        background: "transparent", border: `1.5px solid ${theme.primary}55`,
      }
    : card === "tinted" ? { background: theme.accent }
    : card === "bold" ? { background: theme.primary, color: theme.accent }
    : { background: theme.surface };
  return {
    align, bg, card, onDark, style, cardStyle,
    className: `${ALIGN_CLASS[align]} [&_form]:text-left [&_label]:text-left` +
      (bg !== "none" ? " rounded-3xl p-5 sm:p-8" : ""),
    headingClassName: align === "center" ? "text-center"
      : align === "right" ? "text-right" : "text-left",
    columnClassName: align === "center" ? "mx-auto" : align === "right" ? "ml-auto" : "",
    cardClassName: "rounded-3xl p-5" +
      (card === "elevated" ? " shadow-sm" : card === "bold" ? " shadow" : ""),
  };
}

/* ---------------- carousel data shape ----------------
 * A carousel block (or a "carousel" variant of gallery/testimonials/
 * services/…) carries ONE of:
 *   slides: [{ image?, title?, text?, quote?, name?, role?, price?,
 *              href?, cta?, sample? }]
 *   images: string[] (+ alts: string[])          — gallery shape
 *   items:  [{ quote, name } | { name, desc, price, image }] — reviews/
 *           services shape
 * carouselSlidesFor normalises all three so public, preview and canvas
 * render identical slides. autoplay: boolean (default true when >1
 * slide), autoplayMs: number (clamped 2.5s–12s), loop: boolean.
 */
export interface CarouselSlide {
  image: string; title: string; text: string; quote: string;
  name: string; role: string; price: number | null;
  href: string; cta: string; sample: boolean;
}
const slideStr = (v: unknown) => (typeof v === "string" ? v.trim() : "");
export function carouselSlidesFor(block: PageBlock): CarouselSlide[] {
  const recs = (v: unknown): Record<string, unknown>[] =>
    Array.isArray(v)
      ? v.filter((x): x is Record<string, unknown> =>
          !!x && typeof x === "object") : [];
  const mk = (o: Partial<CarouselSlide>): CarouselSlide => ({
    image: "", title: "", text: "", quote: "", name: "", role: "",
    price: null, href: "", cta: "", sample: false, ...o,
  });
  const slides = recs(block.slides).map((s) => mk({
    image: slideStr(s.image) || slideStr(s.src),
    title: slideStr(s.title) || slideStr(s.heading),
    text: slideStr(s.text) || slideStr(s.desc) || slideStr(s.description),
    quote: slideStr(s.quote), name: slideStr(s.name) || slideStr(s.author),
    role: slideStr(s.role),
    price: Number.isFinite(Number(s.price)) && s.price !== undefined && s.price !== ""
      ? Number(s.price) : null,
    href: slideStr(s.href) || slideStr(s.url), cta: slideStr(s.cta),
    sample: s.sample === true,
  })).filter((s) => s.image || s.title || s.text || s.quote);
  if (slides.length) return slides;
  const images = Array.isArray(block.images)
    ? block.images.filter((x): x is string => typeof x === "string" && !!x.trim())
    : [];
  if (images.length) {
    const alts = Array.isArray(block.alts) ? block.alts : [];
    return images.map((image, i) => mk({
      image, title: slideStr(alts[i]),
    }));
  }
  return recs(block.items).map((it) => mk({
    image: slideStr(it.image),
    title: slideStr(it.name) && !slideStr(it.quote) ? slideStr(it.name) : "",
    text: slideStr(it.desc) || slideStr(it.description),
    quote: slideStr(it.quote) || (slideStr(it.text) && slideStr(it.name) ? slideStr(it.text) : ""),
    name: slideStr(it.quote) || slideStr(it.text) ? slideStr(it.name) || slideStr(it.author) : "",
    role: slideStr(it.role),
    price: Number.isFinite(Number(it.price)) && it.price !== undefined && it.price !== ""
      ? Number(it.price) : null,
    sample: it.sample === true,
  })).filter((s) => s.image || s.title || s.text || s.quote);
}
export const nextCarouselIndex = (
  index: number, delta: number, count: number, loop = true,
): number => {
  if (count <= 0) return 0;
  const next = index + delta;
  return loop ? ((next % count) + count) % count
    : Math.min(count - 1, Math.max(0, next));
};
export const carouselAutoplayMs = (block: PageBlock): number => {
  if (block.autoplay === false) return 0;
  const ms = Number(block.autoplayMs);
  return Number.isFinite(ms) && ms > 0
    ? Math.min(12000, Math.max(2500, Math.round(ms))) : 5000;
};

/* ---------------- embed-apps block palette (catalogue) ----------------
 * Every section a blank page can add, grouped the way Wix/Youform
 * group theirs. Each entry creates a REAL wired block via
 * createPaletteBlock: app embeds reference the owning app's records
 * (formSlug, live inventory, approved reviews…) or submit into it
 * (CRM lead, Desk ticket, Campaigns subscriber…); content blocks
 * carry editable starter copy, sample-labelled where invented.
 * Nothing here is a dead placeholder: if a block needs a setup step
 * (WhatsApp number, products in Inventory) the entry says so in
 * `needsSetup` and the block degrades honestly until then.
 */
export type PaletteGroup = "Embed an app" | "Sell & book" | "Content" | "Media & style";
export interface PaletteEntry {
  key: string; label: string; group: PaletteGroup;
  /** Owning YourBizz app, or "Pages" for plain content. */
  app: string;
  description: string;
  /** Block type createPaletteBlock emits. */
  blockType: string;
  wiring: "live-data" | "submit" | "link" | "content";
  needsSetup?: string;
}
export const BLOCK_PALETTE: PaletteEntry[] = [
  // Embed an app — the blank-page gap ram hit.
  { key: "form", label: "Form (Forms app)", group: "Embed an app", app: "Forms",
    description: "Embed one of your Forms; submissions land in Forms + CRM. Works as a built-in enquiry form until you connect a form.",
    blockType: "form", wiring: "submit" },
  { key: "enquiry", label: "Enquiry → CRM lead", group: "Embed an app", app: "CRM",
    description: "Enquiry form whose submissions become CRM leads with email notification.",
    blockType: "enquiry", wiring: "submit" },
  { key: "quote", label: "Quote request", group: "Embed an app", app: "CRM",
    description: "Request-a-quote form (service, budget, date) → CRM lead you can price and reply to.",
    blockType: "quote", wiring: "submit" },
  { key: "appointment", label: "Book an appointment", group: "Embed an app", app: "CRM",
    description: "Calendar/appointment request (service, date, time) → CRM lead; you confirm the slot.",
    blockType: "appointment", wiring: "submit" },
  { key: "support", label: "Support tickets (Desk)", group: "Embed an app", app: "Desk",
    description: "Raise a support ticket + track it; published Desk help articles show above the form.",
    blockType: "support", wiring: "submit" },
  { key: "newsletter", label: "Newsletter signup", group: "Embed an app", app: "Campaigns",
    description: "Email signup into the same audience Campaigns sends to.",
    blockType: "newsletter", wiring: "submit" },
  { key: "reviews", label: "Customer reviews", group: "Embed an app", app: "Reviews",
    description: "Approved reviews appear automatically; nothing to type or copy.",
    blockType: "reviews", wiring: "live-data",
    needsSetup: "Shows once you approve a review in Reviews." },
  { key: "reviews-submit", label: "Leave a review", group: "Embed an app", app: "Reviews",
    description: "Star-rating review form, held for your approval before publishing.",
    blockType: "reviews-submit", wiring: "submit" },
  { key: "whatsapp", label: "WhatsApp chat button", group: "Embed an app", app: "WhatsApp",
    description: "Click-to-chat section + floating WhatsApp button.",
    blockType: "whatsapp-cta", wiring: "link",
    needsSetup: "Add your WhatsApp number in the section settings." },
  { key: "custom-list", label: "Custom module list", group: "Embed an app", app: "Custom modules",
    description: "A list for a custom module (classes, listings, team, offers…) as cards, list, grid or carousel.",
    blockType: "custom-list", wiring: "content" },
  // Sell & book — live inventory / orders / reservations.
  { key: "live-menu", label: "Live menu (Inventory)", group: "Sell & book", app: "Inventory",
    description: "Menu read live from Inventory — prices, photos and sold-out update themselves.",
    blockType: "live-menu", wiring: "live-data",
    needsSetup: "Add products in Inventory; they appear here." },
  { key: "order", label: "Order online (cart)", group: "Sell & book", app: "Orders",
    description: "Cart + checkout bound to Inventory and Orders.",
    blockType: "order", wiring: "submit",
    needsSetup: "Needs products in Inventory (pair with Live menu)." },
  { key: "products", label: "Products (Inventory)", group: "Sell & book", app: "Inventory",
    description: "Live product cards with prices from Inventory.",
    blockType: "products", wiring: "live-data",
    needsSetup: "Add products in Inventory; they appear here." },
  { key: "reservation", label: "Table reservation", group: "Sell & book", app: "Reservations",
    description: "Reserve a table with date, time and party size; confirmation by phone/WhatsApp.",
    blockType: "reservation", wiring: "submit" },
  { key: "catering", label: "Catering / custom orders", group: "Sell & book", app: "CRM",
    description: "Event/catering quote request with date, guests and photo upload → CRM lead.",
    blockType: "catering", wiring: "submit" },
  { key: "pricing", label: "Pricing plans", group: "Sell & book", app: "Pages",
    description: "Price plans as cards, list, grid or carousel — edit names, prices and features.",
    blockType: "pricing", wiring: "content" },
  { key: "services", label: "Services & prices", group: "Sell & book", app: "Pages",
    description: "What you offer, with prices — cards, list, grid or carousel.",
    blockType: "services", wiring: "content" },
  // Content.
  { key: "hero", label: "Hero banner", group: "Content", app: "Pages",
    description: "Headline, sub-heading, photo and buttons — six layouts.",
    blockType: "hero", wiring: "content" },
  { key: "about", label: "About / our story", group: "Content", app: "Pages",
    description: "Your story with a photo, left or right.",
    blockType: "about", wiring: "content" },
  { key: "faq", label: "FAQ", group: "Content", app: "Pages",
    description: "Questions and answers — accordion, open or grid.",
    blockType: "faq", wiring: "content" },
  { key: "testimonials", label: "Testimonials (typed)", group: "Content", app: "Pages",
    description: "Quotes you type in, sample-labelled until replaced — or use Customer reviews for approved ones.",
    blockType: "testimonials", wiring: "content" },
  { key: "location", label: "Location, hours & map", group: "Content", app: "Pages",
    description: "Address, opening hours, phone and a live map with directions.",
    blockType: "location", wiring: "content" },
  { key: "contact", label: "Contact + form", group: "Content", app: "Pages",
    description: "Contact details beside an enquiry form (and optional newsletter).",
    blockType: "contact", wiring: "submit" },
  { key: "cta", label: "Call to action", group: "Content", app: "Pages",
    description: "A bold banner with one clear button.",
    blockType: "cta", wiring: "link" },
  { key: "footer", label: "Footer", group: "Content", app: "Pages",
    description: "Site links, socials and copyright.",
    blockType: "footer", wiring: "content" },
  // Media & style.
  { key: "carousel", label: "Carousel / slider", group: "Media & style", app: "Pages",
    description: "Auto-playing slider with arrows, dots, swipe and keyboard — photos, quotes or cards.",
    blockType: "carousel", wiring: "content" },
  { key: "gallery", label: "Photo gallery", group: "Media & style", app: "Pages",
    description: "Your photos as grid, masonry, list or carousel.",
    blockType: "gallery", wiring: "content",
    needsSetup: "Add photo URLs in the section settings." },
];
export const paletteEntry = (key: string): PaletteEntry | null =>
  BLOCK_PALETTE.find((e) => e.key === key) ?? null;

export interface PaletteBlockOptions {
  businessName?: string; phone?: string; email?: string;
  /** Connect the form block to this Forms record immediately. */
  formSlug?: string;
  /** Custom-module name/slug the custom-list references. */
  moduleName?: string; moduleSlug?: string;
  align?: SectionAlign; bg?: SectionBg; cardStyle?: SectionCardStyle;
  variant?: string;
}
const paletteField = (key: string, label: string, type: string,
  required: boolean, extra: Record<string, unknown> = {}) =>
  ({ id: key, key, label, type, required, ...extra });

/** Create the real, wired block for a palette entry (null = unknown key). */
export function createPaletteBlock(
  key: string, opts: PaletteBlockOptions = {},
): PageBlock | null {
  const entry = paletteEntry(key);
  if (!entry) return null;
  const name = opts.businessName?.trim() || "us";
  const phone = opts.phone?.trim() ?? "";
  const base: PageBlock = { id: blockId(), type: entry.blockType,
    align: opts.align ?? "left",
    ...(opts.bg && opts.bg !== "none" ? { bg: opts.bg } : {}),
    ...(opts.cardStyle ? { cardStyle: opts.cardStyle } : {}),
    ...(opts.variant && BLOCK_VARIANTS[entry.blockType]?.includes(opts.variant)
      ? { variant: opts.variant } : {}) };
  const F = paletteField;
  switch (key) {
    case "form": return { ...base, heading: "Send an enquiry",
      sub: `Tell ${name} what you need — we reply within working hours.`,
      formSlug: opts.formSlug ?? "", purpose: "enquiry",
      bound: true, binding: opts.formSlug ? "forms" : "inline-enquiry",
      fields: opts.formSlug ? [] : [
        F("name", "Your name", "name", true),
        F("phone", "Phone / WhatsApp", "phone", true),
        F("email", "Email (optional)", "email", false),
        F("message", "What do you need?", "textarea", false)],
      cta: "Send enquiry" };
    case "enquiry": return { ...base, heading: "Send an enquiry",
      sub: `Questions for ${name}? Enquiries land straight in our CRM.`,
      binding: "crm-lead", purpose: "enquiry", bound: true, destination: "crm",
      fields: [F("name", "Your name", "name", true),
        F("phone", "Phone / WhatsApp", "phone", true),
        F("email", "Email (optional)", "email", false),
        F("subject", "Subject", "text", false),
        F("message", "Your message", "textarea", true)],
      showForm: true, cta: "Send enquiry" };
    case "quote": return { ...base, heading: "Request a quote",
      sub: `Tell ${name} what you need and your budget — we send an honest quote, no obligation.`,
      binding: "crm-lead", purpose: "quote", bound: true, destination: "crm",
      variant: base.variant ?? "card",
      fields: [F("name", "Your name", "name", true),
        F("phone", "Phone / WhatsApp", "phone", true),
        F("email", "Email (optional)", "email", false),
        F("service", "What do you need a quote for?", "text", true),
        F("budget", "Your budget (₹, optional)", "number", false),
        F("needed_by", "Needed by (optional)", "date", false),
        F("message", "Details", "textarea", true)],
      showForm: true, cta: "Request quote" };
    case "appointment": return { ...base, heading: "Book an appointment",
      sub: `Pick a service, date and time — ${name} confirms your slot by phone or WhatsApp.`,
      binding: "crm-lead", purpose: "appointment", bound: true, destination: "crm",
      variant: base.variant ?? "card",
      fields: [F("name", "Your name", "name", true),
        F("phone", "Phone / WhatsApp", "phone", true),
        F("email", "Email (optional)", "email", false),
        F("service", "Service / reason", "text", true),
        F("date", "Preferred date", "date", true),
        F("time", "Preferred time", "time", true),
        F("message", "Anything we should know? (optional)", "textarea", false)],
      showForm: true, cta: "Request appointment" };
    case "support": return { ...base, heading: "Support",
      sub: `Something not right? Raise a ticket with ${name} and track it to resolution.`,
      binding: "support-ticket", purpose: "support", bound: true, tracking: true,
      trackField: F("ticket_id", "Ticket ID / your phone", "text", false),
      fields: [F("name", "Your name", "name", true),
        F("phone", "Phone / WhatsApp", "phone", true),
        F("email", "Email (optional)", "email", false),
        F("issue", "Subject", "text", true),
        F("priority", "Priority", "dropdown", false,
          { options: ["low", "medium", "high", "urgent"] }),
        F("category", "Category", "dropdown", false,
          { options: ["Order issue", "Billing", "Quality", "Delivery", "Other"] }),
        F("message", "Describe the issue", "textarea", true)],
      cta: "Raise a ticket" };
    case "newsletter": return { ...base, heading: "Join our newsletter",
      sub: `Offers and updates from ${name} — once in a while, never spam.`,
      formSlug: "", purpose: "newsletter", bound: true, binding: "newsletter",
      fields: [F("name", "Your name", "name", false),
        F("email", "Email for our newsletter", "email", true),
        F("consent", "Email me updates and offers", "checkbox", true)],
      cta: "Subscribe" };
    case "reviews": return { ...base, heading: "What customers say",
      variant: base.variant ?? "quotes", source: "approved-reviews",
      binding: "reviews", live: true, items: [] };
    case "reviews-submit": return { ...base, heading: "Leave a review",
      sub: `Visited ${name}? Reviews appear after a quick approval.`,
      binding: "reviews", purpose: "review", bound: true, moderation: true,
      fields: [F("name", "Your name", "name", true),
        F("email", "Email (not published)", "email", false),
        F("stars", "Your rating", "rating", true,
          { options: ["5", "4", "3", "2", "1"] }),
        F("title", "Review title", "text", false),
        F("text", "Your review", "textarea", true)],
      cta: "Submit review" };
    case "whatsapp": return { ...base, heading: "Chat on WhatsApp",
      sub: `Fastest way to reach ${name} — tap to start a WhatsApp chat.`,
      label: "Chat on WhatsApp", buttonLabel: "Chat on WhatsApp",
      phone, message: `Hi ${name}, I have a question.`,
      href: phone ? `https://wa.me/${phone.replace(/\D/g, "")}` : "",
      floating: true, visible: true,
      ...(phone ? {} : { phonePlaceholder: true }) };
    case "custom-list": return { ...base,
      heading: opts.moduleName?.trim() || "Explore",
      sub: "Edit these items in the section settings, or point the section at your custom module.",
      variant: base.variant ?? "cards",
      source: "custom-module", binding: "custom-module",
      moduleName: opts.moduleName?.trim() ?? "",
      moduleSlug: opts.moduleSlug?.trim() ?? "",
      items: [
        { name: "First item", desc: "Describe this item — edit me in the section settings.", sample: true },
        { name: "Second item", desc: "Add a price, photo or link for each item.", sample: true },
        { name: "Third item", desc: "Switch this section to list, grid or carousel style anytime.", sample: true }] };
    case "live-menu": return { ...base, heading: "Our menu",
      sub: `Today's menu at ${name}, straight from inventory — sold-out items are badged.`,
      variant: base.variant ?? "list", source: "inventory",
      binding: "inventory", live: true, showPrices: true,
      showAvailability: true, categories: [], items: [],
      emptyState: "Our menu is being updated — please call or WhatsApp us for today's items." };
    case "order": return { ...base, heading: "Order online",
      sub: `Pick from the live menu, add to cart and check out — ${name} confirms right away.`,
      variant: base.variant ?? "cart", source: "inventory",
      binding: "orders", live: true, cart: true, checkout: true,
      fulfillment: ["pickup"], payment: ["upi", "cash"],
      fields: [F("name", "Your name", "name", true),
        F("phone", "Phone / WhatsApp", "phone", true),
        F("orderType", "Pickup or delivery?", "dropdown", true,
          { options: ["Pickup", "Delivery"] }),
        F("deliveryAddress", "Delivery address (if delivery)", "textarea", false),
        F("paymentMethod", "Payment", "dropdown", false,
          { options: ["UPI", "Card", "Cash"] }),
        F("notes", "Notes", "textarea", false)],
      items: [], emptyState: "Ordering opens once menu items are in inventory.",
      cta: "Place order", purpose: "order", bound: true };
    case "products": return { ...base, heading: "Popular picks",
      variant: base.variant ?? "grid", source: "inventory",
      binding: "inventory", live: true, items: [] };
    case "reservation": return { ...base, heading: "Reserve a table",
      sub: `Book your table at ${name} — tell us when and how many, we confirm shortly.`,
      binding: "reservations", purpose: "reservation", bound: true,
      fields: [F("name", "Your name", "name", true),
        F("phone", "Phone / WhatsApp", "phone", true),
        F("date", "Date", "date", true),
        F("time", "Time", "time", true),
        F("partySize", "Guests", "number", true),
        F("notes", "Occasion / seating preference", "textarea", false)],
      confirmation: "We confirm every reservation by phone or WhatsApp.",
      cta: "Reserve a table" };
    case "catering": return { ...base, heading: "Catering & custom orders",
      sub: `Parties and office lunches — tell ${name} the date and headcount, we quote honestly.`,
      binding: "crm-lead", purpose: "catering", bound: true, destination: "crm",
      fields: [F("name", "Your name", "name", true),
        F("phone", "Phone / WhatsApp", "phone", true),
        F("email", "Email (optional)", "email", false),
        F("eventType", "Event type", "dropdown", false,
          { options: ["Birthday", "Wedding", "Office / corporate", "House party", "Other"] }),
        F("eventDate", "Event date", "date", true),
        F("guests", "Expected guests", "number", false),
        F("message", "Tell us about the event and what you need", "textarea", true)],
      cta: "Request catering quote" };
    case "pricing": return { ...base, heading: "Simple, honest pricing",
      variant: base.variant ?? "grid",
      items: [
        { name: "Standard", price: 0, desc: "Set your price in the editor.", features: ["Transparent pricing"] },
        { name: "Premium", price: 0, desc: "Set your price in the editor.", features: ["Priority handling"] }] };
    case "services": return { ...base, heading: "What we offer",
      variant: base.variant ?? "cards",
      items: [{ name: "Your service", price: 0,
        desc: "Describe the service and set its price in the editor.", features: [] }] };
    case "hero": return { ...base, heading: opts.businessName?.trim() || "Welcome",
      sub: "", cta: "Book your slot", ctaHref: "#enquire",
      buttons: [{ id: "btn-primary", label: "Book your slot",
        href: "#enquire", kind: "primary" }],
      layout: "center", image: "", align: opts.align ?? "center" };
    case "about": return { ...base, heading: "Why customers choose us",
      text: "", image: "", variant: base.variant ?? "image-right" };
    case "faq": return { ...base, heading: "Questions, answered",
      variant: base.variant ?? "accordion",
      items: [
        { q: "How do I book?", a: "Use the form on this page or WhatsApp us — we confirm within minutes." },
        { q: "What payment methods do you accept?", a: "UPI, cards and cash." }] };
    case "testimonials": return { ...base, heading: "Loved by our customers",
      variant: base.variant ?? "quotes", sample: true,
      items: [{ name: "Your customer", rating: 5, sample: true,
        role: "Sample — replace with a real review",
        quote: "Replace this sample with a real customer review before publishing." }] };
    case "location": return { ...base, heading: "Location & hours",
      phone, email: opts.email?.trim() ?? "", address: "", hours: "",
      city: "", location: "", mapQuery: "", showMap: true,
      addressPlaceholder: true };
    case "contact": return { ...base, heading: "Visit or talk to us",
      phone, email: opts.email?.trim() ?? "", address: "", hours: "",
      showForm: true, newsletter: false };
    case "cta": return { ...base, heading: "Ready to start?",
      sub: "Book in one tap — no advance needed.", cta: "Book your slot",
      ctaHref: "#enquire",
      buttons: [{ id: "btn-primary", label: "Book your slot",
        href: "#enquire", kind: "primary" }],
      align: opts.align ?? "center", bg: opts.bg ?? "accent" };
    case "footer": return { ...base, text: "", social: [], socialLinks: [] };
    case "carousel": return { ...base, heading: "Highlights",
      variant: base.variant ?? "cards", autoplay: true, autoplayMs: 5000,
      loop: true, align: opts.align ?? "center",
      slides: [
        { title: "First highlight", sample: true,
          text: "Edit this slide — add a photo, title and text in the section settings." },
        { title: "Second highlight", sample: true,
          text: "Slides auto-play and respond to arrows, dots, swipe and arrow keys." },
        { title: "Third highlight", sample: true,
          text: "Use photos, customer quotes or offer cards — your choice." }] };
    case "gallery": return { ...base, heading: "See our work",
      variant: base.variant ?? "grid", images: [], alts: [], credits: [] };
    default: return null;
  }
}

export const PAGE_THEMES = {
  cream: { label:"Cream & green", bg:"#FAF6EC", surface:"#FFFDF7", text:"#1B1C19", muted:"#6B675C", primary:"#14532D", accent:"#FFD964" },
  dark: { label:"Dark premium", bg:"#101613", surface:"#1A211D", text:"#F4F1E8", muted:"#A8B0A6", primary:"#FFD964", accent:"#14532D" },
  minimal: { label:"Minimal white", bg:"#FFFFFF", surface:"#F7F7F5", text:"#161616", muted:"#666666", primary:"#161616", accent:"#E8E4D8" },
  sunshine: { label:"Sunshine", bg:"#FFF7D6", surface:"#FFFFFF", text:"#26220F", muted:"#7A6F45", primary:"#14532D", accent:"#FFC93C" },
  rose: { label:"Rose blush", bg:"#FFF5F6", surface:"#FFFFFF", text:"#33161D", muted:"#8A5A64", primary:"#BE185D", accent:"#FDE68A" },
  ocean: { label:"Ocean blue", bg:"#EFF6FB", surface:"#FFFFFF", text:"#0C2436", muted:"#54707F", primary:"#0369A1", accent:"#BAE6FD" },
  royal: { label:"Royal indigo", bg:"#F3F1FA", surface:"#FFFFFF", text:"#1E1B3A", muted:"#625C85", primary:"#4338CA", accent:"#F59E0B" },
  terracotta: { label:"Terracotta warmth", bg:"#FBF3EC", surface:"#FFFDF9", text:"#332015", muted:"#8A6A55", primary:"#C2410C", accent:"#FDE68A" },
  lavender: { label:"Soft lavender", bg:"#F6F3FC", surface:"#FFFFFF", text:"#2A2140", muted:"#6F6390", primary:"#7C3AED", accent:"#DDD6FE" },
  slate: { label:"Slate & steel", bg:"#F1F5F9", surface:"#FFFFFF", text:"#0F172A", muted:"#64748B", primary:"#0F766E", accent:"#99F6E4" },
  forest: { label:"Forest green", bg:"#F2F7F0", surface:"#FFFFFF", text:"#14261A", muted:"#5C7263", primary:"#166534", accent:"#DCFCE7" },
  burgundy: { label:"Burgundy", bg:"#FBF2F4", surface:"#FFFFFF", text:"#2E1218", muted:"#8A5A64", primary:"#881337", accent:"#FCE7F3" },
  navy: { label:"Deep navy", bg:"#EEF2F9", surface:"#FFFFFF", text:"#101C33", muted:"#5B6B87", primary:"#1E3A8A", accent:"#DBEAFE" },
  teal: { label:"Teal lagoon", bg:"#ECF8F7", surface:"#FFFFFF", text:"#0B2B2A", muted:"#4E7371", primary:"#115E59", accent:"#CCFBF1" },
  amber: { label:"Amber glow", bg:"#FFF8E6", surface:"#FFFFFF", text:"#2B2103", muted:"#7A6A35", primary:"#B45309", accent:"#FEF3C7" },
  mint: { label:"Fresh mint", bg:"#EFFBF3", surface:"#FFFFFF", text:"#123324", muted:"#55755F", primary:"#15803D", accent:"#BBF7D0" },
  peach: { label:"Soft peach", bg:"#FFF4EC", surface:"#FFFDF9", text:"#331E12", muted:"#8A6A55", primary:"#9A3412", accent:"#FFEDD5" },
  sky: { label:"Sky blue", bg:"#EFF8FF", surface:"#FFFFFF", text:"#0C2D48", muted:"#52748C", primary:"#0284C7", accent:"#E0F2FE" },
  plum: { label:"Plum", bg:"#F8F0FA", surface:"#FFFFFF", text:"#2A1233", muted:"#72557F", primary:"#86198F", accent:"#FAE8FF" },
  charcoal: { label:"Charcoal & gold", bg:"#17181C", surface:"#22242B", text:"#F2F2F0", muted:"#A6A8B0", primary:"#FACC15", accent:"#1C1917" },
  sand: { label:"Warm sand", bg:"#F7F1E5", surface:"#FFFDF8", text:"#2E2A20", muted:"#7D7461", primary:"#57534E", accent:"#E7E5E4" },
  coral: { label:"Coral pop", bg:"#FFF1EE", surface:"#FFFFFF", text:"#331612", muted:"#8C5F57", primary:"#EA580C", accent:"#FFF7ED" },
  matcha: { label:"Matcha", bg:"#F4F7E8", surface:"#FFFFFF", text:"#232B12", muted:"#66704C", primary:"#4D7C0F", accent:"#ECFCCB" },
  ink: { label:"Ink & sky", bg:"#0B1220", surface:"#141D30", text:"#EDF2F7", muted:"#9FB0C3", primary:"#38BDF8", accent:"#082F49" },
} as const;
export type PageTheme = keyof typeof PAGE_THEMES;

/* ---- pages.theme DB constraint safety ----
 * Generation emits all 24 themes above, but the live DB check
 * constraint may allow only the original 4 (20261218180000) or 10
 * (20261219140000 widening) if ram has not applied the widening —
 * a guided build then died with pages_theme_check (Dec 21 live bug).
 * Writes try the real theme first; on a constraint error they retry
 * with dbSafePageTheme() (nearest original-4) while the real theme
 * key + full colour tokens ride in design/draft_design jsonb, so
 * the rendered look is identical either way. Migration
 * 20261221200000 widens the constraint to all 24 for good. */
export const DB_SAFE_PAGE_THEMES = ["cream", "dark", "minimal", "sunshine"] as const;
const DB_SAFE_FALLBACK: Record<PageTheme, (typeof DB_SAFE_PAGE_THEMES)[number]> = {
  cream: "cream", dark: "dark", minimal: "minimal", sunshine: "sunshine",
  rose: "cream", ocean: "minimal", royal: "minimal", terracotta: "cream",
  lavender: "minimal", slate: "minimal", forest: "cream", burgundy: "cream",
  navy: "minimal", teal: "minimal", amber: "sunshine", mint: "cream",
  peach: "cream", sky: "minimal", plum: "minimal", charcoal: "dark",
  sand: "cream", coral: "cream", matcha: "cream", ink: "dark",
};
export function isPageTheme(v: unknown): v is PageTheme {
  return typeof v === "string" && v in PAGE_THEMES;
}
/** Nearest theme the ORIGINAL pages_theme_check accepts. */
export function dbSafePageTheme(theme: unknown): string {
  return isPageTheme(theme) ? DB_SAFE_FALLBACK[theme] : "cream";
}
export function isPageThemeConstraintError(message: string): boolean {
  return /pages_theme_check/i.test(message);
}
/** Colour tokens that belong to a theme (stripped on theme change). */
export const PAGE_THEME_TOKEN_KEYS = [
  "bg", "surface", "text", "muted", "brand", "accent", "button", "buttonText",
] as const;
/**
 * Design jsonb carrying the real theme identity + colour tokens, so
 * a page stored under a DB-safe fallback theme still renders (and
 * re-opens in the editor) with its true colours. Same-theme design
 * values (shade variants, custom colours, fonts, radius…) win; but
 * when the theme CHANGED (design.themeKey names another theme) the
 * old theme's colour tokens are stripped so the new theme's tokens
 * win — otherwise the theme picker / AI "change theme" was dead on
 * generated pages, whose design carries the old tokens (Dec 22 P0).
 * Non-token design (fonts, radius, brandName…) always survives.
 */
export function pageThemeDesign(
  theme: unknown, design?: Record<string, unknown> | null,
): Record<string, unknown> {
  const key: PageTheme = isPageTheme(theme) ? theme : "cream";
  const t = PAGE_THEMES[key];
  const rest: Record<string, unknown> = { ...(design ?? {}) };
  const themeChanged = isPageTheme(rest.themeKey) && rest.themeKey !== key;
  for (const k of PAGE_THEME_TOKEN_KEYS)
    if (themeChanged || rest[k] === undefined) delete rest[k];
  return {
    bg: t.bg, surface: t.surface, text: t.text, muted: t.muted,
    brand: t.primary, accent: t.accent,
    button: t.primary, buttonText: t.accent,
    ...rest,
    // themeKey must describe THIS theme even if a stale design rode in.
    themeKey: key,
  };
}
/** True theme for a stored row: design.themeKey beats the column. */
export function effectivePageTheme(
  rowTheme: unknown, design?: Record<string, unknown> | null,
): PageTheme {
  if (design && isPageTheme(design.themeKey)) return design.themeKey;
  return isPageTheme(rowTheme) ? rowTheme : "cream";
}
/**
 * Write attempts for a pages row carrying theme (+ design /
 * draft_design when present): real theme first, then — only needed
 * if the DB constraint rejects it — DB-safe theme with tokens in
 * design jsonb. Callers retry the next attempt ONLY on a
 * pages_theme_check error, so post-migration writes stay exact.
 */
export function pageThemeWriteAttempts<T extends Record<string, unknown>>(row: T): T[] {
  if (!("theme" in row) || !isPageTheme(row.theme)) return [row];
  const safe = dbSafePageTheme(row.theme);
  if (safe === row.theme) return [row];
  const fallback: Record<string, unknown> = { ...row, theme: safe };
  for (const k of ["design", "draft_design"] as const)
    if (k in row)
      fallback[k] = pageThemeDesign(row.theme,
        (row[k] as Record<string, unknown> | null) ?? null);
  return [row, fallback as T];
}
const THEME_BLURB: Record<string, string> = {
  cream:"warm & friendly", dark:"dark & premium", minimal:"clean & minimal", sunshine:"bright & cheerful",
  rose:"soft blush pink", ocean:"calm blue", royal:"indigo & gold", terracotta:"earthy orange",
  lavender:"soft purple", slate:"modern grey-teal",
  forest:"deep green", burgundy:"rich wine", navy:"deep blue", teal:"teal lagoon",
  amber:"warm amber", mint:"fresh mint", peach:"soft peach", sky:"bright sky blue",
  plum:"rich plum", charcoal:"charcoal & gold", sand:"warm sand", coral:"coral pop",
  matcha:"matcha green", ink:"dark ink blue",
};

/* ---------------- prompt analysis ---------------- */
export interface PromptService { name: string; price: number }
export interface PromptAnalysis {
  industry: string; variant: string | null; goal: GoalKey | null;
  tone: ToneKey; location: string | null; audience: string | null;
  services: PromptService[]; businessNameHint: string | null;
  style: PageTheme | null; seed: number;
  /** The business subject in the user's own words ("pet grooming van"),
   *  even when it matches no known industry. */
  subject: string | null;
  knownIndustry: boolean;
  /** Live-image search query derived from subject+variant+tone. */
  imageQuery: string;
}
function hashSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
function mulberry32(seed: number) {
  let a = seed;
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const GOAL_PATTERNS: [GoalKey, RegExp][] = [
  ["calls", /\b(get|more|receive|drive|increase)\b[^.]{0,24}\b(calls?|whatsapp)\b|\bcall us\b|\bphone enquir/i],
  ["booking", /\b(bookings?|appointments?|reservations?|reserve a table|book a (slot|chair|table|visit|trial|demo|session)|site visits?|free trial|demo class)\b/i],
  ["sales", /\b(sell online|online store|e-?commerce|take orders|order online|show (pricing|prices|menu|products)|view prices|shopping)\b/i],
  ["leads", /\b(leads?|enquir(?:y|ies)|sign ?ups?|demo requests?|get customers|admissions?|quote requests?)\b/i],
  ["visit", /\b(walk-?ins?|visit us|footfall|directions|find us|store visits?)\b/i],
];
const TONE_PATTERNS: [ToneKey, RegExp][] = [
  ["premium", /\b(premium|luxury|luxurious|high-?end|upscale|elegant|5-?star|exclusive)\b/i],
  ["budget", /\b(budget|affordable|cheap|low[- ]price|value for money|economical|pocket[- ]friendly)\b/i],
  ["bold", /\b(bold|vibrant|eye-?catching|striking|energetic)\b/i],
  ["traditional", /\b(traditional|heritage|old-?school|classic look)\b/i],
  ["modern", /\b(modern|contemporary|sleek|futuristic|techy)\b/i],
  ["friendly", /\b(friendly|warm|welcoming|cosy|cozy|family feel)\b/i],
];
const STYLE_WORDS: [PageTheme, RegExp][] = [
  ["dark", /\bdark (theme|look|mode)\b/i], ["minimal", /\bminimal(ist)? (theme|look|white)\b/i],
  ["cream", /\bcream\b/i], ["sunshine", /\bsunshine|bright yellow\b/i],
  ["rose", /\brose|blush|pink theme\b/i], ["ocean", /\bocean|blue theme\b/i],
  ["royal", /\broyal|indigo\b/i], ["terracotta", /\bterracotta|earthy orange\b/i],
  ["lavender", /\blavender|purple theme\b/i], ["slate", /\bslate|grey theme|gray theme\b/i],
];
const AUDIENCE_PATTERNS: [string, RegExp][] = [
  ["pregnant women", /\b(pregnant|prenatal|expecting mothers?)\b/i],
  ["hostel students", /\bhostel students?\b/i],
  ["pet owners", /\b(pet owners?|dog owners?|cat owners?)\b/i],
  ["women", /\bfor (women|ladies|girls)\b|\bwomen'?s\b|\bladies\b/i],
  ["men", /\bfor men\b|\bmen'?s\b/i],
  ["children", /\bfor (kids|children)\b|\bkids\b/i],
  ["students", /\bfor students\b|\bstudents\b/i],
  ["families", /\bfor families\b|\bfamily[- ]friendly\b/i],
  ["senior citizens", /\b(senior citizens|elderly|seniors)\b/i],
  ["startups", /\bfor startups\b|\bstartups\b/i],
  ["small businesses", /\bfor (small )?businesses\b|\bsmes?\b/i],
  ["brides", /\bfor brides\b|\bbridal\b/i],
  ["working professionals", /\bworking professionals\b|\bprofessionals\b/i],
  ["parents", /\bfor parents\b|\bparents\b/i],
  ["travellers", /\bfor (tourists|travellers|travelers)\b|\btourists\b/i],
  ["homeowners", /\bfor homeowners\b|\bhomeowners\b/i],
  ["collectors", /\b(collectors?|enthusiasts?)\b/i],
];
const DEFAULT_AUDIENCE: Record<string, string> = {
  salon:"our clients", clinic:"patients", cafe:"coffee lovers", restaurant:"food lovers",
  gym:"members", coaching:"students", school:"children", agency:"growing brands",
  software:"small businesses", trader:"smart shoppers", grocery:"families",
  realestate:"home buyers", wedding:"couples", photography:"families and brands",
  repair:"homeowners", automobile:"car owners", hotel:"travellers", jewellery:"families",
  boutique:"shoppers", construction:"homeowners", finance:"business owners", generic:"customers",
};

function detectLocation(prompt: string): string | null {
  const sorted = [...CITIES].sort((a, b) => b.length - a.length);
  for (const c of sorted) {
    if (new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(prompt))
      return c === "Bangalore" ? "Bengaluru" : c === "Gurgaon" ? "Gurugram" : c;
  }
  const m = prompt.match(/\b(?:in|at|near)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b/);
  if (m && !/^(January|February|March|April|May|June|July|August|September|October|November|December|The|My|Our|India)$/.test(m[1]))
    return m[1];
  // Lowercase unknown town at a clause end: "coffee shop in mannai"
  // (ram's brief) is a place, "salon in style" / "book in minutes"
  // are not.
  const lower = prompt.match(
    /\b(?:in|at|near)\s+([a-z]{3,}(?:\s+[a-z]{3,})?)\s*(?:[.,;]|$|\bwith\b|\bto get\b|\bfor\b|\bnamed\b|\bcalled\b)/);
  if (lower && !/^(style|minutes|minute|seconds|town|city|india|house|store|shop|person|advance|detail|details|bulk|stock|demand|progress|mind|time|place|order|general|particular|total|all|one|the|a|an|my|our|your|this|that|it|them|us|you|me|him|her|english|hindi|tamil|telugu|kannada|malayalam|january|february|march|april|may|june|july|august|september|october|november|december)\b/.test(lower[1]))
    return lower[1].replace(/\b\w/g, (c) => c.toUpperCase());
  return null;
}
const SERVICE_STOP = /^(and|with|services?|service|offerings?|menu|treatments?|prices?|pricing|for|the|a|an|our|my|include|including|like|rs|inr|only|just|at|starting|from)$/i;
function cleanServiceName(raw: string): string {
  const words = raw.replace(/[₹]/g, " ").split(/\s+/).filter(Boolean);
  while (words.length && SERVICE_STOP.test(words[0])) words.shift();
  while (words.length && SERVICE_STOP.test(words[words.length - 1])) words.pop();
  const name = words.slice(-4).join(" ").trim();
  if (name.length < 3 || /\b(create|page|website|form|business|salon|clinic|gym|restaurant|shop|store|website)\b/i.test(name) && words.length <= 2) return "";
  return name.replace(/\b\w/g, (c) => c.toUpperCase());
}
/** Services + prices named in the prompt: "haircut 300, facial ₹999", lists, bare prices. */
export function parsePromptServices(prompt: string, ind: IndustryKB): PromptService[] {
  const out: PromptService[] = [];
  const seen = new Set<string>();
  const add = (name: string, price: number) => {
    const key = name.toLowerCase();
    if (name && !seen.has(key)) { seen.add(key); out.push({ name, price }); }
  };
  // name-price pairs, comma/and separated or running text
  for (const m of prompt.matchAll(/([A-Za-z][A-Za-z&'/-]*(?:\s+[A-Za-z][A-Za-z&'/-]*){0,3})\s*(?:for|at|@|[-–—:=])?\s*(?:₹|rs\.?|inr)\s*([\d,]{2,7})\b|([A-Za-z][A-Za-z&'/-]*(?:\s+[A-Za-z][A-Za-z&'/-]*){0,3})\s*[-–—:=]\s*([\d,]{2,7})\b|([A-Za-z][A-Za-z&'/-]*(?:\s+[A-Za-z][A-Za-z&'/-]*){0,2})\s+([\d,]{2,6})\b(?=\s*(?:,|;|and\b|$|\.))/gi)) {
    const name = cleanServiceName(m[1] ?? m[3] ?? m[5] ?? "");
    const price = parseInt((m[2] ?? m[4] ?? m[6] ?? "").replace(/,/g, ""), 10);
    if (name && price >= 10 && price <= 10000000) add(name, price);
  }
  // "services include X, Y and Z" (no prices) -> catalogue price if known
  const list = prompt.match(/\b(?:services?|offerings?|treatments?|menu)\s*(?:include|includes|:|-)\s*([^.;]+)/i);
  if (list) {
    for (const part of list[1].split(/,|\band\b/i)) {
      const name = cleanServiceName(part.replace(/[\d₹,]+/g, " "));
      if (!name || name.split(" ").length > 4) continue;
      const cat = ind.services.find((s) => s.name.toLowerCase().includes(name.toLowerCase()) || name.toLowerCase().includes(s.name.toLowerCase().split(" ")[0]));
      add(cat?.name ?? name, cat?.price ?? 0);
    }
  }
  // bare ₹ prices with no names -> assign to catalogue in order (legacy behaviour)
  if (!out.length) {
    const prices = [...prompt.matchAll(/(?:₹|rs\.?)\s*([\d,]+)/gi)].map((m) => +m[1].replace(/,/g, ""));
    prices.slice(0, ind.services.length).forEach((price, i) => add(ind.services[i].name, price));
  }
  return out;
}
function detectNameHint(prompt: string): string | null {
  const quoted = prompt.match(/["“]([^"”]{2,60})["”]/);
  if (quoted) return quoted[1].trim();
  const named = prompt.match(/\b(?:named|called)\s+([A-Z][\w&'.]*(?:\s+[A-Z][\w&'.]*){0,3})/);
  if (named) return named[1].trim();
  const forName = prompt.match(/\bfor\s+([A-Z][\w&'.]+(?:\s+[A-Z][\w&'.]+){1,3})\b/);
  if (forName && !CITIES.some((c) => forName[1].includes(c))) return forName[1].trim();
  return null;
}

const SUBJECT_STRIP = /\b(create|make|build|generate|design|launch|start|prepare|draft|new|a|an|the|my|our|please|website|webpage|web page|landing page|homepage|microsite|portal|online store|page|site|form|questionnaire|survey|business|company|premium|luxury|budget|affordable|modern|traditional|friendly|bold|best|top|good|light|dark|bright|minimal|minimalist|elegant|theme|themes|mode|look|style|colour|colours|color|colors|palette|font|fonts|layout|and|with)\b/gi;
/**
 * The business subject in the user's own words. "create website for a
 * pet grooming van" -> "pet grooming van"; "tiffin subscription for
 * hostel students" -> "tiffin subscription". This is what lets Urbis
 * compose for businesses outside the knowledge base instead of
 * falling back to generic filler.
 */
export function extractSubject(prompt: string, businessName = ""): string | null {
  let s = " " + prompt.toLowerCase() + " ";
  // Goal clauses and location tails are not the subject.
  s = s.replace(/\b(to get|to receive|for getting|so that|that gets?)\b[^.;]*/g, " ");
  s = s.replace(/\bwith (services|prices|pricing|booking|enquiry|online booking)\b[^.;]*/g, " ");
  const cityAlt = CITIES.map((c) => c.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  s = s.replace(new RegExp(`\\b(in|at|near)\\s+(${cityAlt})\\b`, "gi"), " ");
  // Prefer the segment after "for" ("website for X", "page for my X")
  // — unless the business is named before it and the for-segment is
  // audience/goal ("coffee shop website for students", "salon page
  // for bookings"): then the subject sits before "for".
  const forMatch = s.match(/\bfor\s+(?:my\s+|our\s+|a\s+|an\s+|the\s+)?([^.;,]+)/);
  if (forMatch && forMatch.index !== undefined) {
    const before = s.slice(0, forMatch.index);
    const beforeIndustry = detectIndustryKey(before);
    if (beforeIndustry !== "generic" &&
        detectIndustryKey(forMatch[1]) !== beforeIndustry) {
      const seg = before.replace(/\b(website|webpage|page|site)\b.*$/, " ");
      return extractSubject(seg.trim(), businessName);
    }
  }
  // Trim before the $-anchored tail strips: the padded prompt left
  // a trailing space that defeated them, so "sri coffee shop in
  // mannai" kept name+city as a fake "niche" subject and generation
  // composed generic derived services instead of the café catalogue.
  let seg = (forMatch ? forMatch[1] : s).trim();
  // Audience tail: "tiffin subscription for hostel students" (second for)
  seg = seg.replace(/\bfor\s+.*$/, " ").trim();
  // Feature/style tail is never the subject: "photography studio with
  // light and dark theme" is a photography studio — treating the theme
  // clause as the subject produced "Your neighbourhood with light and
  // dark theme experts". Same for "salon with online booking".
  seg = seg.replace(/\bwith\b.*$/, " ").trim();
  // Name tail: "coffee shop called sri" / "bakery named srii".
  seg = seg.replace(/\b(called|named)\s+.*$/, " ").trim();
  seg = seg.replace(/\b(booking|appointment|enquiry|inquiry|registration|admission|order|orders)\s*$/, " ").trim();
  seg = seg.replace(/\b(in|at|near)\s+[a-z]+(?:\s+[a-z]+)?$/, " ").trim();
  seg = seg.replace(SUBJECT_STRIP, " ").replace(/[^a-z\s-]/g, " ").replace(/\s+/g, " ").trim();
  // Drop the business name itself ("website for Sri Salon" -> salon).
  // Near-spellings count: the page may be named "srii" while the
  // prompt says "sri coffee shop" — the name is not a niche.
  if (businessName) {
    const nameWords = businessName.toLowerCase().split(/[^a-z]+/)
      .filter((w) => w.length > 1);
    const isNameWord = (w: string) => nameWords.some((n) =>
      n === w || (n.length >= 3 && w.length >= 3 &&
        (n.startsWith(w) || w.startsWith(n))));
    seg = seg.split(" ").filter((w) => !isNameWord(w)).join(" ").trim();
  }
  const words = seg.split(" ").filter((w) => w.length > 1);
  if (!words.length) return null;
  // Keep the meaningful tail (subject nouns sit at the end).
  return words.slice(-5).join(" ");
}

/** Image search query from analysis: subject first, then variant/tone. */
export function buildImageQuery(a: Omit<PromptAnalysis, "imageQuery">): string {
  const parts: string[] = [];
  if (a.subject) parts.push(a.subject);
  else if (a.variant) parts.push(a.variant.replace(/-/g, " "));
  if (a.knownIndustry && a.subject && !a.subject.includes(a.industry)) parts.push(a.industry);
  if (a.tone === "premium") parts.push("premium interior");
  else if (a.tone === "friendly" || a.tone === "traditional") parts.push("warm welcoming");
  else if (a.goal === "booking") parts.push("interior");
  return [...new Set(parts.join(" ").split(/\s+/))].join(" ").slice(0, 80) || "small business interior";
}

export function analyzePrompt(prompt: string, businessName = ""): PromptAnalysis {
  const spec = extractBriefSpec(prompt);
  const industry = spec.industry;
  const ind = getIndustry(industry);
  const goal = GOAL_PATTERNS.find(([, re]) => re.test(prompt))?.[0] ?? null;
  const tone = (spec.tone as ToneKey | null) ??
    TONE_PATTERNS.find(([, re]) => re.test(prompt))?.[0] ?? "neutral";
  const style = STYLE_WORDS.find(([, re]) => re.test(prompt))?.[0] ??
    (spec.palette.some((c) => c.name === "cream") ? "cream" as PageTheme : null);
  const nameSlot = spec.placeholders.some((x) => /name|shop|business/i.test(x));
  const citySlot = spec.placeholders.some((x) => /city|location|town/i.test(x));
  const base = {
    industry, variant: detectVariant(ind, prompt), goal, tone,
    // Bracket slots are never literal values: [City] means "ask",
    // not a place called City.
    location: spec.city ?? (citySlot ? null : detectLocation(prompt)),
    audience: AUDIENCE_PATTERNS.find(([, re]) => re.test(prompt))?.[0] ?? null,
    services: parsePromptServices(prompt, ind),
    businessNameHint: spec.businessName ?? (nameSlot ? null : detectNameHint(prompt)),
    style,
    seed: hashSeed(`${prompt.trim().toLowerCase()}|${businessName.trim().toLowerCase()}`),
    subject: spec.explicit && spec.businessType
      ? spec.businessType : extractSubject(prompt, businessName),
    knownIndustry: industry !== "generic",
  };
  return { ...base, imageQuery: buildImageQuery(base) };
}
export function detectIndustry(prompt: string): string { return detectIndustryKey(prompt); }
export const INDUSTRY_KEYS = INDUSTRIES.map((i) => i.key);


/* ---------------- unknown / subject-specific composition ---------------- */
/**
 * When the business is outside the knowledge base ("pet grooming van",
 * "vintage watch repair"), Urbis composes from the prompt's own words:
 * subject-derived services, headlines, FAQs and questions — never the
 * generic "Basic service ₹999" filler. Known industries with a specific
 * subject ("drone photography for weddings") blend subject copy over
 * the industry catalogue.
 */
const titleCase = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());
function derivedServices(subject: string, a: PromptAnalysis, rng: () => number) {
  const S = titleCase(subject);
  const base = a.tone === "premium" ? 1999 : a.tone === "budget" ? 299 : 799;
  const price = (mult: number) => Math.round(base * mult / 100) * 100 - 1;
  const aud = a.audience ?? "customers";
  const mk = (name: string, mult: number, desc: string) =>
    ({ name, price: price(mult), desc, features: [desc, "Transparent pricing, no hidden charges"] });
  if (/subscription|monthly|tiffin|meal plan|dabba/.test(subject)) return [
    mk(`${S} — trial pack`, 0.6, `Try ${subject} for a few days before committing, made fresh for ${aud}.`),
    mk(`${S} — weekly plan`, 1.8, `A week of ${subject}, pause or skip any day on WhatsApp.`),
    mk(`${S} — monthly plan`, 6, `Best value monthly ${subject} with priority slots and free delivery where applicable.`),
    mk("Custom plan", 0, `Tell us your schedule and preferences; we build the ${subject} plan around you.`),
  ].map((s) => s.name.includes("Custom") ? { ...s, price: 0 } : s);
  if (/van|mobile|doorstep|home visit|at home/.test(subject)) return [
    mk(`${S} at your doorstep`, 1, `We come to you — fully equipped ${subject}, no travel, no waiting.`),
    mk(`${S} — complete package`, 1.8, `The full ${subject} experience in one visit, tailored to ${aud}.`),
    mk(`${S} — monthly care plan`, 3.5, `Regular scheduled visits so it is always handled, priority booking included.`),
    mk("First-visit offer", 0.7, `Introductory ${subject} visit at a special first-time price.`),
  ];
  if (/repair|restore|restoration|service|fix/.test(subject)) return [
    mk("Diagnosis & honest estimate", 0.3, `We inspect first and quote clearly before any ${subject} work begins.`),
    mk(`Standard ${subject}`, 1.2, `Careful ${subject} by experienced hands, with warranty on the work.`),
    mk(`Premium ${subject}`, 2.5, `Detailed ${subject} for valuable pieces — documented, photographed, insured handling.`),
    mk("Annual care plan", 2, `Scheduled maintenance so your ${subject.split(" ").slice(-2).join(" ")} stays in perfect shape.`),
  ];
  if (/photograph|photo|video|film|shoot|drone/.test(subject)) return [
    mk(`${S} — half day`, 4, `Half-day ${subject} coverage with edited highlights delivered in 72 hours.`),
    mk(`${S} — full day`, 7, `Full-day ${subject} coverage, two shooters where needed, complete edited gallery.`),
    mk("Edited gallery + album", 2.5, `Hand-edited photos and a premium printed album of your best moments.`),
    mk("Custom coverage", 0, `Tell us the date and venue; we quote ${subject} exactly to your plan.`),
  ].map((s) => s.name.includes("Custom") ? { ...s, price: 0 } : s);
  if (/studio|class|classes|yoga|training|coaching|tuition/.test(subject)) return [
    mk("Trial session", 0, `Experience a real ${subject} session before enrolling — no obligation.`),
    mk(`${S} — monthly membership`, 1.5, `Unlimited scheduled ${subject} sessions with personal attention.`),
    mk(`Private ${subject} session`, 1, `One-to-one ${subject} tailored to your body, level and goals.`),
    mk("Workshop / special batch", 2, `Focused ${subject} workshops for ${aud}, limited seats per batch.`),
  ].map((s) => s.name.includes("Trial") ? { ...s, price: 0 } : s);
  if (/groom|pet|dog|cat/.test(subject)) return [
    mk("Bath & basic groom", 0.8, `Gentle bath, blow-dry, nail trim and ear cleaning for your pet.`),
    mk(`Full ${subject}`, 1.4, `Complete ${subject} — bath, coat trim, de-shedding and finishing touches.`),
    mk("Puppy first groom", 0.7, `A calm, positive first grooming experience for young pets.`),
    mk("Monthly care plan", 3, `Regular ${subject} visits on schedule, priority slots for members.`),
  ];
  return [
    mk(`${S} consultation`, 0, `Understand your need first; honest advice and a clear estimate, free.`),
    mk(`Standard ${subject}`, 1, `Our most chosen ${subject} option, done properly by experienced hands.`),
    mk(`Premium ${subject}`, 2, `Priority handling and extras included for ${aud} who want the best.`),
    mk(`${S} monthly plan`, 3.5, `Regular ${subject} on a predictable monthly plan, pause anytime.`),
  ].map((s) => s.name.includes("consultation") ? { ...s, price: 0 } : s);
}
function subjectCopy(subject: string, a: PromptAnalysis) {
  const S = titleCase(subject);
  return {
    headlines: [
      `${S}, done properly at {name}`,
      `{name} — ${subject}{location}`,
      `Looking for ${subject}? Start here`,
      `${S} that {audience} recommend`,
      `Book ${subject} in minutes`,
      `Honest ${subject}, clear prices`,
      `Your neighbourhood ${subject} experts`,
      `${S} without the runaround`,
    ],
    subs: [
      `Specialist ${subject} for {audience}{location} — clear pricing, easy booking, work we stand behind.`,
      `We focus on one thing, ${subject}, and do it well. Enquire in a minute; we respond within working hours.`,
      `Transparent quotes before we begin, updates on WhatsApp, and no hidden charges — ever.`,
      `Built on repeat customers{location}: ${subject} done right the first time.`,
      `Tell us what you need; we will confirm slot, price and next steps before you commit.`,
    ],
    abouts: [
      `{name} specialises in ${subject}. Instead of doing everything, we do this one thing properly — trained hands, honest quotes and follow-up after the job.`,
      `Serving {audience}{location}, {name} grew by word of mouth: fair prices for ${subject}, punctual slots and work that lasts.`,
      `When you choose {name} for ${subject}, you deal with the owner, not a call centre. That accountability shows in every job.`,
    ],
    faqs: [
      [`How do I book ${subject}?`, "Use the enquiry form below or WhatsApp us — we confirm your slot and price before you commit."],
      [`What does ${subject} cost?`, "Prices are listed on this page; your exact quote is confirmed upfront, with no hidden charges later."],
      ["Where do you operate?", "See the contact section for our location and service areas; ask us if your area is covered."],
      ["What payment methods do you accept?", "UPI, cards and cash, with GST invoice on request."],
      [`Why choose {name} for ${subject}?`, "Specialist focus, transparent pricing and repeat customers who recommend us to their neighbours."],
    ] as [string, string][],
  };
}
/** Effective KB: synthetic for unknown, subject-blended for specific. */
function effectiveIndustry(a: PromptAnalysis, rng: () => number): IndustryKB {
  const ind = getIndustry(a.industry);
  const subject = a.subject;
  if (!subject) return ind;
  // Specific = the subject names a niche the industry copy does not
  // already cover ("drone photography", "vintage watch repair").
  // Merely restating the industry ("photography studio", "hair salon")
  // must keep the industry's own headlines/services — subject-template
  // copy there is how cross-industry slot gibberish shipped.
  const vocab = new Set(industryKeywords(a.industry));
  const filler = new Set(["studio", "service", "services", "centre", "center",
    "shop", "store", "company", "business", "expert", "experts", "online",
    "near", "best", "top", "new", "local", "professional", "solutions"]);
  const subjectWords = subject.split(" ");
  // A lone word before a full industry phrase is the business name,
  // not a niche: "sri coffee shop" is a coffee shop (café catalogue),
  // while "drone photography" (one vocab word) is a real niche.
  const vocabCount = subjectWords.filter((w) =>
    vocab.has(w) || filler.has(w)).length;
  const firstVocabAt = subjectWords.findIndex((w) =>
    vocab.has(w) || filler.has(w));
  const nicheWords = subjectWords.filter((w, i) =>
    w.length > 2 && !vocab.has(w) && !filler.has(w) &&
    !(vocabCount >= 2 && i < firstVocabAt));
  const specific = (a.knownIndustry && nicheWords.length > 0) ||
    Boolean(a.audience && ["pregnant women", "hostel students", "pet owners", "collectors"].includes(a.audience));
  if (!a.knownIndustry) {
    const copy = subjectCopy(subject, a);
    return {
      ...ind, key: "generic", label: subject,
      variants: [
        { value: "doorstep", label: `At customer location / doorstep` },
        { value: "studio", label: `At our place / studio` },
        { value: "online", label: `Online / remote` },
        { value: "subscription", label: `Subscription / recurring plan` },
      ],
      services: derivedServices(subject, a, rng),
      faqs: copy.faqs, headlines: copy.headlines, subs: copy.subs, abouts: copy.abouts,
      testimonials: [
        { name: "Happy customer", quote: `Booked ${subject} through this page — slot confirmed on WhatsApp, work done exactly as quoted.`, role: "Verified enquiry" },
        { name: "Regular client", quote: `We keep coming back for ${subject}. Fair price, punctual, no upselling.`, role: "Repeat customer" },
        { name: "First-time buyer", quote: `Was unsure at first, but the clear pricing for ${subject} made it easy to try.`, role: "New customer" },
      ],
      themes: Object.keys(PAGE_THEMES), fonts: ["instrument", "geometric", "rounded", "serif", "display", "humanist", "condensed"],
      layouts: ["split", "banner", "center", "left", "minimal", "grid"],
      defaultGoal: a.goal ?? "leads",
    };
  }
  if (specific) {
    const copy = subjectCopy(subject, a);
    const derived = derivedServices(subject, a, rng);
    const seen = new Set(derived.map((s) => s.name.toLowerCase()));
    return {
      ...ind,
      headlines: copy.headlines,
      subs: copy.subs,
      abouts: [...copy.abouts.slice(0, 2), ...ind.abouts],
      faqs: [...copy.faqs.slice(0, 2), ...ind.faqs],
      services: [...derived, ...ind.services.filter((s) => !seen.has(s.name.toLowerCase()))],
    };
  }
  return ind;
}

/* ---------------- guided questions (only missing slots) ---------------- */
export interface GuidedQuestion {
  id: string; question: string;
  options: { value: string; label: string; recommended?: boolean }[];
  /** True when the user may type their own answer (name/city slots). */
  freeText?: boolean;
  inputType?: "text";
}
/** Slot ids the Phase 1 customised questioning can ask about. The
 *  answers map and the flat fields carry the same ids; `city` is the
 *  slot name, `location` its legacy flat alias. */
export const GUIDED_SLOT_IDS = [
  "businessName", "city", "style", "goal", "sections",
  "formPurpose", "formDestination", "notify",
  "appUsers", "appRecords", "appStatus",
  "trigger", "condition", "action", "approver",
  "channel", "audience", "steps", "items",
  "gst", "dueDate", "priority", "assignee",
] as const;
export type GuidedSlotId = (typeof GUIDED_SLOT_IDS)[number];
export interface GuidedAnswers {
  variant?: string; goal?: string; style?: string;
  location?: string; audience?: string; tone?: string;
  businessName?: string;
  /** Phase 1 slot answers, keyed by slot id. Wins over flat fields. */
  answers?: Record<string, string>;
  city?: string; sections?: string;
  formPurpose?: string; formDestination?: string; notify?: string;
  appUsers?: string; appRecords?: string; appStatus?: string;
  trigger?: string; condition?: string; action?: string; approver?: string;
  channel?: string; steps?: string; items?: string;
  gst?: string; dueDate?: string; priority?: string; assignee?: string;
  /** Explicit generation seed: same seed = same page. Omit for a
   *  fresh variation on every generation. */
  seed?: number | string;
}
const GUIDED_FLAT_KEYS = [
  ...GUIDED_SLOT_IDS, "variant", "tone", "location",
] as const;
const GUIDED_LABELS: Record<string, string> = {
  businessName: "Business name", city: "City", style: "Style",
  goal: "Goal", sections: "Sections", formPurpose: "Form purpose",
  formDestination: "Submissions go to", notify: "Notify",
  appUsers: "Who uses it", appRecords: "Records it tracks",
  appStatus: "Statuses", trigger: "Trigger", condition: "Condition",
  action: "Action", approver: "Approver", channel: "Channel",
  audience: "Audience", steps: "Steps", items: "Items", gst: "GST",
  dueDate: "Due date", priority: "Priority", assignee: "Assignee",
  variant: "Type", tone: "Tone", location: "City",
};
/**
 * Normalise guided answers from either shape (flat fields and/or the
 * answers map; the map wins as the newer contract) into one trimmed
 * record. `city`/`location` are kept in sync. Unknown keys in the
 * answers map are dropped — only known slots can steer a build.
 */
export function resolveGuidedAnswers(
  guided?: GuidedAnswers | null,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!guided) return out;
  const put = (k: string, v: unknown) => {
    if (typeof v !== "string") return;
    const clean = v.trim().slice(0, 1000);
    if (clean) out[k] = clean;
  };
  for (const k of GUIDED_FLAT_KEYS) put(k, guided[k as keyof GuidedAnswers]);
  if (guided.answers && typeof guided.answers === "object")
    for (const k of GUIDED_FLAT_KEYS) put(k, guided.answers[k]);
  const city = out.city ?? out.location;
  if (city) { out.city = city; out.location = city; }
  return out;
}
export function guidedAnswer(
  guided: GuidedAnswers | null | undefined, id: string,
): string | undefined {
  return resolveGuidedAnswers(guided)[id];
}
/** Merge two answer sets (override wins per slot) into one
 *  GuidedAnswers carrying both shapes, so pinned + execute-time
 *  answers combine without either being silently dropped. */
export function mergeGuidedAnswers(
  base?: GuidedAnswers | null, override?: GuidedAnswers | null,
): GuidedAnswers {
  const answers = {
    ...resolveGuidedAnswers(base), ...resolveGuidedAnswers(override),
  };
  return {
    ...answers, answers,
    seed: override?.seed ?? base?.seed,
  } as GuidedAnswers;
}
/** Human lines for preview/result summaries ("Goal: get bookings"). */
export function guidedSummaryLines(
  guided?: GuidedAnswers | null, onlyIds?: readonly string[],
): string[] {
  const ans = resolveGuidedAnswers(guided);
  return Object.entries(ans)
    .filter(([k]) => k !== "location" && (!onlyIds || onlyIds.includes(k)))
    .map(([k, v]) => `${GUIDED_LABELS[k] ?? k}: ${v.replace(/_/g, " ")}`);
}
/** Split a list answer: "a, b and c", "a → b → c", lines, slashes. */
export function parseGuidedList(value?: string | null): string[] {
  if (!value) return [];
  return value.split(/\s*(?:,|;|\n|→|->|\||\band\b)\s*/i)
    .map((s) => s.trim().replace(/^[-•\d.)\s]+/, "").trim())
    .filter(Boolean).slice(0, 24);
}
/* ---- guided-answer mapping (pure; wired into builds below and in
 * urbis-actions). Answers are free text or option values from the
 * questioning UI, so every mapper accepts phrases, not just keys. ---- */

/** Style answer -> theme + tone. Exact theme keys win; descriptive
 *  words ("premium dark", "clean minimal", "warm friendly") map to
 *  the nearest theme family and set the copy tone with it. */
export function guidedStyle(value?: string | null):
  { theme?: PageTheme; tone?: ToneKey } {
  if (!value) return {};
  const t = value.trim().toLowerCase();
  if (t in PAGE_THEMES) return { theme: t as PageTheme };
  const rules: [RegExp, PageTheme, ToneKey][] = [
    [/premium|luxury|luxurious|elegant|high[- ]end|exclusive/, "dark", "premium"],
    [/dark|black|charcoal|gold/, "charcoal", "premium"],
    [/minimal|clean|white|simple|airy/, "minimal", "modern"],
    [/modern|sleek|tech|contemporary|futuristic/, "slate", "modern"],
    [/bold|vibrant|bright|colourful|colorful|energetic|pop|playful/, "coral", "bold"],
    [/friendly|warm|welcoming|cosy|cozy|family/, "cream", "friendly"],
    [/traditional|heritage|classic|ethnic/, "terracotta", "traditional"],
    [/budget|affordable|value|cheerful|sunshine|yellow/, "sunshine", "budget"],
    [/blue|ocean|sky|navy/, "ocean", "modern"],
    [/green|forest|mint|matcha|natural|organic/, "forest", "friendly"],
    [/pink|rose|blush/, "rose", "friendly"],
    [/purple|lavender|violet|plum/, "lavender", "modern"],
    [/orange|terracotta|earthy|peach|coral/, "terracotta", "friendly"],
    [/red|burgundy|wine|maroon/, "burgundy", "premium"],
    [/teal|aqua|turquoise/, "teal", "modern"],
    [/cream|beige|sand|warm neutral/, "cream", "friendly"],
  ];
  const hit = rules.find(([re]) => re.test(t));
  return hit ? { theme: hit[1], tone: hit[2] } : {};
}

const SECTION_ALIASES: [RegExp, string][] = [
  [/carousel|slider|slideshow/, "carousel"],
  [/quote|quotation|estimate/, "quote"],
  [/appointment|calendar/, "appointment"],
  [/hero|banner|header|intro/, "hero"],
  [/about|story|who we are|our team/, "about"],
  [/service|treatment|program|offering|menu/, "services"],
  [/price|pricing|plan|package|rate/, "pricing"],
  [/product|shop|store|catalog/, "products"],
  [/gallery|photo|image|portfolio|work/, "gallery"],
  [/review|testimonial|rating/, "testimonials"],
  [/faq|question/, "faq"],
  [/form|enquir|booking|appointment|register|signup|sign up/, "form"],
  [/whatsapp|chat/, "whatsapp"],
  [/contact|location|visit|map|hours|find us|address/, "contact"],
  [/cta|call to action|offer banner/, "cta"],
  [/footer/, "footer"],
];
/** Sections answer -> builder block types, in the user's order.
 *  Unrecognised words are reported, never silently invented. */
const SECTION_PRESETS: Record<string, string[]> = {
  standard: ["about", "services", "testimonials", "contact"],
  booking: ["services", "pricing", "form", "contact"],
  shop: ["products", "pricing", "services", "form", "contact"],
  minimal: ["about", "contact"],
};
export function parseGuidedSections(value?: string | null):
  { sections: string[]; unknown: string[] } {
  const preset = SECTION_PRESETS[(value ?? "").trim().toLowerCase()];
  if (preset) return { sections: [...preset], unknown: [] };
  const sections: string[] = [];
  const unknown: string[] = [];
  for (const part of parseGuidedList(value)) {
    const hit = SECTION_ALIASES.find(([re]) => re.test(part.toLowerCase()));
    if (!hit) { unknown.push(part); continue; }
    if (!sections.includes(hit[1])) sections.push(hit[1]);
  }
  return { sections, unknown };
}

/** Form purpose answer -> FORM_PURPOSES key, or a pseudo-purpose
 *  ("support" | "newsletter" | "quote" | "booking" | "rsvp" |
 *  "survey" | "vendor-registration") generateFormDraft composes a
 *  field set for. Null = keep prompt detection. */
export function formPurposeKey(value?: string | null): string | null {
  if (!value) return null;
  const t = value.trim().toLowerCase();
  if (t in FORM_PURPOSES) return t;
  if (/vendor|supplier/.test(t)) return "vendor-registration";
  if (/\brsvp\b/.test(t)) return "rsvp";
  if (/support|complaint|help ?desk|grievance|ticket|issue/.test(t)) return "support";
  if (/newsletter|subscribe|subscription|mailing list/.test(t)) return "newsletter";
  if (/quote|estimate|quotation/.test(t)) return "quote";
  if (/job|hiring|career|resume|recruit/.test(t)) return "job-application";
  if (/\bsurvey\b|questionnaire|poll/.test(t)) return "survey";
  if (/feedback|review|satisfaction|nps/.test(t)) return "feedback";
  if (/event|workshop|seminar|webinar|conference|registration/.test(t))
    return "event-registration";
  if (/school|admission/.test(t) && !/coaching|tuition|course/.test(t))
    return "school-admissions";
  if (/coaching|tuition|course|class enquiry|demo class/.test(t))
    return "coaching-enquiry";
  if (/salon|spa|haircut|beauty/.test(t)) return "salon-booking";
  if (/clinic|doctor|dental|patient|hospital/.test(t)) return "clinic-appointment";
  if (/gym|fitness|yoga|trial/.test(t)) return "gym-trial";
  if (/restaurant|table|dine|cafe|bakery/.test(t) && /reserv|table|book/.test(t))
    return "restaurant-reservation";
  if (/real ?estate|property|site visit|flat|plot|villa/.test(t))
    return "realestate-enquiry";
  if (/booking|appointment|reservation/.test(t)) return "booking";
  if (/order|buy|purchase|shop/.test(t)) return "order";
  if (/lead|enquir|contact|callback|general/.test(t)) return "generic-lead";
  return null;
}

export type GuidedFormTarget =
  "lead" | "contact" | "ticket" | "subscriber" | "booking" | "store";
/** Where submissions should land. "store" has no submission-mapping
 *  target in the forms schema (lead/contact/ticket/subscriber/
 *  booking only) — it is stored on the form and reported honestly
 *  instead of pretending orders are created. */
export function formDestinationTarget(value?: string | null):
  { target: GuidedFormTarget; label: string; mappable: boolean } | null {
  if (!value) return null;
  const t = value.trim().toLowerCase();
  if (/store_only|just store|store (the )?responses|responses only|forms only/.test(t))
    return { target: "store", label: "Store responses in Forms only", mappable: false };
  if (/store|order|inventory|shop|sales order/.test(t))
    return { target: "store", label: "Store / orders", mappable: false };
  if (/ticket|desk|support|case/.test(t))
    return { target: "ticket", label: "Desk ticket", mappable: true };
  if (/subscriber|newsletter|mailing/.test(t))
    return { target: "subscriber", label: "Campaign subscriber", mappable: true };
  if (/booking|appointment|calendar|reservation/.test(t))
    return { target: "booking", label: "Booking (appointment)", mappable: true };
  if (/contact/.test(t))
    return { target: "contact", label: "CRM Contact", mappable: true };
  if (/lead|crm|sales|enquir/.test(t))
    return { target: "lead", label: "CRM Lead", mappable: true };
  return null;
}

/** Notify answer -> channel + address if one was typed. */
export function guidedNotify(value?: string | null):
  { mode: "email" | "whatsapp" | "team" | "none" | "other";
    email?: string; raw: string } | null {
  if (!value?.trim()) return null;
  const raw = value.trim();
  const t = raw.toLowerCase();
  const email = raw.match(/[\w.+-]+@[\w-]+\.[\w.]+/)?.[0]?.toLowerCase();
  if (/^(no|none|nobody|don'?t|do not|off)\b/.test(t))
    return { mode: "none", raw };
  if (/whatsapp/.test(t)) return { mode: "whatsapp", raw };
  if (email || /email|mail/.test(t)) return { mode: "email", email, raw };
  if (/team|everyone|all of us|in[- ]app|notification/.test(t))
    return { mode: "team", raw };
  return { mode: "other", raw };
}

const APP_ROLES = ["owner", "admin", "manager", "rep", "viewer"] as const;
/** Who-uses-it answer -> module permissions (config.permissions
 *  shape: view/edit/delete role lists). External users (customers,
 *  public) have no workspace role — reported in `external`, not
 *  silently granted. Owner/admin are never locked out by the
 *  permission layer, so they always stay in every list. */
export function parseAppUsers(value?: string | null): {
  permissions: { view: string[]; edit: string[]; delete: string[] };
  external: string[]; summary: string;
} | null {
  if (!value?.trim()) return null;
  const t = value.toLowerCase();
  const external = ["customers", "clients", "public", "vendors", "suppliers",
    "students", "patients", "members of the public"]
    .filter((w) => new RegExp(`\\b${w}\\b`).test(t));
  const named = new Set<string>(["owner", "admin"]);
  if (/\bmanager/.test(t)) named.add("manager");
  if (/\brep|staff|employee|team|sales/.test(t)) named.add("rep");
  if (/\bviewer|read[- ]only|view only/.test(t)) named.add("viewer");
  const everyone = /\beveryone|whole team|all (of )?(us|the team|staff)|entire team/.test(t);
  const only = /\bonly\b|only_me/.test(t);
  if (/only_me|only me|just me/.test(t)) named.delete("manager"), named.delete("rep"), named.delete("viewer");
  const viewOnly = /view[- ]only|read[- ]only|can (only )?(view|see)/.test(t);
  let view: string[], edit: string[], del: string[];
  if (everyone && !only) {
    view = [...APP_ROLES];
    edit = ["owner", "admin", "manager", "rep"];
    del = ["owner", "admin", "manager"];
  } else if (external.length && named.size === 2) {
    // Customers-only: no workspace role exists for them, so staff
    // manage the records until a customer portal exists.
    view = ["owner", "admin", "manager"];
    edit = ["owner", "admin", "manager"];
    del = ["owner", "admin", "manager"];
  } else if (named.size > 2 || only) {
    view = [...named];
    edit = viewOnly ? ["owner", "admin"]
      : [...named].filter((r) => r !== "viewer");
    del = [...named].filter((r) => ["owner", "admin", "manager"].includes(r));
  } else {
    view = [...APP_ROLES];
    edit = ["owner", "admin", "manager", "rep"];
    del = ["owner", "admin", "manager"];
  }
  const summary =
    `view: ${view.join(", ")} · edit: ${edit.join(", ")} · delete: ${del.join(", ")}` +
    (external.length
      ? ` · ${external.join(", ")} have no workspace role, so they cannot open it until invited`
      : "");
  return { permissions: { view, edit, delete: del }, external, summary };
}
/** Records answer -> entity names ("vehicles, customers, invoices"). */
export function parseAppRecords(value?: string | null): string[] {
  return parseGuidedList(value)
    .map((s) => s.replace(/\b(records?|data|list|tracker|tracking)\b/gi, "").trim())
    .filter((s) => s.length >= 2)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .slice(0, 8);
}
const RECORD_FIELD_WORDS =
  /^(customer |client |full |first |last )?(name|phone|mobile|email|amount|price|cost|date|status|address|notes?|description|quantity|qty|service|product|city|area|age|gender|company|category|type|priority|due date|payment|balance|remarks?)$/i;
/**
 * appRecords answer, field-list form ("customer name, phone,
 * service, amount, date, status" — what the questioning UI asks):
 * returns typed module fields, or null when the list reads as
 * entities ("vehicles, customers, invoices") instead.
 */
export function parseAppRecordFields(
  value?: string | null,
): { key: string; label: string; type: string; required: boolean;
     options?: string[] }[] | null {
  const parts = parseGuidedList(value);
  if (parts.length < 2) return null;
  const fieldLike = parts.filter((p) => RECORD_FIELD_WORDS.test(p.trim()));
  if (fieldLike.length < Math.ceil(parts.length / 2)) return null;
  return parts.slice(0, 16).map((part) => {
    const label = part.trim().charAt(0).toUpperCase() + part.trim().slice(1);
    const key = part.trim().toLowerCase()
      .replace(/^(customer|client)\s+name$/, "name")
      .replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    const t = part.toLowerCase();
    const type = /phone|mobile/.test(t) ? "phone"
      : /amount|price|cost|quantity|qty|age|balance|payment/.test(t) ? "number"
      : /date/.test(t) ? "date"
      : /status|stage/.test(t) ? "select"
      : /notes?|description|address|remarks?/.test(t) ? "textarea"
      : "text";
    return { key, label, type, required: key === "name",
      ...(type === "select"
        ? { options: ["New", "In progress", "Done"] } : {}) };
  });
}
/** Statuses answer -> status field options, user's words kept. */
export function parseAppStatus(value?: string | null): string[] {
  const preset = (value ?? "").trim().toLowerCase();
  if (preset === "simple") return ["New", "In progress", "Done"];
  if (preset === "approval") return ["Pending", "Approved", "Rejected"];
  if (preset === "pipeline")
    return ["New", "Contacted", "Quoted", "Won", "Lost"];
  if (preset === "none") return [];
  const options = parseGuidedList(value)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1)).slice(0, 12);
  return options.length >= 2 ? options : [];
}

/** Trigger answer -> workflow trigger_event. A dotted key is only
 *  accepted when it is a known trigger with a real producer
 *  (WORKFLOW_TRIGGERS) — a bogus key like "bogus.trigger" would
 *  build a workflow that can never fire, so it is rejected (null)
 *  and the caller falls back / clarifies instead. */
export function workflowTriggerKey(value?: string | null): string | null {
  if (!value) return null;
  const t = value.trim().toLowerCase();
  if (/^[a-z_]+\.[a-z_]+$/.test(t))
    return (WORKFLOW_TRIGGERS as readonly string[]).includes(t) ? t : null;
  const rules: [RegExp, string][] = [
    [/invoice.*overdue|overdue.*invoice|payment reminder/, "invoice.overdue"],
    [/task.*overdue|overdue.*task/, "task.overdue"],
    [/leave.*(request|applied|apply|submitted)|request.*leave/, "leave.requested"],
    [/invoice.*paid|payment (received|done|recorded)|paid invoice/, "invoice.paid"],
    [/deal.*won|won.*deal/, "deal.won"],
    [/deal.*lost|lost.*deal/, "deal.lost"],
    [/deal.*stage|stage.*chang|deal.*mov/, "deal.stage_changed"],
    [/form.*(submit|fill|respons)|submission/, "form.submitted"],
    [/(ticket|case).*assign|assign.*(ticket|case)/, "case.assigned"],
    [/(ticket|case).*(status|closed|resolved|reopened)/, "case.status_changed"],
    [/ticket|case|complaint|support request/, "case.created"],
    [/leave/, "leave.requested"],
    [/order.*(placed|created|received|comes)|new order|checkout/, "pos.order_created"],
    [/booking|appointment.*(book|creat)/, "booking.created"],
    [/subscriber|newsletter.*(join|signup|sign up)/, "subscriber.subscribed"],
    [/campaign.*sent/, "campaign.sent"],
    [/low stock|stock.*low|inventory.*low/, "inventory.low_stock"],
    [/(custom|module|app) record.*(updat|edit|chang)/, "custom_record.updated"],
    [/(custom|module|app) record.*(delet|remov)/, "custom_record.deleted"],
    [/custom record|module record|app record/, "custom_record.created"],
    [/deal/, "deal.created"],
    [/lead|enquir/, "lead.created"],
  ];
  return rules.find(([re]) => re.test(t))?.[1] ?? null;
}
/** Condition answer -> workflows.conditions. The engine matches one
 *  field by equality (or in-list); anything else is stored as a note
 *  the engine ignores, and `enforced:false` says so honestly. */
export function parseWorkflowCondition(value?: string | null):
  { conditions: Record<string, unknown>; enforced: boolean } | null {
  if (!value?.trim()) return null;
  const preset = value.trim().toLowerCase();
  if (preset === "always" || preset === "none" || preset === "every time")
    return { conditions: {}, enforced: true };
  if (preset === "urgent_only" || preset === "urgent only")
    return { conditions: { field: "priority", in: ["high", "urgent"] },
      enforced: true };
  if (preset === "high_value" || preset === "high value")
    return { conditions: { note: "only for high-value records" },
      enforced: false };
  const raw = value.trim()
    .replace(/^(only )?(when|if)\s+/i, "").replace(/[.]$/, "");
  const m = raw.match(/^([\w][\w ]*?)\s*(?:is|=|equals?|:)\s*(.+)$/i) ??
    raw.match(/^([\w][\w ]*?)\s+in\s+(.+)$/i);
  if (m) {
    const field = m[1].trim().toLowerCase().replace(/\s+/g, "_");
    const vals = parseGuidedList(m[2].replace(/^["']|["']$/g, ""));
    if (field && vals.length)
      return {
        conditions: vals.length > 1 ? { field, in: vals } : { field, equals: vals[0] },
        enforced: true,
      };
  }
  return { conditions: { note: raw }, enforced: false };
}

/** Campaign channel + audience answers -> campaigns.type + segment.
 *  Segment filtering understands source/status/min_score; the raw
 *  audience words ride along in segment.audience so nothing the
 *  user said is lost, even when it cannot filter yet. */
export function guidedCampaign(
  channel?: string | null, audience?: string | null,
): { type: string; segment: Record<string, unknown>; notes: string[] } {
  const notes: string[] = [];
  const c = (channel ?? "").toLowerCase();
  let type = "email";
  if (/whatsapp/.test(c)) type = "whatsapp";
  else if (/social|instagram|facebook|linkedin/.test(c)) type = "social";
  else if (/event|webinar|workshop/.test(c)) type = "event";
  else if (/ads?|advertis|google|meta/.test(c)) type = "ads";
  else if (/sms|text message/.test(c)) {
    type = "other";
    notes.push("SMS is not a campaign channel in YourBizz yet — stored as “other” with the channel noted; nothing will send by SMS.");
  } else if (/both/.test(c)) {
    type = "email";
    notes.push("Both channels chosen — a campaign sends on one channel, so this is an email campaign with WhatsApp noted; create a WhatsApp campaign too if you want both sent.");
  } else if (c && !/email|mail/.test(c)) type = "other";
  const segment: Record<string, unknown> = {};
  if (c) segment.channel = channel!.trim();
  const a = (audience ?? "").trim();
  if (a) {
    segment.audience = a;
    const t = a.toLowerCase();
    if (/\bhot\b/.test(t)) segment.min_score = 70;
    else if (/\bwarm\b/.test(t)) segment.min_score = 40;
    const status = ["new", "contacted", "qualified", "converted", "lost"]
      .find((s) => new RegExp(`\\b${s}\\b`).test(t));
    if (status) segment.status = status;
    const source = ["website", "referral", "walkin", "walk-in", "phone",
      "whatsapp", "instagram", "facebook", "google", "campaign"]
      .find((s) => t.includes(s));
    if (source) segment.source = source.replace("-", "");
    if (!segment.min_score && !segment.status && !segment.source)
      notes.push(`Audience “${a}” is saved on the campaign; the send filter only understands lead status/source/score today, so check the recipient list before sending.`);
  }
  return { type, segment, notes };
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10,
};
export interface GuidedSequenceStep {
  position: number; delay_days: number; subject: string; body: string;
  step_kind: "email" | "whatsapp" | "call" | "task";
}
/** Steps + channel answers -> sequence_steps rows. A count ("4
 *  steps") generates that many follow-up steps; a list ("welcome,
 *  reminder, offer") uses the user's own step names. */
export function parseSequenceSteps(
  steps?: string | null, channel?: string | null, sequenceName = "Follow-up",
): GuidedSequenceStep[] {
  const c = (channel ?? "").toLowerCase();
  const kind: GuidedSequenceStep["step_kind"] =
    /whatsapp/.test(c) ? "whatsapp"
    : /\bcall|phone\b/.test(c) ? "call"
    : /\btask\b/.test(c) ? "task" : "email";
  const raw = (steps ?? "").trim();
  const named = parseGuidedList(raw)
    .filter((s) => !/^\d+\s*(steps?|messages?|emails?)?$/i.test(s));
  const countMatch = raw.match(/\b(\d{1,2})\b/) ??
    raw.toLowerCase().match(new RegExp(`\\b(${Object.keys(NUMBER_WORDS).join("|")})\\b`));
  const count = named.length >= 2 ? Math.min(named.length, 10)
    : countMatch
      ? Math.min(10, Math.max(1,
          NUMBER_WORDS[countMatch[1].toLowerCase()] ?? parseInt(countMatch[1], 10)))
      : 0;
  if (!count) return [];
  const openers = [
    `Thanks for your interest in ${sequenceName} — here is a quick hello from our team.`,
    `Just checking in — any questions we can help with?`,
    `A quick reminder, and anything you need from us is one reply away.`,
    `Still thinking it over? Happy to share details or a quote.`,
    `Last note from us on this — reply anytime and we will pick it up.`,
  ];
  return Array.from({ length: count }, (_, i) => {
    const label = named.length >= 2
      ? named[i].charAt(0).toUpperCase() + named[i].slice(1)
      : i === 0 ? `Welcome — ${sequenceName}`
      : `Follow-up ${i} — ${sequenceName}`;
    return {
      position: i,
      delay_days: i === 0 ? 0 : i * 2,
      subject: kind === "call" ? `Call: ${label}`
        : kind === "task" ? `Task: ${label}` : label,
      body: kind === "call"
        ? `Call the lead about ${sequenceName}. ${openers[Math.min(i, openers.length - 1)]}`
        : kind === "task"
          ? `Follow up on ${sequenceName} (step ${i + 1} of ${count}).`
          : `Hello,\n\n${openers[Math.min(i, openers.length - 1)]}\n\n— Team`,
      step_kind: kind,
    };
  });
}

/** GST answer -> rate (+ whether the amount already includes it). */
export function parseGstRate(value?: string | null):
  { rate: number; inclusive: boolean } | null {
  if (!value?.trim()) return null;
  const t = value.toLowerCase();
  if (/no gst|without gst|exempt|nil|zero|0\s*%/.test(t))
    return { rate: 0, inclusive: false };
  const m = t.match(/(\d{1,2}(?:\.\d+)?)\s*%/) ??
    t.match(/^\s*(\d{1,2}(?:\.\d+)?)\s*$/) ??
    t.match(/\b(5|12|18|28)\b/);
  if (!m) return null;
  const rate = Number(m[1]);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) return null;
  return { rate, inclusive: /includ|inclusive|incl\.|with gst added/.test(t) };
}
/** Due-date answer -> ISO date. Relative ("in 15 days", "end of
 *  month", "tomorrow") and explicit ("25 Dec 2026", ISO) forms. */
export function parseDueDate(
  value?: string | null, today = new Date(),
): string | null {
  if (!value?.trim()) return null;
  const t = value.trim().toLowerCase();
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const addDays = (n: number) => {
    const d = new Date(Date.UTC(
      today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
    d.setUTCDate(d.getUTCDate() + n);
    return iso(d);
  };
  const explicit = t.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (explicit) return explicit[0];
  if (/\btoday\b/.test(t)) return addDays(0);
  if (/\btomorrow\b/.test(t)) return addDays(1);
  const days = t.match(/\b(\d{1,3})[\s_]*days?\b/) ??
    t.match(new RegExp(`\\b(${Object.keys(NUMBER_WORDS).join("|")})\\s*days?\\b`));
  if (days) return addDays(NUMBER_WORDS[days[1]] ?? parseInt(days[1], 10));
  const weeks = t.match(/\b(\d{1,2})\s*weeks?\b/);
  if (weeks) return addDays(parseInt(weeks[1], 10) * 7);
  if (/end of (the )?month|month end/.test(t)) {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0));
    return iso(d);
  }
  const months: Record<string, number> = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7,
    sep: 8, oct: 9, nov: 10, dec: 11,
  };
  const named = t.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?:\s+(\d{4}))?\b/) ??
    t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/);
  if (named) {
    const dayFirst = /^\d/.test(named[0]);
    const day = parseInt(dayFirst ? named[1] : named[2], 10);
    const month = months[dayFirst ? named[2] : named[1]];
    let year = named[3] ? parseInt(named[3], 10) : today.getUTCFullYear();
    let d = new Date(Date.UTC(year, month, day));
    if (!named[3] && d.getTime() < Date.UTC(
        today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())) {
      year += 1;
      d = new Date(Date.UTC(year, month, day));
    }
    return iso(d);
  }
  return null;
}
export interface GuidedInvoiceItem {
  description: string; qty: number; unitPrice: number;
}
/** Items answer -> invoice line items. Accepts "2 x Chairs @ ₹5,000,
 *  Table 12000", "Chairs - 5000 x2", or a plain list (price 0,
 *  reported by the caller rather than invented). */
export function parseInvoiceItems(value?: string | null): GuidedInvoiceItem[] {
  if (!value?.trim()) return [];
  const cleaned = value.replace(/(\d),(?=\d{3}\b)/g, "$1");
  const parts = cleaned.split(/\s*(?:;|\n|\band\b)\s*/i)
    .flatMap((p) => p.split(/\s*,\s*(?=[A-Za-z0-9])/))
    .map((s) => s.trim()).filter(Boolean).slice(0, 20);
  const items: GuidedInvoiceItem[] = [];
  for (const part of parts) {
    let qty = 1;
    let rest = part;
    const qtyFirst = rest.match(/^(\d{1,4})\s*(?:x|×|nos?\.?|pcs?\.?|qty)\s+(.+)$/i);
    if (qtyFirst) { qty = parseInt(qtyFirst[1], 10); rest = qtyFirst[2]; }
    const qtyLast = rest.match(/^(.+?)\s*(?:x|×)\s*(\d{1,4})$/i);
    if (qtyLast && /\d/.test(qtyLast[1])) {
      qty = parseInt(qtyLast[2], 10); rest = qtyLast[1];
    }
    const priced = rest.match(
      /^(.+?)\s*(?:@|at|[-–—:=]|₹|rs\.?)\s*(?:₹|rs\.?)?\s*([\d]+(?:\.\d+)?)\s*(?:each|per unit|\/-)?$/i) ??
      rest.match(/^(.+?)\s+([\d]{2,}(?:\.\d+)?)$/);
    const description = (priced ? priced[1] : rest)
      .replace(/^(items?|line items?)\s*:\s*/i, "")
      .replace(/[₹]/g, "").trim();
    if (!description || description.length < 2) continue;
    items.push({
      description: description.charAt(0).toUpperCase() + description.slice(1),
      qty: Math.max(1, qty),
      unitPrice: priced ? Number(priced[2]) : 0,
    });
  }
  return items;
}
/** Priority answer -> cases/tasks priority value. */
export function parsePriority(value?: string | null): string | null {
  if (!value) return null;
  const t = value.toLowerCase();
  if (/urgent|critical|asap|immediate|p0|p1/.test(t)) return "urgent";
  if (/high|important|p2/.test(t)) return "high";
  if (/low|minor|whenever|p4/.test(t)) return "low";
  if (/medium|normal|regular|p3/.test(t)) return "medium";
  return null;
}

export interface GenerationOptions { seed?: number | string }
const GOAL_GENERIC_LABELS: Record<GoalKey, string> = {
  booking: "Request an appointment / booking", sales: "View services and pricing",
  leads: "Send enquiries / get a quote", calls: "Call or WhatsApp us", visit: "Visit us in person",
};
export function guidedQuestions(prompt: string): GuidedQuestion[] {
  const spec = extractBriefSpec(prompt);
  if (spec.explicit) {
    // The brief already answered variant/goal/style (business type,
    // buttons, palette/vibe). Only bracket slots are missing.
    const questions: GuidedQuestion[] = [];
    if (spec.placeholders.some((x) => /name|shop|business/i.test(x)) && !spec.businessName)
      questions.push({ id: "businessName", freeText: true, inputType: "text",
        question: "Your brief left the shop name blank — what should the site call the business?",
        options: [{ value: "workspace", label: "Use my workspace name", recommended: true }] });
    if (spec.placeholders.some((x) => /city|location|town/i.test(x)) && !spec.city)
      questions.push({ id: "location", freeText: true, inputType: "text",
        question: "Your brief left the city blank — which city is the business in?",
        options: [{ value: "", label: "Add the city later — keep copy location-neutral for now", recommended: true }] });
    return questions;
  }
  const a = analyzePrompt(prompt);
  const ind = effectiveIndustry(a, mulberry32(a.seed));
  const questions: GuidedQuestion[] = [];
  if (!a.variant) {
    questions.push({ id: "variant",
      question: a.knownIndustry
        ? `What kind of ${ind.label} is this website for?`
        : `How will customers use your ${a.subject ?? "business"}?`,
      options: ind.variants.map((v, i) => ({ value: v.value, label: v.label, recommended: i === 0 })) });
  }
  if (!a.goal) {
    const order: GoalKey[] = [ind.defaultGoal, "booking", "leads", "sales", "calls", "visit"]
      .filter((g, i, arr) => arr.indexOf(g) === i) as GoalKey[];
    questions.push({ id: "goal", question: "What should visitors primarily do?",
      options: order.slice(0, 4).map((g, i) => ({
        value: g, label: ind.goalLabels[g] ?? GOAL_GENERIC_LABELS[g], recommended: i === 0 })) });
  }
  if (!a.style && a.tone === "neutral") {
    const themes = [...ind.themes, "dark", "minimal", "cream"]
      .filter((t, i, arr) => t in PAGE_THEMES && arr.indexOf(t) === i).slice(0, 4) as PageTheme[];
    questions.push({ id: "style", question: "What look should the page have?",
      options: themes.map((t, i) => ({
        value: t, label: `${PAGE_THEMES[t].label} — ${THEME_BLURB[t]}`, recommended: i === 0 })) });
  }
  return questions;
}

/* ---------------- page composition ---------------- */
export interface WorkspaceContext {
  orgName: string;
  products?: { name: string; price: number }[];
  phone?: string; email?: string; address?: string;
  hasTestimonials?: boolean;
}
export interface PageDesign {
  [k: string]: unknown;
  headingFont?: string; bodyFont?: string;
  bg?: string; text?: string; brand?: string; button?: string; buttonText?: string;
  /** Theme-shade variants rotated per generation (palette family kept). */
  surface?: string; muted?: string; accent?: string;
  radius?: number; brandName?: string;
  /** Composition archetype + traits (variety.ts); buttonStyle/spacing
   *  are already baked into button colours/radius and block padding. */
  archetype?: string; buttonStyle?: string; spacing?: number; voice?: string;
  /** Real theme key when pages.theme holds a DB-safe fallback. */
  themeKey?: string;
}
export interface PageDraft {
  title: string; blocks: PageBlock[]; theme: PageTheme;
  design: PageDesign;
  meta: { industry: string; goal: GoalKey; tone: ToneKey; layout: string; seed: number;
          variant: string | null; location: string | null; theme: PageTheme;
          subject: string | null; knownIndustry: boolean; imageQuery: string;
          seoTitle: string; seoDescription: string; brief?: BriefSpec;
          /** Briefed nav labels, exactly as listed. */
          nav?: string[];
          /** Requested integration flow keys. */
          flows?: BriefFlowKey[];
          analytics?: { enabled: boolean; pageViews: boolean; conversions: boolean };
          /** Composition archetype id/label for this generation. */
          archetype?: string; archetypeLabel?: string; voice?: string;
          /** Guided answers this draft was built from (slot -> value). */
          guided?: Record<string, string>;
          /** Honest shortfalls (gallery count, placeholder address…). */
          assumptions?: string[] };
}
const TONE_THEMES: Record<string, PageTheme[]> = {
  premium: ["dark", "royal", "rose"], budget: ["sunshine", "cream", "ocean"],
  bold: ["dark", "terracotta", "sunshine"], traditional: ["cream", "terracotta", "rose"],
  modern: ["minimal", "slate", "ocean"], friendly: ["cream", "sunshine", "rose"],
};
const GOAL_CTA_GENERIC: Record<GoalKey, string[]> = {
  booking: ["Book now", "Reserve your slot"], sales: ["See prices & order", "Shop now"],
  leads: ["Get a free quote", "Send an enquiry"], calls: ["Call / WhatsApp us"],
  visit: ["Plan your visit", "Get directions"],
};
const SECTION_HEADINGS: Record<string, string[]> = {
  services: ["What we offer", "Our services", "Services & prices", "Everything under one roof"],
  pricing: ["Transparent pricing", "Pricing", "Plans & prices", "Honest prices, no surprises"],
  gallery: ["A look inside", "Gallery", "Recent work", "See it for yourself"],
  testimonials: ["What customers say", "Loved by our customers", "Real reviews", "Word of mouth"],
  faq: ["Common questions", "FAQs", "Good to know", "Questions, answered"],
  products: ["Popular picks", "Our products", "Best sellers", "Shop favourites"],
  contact: ["Visit us", "Contact & timings", "Find us here", "Get in touch"],
  carousel: ["Highlights", "See it in motion", "Featured", "Take a look"],
  quote: ["Request a quote", "Get an honest quote", "Price it for me"],
  appointment: ["Book an appointment", "Pick a time", "Reserve your slot"],
};

/** Goal answer (key or phrase: "get bookings", "sell products",
 *  "calls on WhatsApp") -> GoalKey. Exported for preview/tests. */
export function normalizeGoal(g?: string | null): GoalKey | null {
  if (!g) return null;
  const t = g.trim().toLowerCase();
  const map: Record<string, GoalKey> = {
    booking: "booking", appointment: "booking", book: "booking",
    sales: "sales", pricing: "sales", sell: "sales",
    leads: "leads", lead: "leads", enquiry: "leads",
    calls: "calls", call: "calls", visit: "visit",
  };
  if (map[t]) return map[t];
  if (/\b(book|booking|appointment|reservation|reserve|trial|demo class|site visit)/.test(t))
    return "booking";
  if (/\b(sell|sales|shop|order|buy|pricing|prices|products|store|e-?commerce)/.test(t))
    return "sales";
  if (/\b(call|phone|whatsapp)/.test(t)) return "calls";
  if (/\b(visit|walk[- ]?in|footfall|directions|find us)/.test(t)) return "visit";
  if (/\b(lead|enquir|quote|sign ?up|admission|callback|contact)/.test(t))
    return "leads";
  return null;
}
function fill(template: string, ctx: { name: string; location: string | null; audience: string; variant: string }) {
  return template
    .replaceAll("{name}", ctx.name)
    .replaceAll("{location}", ctx.location ? ` in ${ctx.location}` : "")
    .replaceAll("{audience}", ctx.audience)
    .replaceAll("{variant}", ctx.variant)
    .replace(/\s+/g, " ").replace(/\s+([,.])/g, "$1").trim();
}

/* Generation variation: an explicit seed reproduces a page exactly;
 * the default is a fresh nonce plus a rotation counter, so repeating
 * the same prompt rotates layout archetype / radius / copy instead of
 * returning an identical site. The counter (not just randomness)
 * guarantees consecutive generations actually differ. */
let generationCounter = 0;
/**
 * Fresh seed for a new generation (site-plan path): time + nonce
 * entropy in the high digits, with the generation counter encoded
 * in the variantIndex slot (seed % 997). Consecutive calls therefore
 * step the stratified design dimensions by one — guaranteeing the
 * next site differs in layout/theme/copy — while the stored seed
 * still reproduces that exact site at build time.
 */
export function freshGenerationSeed(): number {
  const counter = generationCounter++;
  const entropy = (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
  return ((entropy % 4000000) * 997 + (counter % 997)) >>> 0;
}
function resolveSeed(explicit: number | string | undefined, promptSeed: number):
  { seed: number; variantIndex: number } {
  if (explicit !== undefined && explicit !== null && explicit !== "") {
    const seed = typeof explicit === "number"
      ? explicit >>> 0 : hashSeed(String(explicit));
    return { seed: (seed ^ promptSeed) >>> 0, variantIndex: seed % 997 };
  }
  const variantIndex = generationCounter++;
  const nonce = (Date.now() ^ Math.floor(Math.random() * 0xffffffff) ^
    Math.imul(variantIndex + 1, 0x9e3779b1)) >>> 0;
  return { seed: (nonce ^ promptSeed) >>> 0, variantIndex };
}
/** Lighten (amt>0) or darken (amt<0) a #rrggbb colour by a fraction. */
function shadeHex(hex: string, amt: number): string {
  const m = hex.match(/^#([0-9a-f]{6})$/i);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const ch = (v: number) => Math.max(0, Math.min(255,
    Math.round(amt >= 0 ? v + (255 - v) * amt : v * (1 + amt))));
  const [r, g, b] = [ch(n >> 16 & 255), ch(n >> 8 & 255), ch(n & 255)];
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`.toUpperCase();
}

function buildPage(prompt: string, businessName: string,
  answers: GuidedAnswers, ctx?: WorkspaceContext,
  options: GenerationOptions = {}): PageDraft {
  const a = analyzePrompt(prompt, businessName);
  const spec = extractBriefSpec(prompt);
  const ind = effectiveIndustry(a, mulberry32(a.seed));
  // Brief name wins; the workspace/org name is only the fallback for
  // a [Shop Name] slot or a brief that never names the business.
  // A placeholder passed as the name ("[Shop Name]") resolves to
  // nothing and falls through to the workspace name.
  // Guided answers (flat or answers-map) steer the build: name and
  // city into copy, goal into CTA + section emphasis, style into
  // theme + tone, sections into the included section list.
  const ans = resolveGuidedAnswers(answers);
  const styleAnswer = guidedStyle(ans.style);
  const title = [spec.businessName,
    ans.businessName && ans.businessName !== "workspace"
      ? ans.businessName : null,
    businessName, a.businessNameHint, ctx?.orgName]
    .map((candidate) => stripBracketPlaceholders((candidate ?? "").trim()))
    .find(Boolean) || "My Business";
  const variant = ans.variant && ind.variants.some((v) => v.value === ans.variant)
    ? ans.variant : a.variant;
  const variantLabel = ind.variants.find((v) => v.value === variant)?.label ?? null;
  const goal = normalizeGoal(ans.goal) ?? a.goal ?? ind.defaultGoal;
  const tone = (ans.tone && ans.tone in TONE_THEMES ? ans.tone
    : styleAnswer.tone ?? a.tone) as ToneKey;
  const location = ans.city || a.location;
  const audience = ans.audience || a.audience || DEFAULT_AUDIENCE[a.industry] || "customers";
  const { seed: generationSeed, variantIndex } =
    resolveSeed(options.seed ?? answers.seed, a.seed);
  const rng = mulberry32(hashSeed(
    `${generationSeed}|${variant ?? ""}|${goal}|${tone}|${ans.style ?? ""}`));
  const rotate = <T,>(arr: readonly T[], n: number): T[] => {
    if (!arr.length) return [];
    const start = Math.floor(rng() * arr.length);
    return Array.from({ length: Math.min(n, arr.length) }, (_, i) => arr[(start + i) % arr.length]);
  };
  /** Rotation anchored on the variant index: consecutive generations
   *  step through copy/image/testimonial variants in order. */
  const rotateFrom = <T,>(arr: readonly T[], n: number, start: number): T[] => {
    if (!arr.length) return [];
    const s = ((start % arr.length) + arr.length) % arr.length;
    return Array.from({ length: Math.min(n, arr.length) },
      (_, i) => arr[(s + i) % arr.length]);
  };
  const pickRotated = <T,>(arr: readonly T[], offset = 0): T =>
    arr[(((variantIndex + offset) % arr.length) + arr.length) % arr.length];

  // Variation rotates within the brief's constraints: an explicit
  // style/palette/font from the brief is preserved exactly,
  // everything the brief left open is stratified-sampled from the
  // expanded pools in variety.ts. Stratified = index steps by a
  // coprime stride per generation, so consecutive generations of
  // the same prompt are guaranteed different layout/theme/copy
  // (the old correlated rotation cycled with period 2-3, which is
  // why repeats looked hardcoded). The prompt offset means
  // different prompts start at different points in each pool.
  const promptOffset = a.seed % 997;
  const archetype: Archetype = stratifiedPick(
    ARCHETYPES, variantIndex, promptOffset, 1);
  const toneThemes = (TONE_THEME_POOLS[tone] ?? []) as PageTheme[];
  const themePool = [...new Set(tone !== "neutral"
    ? [...(ind.themes as PageTheme[]).filter((t) => toneThemes.includes(t)),
       ...toneThemes]
    : [...(ind.themes as PageTheme[]),
       ...((INDUSTRY_THEME_EXTRAS[a.industry] ?? []) as PageTheme[])],
  )].filter((t) => t in PAGE_THEMES);
  const theme: PageTheme =
    styleAnswer.theme
    ?? a.style ?? stratifiedPick(themePool, variantIndex, promptOffset + 11, 7);
  const fontMoods = TONE_FONT_MOODS[tone] ?? TONE_FONT_MOODS.neutral;
  const headingPool = [...ind.fonts,
    ...(INDUSTRY_FONT_EXTRAS[a.industry] ?? [])];
  const pairingPool = FONT_PAIRINGS.filter((f) => tone !== "neutral"
    ? fontMoods.includes(f.mood)
    : headingPool.includes(f.heading));
  const pairing = stratifiedPick(
    pairingPool.length ? pairingPool : FONT_PAIRINGS,
    variantIndex, promptOffset + 23, 5);
  const headingFont = spec.fonts.heading ?? pairing.heading;
  const bodyFont = spec.fonts.body ?? pairing.body;
  const heroPool = TONE_HERO_POOLS[tone] ?? TONE_HERO_POOLS.neutral;
  const industrySalt = [...a.industry].reduce(
    (n, c) => n + c.charCodeAt(0), 0);
  const layout: string = stratifiedPick(
    heroPool, variantIndex,
    promptOffset + industrySalt + (tone === "budget" ? 2 : 0), 1);
  const radius = archetype.radius;

  const fctx = { name: title, location, audience, variant: variantLabel ?? ind.label };
  // Subject-led pages (unknown business / niche subject) already
  // carry subject-composed copy; generic industry extras would
  // dilute it back into template filler, so they are skipped there.
  const subjectLedCopy = Boolean(a.subject &&
    ind.headlines.some((h) => h.toLowerCase().includes(a.subject!)));
  const extra = subjectLedCopy
    ? { headlines: [], subs: [], abouts: [] } : extraCopy(a.industry);
  const headlineBank = [...ind.headlines, ...extra.headlines];
  const subBank = [...ind.subs, ...extra.subs];
  const aboutBank = [...ind.abouts, ...extra.abouts];
  const ctaBank = [...new Set([
    ...(ind.ctas[goal] ?? []), ...GOAL_CTA_BANK[goal],
    ...(GOAL_CTA_GENERIC[goal] ?? [])])];
  // Coherence gate (CTA): a CTA from another trade's catalogue
  // ("Book my chair" on a coffee shop) is replaced from this
  // industry's bank. A button the brief itself named is user
  // intent and stays.
  const coherenceOpts = {
    subject: a.subject,
    allowed: [...spec.buttons, ...a.services.map((s) => s.name),
      ...(ctx?.products ?? []).map((p) => p.name)],
  };
  const foreignIn = (text: string) =>
    findForeignIndustryTerms(text, a.industry, coherenceOpts);
  let cta = spec.buttons[0] ??
    stratifiedPick(ctaBank, variantIndex, promptOffset + 31, 3);
  if (!spec.buttons.length && foreignIn(cta).length)
    cta = ctaBank.find((c) => !foreignIn(c).length) ??
      GOAL_CTA_GENERIC[goal][0];
  const subStart = stratifiedIndex(
    variantIndex, promptOffset + 41, subBank.length, 7);
  const baseSub = fill(subBank[subStart], fctx);
  let heroSub = spec.explicit && spec.tagline
    ? `${spec.tagline}${spec.vibe ? ` A ${spec.vibe} ${spec.businessType ?? ind.label}` : ` ${titleCase(spec.businessType ?? ind.label)}`}${location ? ` in ${location}` : ""} — ${baseSub.startsWith(title) ? baseSub : baseSub.charAt(0).toLowerCase() + baseSub.slice(1)}`
    : baseSub;
  if (variantLabel && !spec.explicit) heroSub = `${variantLabel}${location ? ` in ${location}` : ""} — ${heroSub.charAt(0).toLowerCase()}${heroSub.slice(1)}`;
  if (tone === "premium" && !spec.explicit) heroSub += " A premium experience, start to finish.";
  if (tone === "budget") heroSub += " Honest, pocket-friendly pricing — no surprises.";

  // Services: prompt-named first (exact prices), catalogue fills the rest;
  // workspace products win when present (real data over templates).
  let services: { name: string; price: number; desc: string; features: string[];
    dietary?: DietaryTag[]; category?: string }[];
  if (ctx?.products?.length) {
    services = ctx.products.slice(0, 8).map((p) => ({
      name: p.name, price: p.price, desc: "", features: ["Transparent pricing", "GST invoice available"] }));
  } else {
    const promptNames = new Set(a.services.map((s) => s.name.toLowerCase()));
    const fromPrompt = a.services.map((s) => {
      const cat = ind.services.find((c) => c.name.toLowerCase().includes(s.name.toLowerCase())
        || s.name.toLowerCase().includes(c.name.toLowerCase().split(" ")[0]));
      return { name: s.name, price: s.price, desc: cat?.desc ?? "",
        features: cat?.features ?? ["Transparent pricing", "No hidden charges"],
        ...(cat?.dietary ? { dietary: cat.dietary } : {}) };
    });
    const catalogue = ind.services.filter((s) => !promptNames.has(s.name.toLowerCase()));
    const subjectLed = Boolean(a.subject && a.subject.split(" ").length >= 2);
    const startAt = subjectLed || !catalogue.length ? 0
      : variantIndex % Math.min(3, catalogue.length);
    const rotated = [...catalogue.slice(startAt), ...catalogue.slice(0, startAt)];
    const fillers = [...rotated.filter((s) => s.price > 0), ...rotated.filter((s) => s.price === 0)]
      .map((s) => ({ name: s.name, price: s.price, desc: s.desc,
        features: s.features ?? [s.desc, "No hidden charges"],
        ...(s.dietary ? { dietary: s.dietary } : {}) }));
    services = [...fromPrompt, ...fillers].slice(0, Math.max(6, fromPrompt.length));
  }
  if (spec.menuCategories.length) {
    services = spec.menuCategories.flatMap((cat) =>
      cat.items.map((item) => ({
        name: item.name, price: item.price,
        desc: `${cat.name} · ${item.desc}`,
        features: item.features ?? [cat.name],
        category: cat.name,
        dietary: item.dietary ?? inferDietary(item.name, item.desc),
      })));
  }
  // Dietary badges on food/drink items (explicit catalogue value
  // wins; prompt-named items are inferred deterministically).
  const foodIndustry = a.industry === "cafe" || a.industry === "restaurant";
  if (foodIndustry) {
    services = services.map((item) => ({
      ...item,
      dietary: (item as { dietary?: DietaryTag[] }).dietary ??
        inferDietary(item.name, item.desc),
    })) as typeof services;
  }
  /* Coherence gate (services): any item carrying another trade's
   * signature/catalogue terms is regenerated from THIS industry's
   * catalogue (or subject-derived services for an unknown trade) —
   * never shipped, never silently dropped without replacement when
   * the catalogue has more to offer. Prompt-named services and real
   * workspace products are user intent and exempt (coherenceOpts). */
  {
    const present = new Set(services.map((s) => s.name.toLowerCase()));
    const pool: { name: string; price: number; desc: string;
      features?: string[]; dietary?: DietaryTag[] }[] = [
      ...ind.services,
      ...(ind.menuCategories ?? []).flatMap((c) => c.items),
      ...(a.subject ? derivedServices(a.subject, a, mulberry32(a.seed)) : []),
    ].filter((s) => !present.has(s.name.toLowerCase()) &&
      !foreignIn(`${s.name} ${s.desc}`).length);
    services = services.flatMap((item) => {
      if (item.category && foreignIn(item.category).length)
        item = { ...item,
          category: foodIndustry ? "Our menu" : "Our services" };
      if (!foreignIn(`${item.name} ${item.desc}`).length) return [item];
      const replacement = pool.shift();
      if (!replacement) return [];
      return [{ name: replacement.name, price: replacement.price,
        desc: replacement.desc,
        features: replacement.features ??
          [replacement.desc, "No hidden charges"],
        ...(replacement.dietary ? { dietary: replacement.dietary } : {}),
        ...(item.category ? { category: item.category } : {}) }];
    });
  }
  // Category headings get the same gate ("Hair" over a café menu
  // becomes the industry's own menu/services heading).
  const repairedCategories = spec.menuCategories.map((cat) => ({
    ...cat,
    name: foreignIn(cat.name).length
      ? (foodIndustry ? "Our menu" : "Our services") : cat.name,
    items: cat.items.filter((i) =>
      !foreignIn(`${i.name} ${i.desc}`).length),
  })).filter((cat) => cat.items.length);
  const priced = services.filter((s) => s.price > 0);

  /* Coherence gate (§32.4): every headline/sub/about must be about THIS
   * business. Candidates are tried in seeded order; incoherent ones
   * (template-slot gibberish, cross-industry mixing) are skipped, and
   * a composed fallback guarantees a coherent result — generation
   * never ships a headline the validator would reject. */
  const coherenceCtx = {
    businessName: title, industry: a.industry, subject: a.subject,
    keywords: industryKeywords(a.industry),
    serviceNames: services.map((s) => s.name),
  };
  const subjectLabel = a.subject ? titleCase(a.subject) : titleCase(ind.label);
  const pickHeadline = (): string => {
    const start = stratifiedIndex(
      variantIndex, promptOffset + 53, headlineBank.length, 11);
    for (const raw of rotateFrom(headlineBank, headlineBank.length, start)) {
      const filled = fill(raw, fctx);
      if (headlineCoherence(filled, coherenceCtx).ok) return filled;
    }
    return `${subjectLabel} at ${title}${location ? ` in ${location}` : ""}`;
  };
  const pickCopy = (bank: string[], fallback: string, exclude = "",
    start?: number): string => {
    const ordered = start === undefined
      ? rotate(bank, bank.length) : rotateFrom(bank, bank.length, start);
    for (const raw of ordered) {
      const filled = fill(raw, fctx);
      if (filled && filled !== exclude && !copyGibberish(filled) &&
          !foreignIn(filled).length) return filled;
    }
    return fallback;
  };
  if (copyGibberish(heroSub) || foreignIn(heroSub).length) {
    heroSub = pickCopy(subBank,
      `${subjectLabel} for ${audience}${location ? ` in ${location}` : ""} — clear pricing, easy booking, work we stand behind.`);
    if (variantLabel) heroSub = `${variantLabel}${location ? ` in ${location}` : ""} — ${heroSub.charAt(0).toLowerCase()}${heroSub.slice(1)}`;
  }
  const aboutText = (() => {
    let text = pickCopy(aboutBank,
      `${title} specialises in ${a.subject ?? ind.label}. Clear quotes before we begin, honest timelines, and support after — that is why customers come back and recommend us.`,
      "", stratifiedIndex(variantIndex, promptOffset + 67, aboutBank.length, 13));
    // Brief story/origin details belong in the about copy verbatim-ish,
    // not summarised away (bean origin for a café, founding story…).
    const sentence = (raw: string) => {
      const clean = raw.trim().replace(/\s+/g, " ");
      return clean.charAt(0).toUpperCase() + clean.slice(1) +
        (/[.!?]$/.test(clean) ? "" : ".");
    };
    if (spec.origin && !text.toLowerCase().includes(
        spec.origin.toLowerCase().slice(0, 24)))
      text = `${text} ${sentence(spec.origin)}`;
    if (spec.story && !text.toLowerCase().includes(
        spec.story.toLowerCase().slice(0, 24)))
      text = `${text} ${sentence(spec.story)}`;
    const explicit = ans.audience || a.audience;
    return explicit && !text.toLowerCase().includes(explicit.toLowerCase())
      ? `${text} Especially for ${explicit}.` : text;
  })();
  const ctaSub = pickCopy(subBank,
    `Tell us what you need and we will confirm price and next steps before you commit.`,
    heroSub.replace(/^[^—]+— /, ""),
    stratifiedIndex(variantIndex, promptOffset + 71, subBank.length, 17));
  const imageAlt = `${subjectLabel} at ${title}${location ? ` in ${location}` : ""}`;
  const primaryButton = { id: "btn-primary", label: cta, href: "#enquire", kind: "primary" };

  /* Coherence gate (FAQs/testimonials): foreign-trade items are
   * filtered and backfilled from this industry's own pool (or
   * subject copy for an unknown trade), so a coffee page never
   * answers salon questions or quotes a haircut review. */
  const faqPool = (() => {
    const clean = ind.faqs.filter(([q, ans]) =>
      !foreignIn(`${fill(q, fctx)} ${fill(ans, fctx)}`).length);
    if (clean.length >= 3) return clean;
    const fallback = a.subject
      ? subjectCopy(a.subject, a).faqs : getIndustry("generic").faqs;
    return [...clean, ...fallback.filter(([q]) =>
      !clean.some(([cq]) => cq === q))];
  })();
  const testimonialPool = (() => {
    const clean = ind.testimonials.filter((t) =>
      !foreignIn(`${t.quote} ${t.role}`).length);
    if (clean.length >= 2) return clean;
    const subject = a.subject ?? ind.label;
    return [...clean,
      { name: "Happy customer", role: "Verified enquiry",
        quote: `Booked ${subject} through this page — confirmed on WhatsApp, done exactly as quoted.` },
      { name: "Regular client", role: "Repeat customer",
        quote: `We keep coming back for ${subject}. Fair price, punctual, no upselling.` },
    ].slice(0, Math.max(3, clean.length));
  })();
  // A form purpose from another trade (stale guided answer: salon
  // booking form on a coffee-shop build) is regenerated without the
  // mismatched purpose answer.
  const PURPOSE_INDUSTRY: Record<string, string[]> = {
    "salon-booking": ["salon"], "clinic-appointment": ["clinic"],
    "gym-trial": ["gym"], "restaurant-reservation": ["cafe", "restaurant"],
    "school-admissions": ["school"], "coaching-enquiry": ["coaching", "school"],
    "realestate-enquiry": ["realestate"],
  };
  let formDraft = generateFormDraft(prompt, answers);
  if (PURPOSE_INDUSTRY[formDraft.purpose] &&
      !PURPOSE_INDUSTRY[formDraft.purpose].includes(a.industry)) {
    const { formPurpose: _dropped, ...restAnswers } = answers;
    const restMap = { ...(answers.answers ?? {}) };
    delete restMap.formPurpose;
    formDraft = generateFormDraft(prompt,
      { ...restAnswers, answers: restMap });
    // Detection itself must never reintroduce the mismatch.
    if (PURPOSE_INDUSTRY[formDraft.purpose] &&
        !PURPOSE_INDUSTRY[formDraft.purpose].includes(a.industry))
      formDraft = generateFormDraft(
        `enquiry form for ${a.subject ?? ind.label}`, {});
  }
  // Curated pool, deduped. Hero takes [0], about [1]; the gallery
  // starts after them (see galleryImages below) so the same photo
  // does not lead three sections. Live search replaces these with
  // verified relevant photos (images.ts); curated URLs are verified
  // and pruned there too before anything is stored.
  const images = [...new Set(rotateFrom(ind.images, ind.images.length,
    stratifiedIndex(variantIndex, promptOffset + 83, ind.images.length, 3)))].map(unsplash);
  const galleryCount = spec.galleryCount?.max ?? 4;
  const galleryImages = (images.length > 2
    ? [...images.slice(2), ...images.slice(0, 2)] : images)
    .slice(0, galleryCount);
  const phone = ctx?.phone ?? spec.phone ??
    prompt.match(/(?<!\d)(?:\+91[\s-]?)?([6-9]\d{9})(?!\d)/)?.[1] ?? "";
  // spec.email is a real address only — "[owner@email]" never lands here.
  const email = ctx?.email ?? spec.email ?? "";
  // Default hours are an editable assumption, labelled as such in
  // the copy itself — never presented as the business's real hours.
  const hoursPlaceholder = !spec.hours;
  const hoursText = spec.hours ??
    "Open daily · 8:00 AM – 10:00 PM (hours to be confirmed — edit in Pages)";
  // Contact specifics: real address from workspace/brief wins; with
  // none, a clearly editable placeholder (never a fake street) so the
  // location section is complete and obviously needs the real one.
  const realAddress = ctx?.address?.trim() || spec.address || "";
  const address = realAddress ||
    `Add your street address here${location ? `, ${location}` : ""} (edit me)`;
  const mapQuery = realAddress
    ? `${title}, ${realAddress}` : [title, location].filter(Boolean).join(", ");
  const contactFields = {
    phone, email, address, location: location ?? "", hours: hoursText,
    mapQuery,
    ...(realAddress ? {} : { addressPlaceholder: true }),
    ...(hoursPlaceholder ? { hoursPlaceholder: true } : {}),
  };

  const variantFor = (type: string): string => {
    const v = archetype.variants as Record<string, string>;
    return v[type] ?? "cards";
  };
  const headingFor = (type: string) => {
    if (type === "services" && ctx?.products?.length) return "What we offer";
    const bank = SECTION_HEADING_BANK[type] ?? SECTION_HEADINGS[type] ?? [type];
    // Briefed pages keep canonical section headings (structure is
    // brief fidelity); open prompts rotate the expanded bank.
    if (spec.explicit) return bank[0];
    const salt = [...type].reduce((n, c) => n + c.charCodeAt(0), 0);
    return fill(stratifiedPick(bank, variantIndex, promptOffset + salt, 3), fctx);
  };
  // Coherence gate (eyebrow): the variant label is this industry's
  // own; if anything foreign still lands here, fall back to the
  // industry/subject label rather than another trade's category.
  const eyebrowRaw = fill(stratifiedPick(
    EYEBROW_BANK, variantIndex, promptOffset + 97, 3), fctx);
  const eyebrow = foreignIn(eyebrowRaw).length
    ? (variantLabel ?? titleCase(a.subject ?? ind.label)) : eyebrowRaw;

  const mapsHref =
    `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapQuery)}`;
  const flowKeys = new Set(spec.flows.map((f) => f.key));
  const hasFlow = (k: BriefFlowKey) => flowKeys.has(k);
  const buttonHref = (label: string): string =>
    /direction|get directions|find us|locate/i.test(label) ? mapsHref
    : /reserve|book a table/i.test(label) && hasFlow("reservation")
      ? "#section-reservation"
    : /order|shop|cart/i.test(label) && hasFlow("order") ? "#section-order"
    : /menu/i.test(label) && hasFlow("live-menu") ? "#section-live-menu"
    : /menu|price|order|shop/i.test(label) ? "#section-services"
    : /visit|call|contact/i.test(label)
      ? (spec.integration ? "#section-location" : "#section-contact")
    : spec.integration && hasFlow("enquiry") ? "#section-enquiry"
    : "#enquire";
  // Briefed nav, exactly as listed — hero and footer both carry it.
  const navLinks = spec.navItems.map((n) => ({
    label: n.label, href: n.href, slug: "home",
  }));
  const specButtons = spec.buttons.map((label, i) => ({
    id: i === 0 ? "btn-primary" : `btn-${i + 1}`, label,
    href: buttonHref(label), kind: i === 0 ? "primary" : "secondary",
  }));
  const newsletterFields = [
    { id: "name", key: "name", label: "Your name", type: "name", required: false },
    { id: "email", key: "email", label: "Email for our newsletter", type: "email", required: true },
    { id: "message", key: "message", label: "Message (optional)", type: "textarea", required: false },
  ];
  // Generated testimonials are ALWAYS sample-labelled, even when the
  // workspace already has real testimonials: invented quotes must
  // never render as real reviews. The renderer shows approved real
  // reviews instead whenever they exist.
  const sampleReviews = true;

  /* Functional flow blocks. Copy rotates per generation (seed/nonce)
   * while fields/bindings stay brief-faithful. The live menu carries
   * NO hard-coded items: it is bound to inventory and renders what
   * stock holds; category names from the brief are structure, not
   * items. */
  const F = (key: string, label: string, type: string, required: boolean,
    extra: Record<string, unknown> = {}) =>
    ({ id: key, key, label, type, required, ...extra });
  const flowOpt = (k: BriefFlowKey, opt: string) =>
    spec.flows.find((f) => f.key === k)?.options[opt];
  const subFor = (variants: string[], offset: number) =>
    pickRotated(variants, offset);
  const whatsappDigits = phone.replace(/\D/g, "");
  const whatsappHref = whatsappDigits
    ? `https://wa.me/${whatsappDigits.length === 10 ? "91" : ""}${whatsappDigits}` +
      `?text=${encodeURIComponent(`Hi ${title}, I have a question.`)}`
    : "";
  const analytics = spec.analytics ? {
    enabled: true,
    pageViews: flowOpt("analytics", "pageViews") !== false,
    conversions: Boolean(flowOpt("analytics", "conversions")),
  } : undefined;

  const blocksByType: Record<string, PageBlock> = {
    hero: { id: blockId(), type: "hero",
      heading: spec.explicit ? title : pickHeadline(), sub: heroSub,
      tagline: spec.tagline ?? undefined,
      cta, ctaHref: specButtons[0]?.href ?? "#enquire",
      buttons: specButtons.length ? specButtons : [primaryButton], layout,
      image: images[0], imageAlt, eyebrow,
      ...(archetype.imageWidth < 100 ? { imageWidth: archetype.imageWidth } : {}),
      ...(layout === "grid" ? { images: images.slice(0, 4) } : {}),
      ...(navLinks.length ? { navLinks } : {}),
      ...(analytics ? { analytics } : {}),
      align: layout === "center" || layout === "banner" ? "center" : "left" },
    about: { id: blockId(), type: "about",
      heading: spec.sections.find((x) => x.type === "about")?.heading ?? "About us",
      text: aboutText, variant: archetype.variants.about,
      ...(archetype.imageWidth < 100 ? { imageWidth: archetype.imageWidth } : {}),
      image: images[1] ?? images[0], imageAlt },
    services: { id: blockId(), type: "services",
      // Categorised offerings keep the brief's own section heading
      // ("Our treatments" / "Our programs" / "Our services"); only
      // food businesses get "Our menu".
      heading: spec.menuCategories.length
        ? spec.sections.find((x) => x.type === "menu")?.heading ??
          (foodIndustry ? "Our menu" : "Our services")
        : headingFor("services"),
      variant: variantFor("services"),
      ...(spec.menuCategories.length
        ? { categories: repairedCategories.map((c) => ({
            name: c.name,
            items: c.items.map((i) => ({ name: i.name, price: i.price, desc: i.desc,
              dietary: i.dietary ?? inferDietary(i.name, i.desc) })),
          })) }
        : {}),
      items: services },
    pricing: { id: blockId(), type: "pricing", heading: headingFor("pricing"),
      variant: variantFor("pricing"),
      items: priced.map((s) => ({ name: s.name, price: s.price, desc: s.desc,
        features: s.features, ...(s.dietary ? { dietary: s.dietary } : {}) })) },
    products: { id: blockId(), type: "products", heading: headingFor("products"),
      variant: archetype.variants.products,
      // Same shape as the palette's Products (Inventory) block: the
      // catalogue is bound to stock; items are the starter fallback
      // until real products exist in Inventory.
      source: "inventory", binding: "inventory", live: true,
      items: (priced.length ? priced : services).slice(0, 6) },
    gallery: { id: blockId(), type: "gallery",
      heading: spec.sections.find((x) => x.type === "gallery")?.heading ?? headingFor("gallery"),
      variant: variantFor("gallery"),
      ...(archetype.imageWidth < 100 ? { imageWidth: archetype.imageWidth } : {}),
      // Brief's requested grid size ("6 to 8 photos") when it gave
      // one; live image search expands sub-topic queries to fill it
      // (images.ts), curated pool is only the fallback.
      images: galleryImages,
      credits: galleryImages.map(() => ""),
      ...(spec.galleryCount
        ? { requestedCount: spec.galleryCount.max,
            minCount: spec.galleryCount.min } : {}),
      alts: galleryImages
        .map((_, i) => `${imageAlt} — photo ${i + 1}`) },
    testimonials: { id: blockId(),
      type: spec.integration ? "reviews" : "testimonials",
      ...(spec.integration ? { legacyType: "testimonials" } : {}),
      heading: sampleReviews ? "Customer reviews (sample)" : headingFor("testimonials"),
      variant: variantFor("testimonials"),
      ...(sampleReviews ? { sample: true } : {}),
      items: rotateFrom(testimonialPool, 3,
        stratifiedIndex(variantIndex, promptOffset + 101, testimonialPool.length, 2)).map((t) => sampleReviews
        ? { ...t, rating: 5, sample: true,
            role: "Sample review — replace with a real customer review" }
        : { ...t, rating: 5 }) },
    faq: { id: blockId(), type: "faq", heading: headingFor("faq"),
      variant: variantFor("faq"),
      items: rotateFrom(faqPool, 4,
        stratifiedIndex(variantIndex, promptOffset + 103, faqPool.length, 3)).map(([q, ans]) =>
        ({ q: fill(q, fctx), a: fill(ans, fctx) })) },
    form: { id: blockId(), type: "form",
      heading: goal === "booking" ? formDraft.headline
        : fill(stratifiedPick([...FORM_HEADING_BANK, formDraft.headline],
            variantIndex, promptOffset + 107, 3), fctx),
      sub: formDraft.description, formSlug: "", purpose: formDraft.purpose,
      ...(formDraft.destination
        ? { destination: formDraft.destination.target } : {}),
      fields: formDraft.fields, bound: true, binding: "inline-enquiry" },
    cta: { id: blockId(), type: "cta",
      heading: stratifiedPick(CTA_HEADING_BANK, variantIndex, promptOffset + 109, 3),
      sub: ctaSub, cta, ctaHref: "#enquire",
      buttons: [{ id: "btn-primary", label: cta, href: "#enquire", kind: "primary" }] },
    contact: { id: blockId(), type: "contact",
      heading: spec.sections.find((x) => x.type === "contact")?.heading
        ?? headingFor("contact"),
      ...contactFields,
      showForm: spec.newsletter || spec.sections.some(
        (x) => x.type === "contact" || x.type === "contact-newsletter"),
      newsletter: spec.newsletter },
    location: { id: blockId(),
      type: spec.integration ? "location" : "contact",
      ...(spec.integration ? { legacyType: "contact" } : {}),
      heading: "Location & hours",
      ...contactFields,
      ...(spec.integration ? {
        city: location ?? "",
        mapEmbedUrl: `https://www.google.com/maps?q=${encodeURIComponent(mapQuery)}&output=embed`,
        directionsHref: mapsHref, showMap: true,
      } : {}),
      // The brief's contact+newsletter ask rides on the first contact
      // block too, so the renderer shows form + signup from it.
      showForm: spec.newsletter || spec.sections.some(
        (x) => x.type === "contact" || x.type === "contact-newsletter"),
      newsletter: spec.newsletter },
    // A standalone newsletter signup is the functional newsletter
    // block (same shape as the palette block) whether or not the
    // brief also asked for integration flows. Only the combined
    // "Contact and newsletter" section below stays a legacy form.
    newsletter: { id: blockId(),
      type: "newsletter", legacyType: "form",
      heading: "Join our newsletter",
      sub: `Seasonal specials, new ${spec.menuCategories.length ? "menu items" : "offers"} and events from ${title} — once in a while, never spam.`,
      formSlug: "", purpose: "newsletter",
      fields: [F("name", "Your name", "name", false),
        F("email", "Email for our newsletter", "email", true),
        F("consent", "Email me updates and offers", "checkbox", true)],
      doubleOptIn: Boolean(flowOpt("newsletter", "doubleOptIn")),
      consentText: flowOpt("newsletter", "doubleOptIn")
        ? "We will email a confirmation link — click it to finish subscribing. Unsubscribe anytime."
        : "Occasional updates only. Unsubscribe anytime.",
      cta: "Subscribe",
      ...contactFields, showForm: true, newsletter: true,
      bound: true, binding: "newsletter" },
    "contact-newsletter": { id: blockId(), type: "form",
      heading: "Contact & newsletter",
      sub: `Questions, bulk orders or just hello — write to ${title}${location ? ` in ${location}` : ""}. Add your email to join the newsletter for seasonal specials and events.`,
      formSlug: "", purpose: "newsletter", fields: newsletterFields,
      ...contactFields, showForm: true, newsletter: true,
      bound: true, binding: "inline-enquiry" },
    whatsapp: { id: blockId(), type: "whatsapp", heading: "Chat on WhatsApp", phone },
    /* ---- functional integration blocks (exact type strings) ---- */
    "live-menu": { id: blockId(), type: "live-menu", heading: "Our menu",
      sub: subFor([
        `Fresh from ${title}'s kitchen — prices and availability update live from our inventory.`,
        `Today's menu at ${title}, straight from inventory. Sold-out items are badged as sold out.`,
        `Browse what is actually available right now at ${title} — the menu is live, not a photo of a board.`,
      ], 21),
      variant: pickRotated(["list", "cards", "grid"], 22),
      source: "inventory", binding: "inventory", live: true,
      showPrices: true, showAvailability: true,
      // Category structure from the brief; items come from inventory
      // at render time. Never hard-coded sample items.
      categories: spec.menuCategories.map((c) => ({ name: c.name, items: [] })),
      items: [],
      emptyState: "Our menu is being updated — please call or WhatsApp us for today's items.",
      ...(hasFlow("order") ? { orderHref: "#section-order", cta: "Order online" } : {}) },
    order: { id: blockId(), type: "order", heading: "Order online",
      sub: subFor([
        `Pick from the live menu, add to cart and check out — ${title} confirms your order right away.`,
        `Order in a minute: cart, checkout, done. We will confirm timing before you pay anything extra.`,
        `Skip the queue at ${title} — order ahead and we will have it ready.`,
      ], 23),
      variant: pickRotated(["cart", "list", "cards"], 24),
      source: "inventory", binding: "orders", live: true,
      cart: true, checkout: true,
      fulfillment: [
        ...(flowOpt("order", "pickup") || !flowOpt("order", "delivery")
          ? ["pickup"] : []),
        ...(flowOpt("order", "delivery") ? ["delivery"] : []),
      ],
      payment: flowOpt("order", "onlinePayment")
        ? ["upi", "card", "cash"] : ["upi", "cash"],
      fields: [
        F("name", "Your name", "name", true),
        F("phone", "Phone / WhatsApp", "phone", true),
        F("orderType", "Pickup or delivery?", "dropdown", true,
          { options: ["Pickup", "Delivery"] }),
        F("deliveryAddress", "Delivery address (if delivery)", "textarea", false),
        F("paymentMethod", "Payment", "dropdown", false,
          { options: ["UPI", "Card", "Cash"] }),
        F("notes", "Notes for the kitchen", "textarea", false),
      ],
      items: [], emptyState: "Ordering opens once menu items are in inventory.",
      cta: "Place order", purpose: "order", bound: true },
    reservation: { id: blockId(), type: "reservation",
      heading: "Reserve a table",
      sub: subFor([
        `Book your table at ${title} — tell us when and how many, we confirm shortly.`,
        `Reserve ahead so your table is ready when you arrive at ${title}.`,
        `Planning a visit? Reserve a table and skip the wait.`,
      ], 25),
      binding: "reservations", purpose: "reservation", bound: true,
      fields: [
        F("name", "Your name", "name", true),
        F("phone", "Phone / WhatsApp", "phone", true),
        F("date", "Date", "date", true, { width: "half" }),
        F("time", "Time", "appointment", true,
          { width: "half", options: ["9:00 AM", "11:00 AM", "1:00 PM", "4:00 PM", "6:00 PM", "8:00 PM"] }),
        F("partySize", "Guests", "number", true, { width: "half" }),
        F("notes", "Occasion / seating preference", "textarea", false),
      ],
      confirmation: "We confirm every reservation by phone or WhatsApp.",
      cta: "Reserve a table" },
    enquiry: { id: blockId(), type: "enquiry", heading: "Send an enquiry",
      sub: subFor([
        `Questions for ${title}? Send an enquiry and we reply within working hours.`,
        `Tell ${title} what you need — enquiries land straight in our CRM, nothing gets lost.`,
        `Bulk orders, events or just hello — write to ${title} here.`,
      ], 26),
      binding: "crm-lead", purpose: "enquiry", bound: true,
      destination: "crm",
      fields: [
        F("name", "Your name", "name", true),
        F("phone", "Phone / WhatsApp", "phone", true),
        F("email", "Email", "email", false),
        F("subject", "Subject", "text", false),
        F("message", "Your message", "textarea", true),
      ],
      showForm: true, cta: "Send enquiry" },
    catering: { id: blockId(), type: "catering",
      heading: "Catering & custom orders",
      sub: subFor([
        `Parties, office lunches${flowOpt("catering", "customCake") ? " and custom cakes" : ""} — tell ${title} the date and headcount, we quote honestly.`,
        `Catering from ${title}: menus built around your budget and guests.`,
        `Planning an event? ${title} handles catering end to end — ask for a quote.`,
      ], 27),
      binding: "crm-lead", purpose: "catering", bound: true,
      destination: "crm",
      fields: [
        F("name", "Your name", "name", true),
        F("phone", "Phone / WhatsApp", "phone", true),
        F("email", "Email", "email", false),
        F("eventType", "Event type", "dropdown", false,
          { options: ["Birthday", "Wedding", "Office / corporate", "House party",
            ...(flowOpt("catering", "customCake") ? ["Custom cake"] : []), "Other"] }),
        F("eventDate", "Event date", "date", true, { width: "half" }),
        F("guests", "Expected guests", "number", false, { width: "half" }),
        F("message", flowOpt("catering", "customCake")
          ? "Tell us about the event / custom cake (flavour, size, theme)"
          : "Tell us about the event and what you need", "textarea", true),
      ],
      cta: "Request catering quote" },
    support: { id: blockId(), type: "support", heading: "Support",
      sub: subFor([
        `Something not right? Raise a ticket with ${title} and track it to resolution.`,
        `Order issue, billing question or feedback — open a support ticket and follow its status.`,
        `${title} support: raise a ticket, get a tracking id, watch it move.`,
      ], 28),
      binding: "support-ticket", purpose: "support", bound: true,
      tracking: true,
      trackField: F("ticket_id", "Ticket ID / your phone", "text", false),
      fields: [
        F("name", "Your name", "name", true),
        F("phone", "Phone / WhatsApp", "phone", true),
        F("email", "Email", "email", false),
        F("issue", "Subject", "text", true),
        F("priority", "Priority", "dropdown", false,
          { options: ["low", "medium", "high", "urgent"] }),
        F("category", "Category", "dropdown", false,
          { options: ["Order issue", "Billing", "Quality", "Delivery", "Other"] }),
        F("message", "Describe the issue", "textarea", true),
      ],
      cta: "Raise a ticket" },
    "reviews-submit": { id: blockId(), type: "reviews-submit",
      heading: "Leave a review",
      sub: subFor([
        `Visited ${title}? Share how it was — reviews appear after a quick approval.`,
        `Your review helps neighbours find ${title}. It takes a minute.`,
        `Rate your experience at ${title} and tell us what stood out.`,
      ], 29),
      binding: "reviews", purpose: "review", bound: true,
      moderation: true,
      fields: [
        F("name", "Your name", "name", true),
        F("email", "Email (not published)", "email", false),
        F("stars", "Your rating", "rating", true,
          { options: ["5", "4", "3", "2", "1"] }),
        F("title", "Review title", "text", false),
        F("text", "Your review", "textarea", true),
      ],
      cta: "Submit review" },
    "whatsapp-cta": { id: blockId(), type: "whatsapp-cta",
      heading: "Chat on WhatsApp",
      sub: `Fastest way to reach ${title} — tap to start a WhatsApp chat.`,
      label: "Chat on WhatsApp", buttonLabel: "Chat on WhatsApp",
      phone, href: whatsappHref, visible: true,
      floating: true,
      message: `Hi ${title}, I have a question.`,
      ...(phone ? {} : { phonePlaceholder: true }),
      legacyType: "whatsapp" },
    /* Embed-palette blocks, composed from the same catalogue the
     * builder palette uses (createPaletteBlock) so a generated quote/
     * appointment/carousel is identical in shape to a hand-added one.
     * Carousel slides come from THIS brief's content, never samples:
     * photos -> gallery images, quotes -> sample-labelled reviews,
     * cards -> the priced services. */
    carousel: (() => {
      const block = createPaletteBlock("carousel",
        { businessName: title, phone })!;
      block.heading = headingFor("carousel");
      const kind = spec.carouselKind ?? "cards";
      block.variant = kind;
      block.slides = kind === "photos"
        ? galleryImages.map((image, i) => ({ image,
            title: `${imageAlt} — photo ${i + 1}` }))
        : kind === "quotes"
          ? rotateFrom(testimonialPool, 4,
              stratifiedIndex(variantIndex, promptOffset + 101,
                testimonialPool.length, 2)).map((t) => ({
              quote: t.quote, name: t.name, sample: true,
              role: "Sample review — replace with a real customer review" }))
          : (priced.length ? priced : services).slice(0, 6).map((it) => ({
              title: it.name, text: it.desc, price: it.price }));
      if (kind === "quotes") block.sample = true;
      return block;
    })(),
    quote: createPaletteBlock("quote", { businessName: title, phone })!,
    appointment: createPaletteBlock("appointment",
      { businessName: title, phone })!,
    footer: { id: blockId(), type: "footer",
      ...(spec.social.length
        ? { social: spec.social,
            socialLinks: spec.social.map((label) => ({ label })) }
        : {}),
      ...(navLinks.length ? { navLinks } : {}),
      ...(spec.newsletter ? { newsletter: true } : {}),
      ...(analytics ? { analytics } : {}),
      text: `© ${title}${location ? ` · ${location}` : ""}${spec.social.length ? ` · Follow us on ${spec.social.join(" & ")}` : ""}` },
  };

  const visual = ["salon","restaurant","cafe","wedding","photography","hotel","boutique","construction","realestate","gym","jewellery","cafe"].includes(a.industry);
  const showGallery = visual || archetype.include.gallery;
  const showPricing = priced.length > 0 &&
    (goal === "sales" || goal === "booking" || archetype.include.pricing);
  const showProducts = Boolean(ind.products || ctx?.products?.length) && services.length > 0;
  const showCta = goal === "leads" || goal === "calls" || archetype.include.cta;
  const orders: Record<GoalKey, string[]> = {
    booking: ["hero","services","form","gallery","testimonials","pricing","faq","about","cta","contact","whatsapp","footer"],
    sales: ["hero","pricing","products","services","testimonials","gallery","about","faq","form","cta","contact","whatsapp","footer"],
    leads: ["hero","about","services","testimonials","form","pricing","gallery","faq","cta","contact","whatsapp","footer"],
    calls: ["hero","services","contact","whatsapp","testimonials","gallery","about","faq","form","cta","footer"],
    visit: ["hero","gallery","about","services","contact","testimonials","pricing","faq","form","whatsapp","footer"],
  };
  let order = orders[goal].filter((t) =>
    (t !== "gallery" || showGallery) && (t !== "pricing" || showPricing)
    && (t !== "products" || showProducts) && (t !== "cta" || showCta));
  // Archetype middle-section composition (never hero/footer, never
  // pricing-first for sales, booking form stays early): swap pairs
  // rotate by archetype so section order itself varies visibly.
  const swap = (x: string, y: string) => {
    const i = order.indexOf(x), j = order.indexOf(y);
    if (i > 0 && j > 0) [order[i], order[j]] = [order[j], order[i]];
  };
  const ORDER_SWAPS: [string, string][][] = [
    [],
    [["about", "testimonials"]],
    [["faq", "testimonials"]],
    [["about", "gallery"], ["faq", "testimonials"]],
    [["testimonials", "gallery"]],
    [["about", "faq"], ["gallery", "testimonials"]],
  ];
  if (goal !== "sales")
    for (const [x, y] of ORDER_SWAPS[archetype.orderPattern]) swap(x, y);
  order = [...new Set(order)];
  if (spec.explicit && spec.sections.length >= 3) {
    // The brief's ordered sections ARE the page structure.
    const mapType = (t: string): string =>
      t === "menu" ? (hasFlow("live-menu") ? "live-menu" : "services")
      : spec.integration && t === "contact-newsletter" ? "newsletter"
      : spec.integration && t === "contact"
        ? (hasFlow("enquiry") ? "enquiry" : "location")
      : spec.integration && t === "form" ? "enquiry"
      : t;
    const briefOrder = [...new Set(spec.sections.map((x) => mapType(x.type)))]
      .filter((t) => blocksByType[t]);
    if (!briefOrder.includes("hero")) briefOrder.unshift("hero");
    if (!briefOrder.includes("footer")) briefOrder.push("footer");
    order = briefOrder;
  }
  if (spec.integration) {
    // Every requested flow gets its exact functional block, even when
    // it was listed in a separate flows clause rather than the
    // sections list. Display sections keep brief order; flow blocks
    // interleave by canonical rank. Legacy duplicates of a functional
    // block (services menu beside live-menu, form beside enquiry,
    // contact beside location, whatsapp beside whatsapp-cta) drop out.
    const keyForFlow = (k: BriefFlowKey): string | null =>
      k === "analytics" ? null
      : k === "reviews" ? "testimonials"
      : k;
    const wanted = spec.flows.map((f) => keyForFlow(f.key))
      .filter((t): t is string => Boolean(t));
    if (!(spec.explicit && spec.sections.length >= 3)) {
      // No explicit section list: start from the goal order, minus
      // legacy blocks the functional ones replace.
      order = order.filter((t) =>
        !(hasFlow("live-menu") && ["services", "pricing", "products"].includes(t)) &&
        !(hasFlow("enquiry") && t === "form") &&
        !(hasFlow("location") && t === "contact") &&
        !(hasFlow("whatsapp-cta") && t === "whatsapp"));
    }
    const present = new Set(order);
    for (const t of wanted) {
      if (present.has(t) || !blocksByType[t]) continue;
      const rank = FLOW_RANK[t] ?? 65;
      const at = order.findIndex((x) => (FLOW_RANK[x] ?? 65) > rank);
      if (at < 0) order.push(t); else order.splice(at, 0, t);
      present.add(t);
    }
    // Flow blocks often arrive via a separate "flows:" clause after
    // the sections list, so their extracted position is clause order,
    // not page order. Re-interleave them by rank around the display
    // sections (which keep brief order).
    const FLOW_ONLY = new Set(["order", "reservation", "catering",
      "enquiry", "support", "reviews-submit", "newsletter", "whatsapp-cta",
      "quote", "appointment"]);
    const display = order.filter((t) => !FLOW_ONLY.has(t));
    for (const t of order.filter((x) => FLOW_ONLY.has(x))
        .sort((x, y) => (FLOW_RANK[x] ?? 65) - (FLOW_RANK[y] ?? 65))) {
      const rank = FLOW_RANK[t] ?? 65;
      const at = display.findIndex((x) => (FLOW_RANK[x] ?? 65) > rank);
      if (at < 0) display.push(t); else display.splice(at, 0, t);
    }
    order = display;
    // A briefed nav item must anchor to a real block: Menu -> the
    // menu block (live when requested, else services), Contact ->
    // location/enquiry. Add the target block if it is missing.
    for (const item of spec.navItems) {
      const key = item.target === "live-menu" && !hasFlow("live-menu")
        ? "services"
        : item.target === "reviews" ? "testimonials"
        : item.target === "location" && !hasFlow("location") && hasFlow("enquiry")
          ? "enquiry"
          : item.target;
      if (!present.has(key) && blocksByType[key]) {
        const rank = FLOW_RANK[key] ?? 65;
        const at = order.findIndex((x) => (FLOW_RANK[x] ?? 65) > rank);
        if (at < 0) order.push(key); else order.splice(at, 0, key);
        present.add(key);
      }
      // Nav href must point at the block actually placed (Menu ->
      // services when no live menu was requested, Reviews -> the
      // reviews/testimonials block, Contact -> location/enquiry).
      if (blocksByType[key] && present.has(key))
        item.href = `#section-${blocksByType[key].type}`;
    }
    if (!order.includes("hero")) order.unshift("hero");
    if (!order.includes("footer")) order.push("footer");
    // Footer last, hero first, no duplicate block types.
    const seenTypes = new Set<string>();
    order = order.filter((t) => {
      const type = blocksByType[t]?.type ?? t;
      if (seenTypes.has(type)) return false;
      seenTypes.add(type);
      return true;
    });
    order = ["hero", ...order.filter((t) => t !== "hero" && t !== "footer"), "footer"];
    // Re-sync hero/footer nav after any href fix-up above.
    const syncedNav = spec.navItems.map((n) => ({
      label: n.label, href: n.href, slug: "home",
    }));
    if (syncedNav.length) {
      blocksByType.hero.navLinks = syncedNav;
      blocksByType.footer.navLinks = syncedNav;
    }
  }
  // Every requested flow lands as a block, integration brief or
  // not. The integration branch above already placed its flows;
  // this safety net covers the rest — a coaching combo asking for
  // "demo class enquiry form, newsletter signup, gallery, reviews"
  // has no integration-triggering flow, and its newsletter used to
  // vanish because the goal order has no newsletter slot. Legacy
  // equivalents satisfy a flow (form = enquiry, testimonials =
  // reviews, contact = location, contact-newsletter = newsletter)
  // so classic briefs keep their exact structure.
  {
    const FLOW_BLOCK: Partial<Record<BriefFlowKey,
      { key: string; satisfiedBy: string[] }>> = {
      "live-menu": { key: "live-menu", satisfiedBy: ["live-menu"] },
      order: { key: "order", satisfiedBy: ["order"] },
      products: { key: "products", satisfiedBy: ["products"] },
      reservation: { key: "reservation", satisfiedBy: ["reservation"] },
      enquiry: { key: "enquiry", satisfiedBy: ["enquiry", "form"] },
      catering: { key: "catering", satisfiedBy: ["catering"] },
      support: { key: "support", satisfiedBy: ["support"] },
      "reviews-submit": { key: "reviews-submit",
        satisfiedBy: ["reviews-submit"] },
      newsletter: { key: "newsletter",
        satisfiedBy: ["newsletter", "contact-newsletter"] },
      "whatsapp-cta": { key: "whatsapp-cta",
        satisfiedBy: ["whatsapp-cta"] },
      location: { key: "location",
        satisfiedBy: ["location", "contact", "contact-newsletter"] },
      gallery: { key: "gallery", satisfiedBy: ["gallery"] },
      reviews: { key: "testimonials",
        satisfiedBy: ["testimonials", "reviews"] },
      carousel: { key: "carousel", satisfiedBy: ["carousel"] },
      quote: { key: "quote", satisfiedBy: ["quote"] },
      appointment: { key: "appointment", satisfiedBy: ["appointment"] },
    };
    for (const flow of spec.flows) {
      const entry = FLOW_BLOCK[flow.key];
      if (!entry || !blocksByType[entry.key]) continue;
      if (entry.satisfiedBy.some((k) => order.includes(k))) continue;
      const rank = FLOW_RANK[entry.key] ?? 65;
      const at = order.findIndex((x) => (FLOW_RANK[x] ?? 65) > rank);
      if (at < 0) order.push(entry.key); else order.splice(at, 0, entry.key);
    }
    if (!order.includes("hero")) order.unshift("hero");
    if (!order.includes("footer")) order.push("footer");
    order = ["hero",
      ...order.filter((t) => t !== "hero" && t !== "footer"), "footer"];
  }
  // Guided sections answer: the included sections are the user's
  // list (hero/footer always frame the page), with the goal's key
  // section emphasised early. Functional flow blocks the brief
  // requested are never dropped by the answer — they follow the
  // chosen sections. Unknown section words become an assumption.
  const guidedSections = parseGuidedSections(ans.sections);
  if (guidedSections.sections.length) {
    const keyFor = (t: string): string =>
      t === "contact" && spec.integration ? "location"
      : t === "form" && spec.integration && hasFlow("enquiry") ? "enquiry"
      : t;
    const chosen = guidedSections.sections.map(keyFor)
      .filter((t) => t !== "hero" && t !== "footer" && blocksByType[t]);
    const emphasis: Record<GoalKey, string[]> = {
      booking: ["form", "enquiry", "services"],
      sales: ["pricing", "products", "services"],
      leads: ["form", "enquiry", "services"],
      calls: ["contact", "location", "whatsapp"],
      visit: ["contact", "location", "gallery"],
    };
    const key = emphasis[goal].find((t) => chosen.includes(t));
    if (key && chosen.indexOf(key) > 1) {
      chosen.splice(chosen.indexOf(key), 1);
      chosen.splice(1, 0, key);
    }
    const flowKeysWanted = new Set<string>(spec.flows.map((f) =>
      f.key === "reviews" ? "testimonials" : f.key));
    const flowBlocks = order.filter((t) =>
      t !== "hero" && t !== "footer" && !chosen.includes(t) &&
      flowKeysWanted.has(t));
    order = ["hero", ...new Set([...chosen, ...flowBlocks]), "footer"];
  }
  // Goal CTA target: the primary button lands on the section that
  // completes the goal (brief buttons keep their own hrefs).
  if (!specButtons.length) {
    const present = new Set(order.map((t) => blocksByType[t]?.type ?? t));
    const goalHref =
      goal === "sales" && present.has("pricing") ? "#section-pricing"
      : goal === "sales" && present.has("products") ? "#section-products"
      : goal === "calls" && present.has("whatsapp") ? "#section-whatsapp"
      : goal === "calls" && present.has("contact") ? "#section-contact"
      : goal === "visit" && present.has("location") ? "#section-location"
      : goal === "visit" && present.has("contact") ? "#section-contact"
      : present.has("enquiry") ? "#section-enquiry" : "#enquire";
    blocksByType.hero.ctaHref = goalHref;
    const heroButtons = blocksByType.hero.buttons as { href: string }[];
    if (heroButtons[0]) heroButtons[0].href = goalHref;
    blocksByType.cta.ctaHref = goalHref;
    const ctaButtons = blocksByType.cta.buttons as { href: string }[];
    if (ctaButtons[0]) ctaButtons[0].href = goalHref;
  }
  const rawBlocks = order.map((t) => blocksByType[t]).filter(Boolean);
  // No bracket placeholder ever reaches output copy.
  const slotReplacements: Record<string, string> = {};
  for (const slot of spec.placeholders) {
    slotReplacements[slot] =
      /tagline|slogan/i.test(slot) ? (spec.tagline ?? "")
      : /city|location|town/i.test(slot) ? (location ?? "")
      : /email/i.test(slot) ? email
      : /phone|mobile/i.test(slot) ? phone
      : /address/i.test(slot) ? (realAddress || "")
      : /palette|colou?r|font|typography|theme|logo|photo|image/i.test(slot) ? ""
      : /name/i.test(slot) ? title
      : "";
  }
  const stripSlots = (v: unknown): unknown =>
    typeof v === "string" ? stripBracketPlaceholders(v, slotReplacements)
    : Array.isArray(v) ? v.map(stripSlots)
    : v && typeof v === "object"
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>)
          .map(([k, val]) => [k, stripSlots(val)]))
      : v;
  let blocks = rawBlocks.map((b) => stripSlots(b) as PageBlock);
  /* Carousel: a brief that asks for one gets one — as the gallery/
   * reviews section in carousel variant when that section exists
   * (never a duplicate slider beside it), else as its own block.
   * Without a carousel ask, gallery/testimonials still rotate into
   * carousel variant on some generations so repeats visibly vary
   * instead of always rendering the standard grid. */
  {
    const gallery = blocks.find((b) => b.type === "gallery");
    const quotes = blocks.find((b) =>
      b.type === "testimonials" || b.type === "reviews");
    if (spec.carousel) {
      const target = spec.carouselKind === "photos" ? gallery
        : spec.carouselKind === "quotes" ? quotes : undefined;
      if (target) {
        target.variant = "carousel";
        blocks = blocks.filter((b) => b.type !== "carousel");
      } else if (!blocks.some((b) => b.type === "carousel")) {
        // Insert at carousel rank (after gallery, before reviews),
        // never dumped just before the footer.
        const rank = FLOW_RANK.carousel ?? 62;
        const at = blocks.findIndex((b) =>
          b.type === "footer" || (FLOW_RANK[b.type] ?? 65) > rank);
        const block = stripSlots(blocksByType.carousel) as PageBlock;
        if (at >= 0) blocks.splice(at, 0, block); else blocks.push(block);
      }
    } else if (!spec.explicit) {
      const turn = ((variantIndex + promptOffset) % 8 + 8) % 8;
      if (turn === 1 && gallery) gallery.variant = "carousel";
      else if (turn === 5 && quotes) quotes.variant = "carousel";
    }
    for (const b of blocks)
      if (b.type === "carousel" || b.variant === "carousel") {
        if (b.autoplay === undefined) b.autoplay = true;
        if (b.autoplayMs === undefined) b.autoplayMs = 5000;
        if (b.loop === undefined) b.loop = true;
      }
  }
  // Archetype composition dressing: section spacing, panel
  // backgrounds, heading alignment and card styles — all fields the
  // renderers honour via sectionStyleFor. Alignment genuinely varies
  // (left/center/right by archetype + rotation, forms never right),
  // panels rotate surface/accent with an occasional brand/gradient
  // panel, and card styles rotate so consecutive generations of the
  // same prompt do not all look standard.
  {
    const ALIGN_ELIGIBLE = new Set(["about", "gallery", "testimonials",
      "reviews", "faq", "cta", "pricing", "carousel", "services",
      "products", "custom-list"]);
    const CENTER_OK = new Set([...ALIGN_ELIGIBLE, "form", "enquiry",
      "quote", "appointment", "newsletter", "contact", "location"]);
    const CARD_TYPES = new Set(["services", "pricing", "products",
      "testimonials", "reviews", "faq", "gallery", "carousel",
      "custom-list", "live-menu"]);
    const CARD_POOL: SectionCardStyle[] =
      ["elevated", "flat", "outline", "tinted", "elevated", "bold"];
    let contentIdx = 0;
    for (const b of blocks) {
      if (b.type === "hero" || b.type === "footer" ||
          b.type === "whatsapp-cta" || b.type === "whatsapp")
        continue;
      b.paddingY = archetype.spacing;
      const turn = ((variantIndex + promptOffset + contentIdx * 3) % 12 + 12) % 12;
      let panel: SectionBg | undefined =
        archetype.panel === "alternate" && contentIdx % 2 === 1 ? "surface"
        : archetype.panel === "surface-mid" &&
            ["services", "live-menu", "testimonials", "reviews"].includes(b.type)
          ? "surface"
        : archetype.panel === "accent-mid" &&
            ["about", "gallery", "faq"].includes(b.type) ? "accent"
        : archetype.panel === "accent-cta" &&
            ["cta", "newsletter", "form", "enquiry"].includes(b.type) ? "accent"
        : undefined;
      // Brand/gradient panels land on the sections that can carry
      // them, rotating by generation — never on a form (inputs must
      // stay on a plain surface).
      if (["cta", "carousel", "testimonials", "reviews"].includes(b.type) &&
          turn % 4 === 2)
        panel = turn % 8 === 2 ? "gradient" : "primary";
      else if (!panel && turn === 7 && ALIGN_ELIGIBLE.has(b.type))
        panel = "accent";
      if (panel) b.bg = panel;
      if (b.align === undefined || b.type === "carousel") {
        if (archetype.align === "center" && CENTER_OK.has(b.type))
          b.align = "center";
        else if (archetype.align === "mixed" && ALIGN_ELIGIBLE.has(b.type))
          b.align = (["left", "center", "left", "right"] as const)[turn % 4];
        else if (archetype.align === "mixed" && CENTER_OK.has(b.type) &&
            turn % 4 === 1)
          b.align = "center";
        else if (archetype.align === "left" && ALIGN_ELIGIBLE.has(b.type) &&
            turn === 5)
          b.align = "center";
        else if (archetype.align === "left" &&
            ["about", "testimonials", "reviews", "cta"].includes(b.type) &&
            turn === 9)
          b.align = "right";
        else if (b.align === undefined) b.align = "left";
      }
      if (CARD_TYPES.has(b.type) && b.cardStyle === undefined)
        b.cardStyle = CARD_POOL[
          ((variantIndex + contentIdx) % CARD_POOL.length + CARD_POOL.length) %
          CARD_POOL.length];
      contentIdx++;
    }
  }

  const palette = PAGE_THEMES[theme];
  // Theme shade rotates within the palette family: surface/muted/
  // accent shift a few percent per generation while the brief's
  // bg/brand anchors stay exactly as specified.
  const shadeAmt = stratifiedPick(
    [0, 0.08, -0.08, 0.16, -0.14, 0.22, -0.2, 0.05],
    variantIndex, promptOffset + 113, 3);
  const accentBase = spec.palette.find((c) => c.role === "accent")?.hex
    ?? palette.accent;
  const assumptions: string[] = [];
  if (guidedSections.unknown.length)
    assumptions.push(
      `Sections not recognised and skipped: ${guidedSections.unknown.join(", ")} — add them in the Pages builder if needed.`);
  if (ans.style && !styleAnswer.theme)
    assumptions.push(
      `Style “${ans.style}” did not match a known theme — a fitting theme was chosen; change it in the Pages builder.`);
  const galleryBlock = blocks.find((b) => b.type === "gallery");
  if (spec.galleryCount && galleryBlock &&
      (galleryBlock.images as string[]).length < spec.galleryCount.min) {
    assumptions.push(
      `Gallery: brief asked for ${spec.galleryCount.min}–${spec.galleryCount.max} photos; ` +
      `only ${(galleryBlock.images as string[]).length} curated photos are placed until ` +
      `live image search verifies more relevant ones.`);
  }
  if (hasFlow("live-menu")) {
    assumptions.push(
      "Live menu is bound to inventory — no sample items are hard-coded; " +
      "add products to Inventory and they appear on the menu with live prices/availability.");
  }
  if (hasFlow("order")) {
    assumptions.push(
      "Online ordering (cart + checkout) is bound to inventory/orders; " +
      "confirm fulfilment and payment options before publishing.");
  }
  if (flowOpt("newsletter", "doubleOptIn")) {
    assumptions.push("Newsletter uses double opt-in: subscribers confirm via an emailed link.");
  }
  if (analytics) {
    assumptions.push("Analytics is enabled on the published site (page views" +
      (analytics.conversions ? " and conversions" : "") + ").");
  }
  if (!phone && hasFlow("whatsapp-cta")) {
    assumptions.push(
      "WhatsApp button is placed but no phone number was given — add the " +
      "WhatsApp number so click-to-chat opens a real chat.");
  }
  if (!realAddress && blocks.some((b) => b.type === "contact" || b.type === "location")) {
    assumptions.push(
      "Street address not given — the location section shows an editable " +
      "address placeholder; replace it with the real address before publishing.");
  }
  if (!phone && blocks.some((b) => b.type === "contact" || b.type === "location")) {
    assumptions.push("Phone number not given — add it so visitors can call or WhatsApp.");
  }
  if (hoursPlaceholder && blocks.some((b) => b.type === "contact" || b.type === "location")) {
    assumptions.push(
      "Opening hours not given — showing editable placeholder hours " +
      "(8:00 AM – 10:00 PM, marked 'hours to be confirmed'); edit them in Pages.");
  }
  return {
    title, blocks, theme,
    design: { headingFont, bodyFont, bg: palette.bg, text: palette.text,
      brand: palette.primary,
      // Button style rotates solid/accent/ink (brief palette below
      // overrides these exactly when the brief named colours).
      button: archetype.buttonStyle === "accent" ? palette.accent
        : archetype.buttonStyle === "ink" ? palette.text : palette.primary,
      buttonText: archetype.buttonStyle === "accent" ? palette.primary
        : archetype.buttonStyle === "ink" ? palette.bg : palette.accent,
      // With a brief palette, surface/accent derive from the brief's
      // own colours (shaded per generation) so panels stay in-family
      // while still visibly changing between generations.
      surface: spec.palette.length
        ? shadeHex(spec.design.bg ?? palette.surface, shadeAmt)
        : shadeHex(palette.surface, shadeAmt),
      muted: shadeHex(palette.muted, -shadeAmt),
      accent: shadeHex(accentBase, shadeAmt),
      radius, brandName: title,
      archetype: archetype.id, buttonStyle: archetype.buttonStyle,
      spacing: archetype.spacing, voice: archetype.voice,
      // Brief palette/fonts override the theme defaults.
      ...spec.design,
      ...(spec.palette.length
        ? { palette: spec.palette.map((c) => ({ name: c.name, hex: c.hex, role: c.role })) }
        : {}) },
    meta: { industry: a.industry, goal, tone, layout, seed: generationSeed,
      variant, location, theme,
      subject: a.subject, knownIndustry: a.knownIndustry, imageQuery: a.imageQuery,
      seoTitle: `${title}${variantLabel ? ` — ${variantLabel}` : ""}${location ? ` in ${location}` : ""}`,
      seoDescription: stripBracketPlaceholders(heroSub, slotReplacements).slice(0, 300),
      ...(assumptions.length ? { assumptions } : {}),
      ...(Object.keys(ans).length ? { guided: ans } : {}),
      ...(spec.nav.length ? { nav: spec.nav } : {}),
      ...(spec.flows.length ? { flows: spec.flows.map((f) => f.key) } : {}),
      ...(analytics ? { analytics } : {}),
      archetype: archetype.id, archetypeLabel: archetype.label,
      voice: archetype.voice,
      ...(spec.explicit ? { brief: spec } : {}) },
  };
}
export function generatePageDraft(prompt: string, businessName: string,
  options: GenerationOptions = {}): PageDraft {
  return buildPage(prompt, businessName, {}, undefined, options);
}
export function generateGuidedPage(prompt: string, businessName: string,
  answers: GuidedAnswers = {}, ctx?: WorkspaceContext,
  options: GenerationOptions = {}): PageDraft {
  return buildPage(prompt, businessName, answers, ctx, options);
}

/** Validation context for a brief — pass to validateSite() so headline
 *  coherence is judged against this business, not in the abstract. */
export function coherenceContextFor(prompt: string, businessName = "",
  serviceNames: string[] = []) {
  const a = analyzePrompt(prompt, businessName);
  const spec = extractBriefSpec(prompt);
  return {
    businessName: businessName || a.businessNameHint || undefined,
    industry: a.industry, subject: a.subject,
    keywords: industryKeywords(a.industry), serviceNames,
    allowedPhrases: [...serviceNames, ...spec.buttons,
      ...a.services.map((s) => s.name)],
    ...(spec.galleryCount ? { galleryCount: spec.galleryCount } : {}),
    ...(spec.integration
      ? { requestedFlows: spec.flows.map((f) => f.blockType),
          nav: spec.nav }
      : {}),
  };
}

/* ---------------- form generation ---------------- */
export type FormDraftField = FormFieldDef & { id: string };
export interface FormDraft {
  name: string; headline: string; description: string;
  fields: FormDraftField[];
  theme: { primary: string; bg: string; image?: string; imageCredit?: string };
  successMessage: string; purpose: string;
  subject: string | null; imageQuery: string;
  /** Guided formDestination answer, mapped (see formDestinationTarget). */
  destination?: ReturnType<typeof formDestinationTarget>;
  /** Guided notify answer, mapped (see guidedNotify). */
  notify?: ReturnType<typeof guidedNotify>;
}
function detectFormPurpose(prompt: string): string {
  const t = prompt.toLowerCase();
  if (/\b(job|hiring|career|vacancy|resume|apply for (a )?(job|position|role)|recruitment)\b/.test(t)) return "job-application";
  // Explicit purpose nouns win over the industry the form is for:
  // a support form for a salon is a support form, not a salon
  // booking; a vendor registration is not an event registration.
  if (/\b(vendor|supplier)\b[^.]*\b(registration|register|onboarding|signup|sign up|enrol)/.test(t) ||
      /\b(register|onboard)(ing)?\b[^.]*\b(vendor|supplier)s?\b/.test(t))
    return "vendor-registration";
  if (/\brsvp\b/.test(t)) return "rsvp";
  if (/\b(newsletter|mailing list|subscribe|subscription signup|email signup)\b/.test(t)) return "newsletter";
  if (/\b(support|complaint|help ?desk|grievance|service request)\b/.test(t)) return "support";
  if (/\b(survey|questionnaire|opinion poll)\b/.test(t)) return "survey";
  if (/\b(quotation|quote|estimate)\b[^.]*\b(request|form)\b/.test(t) ||
      /\b(request|get|ask for)\b[^.]*\b(quotation|quote|estimate)\b/.test(t))
    return "quote";
  if (/\b(feedback|review form|satisfaction|nps|rating form)\b/.test(t)) return "feedback";
  if (/\b(event|workshop|seminar|conference|webinar|registration|register for)\b/.test(t) &&
      !/\b(admission|demo class|table reservation|site visit)\b/.test(t))
    return "event-registration";
  // The detected industry decides the trade-specific form, not a
  // stray keyword: "spa-like ambience coffee shop" gets a café
  // form, never the salon booking form with haircut options.
  const industry = analyzePrompt(prompt).industry;
  const byIndustry: Record<string, string> = {
    salon: "salon-booking", clinic: "clinic-appointment",
    gym: "gym-trial", school: "school-admissions",
    coaching: "coaching-enquiry", realestate: "realestate-enquiry",
    restaurant: /\border(s|ing)?\b/.test(t) &&
      !/\b(reserve a table|table reservation)\b/.test(t)
      ? "order" : "restaurant-reservation",
    cafe: /\border(s|ing)?\b/.test(t) &&
      !/\b(reserve a table|table reservation)\b/.test(t)
      ? "order" : "restaurant-reservation",
  };
  if (byIndustry[industry]) return byIndustry[industry];
  if (/\b(admission|admissions)\b/.test(t) && /\b(coaching|tuition|academy|course|neet|jee)\b/.test(t)) return "coaching-enquiry";
  if (/\b(school|kindergarten|playschool|pre-?school|montessori|admissions?)\b/.test(t)) return "school-admissions";
  if (/\b(coaching|tuition|demo class|course enquiry|neet|jee|spoken english|academy)\b/.test(t)) return "coaching-enquiry";
  if (/\b(event|workshop|seminar|conference|webinar|registration|register for)\b/.test(t)) return "event-registration";
  // An order form asks WHAT to order — a bakery order form is not a
  // table reservation just because bakeries also have tables.
  if (/\border(s|ing)?\b/.test(t) && !/\b(reserve a table|table reservation)\b/.test(t)) return "order";
  if (/\b(restaurant|reserve a table|table reservation|dine-?in|cafe|café|bakery)\b/.test(t)) return "restaurant-reservation";
  if (/\b(gym|fitness|yoga|zumba|crossfit|free trial|trial session)\b/.test(t)) return "gym-trial";
  if (/\b(clinic|doctor|dental|dentist|patient|hospital|physio|ayurveda)\b/.test(t)) return "clinic-appointment";
  if (/\b(salon|spa|haircut|beauty parlou?r|bridal makeup|barber)\b/.test(t)) return "salon-booking";
  if (/\b(real ?estate|property|properties|plots?|flats?|site visit|villas?)\b/.test(t)) return "realestate-enquiry";
  // Generic booking only after the industry-specific booking forms
  // (salon / clinic / restaurant / gym) have had their chance.
  if (/\b(booking|appointment|reservation) form\b/.test(t) ||
      /\bbook (an? )?appointment\b/.test(t)) return "booking";
  return "generic-lead";
}
/** Purpose-aware form draft: fields, copy and theme fit what the form is FOR.
 *  Guided answers override: formPurpose picks the field set/title,
 *  businessName/city land in the copy, formDestination/notify ride
 *  on the draft for the execution layer to store. */
export function generateFormDraft(
  prompt: string, guided?: GuidedAnswers | null,
): FormDraft {
  const ans = resolveGuidedAnswers(guided);
  const purposeAnswer = formPurposeKey(ans.formPurpose);
  // Pseudo-purposes have no FORM_PURPOSES template; they compose a
  // purpose-built field set below. They can come from the guided
  // answer OR from the prompt itself ("support request form") —
  // a guided answer, when given, still wins over prompt detection.
  const PSEUDO_PURPOSES = ["support", "newsletter", "quote", "booking",
    "rsvp", "survey", "vendor-registration"];
  const detected = detectFormPurpose(prompt);
  const pseudo = purposeAnswer && PSEUDO_PURPOSES.includes(purposeAnswer)
    ? purposeAnswer
    : !purposeAnswer && PSEUDO_PURPOSES.includes(detected) ? detected
    : null;
  const purpose = pseudo ? "generic-lead"
    : purposeAnswer ?? detected;
  const base = FORM_PURPOSES[purpose];
  const a = analyzePrompt(prompt);
  const ind = getIndustry(a.industry);
  let fields: FormFieldDef[] = base.fields.map((f) => ({ ...f, options: f.options ? [...f.options] : undefined }));

  // Salon service options follow the prompt/catalogue, not a fixed list.
  if (purpose === "salon-booking") {
    const names = a.services.length
      ? [...a.services.map((s) => s.name), "Other"]
      : [...ind.services.map((s) => s.name), "Other"];
    fields = fields.map((f) => f.key === "service" ? { ...f, options: names } : f);
  }
  if (purpose === "generic-lead") {
    const extra: FormFieldDef[] = [];
    const has = (k: string) => fields.some((f) => f.key === k);
    if (a.industry !== "generic" && ind.services.length)
      extra.push({ key: "service", label: "Service needed", type: "dropdown", required: false,
        options: [...ind.services.map((s) => s.name), "Other"] });
    if (/\b(appointment|booking|schedule|visit)\b/i.test(prompt)) {
      extra.push({ key: "preferred_date", label: "Preferred date", type: "date", required: false, width: "half" });
      extra.push({ key: "preferred_time", label: "Preferred time", type: "appointment", required: false,
        width: "half", options: ["10:00 AM","12:00 PM","3:00 PM","5:00 PM","7:00 PM"] });
    }
    if (/\b(budget|price|quote|estimate)\b/i.test(prompt))
      extra.push({ key: "budget", label: "Your budget (₹)", type: "currency", required: false });
    if (/\b(city|area|location|address|delivery)\b/i.test(prompt) && !has("city"))
      extra.push({ key: "city", label: "Your city / area", type: "text", required: false });
    if (a.subject && /van|mobile|doorstep|home|delivery|subscription|tiffin/.test(a.subject) && !has("city"))
      extra.push({ key: "city", label: "Your area / locality", type: "text", required: true });
    if (a.subject && /subscription|monthly|plan/.test(a.subject))
      extra.push({ key: "plan", label: "Plan interested in", type: "dropdown", required: false,
        options: ["Trial pack", "Weekly plan", "Monthly plan", "Custom plan"] });
    if (a.subject && a.industry === "generic") {
      const derived = derivedServices(a.subject, a, mulberry32(a.seed));
      extra.push({ key: "service", label: "What do you need?", type: "dropdown", required: false,
        options: [...derived.map((s) => s.name), "Other"] });
    }
    // Insert extras before the message field so the form still ends open-ended.
    const msgIdx = fields.findIndex((f) => f.key === "message");
    fields = [...fields.slice(0, msgIdx), ...extra, ...fields.slice(msgIdx)];
  }
  // Pseudo-purposes the knowledge base has no template for get a
  // purpose-built field set instead of generic lead fields.
  const PF = (key: string, label: string, type: string, required = false,
    extra: Partial<FormFieldDef> = {}): FormFieldDef =>
    ({ key, label, type, required, ...extra });
  if (pseudo === "support") fields = [
    PF("name", "Your name", "name", true, { mapTo: "name", width: "half" }),
    PF("phone", "Phone / WhatsApp", "phone", true, { mapTo: "phone", width: "half" }),
    PF("email", "Email", "email", false, { mapTo: "email" }),
    PF("issue", "What is the issue?", "text", true, { mapTo: "message" }),
    PF("category", "Category", "dropdown", false,
      { options: ["Order issue", "Billing", "Quality", "Delivery", "Other"] }),
    PF("priority", "How urgent is it?", "dropdown", false,
      { options: ["low", "medium", "high", "urgent"] }),
    PF("details", "Describe the issue", "textarea", true),
  ];
  else if (pseudo === "newsletter") fields = [
    PF("name", "Your name", "name", false, { mapTo: "name" }),
    PF("email", "Email for our newsletter", "email", true, { mapTo: "email" }),
    PF("consent", "Email me updates and offers", "checkbox", true),
  ];
  else if (pseudo === "booking") fields = [
    PF("name", "Your name", "name", true, { mapTo: "name", width: "half" }),
    PF("phone", "Phone / WhatsApp", "phone", true, { mapTo: "phone", width: "half" }),
    PF("email", "Email", "email", false, { mapTo: "email" }),
    PF("service", "What would you like to book?", "text", false),
    PF("preferred_date", "Preferred date", "date", true, { width: "half" }),
    PF("preferred_time", "Preferred time", "appointment", false,
      { width: "half", options: ["10:00 AM", "12:00 PM", "3:00 PM", "5:00 PM", "7:00 PM"] }),
    PF("message", "Anything we should know?", "textarea", false, { mapTo: "message" }),
  ];
  else if (pseudo === "quote") fields = [
    PF("name", "Your name", "name", true, { mapTo: "name", width: "half" }),
    PF("phone", "Phone / WhatsApp", "phone", true, { mapTo: "phone", width: "half" }),
    PF("email", "Email", "email", false, { mapTo: "email" }),
    PF("requirement", "What do you need a quote for?", "textarea", true,
      { mapTo: "message" }),
    PF("budget", "Your budget (₹)", "currency", false),
    PF("timeline", "When do you need it?", "dropdown", false,
      { options: ["Immediately", "Within 1 month", "1–3 months", "Just exploring"] }),
    PF("city", "Your city / area", "text", false),
  ];
  else if (pseudo === "rsvp") fields = [
    PF("name", "Your name", "name", true, { mapTo: "name", width: "half" }),
    PF("phone", "Phone / WhatsApp", "phone", true, { mapTo: "phone", width: "half" }),
    PF("email", "Email", "email", false, { mapTo: "email" }),
    PF("attending", "Will you attend?", "radio", true,
      { options: ["Yes, I will attend", "No, I cannot make it", "Maybe"] }),
    PF("guests", "How many guests including you?", "number", false,
      { width: "half" }),
    PF("food_pref", "Food preference", "radio", false,
      { options: ["Veg", "Non-veg", "Jain", "No meal needed"] }),
    PF("message", "Anything we should know?", "textarea", false, { mapTo: "message" }),
  ];
  else if (pseudo === "survey") fields = [
    PF("name", "Your name (optional)", "name", false, { mapTo: "name", width: "half" }),
    PF("phone", "Phone (optional)", "phone", false, { mapTo: "phone", width: "half" }),
    PF("overall_rating", "Overall, how would you rate us?", "rating", true),
    PF("liked", "What did you like most?", "checkboxes", false,
      { options: ["Quality", "Price", "Staff behaviour", "Speed", "Ambience / cleanliness", "Location"] }),
    PF("improve", "What should we improve?", "textarea", false, { mapTo: "message" }),
    PF("recommend", "Would you recommend us to others?", "yes_no", false),
    PF("comments", "Any other comments?", "textarea", false),
  ];
  else if (pseudo === "vendor-registration") fields = [
    PF("business_name", "Business / firm name", "text", true,
      { mapTo: "company", width: "half" }),
    PF("contact_person", "Contact person", "name", true,
      { mapTo: "name", width: "half" }),
    PF("phone", "Phone / WhatsApp", "phone", true, { mapTo: "phone", width: "half" }),
    PF("email", "Email", "email", true, { mapTo: "email", width: "half" }),
    PF("gst_number", "GST number (if registered)", "text", false),
    PF("supplies", "What do you supply / which services?", "textarea", true,
      { mapTo: "message" }),
    PF("category", "Category", "dropdown", false,
      { options: ["Raw materials", "Finished goods", "Services", "Logistics / transport", "Other"] }),
    PF("city", "Your city / area", "text", false),
  ];
  const hint = ans.businessName && ans.businessName !== "workspace"
    ? ans.businessName : a.businessNameHint;
  const subject = a.subject;
  const pseudoCopy = pseudo === "support"
    ? { name: "Support Request", headline: "Raise a support request",
        description: "Tell us what went wrong and we will open a ticket and follow up until it is resolved.",
        successMessage: "Thank you — your support request is in. We will contact you shortly with a ticket update." }
    : pseudo === "newsletter"
    ? { name: "Newsletter Signup", headline: "Join our newsletter",
        description: "Occasional updates and offers — never spam, unsubscribe anytime.",
        successMessage: "You are on the list — welcome aboard!" }
    : pseudo === "booking"
    ? { name: "Booking Form", headline: "Book an appointment",
        description: "Pick a service and a time that suits you — we confirm shortly.",
        successMessage: "Thank you! We will confirm your booking shortly." }
    : pseudo === "quote"
    ? { name: "Quote Request", headline: "Request a quote",
        description: "Tell us what you need and we will send an honest quote with no hidden charges.",
        successMessage: "Thank you! We will send your quote within one working day." }
    : pseudo === "rsvp"
    ? { name: "RSVP", headline: "Please RSVP",
        description: "Let us know if you are coming so we can plan seats and food for everyone.",
        successMessage: "Thank you for your RSVP — we have noted your response." }
    : pseudo === "survey"
    ? { name: "Survey", headline: "Tell us what you think",
        description: "A minute of honest answers helps us serve you better. Every response is read.",
        successMessage: "Thank you for taking the survey!" }
    : pseudo === "vendor-registration"
    ? { name: "Vendor Registration", headline: "Register as a vendor",
        description: "Share your business and GST details and our purchase team will reach out to onboard you.",
        successMessage: "Thank you! Your vendor registration is in — our team will contact you shortly." }
    : null;
  const subjectName = pseudoCopy?.name ??
    (subject && purpose === "generic-lead" && !purposeAnswer
      ? `${titleCase(subject)} Enquiry` : base.name);
  let headline = pseudoCopy?.headline ??
    (purpose === "generic-lead" && subject && !purposeAnswer
      ? `Enquire about ${subject}` : base.headline);
  if (hint && !headline.toLowerCase().includes(hint.toLowerCase()))
    headline = `${headline} — ${hint}`;
  let description = pseudoCopy?.description ??
    (purpose === "generic-lead" && subject && !purposeAnswer
      ? `Tell us what you need for ${subject} and we will call you back within working hours with slot and price.`
      : base.description);
  if (ans.city && !description.toLowerCase().includes(ans.city.toLowerCase()))
    description = `${description} Serving ${ans.city}.`;
  return {
    name: subjectName,
    headline, description,
    subject, imageQuery: a.imageQuery,
    fields: fields.map((f) => ({ ...f, id: f.key })),
    theme: { primary: base.primary, bg: base.bg, image: base.image },
    successMessage: pseudoCopy?.successMessage ?? base.successMessage,
    purpose: pseudo ?? purpose,
    destination: formDestinationTarget(ans.formDestination),
    notify: guidedNotify(ans.notify),
  };
}
export function inferFormFields(prompt: string): FormDraftField[] {
  return generateFormDraft(prompt).fields;
}

/* ---------------- module & workflow inference ---------------- */
export interface ModuleField { key: string; label: string; type: string; required: boolean; options?: string[] }
/** Module fields from the prompt, steered by guided answers:
 *  appStatus replaces the status options with the user's own
 *  workflow; appRecords entities beyond the first become linked-
 *  record reference fields (the first entity IS this module; the
 *  full entity list + appUsers permissions ride in module config,
 *  see moduleGuidedConfig). */
export function inferModuleFields(
  prompt: string, guided?: GuidedAnswers | null,
): ModuleField[] {
  const ans = resolveGuidedAnswers(guided);
  const t = prompt.toLowerCase();
  const statusOptions = parseAppStatus(ans.appStatus);
  const noStatus = (ans.appStatus ?? "").trim().toLowerCase() === "none";
  const fields: ModuleField[] = [
    { key: "name", label: "Name", type: "text", required: true },
    { key: "phone", label: "Phone", type: "phone", required: false },
    ...(noStatus ? [] : [{ key: "status", label: "Status", type: "select",
      options: statusOptions.length ? statusOptions : ["New", "In progress", "Done"],
      required: false }]),
  ];
  const add = (...fs: ModuleField[]) => { for (const f of fs) if (!fields.some((x) => x.key === f.key)) fields.push(f); };
  // Vehicle fields need actual vehicle context. "service" or
  // "repair" alone is just as likely a salon service or an
  // appliance repair — neither has a vehicle number.
  if (/\b(vehicles?|cars?|bikes?|motorcycles?|scooters?|trucks?|fleet|garage|automobile)\b/.test(t) ||
      /\bauto\s+(service|repair|workshop|garage)\b/.test(t)) add(
    { key: "vehicle_number", label: "Vehicle number", type: "text", required: false },
    { key: "vehicle_model", label: "Vehicle model", type: "text", required: false },
    { key: "service_date", label: "Service date", type: "date", required: false },
    { key: "next_service_due", label: "Next service due", type: "date", required: false },
    { key: "amount", label: "Amount (₹)", type: "number", required: false });
  const salonApp = /\b(salon|spa|stylist|barber|beauty|haircut|parlour|parlor)\b/.test(t);
  if (salonApp) add(
    { key: "service", label: "Service", type: "text", required: false },
    { key: "stylist", label: "Stylist", type: "text", required: false },
    { key: "appointment_date", label: "Appointment date", type: "date", required: false },
    { key: "appointment_time", label: "Appointment time", type: "text", required: false },
    { key: "amount", label: "Amount (₹)", type: "number", required: false });
  if (/property|rent|tenant|lease/.test(t)) add(
    { key: "property", label: "Property", type: "text", required: false },
    { key: "rent", label: "Rent (₹)", type: "number", required: false },
    { key: "deposit", label: "Deposit (₹)", type: "number", required: false },
    { key: "due_date", label: "Rent due date", type: "date", required: false });
  if (/student|course|class|coaching|school/.test(t)) add(
    { key: "course", label: "Course / class", type: "text", required: false },
    { key: "batch", label: "Batch timing", type: "text", required: false },
    { key: "fees", label: "Fees (₹)", type: "number", required: false },
    { key: "fees_due_date", label: "Fees due date", type: "date", required: false });
  if (/inventory|stock|warehouse|godown/.test(t)) add(
    { key: "sku", label: "SKU / code", type: "text", required: false },
    { key: "quantity", label: "Quantity in stock", type: "number", required: false },
    { key: "reorder_level", label: "Reorder level", type: "number", required: false },
    { key: "supplier", label: "Supplier", type: "text", required: false },
    { key: "purchase_price", label: "Purchase price (₹)", type: "number", required: false });
  // Medical fields need medical context; a bare "appointment"
  // (salon, coaching, consultant…) is not a patient record.
  const medicalApp = /\b(patients?|clinic|doctor|dental|dentist|hospital|treatment|diagnosis)\b/.test(t);
  if (medicalApp) add(
    { key: "age", label: "Age", type: "number", required: false },
    { key: "concern", label: "Concern / diagnosis", type: "text", required: false },
    { key: "appointment_date", label: "Appointment date", type: "date", required: false },
    { key: "doctor", label: "Doctor", type: "text", required: false });
  else if (!salonApp && /\b(appointments?|bookings?)\b/.test(t)) add(
    { key: "service", label: "Service", type: "text", required: false },
    { key: "appointment_date", label: "Appointment date", type: "date", required: false },
    { key: "appointment_time", label: "Appointment time", type: "text", required: false });
  if (/employee|attendance|staff|leave/.test(t)) add(
    { key: "role", label: "Role", type: "text", required: false },
    { key: "joining_date", label: "Joining date", type: "date", required: false },
    { key: "salary", label: "Salary (₹)", type: "number", required: false });
  // Tracking attendance means recording it: date + present/absent,
  // not just who the employee is.
  if (/attendance/.test(t)) add(
    { key: "attendance_date", label: "Attendance date", type: "date", required: false },
    { key: "attendance_status", label: "Attendance", type: "select",
      options: ["Present", "Absent", "Half day", "On leave", "Work from home"], required: false },
    { key: "check_in", label: "Check-in time", type: "text", required: false },
    { key: "check_out", label: "Check-out time", type: "text", required: false });
  if (/leave/.test(t)) add(
    { key: "leave_type", label: "Leave type", type: "select",
      options: ["Casual", "Sick", "Earned", "Unpaid"], required: false },
    { key: "leave_from", label: "Leave from", type: "date", required: false },
    { key: "leave_to", label: "Leave to", type: "date", required: false });
  if (/order|delivery|dispatch|shipment/.test(t)) add(
    { key: "order_value", label: "Order value (₹)", type: "number", required: false },
    { key: "delivery_date", label: "Delivery date", type: "date", required: false },
    { key: "address", label: "Delivery address", type: "textarea", required: false });
  if (/expense|payment|bill/.test(t)) add(
    { key: "amount", label: "Amount (₹)", type: "number", required: false },
    { key: "category", label: "Category", type: "select", options: ["Rent", "Salary", "Utilities", "Stock", "Marketing", "Other"], required: false },
    { key: "expense_date", label: "Date", type: "date", required: false });
  // Guided record fields ("customer name, phone, amount…") become
  // real module fields; an entity list ("vehicles, customers")
  // becomes linked-record reference fields beyond the first entity.
  const recordFields = parseAppRecordFields(ans.appRecords);
  if (recordFields) {
    for (const f of recordFields) {
      if (f.key === "status" && noStatus) continue;
      if (f.key === "status" && statusOptions.length)
        add({ ...f, options: statusOptions });
      else add(f);
    }
  } else for (const entity of parseAppRecords(ans.appRecords).slice(1)) {
    const singular = entity.replace(/ies$/i, "y").replace(/s$/i, "");
    add({ key: `${singular.toLowerCase().replace(/[^a-z0-9]+/g, "_")}_ref`,
      label: `${singular} (linked record)`, type: "text", required: false });
  }
  add({ key: "notes", label: "Notes", type: "textarea", required: false });
  return fields;
}
/** Config stored on the custom module (config + draft_config):
 *  appUsers permissions in the shape modulePermissions() reads,
 *  the appRecords entity list, and the raw guided answers. */
export function moduleGuidedConfig(guided?: GuidedAnswers | null):
  Record<string, unknown> | null {
  const ans = resolveGuidedAnswers(guided);
  const users = parseAppUsers(ans.appUsers);
  const entities = parseAppRecordFields(ans.appRecords)
    ? [] : parseAppRecords(ans.appRecords);
  if (!users && !entities.length && !ans.appStatus) return null;
  return {
    ...(users ? { permissions: users.permissions } : {}),
    ...(entities.length ? { entities } : {}),
    guided: ans,
  };
}
export interface InferredWorkflow {
  trigger: string;
  actions: Record<string, unknown>[];
  conditions: Record<string, unknown>;
  /** Honest lines for preview/result (condition/approver limits). */
  summary: string[];
}
/** Event phrases that can be a workflow trigger. Each rule needs
 *  the event itself ("ticket created", "form submitted"), never a
 *  bare noun — "create ticket" is an action, not a trigger. The
 *  earliest event phrase in the trigger clause wins. */
const WORKFLOW_TRIGGER_RULES: [RegExp, string][] = [
  [/\btask\b[^.]{0,24}\b(overdue|past due)\b|\boverdue\b[^.]{0,24}\btask\b/, "task.overdue"],
  [/\binvoice\b[^.]{0,24}\boverdue\b|\boverdue\b[^.]{0,24}\binvoice\b/, "invoice.overdue"],
  [/\bleave\b[^.]{0,24}\b(requested|request|applied|submitted)\b|\b(request|requests|requested|apply|applies|applied)\b[^.]{0,24}\bleave\b/, "leave.requested"],
  [/\bform\b[^.]{0,24}\b(submitted|submission|filled|received)\b|\b(submits?|submitted|fills?|filled)\b[^.]{0,24}\bform\b/, "form.submitted"],
  [/\b(subscribes|subscribed|new subscriber)\b|\bsubscriber\b[^.]{0,16}\b(joins|joined|signs up)\b|\bnewsletter\b[^.]{0,24}\b(join|joins|signup|sign up|subscription)\b/, "subscriber.subscribed"],
  [/\bbooking\b[^.]{0,24}\b(made|created|confirmed|received)\b|\bnew booking\b|\bappointment\b[^.]{0,24}\b(booked|made|created)\b|\breservation\b[^.]{0,24}\b(made|created)\b|\b(books|booked)\b[^.]{0,24}\b(appointment|table|slot)\b/, "booking.created"],
  [/\border\b[^.]{0,24}\bsettled\b/, "pos.order_settled"],
  [/\border\b[^.]{0,24}\b(placed|created|received|comes)\b|\bnew order\b|\bcheckout\b[^.]{0,16}\b(completed|done)\b/, "pos.order_created"],
  [/\bcampaign\b[^.]{0,24}\b(sent|completed)\b/, "campaign.sent"],
  [/\blow stock\b|\bstock\b[^.]{0,24}\b(low|runs out|running out|below)\b|\binventory\b[^.]{0,24}\blow\b/, "inventory.low_stock"],
  [/\bdeal\b[^.]{0,24}\bwon\b|\b(won|win|wins|winning)\b[^.]{0,24}\bdeal\b/, "deal.won"],
  [/\bdeal\b[^.]{0,24}\blost\b|\b(lost|lose|loses)\b[^.]{0,24}\bdeal\b/, "deal.lost"],
  [/\bdeal\b[^.]{0,24}\bstage\b|\bstage\b[^.]{0,24}\b(changes|changed|change)\b|\bdeal\b[^.]{0,24}\b(moved|moves)\b/, "deal.stage_changed"],
  [/\binvoice\b[^.]{0,24}\bpaid\b|\bpayment\b[^.]{0,16}\b(received|done|recorded)\b|\bpaid invoice\b/, "invoice.paid"],
  [/\b(ticket|case)\b[^.]{0,24}\bassigned\b|\bassigned\b[^.]{0,24}\b(ticket|case)\b/, "case.assigned"],
  [/\b(ticket|case)\b[^.]{0,24}\b(status|closed|resolved|reopened)\b/, "case.status_changed"],
  [/\b(ticket|case|complaint|support request)\b[^.]{0,24}\b(created|raised|received|comes|opened)\b|\bnew (ticket|case|complaint|support request)\b/, "case.created"],
  [/\b(custom|module|app) record\b[^.]{0,24}\b(updated|edited|changed)\b/, "custom_record.updated"],
  [/\b(custom|module|app) record\b[^.]{0,24}\b(deleted|removed)\b/, "custom_record.deleted"],
  [/\b(custom|module|app) record\b[^.]{0,24}\b(created|added)\b|\bnew (custom|module|app) record\b/, "custom_record.created"],
  [/\bdeal\b[^.]{0,24}\b(created|added)\b|\bnew deal\b/, "deal.created"],
  [/\blead\b[^.]{0,24}\b(created|added|comes|arrives|received)\b|\bnew lead\b|\benquiry\b[^.]{0,24}\b(comes|received|arrives|created)\b|\bnew enquiry\b/, "lead.created"],
];
function workflowTriggerMatch(
  text: string,
): { trigger: string; index: number; end: number } | null {
  let best: { trigger: string; index: number; end: number } | null = null;
  for (const [re, trigger] of WORKFLOW_TRIGGER_RULES) {
    const m = text.match(re);
    if (!m || m.index === undefined) continue;
    if (!best || m.index < best.index)
      best = { trigger, index: m.index, end: m.index + m[0].length };
  }
  return best;
}
const WORKFLOW_ACTION_VERB =
  /\b(?:then\s+)?(create|add|open|raise|start|generate|make|send|notify|alert|remind|assign|log|update|set|change|email|whatsapp|message|call|subscribe|book)\b/;
/** Split "when <trigger> <action>" so the trigger clause decides
 *  the trigger and the action clause decides the steps — an action
 *  noun ("create ticket") can never hijack the trigger, and a
 *  trigger noun ("task overdue") never becomes a step. Action-first
 *  phrasing ("send whatsapp when form submitted") keeps the action
 *  from before the "when". */
function splitWorkflowPrompt(t: string): { trigger: string | null; actionText: string } {
  const intro = t.match(/\b(whenever|when|once|after|if)\b/);
  if (!intro || intro.index === undefined) {
    const m = workflowTriggerMatch(t);
    // Whole prompt is both clauses; blank the event phrase out of
    // the action text so its nouns do not become steps.
    return { trigger: m?.trigger ?? null,
      actionText: m ? `${t.slice(0, m.index)} ${t.slice(m.end)}` : t };
  }
  const pre = t.slice(0, intro.index);
  const segment = t.slice(intro.index + intro[0].length);
  const m = workflowTriggerMatch(segment);
  const searchFrom = m ? m.end : 0;
  const boundary = segment.slice(searchFrom).match(WORKFLOW_ACTION_VERB);
  const triggerText = boundary && boundary.index !== undefined
    ? segment.slice(0, searchFrom + boundary.index) : segment;
  const actionTail = boundary && boundary.index !== undefined
    ? segment.slice(searchFrom + boundary.index) : "";
  const trigger = workflowTriggerMatch(triggerText)?.trigger ??
    workflowTriggerMatch(`${pre} ${triggerText}`)?.trigger ?? null;
  return { trigger, actionText: `${pre} ${actionTail}`.trim() };
}
/** Workflow from the prompt, overridden by guided answers:
 *  trigger/action replace inference, condition becomes
 *  workflows.conditions, approver becomes a real approval step that
 *  pauses the remaining steps until decided in Approvals. Message
 *  bodies carry {{name}} merge tags the engine renders per record. */
export function inferWorkflow(
  prompt: string, guided?: GuidedAnswers | null,
): InferredWorkflow {
  const ans = resolveGuidedAnswers(guided);
  const t = prompt.toLowerCase();
  const split = splitWorkflowPrompt(t);
  const guidedTrigger = workflowTriggerKey(ans.trigger);
  const trigger = guidedTrigger ?? split.trigger ?? "lead.created";
  const messages: Record<string, string> = {
    "lead.created": "Hello {{name}}! Thanks for your enquiry. Our team will call you shortly.",
    "form.submitted": "Hello {{name}}! We received your form. We will contact you shortly.",
    "deal.won": "Thank you for choosing us, {{name}}! Your order is confirmed and our team will share next steps.",
    "deal.lost": "Thanks for considering us, {{name}} — we are here whenever you need us.",
    "invoice.paid": "Payment received — thank you, {{name}}! Your receipt is on its way.",
    "invoice.overdue": "Gentle reminder, {{name}}: your invoice is due. Please pay at your convenience or call us.",
    "case.created": "We've received your request, {{name}}, and assigned it to our team. Updates will follow here.",
    "deal.created": "Hello {{name}}! Thanks for your interest. We will share details shortly.",
    "leave.requested": "A leave request needs review.",
    "booking.created": "Your booking is confirmed, {{name}} — see you soon!",
    "subscriber.subscribed": "Welcome aboard, {{name}} — thanks for subscribing!",
    "task.overdue": "A task for {{name}} is overdue and needs attention.",
    "pos.order_created": "Thanks for your order, {{name}}! We have received it and will confirm shortly.",
    "campaign.sent": "Hello {{name}}! Thanks for staying in touch with us.",
    "inventory.low_stock": "Stock is running low and needs a reorder check.",
  };
  const body = messages[trigger] ??
    "Hello {{name}}! Thanks for reaching out. Our team will follow up shortly.";
  const summary: string[] = [];
  if (ans.trigger?.trim() && !guidedTrigger)
    summary.push(`Trigger “${ans.trigger.trim().slice(0, 80)}” is not a known YourBizz event, so it was not used — this workflow runs on ${trigger} instead. Pick a live trigger in the builder if that is not what you meant.`);
  const actions: Record<string, unknown>[] = [];
  const actionText = (ans.action ?? "").toLowerCase();
  // Steps come from the action clause only, never the trigger
  // clause ("when task overdue notify team" must not create a task).
  const from = actionText || split.actionText;
  const ownerAlert = /(whatsapp|email|mail|message|alert|notify)[^.]{0,30}\b(to me|to us|to owner|me|us|owner)\b/.test(from) &&
    !/to (the )?(customer|lead|visitor|client|them)/.test(from);
  if (/whatsapp/.test(from) && !ownerAlert) actions.push({ type: "send_whatsapp", body });
  if (/email|mail/.test(from) && !ownerAlert) actions.push({ type: "send_email", subject: "Thanks for reaching out", body });
  if (ownerAlert) {
    actions.push({ type: "notify_team", title: "New activity needs attention", body });
    summary.push("Owner alert added as Notify team (WhatsApp/email steps go to the customer, with consent checks).");
  }
  // Create-ticket step: guided action naming a ticket, or an
  // explicit create/raise/open + ticket/case in the action clause.
  if ((actionText && /ticket|case/.test(actionText)) ||
      /\b(create|raise|open|add|generate|make)\b[^.]{0,24}\b(ticket|case|support request)\b/.test(from))
    actions.push({ type: "create_case", subject: "Follow-up from automation", priority: "medium" });
  // A task step needs a task/follow-up ask — "send a payment
  // reminder email" is a message, not a task.
  if (/(?:\b|_)task\b|follow[-_ ]?up|\bremind\s+(me|us|team|owner|manager)\b|\bcall\s+(them|the\s+customer|the\s+client|customer|client|him|her)\b/.test(from))
    actions.push({ type: "create_task", title: "Follow up with {{name}}", due_days: 1, priority: "high" });
  if (/notify|alert|team/.test(from) &&
      !actions.some((a) => a.type === "notify_team"))
    actions.push({ type: "notify_team", title: "New activity needs attention", body });
  if (/log|note|activity/.test(from) && actionText)
    actions.push({ type: "log_activity", body: `Automation on ${trigger}` });
  // Phase-3 record actions, only on an explicit create/assign/set ask
  // (a trigger mention like "when a deal is created" must not add one).
  if (/(create|add|open|start)\b[^.]{0,24}\bdeal\b/.test(from))
    actions.push({ type: "create_deal", title: "Deal for {{name}}" });
  if (/(create|raise|generate|make)\b[^.]{0,24}\binvoice\b/.test(from) ||
      (actionText && /\binvoice\b/.test(actionText)))
    actions.push({ type: "create_invoice_draft", title: "Services for {{name}}", due_days: 7 });
  if (/(create|add|open|start)\b[^.]{0,24}\bproject\b/.test(from))
    actions.push({ type: "create_project", name: "Project for {{name}}" });
  if (/\bassign\b/.test(from)) {
    actions.push({ type: "assign_owner" });
    summary.push("Assign owner step added — choose the teammate in the builder; until then that step is skipped, never guessed.");
  }
  const setField = from.match(
    /\b(?:set|update|change)\s+(status|stage|priority|rating|score)\s+(?:to|=)\s+([a-z][a-z ]*?)(?:\s+and\b|\s+then\b|[.,]|$)/);
  if (setField)
    actions.push({ type: "update_field", field: setField[1],
                   value: setField[2].trim().replace(/\s+/g, "_") });
  if (actionText && !actions.length) {
    actions.push({ type: "create_task", title: `Do: ${ans.action!.slice(0, 80)}`, due_days: 1, priority: "high" });
    summary.push(`Action “${ans.action}” is not an automation step type yet — it is created as a follow-up task with your words, so a person does it.`);
  }
  if (!actions.length) actions.push({ type: "create_task", title: "Follow up with {{name}}", due_days: 1, priority: "high" });
  const approver = ans.approver &&
    !/^(no|none|nobody|not needed)$/i.test(ans.approver.trim())
    ? ans.approver.trim() : null;
  if (approver || /\bapprov/.test(from)) {
    actions.unshift({
      type: "approval",
      ...(approver ? { approver } : {}),
      title: approver
        ? `Approval needed from ${approver.slice(0, 80)}`
        : "Approval needed: {{name}}",
      body: `Approve before the rest of this workflow runs (trigger: ${trigger}).`,
    });
    summary.push(approver
      ? `Approver ${approver}: added as the first step. The run pauses there — later steps run only after approval in Approvals, and never if it is rejected. Pick the approver as a workspace member in the builder so the task lands on them.`
      : "Approval step added first: the run pauses there — later steps run only after approval in Approvals, and never if it is rejected.");
  }
  const cond = parseWorkflowCondition(ans.condition);
  if (cond && !cond.enforced)
    summary.push(`Condition “${ans.condition}” is saved on the workflow, but it could not be turned into a field/operator/value rule, so it will not filter runs — add it as rules (AND/OR) in the builder to enforce it.`);
  else if (cond)
    summary.push(`Condition: runs only when ${String(cond.conditions.field).replace(/_/g, " ")} is ${Array.isArray(cond.conditions.in) ? (cond.conditions.in as string[]).join(" or ") : String(cond.conditions.equals)}. More rules and AND/OR groups can be added in the builder.`);
  return { trigger, actions, conditions: cond?.conditions ?? {}, summary };
}
/* ---------------- design resolution ---------------- */
export const FONT_CHOICES = [
  { key: "instrument", label: "Instrument Sans (modern)", stack: "'Instrument Sans',system-ui,sans-serif" },
  { key: "serif", label: "Elegant serif", stack: "Georgia,'Times New Roman',serif" },
  { key: "display", label: "Display serif (premium)", stack: "'Playfair Display',Didot,Georgia,serif" },
  { key: "rounded", label: "Friendly rounded", stack: "'Trebuchet MS','Segoe UI',system-ui,sans-serif" },
  { key: "geometric", label: "Geometric sans", stack: "Poppins,Montserrat,'Segoe UI',system-ui,sans-serif" },
  { key: "humanist", label: "Humanist sans", stack: "'Source Sans 3','Segoe UI',system-ui,sans-serif" },
  { key: "condensed", label: "Bold condensed", stack: "'Archivo Narrow','Arial Narrow',Arial,sans-serif" },
  { key: "mono", label: "Tech mono", stack: "'Space Grotesk',ui-monospace,'SF Mono',monospace" },
  { key: "book", label: "Book serif", stack: "'Iowan Old Style',Palatino,Georgia,serif" },
  { key: "classic", label: "Classic sans", stack: "Arial,Helvetica,sans-serif" },
  { key: "editorial", label: "Editorial serif", stack: "Didot,'Bodoni MT',Georgia,serif" },
  { key: "slab", label: "Slab serif", stack: "Rockwell,'Courier Bold',Georgia,serif" },
  { key: "grotesk", label: "Neo-grotesk", stack: "'Helvetica Neue',Helvetica,Arial,sans-serif" },
  { key: "avenir", label: "Avenir sans", stack: "Avenir,'Segoe UI',system-ui,sans-serif" },
  { key: "open", label: "Open sans", stack: "'Open Sans','Segoe UI',system-ui,sans-serif" },
  { key: "lato", label: "Lato", stack: "Lato,'Segoe UI',system-ui,sans-serif" },
  { key: "merriweather", label: "Merriweather serif", stack: "Merriweather,Georgia,serif" },
  { key: "oswald", label: "Oswald condensed", stack: "Oswald,'Arial Narrow',Arial,sans-serif" },
] as const;
export function resolveDesign(themeKey: string, design?: PageDesign | null) {
  // design.themeKey is the true theme when the DB column had to hold
  // a constraint-safe fallback (see dbSafePageTheme).
  const effective = design && isPageTheme(design.themeKey) ? design.themeKey
    : themeKey in PAGE_THEMES ? themeKey : "cream";
  const theme = PAGE_THEMES[effective as PageTheme];
  const font = (k?: string) => FONT_CHOICES.find((f) => f.key === k)?.stack ?? FONT_CHOICES[0].stack;
  return {
    bg: design?.bg || theme.bg, surface: design?.surface || theme.surface,
    text: design?.text || theme.text, muted: design?.muted || theme.muted,
    primary: design?.brand || theme.primary,
    accent: design?.accent || theme.accent,
    button: design?.button || theme.primary,
    buttonText: design?.buttonText || theme.accent,
    radius: typeof design?.radius === "number" ? Math.min(40, Math.max(0, design.radius)) : 999,
    headingFont: font(design?.headingFont), bodyFont: font(design?.bodyFont),
    brandName: design?.brandName || "",
  };
}
