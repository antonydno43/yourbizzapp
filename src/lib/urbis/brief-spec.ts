/**
 * Brief-spec extraction — a long design brief is a spec, not prose to
 * summarise away. "Create a website for a coffee shop called [Shop
 * Name] in [City]. Vibe: cozy… palette: espresso brown, cream, sage.
 * Serif headings, sans body. Sections: hero (View Menu / Visit Us),
 * story, menu (Coffee/Tea/Pastries/Seasonal), gallery, reviews,
 * location & hours, contact + newsletter, footer with socials."
 * Every clause lands in the plan AND the built page.
 *
 * Bracket slots come in three kinds, handled generally:
 *  - placeholders ([Shop Name], [City], [your tagline]): detected,
 *    reported for guided questions, and NEVER rendered literally. The
 *    workspace name fills the name slot; a generated tagline fills the
 *    tagline slot; the city slot stays location-neutral until answered.
 *  - option lists ([warm and cozy / modern minimalist / rustic]): the
 *    first option is the chosen value.
 *  - examples ([e.g. espresso brown, cream and a sage green accent]):
 *    the example itself is the value to use.
 * Any other bracketed text is a literal value with the brackets off.
 */
import {
  CITIES, detectIndustryKey, getIndustry, inferDietary, type MenuCategory,
} from "./knowledge.ts";

export interface BriefPaletteColour { name: string; hex: string; role: "bg" | "primary" | "accent" | "text" }
export interface BriefSection { type: string; heading: string; purpose: string }

/**
 * Requested integration flows. `key` is the flow, `blockType` is the
 * exact block type generation emits for it: the functional type on
 * an integration brief (reviews, location, whatsapp-cta), the
 * legacy section type on a classic brief (testimonials, contact).
 * Analytics is a flow with no visible block: it rides on page
 * meta / hero / footer.
 */
export type BriefFlowKey =
  | "live-menu" | "order" | "products" | "reservation" | "enquiry" | "catering"
  | "support" | "reviews-submit" | "newsletter" | "whatsapp-cta"
  | "location" | "gallery" | "reviews" | "analytics"
  | "carousel" | "quote" | "appointment";
export interface BriefFlow {
  key: BriefFlowKey;
  /** Exact emitted block type ("analytics" = meta marker, no block). */
  blockType: string;
  heading: string;
  purpose: string;
  /** Detected sub-options: cart, checkout, tracking, doubleOptIn… */
  options: Record<string, boolean | number>;
}
export interface BriefNavItem { label: string; target: string; href: string }
export interface BriefSpec {
  /** True when the brief is long/explicit enough to drive composition. */
  explicit: boolean;
  businessType: string | null;
  industry: string;
  businessName: string | null;
  /** Bracket slots found, e.g. ["Shop Name", "City", "Your Tagline"]. */
  placeholders: string[];
  city: string | null;
  /** First vibe option when the brief lists choices ("cozy / modern"). */
  vibe: string | null;
  tone: string | null;
  palette: BriefPaletteColour[];
  design: {
    bg?: string; text?: string; brand?: string; button?: string;
    buttonText?: string; headingFont?: string; bodyFont?: string;
  };
  fonts: { heading: string | null; body: string | null };
  sections: BriefSection[];
  menuCategories: MenuCategory[];
  buttons: string[];
  tagline: string | null;
  taglineWasPlaceholder: boolean;
  hours: string | null;
  social: string[];
  newsletter: boolean;
  reviews: boolean;
  gallery: boolean;
  /** "Gallery: a grid of 6 to 8 photos" -> { min: 6, max: 8 }. */
  galleryCount?: { min: number; max: number } | null;
  /** Gallery sub-topics for image-search expansion ("barista",
   *  "coffee drinks", "cafe interior") derived from the brief. */
  galleryTopics: string[];
  locationHours: boolean;
  /** Street address named in the brief, if any. */
  address: string | null;
  /** Phone number named in the brief, if any. */
  phone: string | null;
  /** Story detail named in the brief ("family-run since 1998"). */
  story: string | null;
  /** Sourcing/origin detail ("beans from Coorg estates, roasted
   *  in-house") — café about copy must carry it when given. */
  origin: string | null;
  /** Briefed nav labels, exactly as listed ("Menu", "Order", …). */
  nav: string[];
  navItems: BriefNavItem[];
  /** Requested integration flows/sections (see BriefFlow). */
  flows: BriefFlow[];
  /** True when the brief asks for functional flows or an explicit
   *  nav — generation then emits the exact functional block types
   *  instead of the legacy section types. */
  integration: boolean;
  /** Real contact email named in the brief (never a bracket slot). */
  email: string | null;
  analytics: boolean;
  whatsapp: boolean;
  /** Brief asked for a carousel/slider/slideshow. */
  carousel: boolean;
  /** What the carousel shows: photos, customer quotes, or cards. */
  carouselKind: "photos" | "quotes" | "cards" | null;
  /** Brief asked for a quote-request form. */
  quote: boolean;
  /** Brief asked for appointment/calendar booking requests. */
  appointment: boolean;
}

const titleCase = (s: string) =>
  s.replace(/\b\w/g, (c) => c.toUpperCase()).trim();

/* ---------------- bracket slots ---------------- */

export type BracketSlotKind = "placeholder" | "options" | "example" | "value";

/**
 * Placeholder slots name a thing to fill in later — "[Shop Name]",
 * "[City]", "[your tagline]", "[insert logo here]", "[TBD]" — as
 * opposed to bracketed values like "[warm and cozy]" or
 * "[espresso brown, cream and sage]".
 */
const PLACEHOLDER_SLOT =
  /^(?:(?:your|my|our|the)\s+)?(?:shop|business|company|brand|store|restaurant|cafe|café|salon|owner|contact|opening|colou?r)?\s*(?:name|tagline|slogan|city|town|location|address|phone(?:\s*number)?|mobile(?:\s*number)?|email(?:\s*address)?|website|url|logo|photo|image|price|date|time|hours?|description|headline|title|text|link|handle|details|info|palette|colou?rs?|fonts?|typography|theme)(?:\s+here)?$/i;

export function isPlaceholderSlot(slot: string): boolean {
  const s = slot.trim().replace(/\s+/g, " ");
  if (!s) return true;
  // "[owner@email]", "[your@email.com]", "[name@domain]" — an email
  // slot, not a real address. A real bracketed address
  // ("[hello@beanstory.in]") stays a value.
  if (/^[\w.+-]+@[\w-]+(?:\.[\w-]+)*$/.test(s)) {
    const [local, domain] = s.toLowerCase().split("@");
    return /^(owner|your|you|name|email|contact|info|hello|shop|business)$/.test(local) &&
      /^(email|example|domain|yourdomain|yourshop|shop|business)(\.|$)/.test(domain) ||
      /^(email|example|domain|yourdomain)$/.test(domain);
  }
  if (/^(?:tbd|tba|xxx+|\.{2,}|…|placeholder\b.*)$/i.test(s)) return true;
  if (PLACEHOLDER_SLOT.test(s)) return true;
  // "[insert opening hours here]", "[add photo]", "[fill in your
  // name]" — an instruction to fill a slot. The verb alone is not
  // enough: a parsed name like "Add Vijay" is a person, not a slot.
  const verb = s.match(/^(?:insert|enter|add|type|put|fill(?:\s+in)?)\s+(.+)$/i);
  if (verb) {
    const rest = verb[1].replace(/\s+here$/i, "");
    return /\bhere$/i.test(verb[1]) || PLACEHOLDER_SLOT.test(rest) ||
      /^your\s+/i.test(rest) && PLACEHOLDER_SLOT.test(rest);
  }
  return false;
}

// "e.g." keeps its final dot inside the prefix — leaving it behind
// ("palette of. espresso brown…") would split the clause in two.
const EXAMPLE_PREFIX =
  /^(?:e\.g\.|i\.e\.|eg\b|for example\b|example\b|such as\b)[:\s]*/i;

export function bracketSlotKind(slot: string): BracketSlotKind {
  const s = slot.trim();
  if (EXAMPLE_PREFIX.test(s)) {
    // "[e.g. your city]" is still a slot to fill, not an example value.
    return isPlaceholderSlot(s.replace(EXAMPLE_PREFIX, "")) ? "placeholder" : "example";
  }
  if (/\s+\/\s+|\s*\|\s*/.test(s)) {
    const first = s.split(/\s+\/\s+|\s*\|\s*/)[0];
    // "[City / Town]" offers two names for the same blank.
    return isPlaceholderSlot(first) ? "placeholder" : "options";
  }
  return isPlaceholderSlot(s) ? "placeholder" : "value";
}

/**
 * Resolve one bracket slot to the text that may be shown: first
 * option for "[a / b / c]", the example for "[e.g. X]", the text
 * itself for a bracketed value, and the replacement (or nothing)
 * for a placeholder — a placeholder is never shown literally.
 */
export function resolveBracketSlot(slot: string, replacement = ""): string {
  const s = slot.trim();
  switch (bracketSlotKind(s)) {
    case "example": {
      const example = s.replace(EXAMPLE_PREFIX, "").trim();
      // "[e.g. warm / modern]" — the example may itself list options.
      return bracketSlotKind(example) === "options"
        ? example.split(/\s+\/\s+|\s*\|\s*/)[0].trim() : example;
    }
    case "options":
      return s.split(/\s+\/\s+|\s*\|\s*/)[0].trim();
    case "value":
      return s;
    default:
      return replacement;
  }
}

/**
 * Placeholder slots in a brief: [Shop Name], [City], [Your Tagline].
 * Option/example/value brackets are resolved, not placeholders, so
 * they never trigger guided questions.
 */
export function bracketPlaceholders(text: string): string[] {
  return [...new Set(
    [...text.matchAll(/\[([^\]]{1,200})\]/g)]
      .map((m) => m[1].trim())
      .filter((slot) => slot && bracketSlotKind(slot) === "placeholder")
  )];
}

/**
 * Resolve every bracket slot in output copy. Placeholders take their
 * replacement or are removed (with dangling connectors); options
 * take the first choice; examples take the example value. So neither
 * "[Shop Name]" nor "[warm and cozy / …]" nor "[e.g. espresso …]"
 * can reach a published page, plan, SEO field or summary literally.
 */
export function resolveBracketSlots(
  text: string, replacements: Record<string, string> = {},
): string {
  let out = text.replace(/\[([^\]]{1,200})\]/g, (_m, slot: string) => {
    const key = Object.keys(replacements).find(
      (k) => k.toLowerCase() === slot.trim().toLowerCase());
    return resolveBracketSlot(slot, key ? replacements[key] : "");
  });
  out = out
    .replace(/\b(in|at|near|for|called|named)\s+([,.])/gi, "$2")
    .replace(/\s+\b(in|at|near|for|called|named)\s*$/i, "")
    .replace(/\s+([,.!?;:])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
  return out;
}

export const stripBracketPlaceholders = resolveBracketSlots;

/* ---------------- colours ---------------- */

const COLOUR_HEX: [RegExp, string, string][] = [
  [/espresso brown/i, "espresso brown", "#3B2314"],
  [/dark brown|chocolate brown/i, "dark brown", "#3E2723"],
  [/\bbrown\b/i, "brown", "#6D4C41"],
  [/cream|ivory|off[- ]white/i, "cream", "#FAF3E3"],
  [/sage( green)?/i, "sage green", "#8FA98F"],
  [/deep green|dark green|forest green/i, "deep green", "#14532D"],
  [/emerald/i, "emerald", "#047857"],
  [/\bgreen\b/i, "green", "#2E7D4F"],
  [/terracotta/i, "terracotta", "#C2410C"],
  [/mustard|golden yellow/i, "mustard", "#D9A441"],
  [/\byellow\b/i, "yellow", "#FFD964"],
  [/\bgold\b/i, "gold", "#B8860B"],
  [/blush( pink)?|rose pink/i, "blush pink", "#F7D6DC"],
  [/\bpink\b/i, "pink", "#DB2777"],
  [/navy( blue)?/i, "navy", "#1E3A5F"],
  [/sky blue|light blue/i, "sky blue", "#BAE6FD"],
  [/\bblue\b/i, "blue", "#0369A1"],
  [/lavender/i, "lavender", "#C4B5FD"],
  [/\bpurple\b|indigo/i, "purple", "#6D28D9"],
  [/charcoal/i, "charcoal", "#262626"],
  [/\bblack\b/i, "black", "#161616"],
  [/\bwhite\b/i, "white", "#FFFFFF"],
  [/\bgrey\b|\bgray\b|slate/i, "grey", "#64748B"],
  [/\borange\b/i, "orange", "#EA580C"],
  [/\bred\b|maroon/i, "red", "#B91C1C"],
  [/beige|sand/i, "beige", "#E8DCC8"],
  [/olive/i, "olive", "#6B7C3F"],
  [/teal/i, "teal", "#0F766E"],
];
const LIGHT = new Set(["cream", "white", "beige", "sky blue", "blush pink", "lavender", "yellow"]);

function extractPalette(prompt: string): BriefPaletteColour[] {
  // Prefer the palette/colour clause; fall back to the whole brief.
  // "e.g." must not end the clause: "palette of e.g. espresso brown,
  // cream and sage" is one clause, not "palette of e".
  const deEgged = prompt.replace(/\be\.?\s?g\.?(?=\s)/gi, "for example");
  const clause = deEgged.match(
    /\b(?:colou?r palette|palette|colou?rs?|theme)\b[^.;]*/i)?.[0] ?? deEgged;
  const found: { name: string; hex: string; pos: number; len: number }[] = [];
  for (const [re, name, hex] of COLOUR_HEX) {
    const m = clause.match(re);
    if (m && m.index !== undefined && !found.some((f) => f.name === name))
      found.push({ name, hex, pos: m.index, len: m[0].length });
  }
  // Longest match wins per span: "espresso brown" must not also count
  // as "brown", nor "sage green" as "green".
  const accepted: typeof found = [];
  for (const c of [...found].sort((a, b) => b.len - a.len)) {
    if (!accepted.some((a) => c.pos < a.pos + a.len && a.pos < c.pos + c.len))
      accepted.push(c);
  }
  const ordered = accepted.sort((a, b) => a.pos - b.pos).slice(0, 5);
  if (ordered.length < 2) return [];
  // Roles: lightest = background, darkest/first non-light = primary,
  // the rest accent. Espresso brown + cream + sage -> cream bg,
  // espresso primary/text, sage accent.
  const bg = ordered.find((c) => LIGHT.has(c.name));
  const primary = ordered.find((c) => c !== bg);
  return ordered.map((c) => ({
    name: c.name, hex: c.hex,
    role: c === bg ? "bg" as const : c === primary ? "primary" as const : "accent" as const,
  }));
}

/* ---------------- fonts ---------------- */

function extractFonts(prompt: string): { heading: string | null; body: string | null } {
  const t = prompt.toLowerCase();
  let heading: string | null = null;
  let body: string | null = null;
  if (/serif[^.;]{0,30}(heading|headline|title)|(heading|headline|title)[^.;]{0,30}serif|elegant serif|playfair|georgia|garamond/.test(t))
    heading = "serif";
  if (/sans[- ]?serif[^.;]{0,30}(body|text)|(body|text)[^.;]{0,30}sans|inter\b|helvetica|roboto|open sans/.test(t))
    body = "instrument"; // clean sans body
  if (!heading && /\bserif\b/.test(t) && !/sans[- ]?serif/.test(t.replace(/serif[^.;]{0,30}heading/g, "")))
    heading = "serif";
  if (!body && /sans[- ]?serif/.test(t)) body = "instrument";
  if (/display font|bold display/.test(t)) heading = "display";
  if (/rounded font/.test(t)) heading = heading ?? "rounded";
  if (/monospace|mono font/.test(t)) body = "mono";
  return { heading, body };
}

/* ---------------- sections ---------------- */

const SECTION_PATTERNS: [string, RegExp, string, string][] = [
  ["hero", /\bhero\b|\bheader section\b/i, "Hero", "Headline, tagline and primary buttons"],
  ["about", /\b(about( us)?|our story|story|who we are)\b/i, "Our story", "Story and trust"],
  ["live-menu", /\b(live menu|menu (?:from|synced|linked|connected|pulled)[^.;]{0,40}\b(?:inventory|stock|products?)\b|real[- ]time menu|inventory[- ](?:linked|synced) menu)\b/i, "Our menu", "Live menu bound to inventory — items and prices update from stock, never hard-coded"],
  // The offerings section wears the trade's own label: a coaching
  // institute lists Courses, a hotel Rooms, a boutique Collections,
  // a photographer Packages, an agency Listings. All are the same
  // categorised services block — dropping the section because the
  // label is not "Menu"/"Services" loses the brief's categories.
  ["menu", /\b(menu|price list|services( section)?|programs?|treatments?|classes|courses|rooms|collections|packages|listings|offerings|what we offer)\b/i, "Our menu", "Menu categories with items and prices"],
  ["order", /\b(online order(?:ing|s)?|order online|add to cart|shopping cart|checkout|place (?:an )?order|take orders online)\b/i, "Order online", "Cart and checkout bound to inventory/orders"],
  ["reservation", /\b(table reservations?|reserve a table|book a table|reservations?)\b/i, "Reserve a table", "Table reservation with date, time and party size"],
  ["catering", /\b(catering|custom cakes?|party orders?|bulk orders?)\b/i, "Catering & custom orders", "Catering / custom-order enquiry with event date and guests"],
  ["support", /\b(support tickets?|raise a ticket|ticket tracking|track (?:your |my )?ticket|help ?desk|support section)\b/i, "Support", "Support ticket with tracking"],
  ["reviews-submit", /\b((?:submit|leave|write|post) (?:a |your )?review|review submission|collect reviews|rate us)\b/i, "Leave a review", "Review submission, held for approval"],
  ["enquiry", /\b(enquiry (?:form|lead|section)|enquiries (?:go|into|to)[^.;]{0,30}\bcrm\b|lead capture|contact form)\b/i, "Send an enquiry", "Enquiry lead into CRM with visible fields"],
  ["whatsapp-cta", /\b(whatsapp (?:click[- ]to[- ]chat|chat|button|us|number|ordering)|click[- ]to[- ]chat|chat on whatsapp|floating whatsapp)\b/i, "Chat on WhatsApp", "WhatsApp click-to-chat button"],
  ["carousel", /\b(carousel|slider|slideshow|slide show)\b/i, "Highlights", "Auto-playing carousel with arrows, dots and swipe"],
  ["quote", /\b(quote request|request (?:a |an )?quote|get (?:a |an )?(?:quote|estimate)|quotation (?:form|request)|request (?:a )?quotation)\b/i, "Request a quote", "Quote request into CRM with service and budget"],
  ["appointment", /\b(appointments?|book (?:a|an) (?:appointment|slot|consultation|visit)|calendar booking|schedule (?:a|an) (?:appointment|visit|consultation|slot))\b/i, "Book an appointment", "Appointment request with service, date and time into CRM"],
  // Plural "photos" only: "Hero: a full-width photo" describes the
  // hero, it is not a gallery section jumping ahead of About.
  ["gallery", /\b(gallery|photos|portfolio)\b/i, "Gallery", "Verified photos only; omitted until available"],
  ["testimonials", /\b(reviews?|testimonials?|customer (reviews|stories))\b/i, "Customer reviews", "Real reviews, or clearly sample-labelled until real ones exist"],
  ["location", /\b(location|opening hours|hours|timings|find us|visit us section|directions)\b/i, "Location & hours", "Where to find us and when we are open"],
  ["contact", /\bcontact( us| section| form| details)?\b/i, "Contact", "Phone, email, address and enquiry"],
  ["newsletter", /\b(newsletter|mailing list|subscribe|signup form|sign[- ]up)\b/i, "Newsletter signup", "Email capture for offers and updates"],
  ["faq", /\b(faqs?|frequently asked|questions)\b/i, "Questions, answered", "Remove pre-sale doubts"],
  ["pricing", /\bpricing\b/i, "Pricing", "Transparent price list"],
  ["products", /\b(products|products? catalogue|products? catalog|shop section|best ?sellers)\b/i, "Popular picks", "Products with prices"],
  ["form", /\b(enquiry form|booking form|reservation form|lead form)\b/i, "Send an enquiry", "Lead capture into CRM"],
  ["cta", /\bcall to action\b|\bcta section\b/i, "Ready when you are", "Second chance at the primary action"],
  ["footer", /\bfooter\b/i, "Footer", "Nav, credits and social links"],
];

const SECTION_BY_TYPE = new Map(
  SECTION_PATTERNS.map(([type, , heading, purpose]) =>
    [type, { type, heading, purpose } as BriefSection]));

/**
 * Labelled section list: "Sections, in order: Hero: … About: …
 * Menu: … Gallery: … Reviews: … Location and hours: … Contact and
 * newsletter: … Footer: …". The labels ARE the order; words inside
 * a section's description ("a full-width photo", "view our menu")
 * are incidental mentions, not sections.
 */
const SECTION_LABEL =
  /(?:^|[.;\n]\s*|:\s*)(hero|about(?:\s+us)?|our story|live menu|menu|services|programs|treatments|courses|classes|rooms|collections|packages|listings|online ordering|order online|order|reserve a table|table reservation|reservation|reserve|catering|custom cakes?|support|leave a review|write a review|review submission|enquiry|whatsapp|carousel|slider|slideshow|quote request|request a quote|book an appointment|appointment|gallery|photo gallery|customer reviews|reviews?|testimonials?|location(?:\s+(?:and|&)\s+(?:opening\s+)?hours)?|opening hours|find us|contact(?:\s+(?:and|&)\s+newsletter)?|newsletter(?:\s+signup)?|faqs?|frequently asked questions|pricing|products? catalogue|products? catalog|products|enquiry form|booking form|call to action|footer)\s*:/gi;

function labelSectionType(label: string): string {
  const t = label.toLowerCase().replace(/\s+/g, " ");
  if (/^live menu/.test(t)) return "live-menu";
  if (/^(services|programs|treatments|courses|classes|rooms|collections|packages|listings)$/.test(t)) return "menu";
  if (/^products?( catalogue| catalog)?$/.test(t)) return "products";
  if (/^order|online ordering/.test(t)) return "order";
  if (/^reserve|reservation|table reservation/.test(t)) return "reservation";
  if (/^catering|custom cake/.test(t)) return "catering";
  if (/^support/.test(t)) return "support";
  if (/leave a review|write a review|review submission/.test(t)) return "reviews-submit";
  if (/^enquiry/.test(t)) return "enquiry";
  if (/carousel|slider|slideshow/.test(t)) return "carousel";
  if (/quote/.test(t)) return "quote";
  if (/appointment/.test(t)) return "appointment";
  if (/^whatsapp/.test(t)) return "whatsapp-cta";
  if (/^contact/.test(t)) return /newsletter/.test(t) ? "contact-newsletter" : "contact";
  if (/^about|^our story/.test(t)) return "about";
  if (/gallery/.test(t)) return "gallery";
  if (/review|testimonial/.test(t)) return "testimonials";
  if (/location|opening hours|find us/.test(t)) return "location";
  if (/newsletter/.test(t)) return "newsletter";
  if (/faq|frequently/.test(t)) return "faq";
  if (/enquiry form|booking form/.test(t)) return "form";
  if (/call to action/.test(t)) return "cta";
  return t; // hero | menu | pricing | products | footer
}

function extractSections(prompt: string): BriefSection[] {
  // Order comes from the explicit sections list when there is one —
  // "Sections:", "Sections, in order:", "Sections in order -" — so a
  // "View Menu" hero button or a photography mention earlier in the
  // brief is not a section jumping the queue ahead of Our story.
  const clauseAt = prompt.search(/\bsections?\b[^.:;\n]{0,40}[:\-]/i);
  const scope = (clauseAt >= 0 ? prompt.slice(clauseAt) : prompt)
    // Button labels are not sections ("View Menu" in the hero clause).
    // Label-shaped quotes only: an emptied slot (`tagline ""`) must
    // not pair with the next quote and swallow the text between.
    .replace(/["“'][^"”'.,;:]{2,40}["”']/g, " ")
    .replace(/\b(view menu|visit us|book now|order now|see menu|get directions)\b/gi, " ");

  // Labelled list wins outright when it names enough sections.
  const labelled: BriefSection[] = [];
  for (const m of scope.matchAll(SECTION_LABEL)) {
    const type = labelSectionType(m[1]);
    if (labelled.some((s) => s.type === type)) continue;
    labelled.push(type === "contact-newsletter"
      ? { type, heading: "Contact & newsletter",
          purpose: "Contact details plus newsletter email signup" }
      : { ...SECTION_BY_TYPE.get(type)! });
  }
  if (labelled.length >= 3) {
    // Contact and newsletter labelled separately still combine, at
    // whichever of the two the brief listed first.
    const contactAt = labelled.findIndex((s) => s.type === "contact");
    const newsletterAt = labelled.findIndex((s) => s.type === "newsletter");
    if (contactAt >= 0 && newsletterAt >= 0) {
      const at = Math.min(contactAt, newsletterAt);
      const combined = labelled.filter(
        (s) => s.type !== "contact" && s.type !== "newsletter");
      combined.splice(at, 0, { type: "contact-newsletter",
        heading: "Contact & newsletter",
        purpose: "Contact details plus newsletter email signup" });
      labelled.splice(0, labelled.length, ...combined);
    }
    const hero = labelled.filter((s) => s.type === "hero");
    const footer = labelled.filter((s) => s.type === "footer");
    // A live menu IS the menu section — never both.
    const middle = labelled.filter((s) => s.type !== "hero" && s.type !== "footer" &&
      !(s.type === "menu" && labelled.some((x) => x.type === "live-menu")));
    return [...hero, ...middle, ...footer];
  }

  const hits: { section: BriefSection; pos: number }[] = [];
  for (const [type, re, heading, purpose] of SECTION_PATTERNS) {
    const m = scope.match(re);
    if (m && m.index !== undefined)
      hits.push({ section: { type, heading, purpose }, pos: m.index });
  }
  // Contact + newsletter in one breath ("contact and newsletter
  // signup") is one combined section. Asked apart in a flow list
  // ("newsletter signup, gallery, reviews and contact section")
  // they are two asks — combining them there swallows the
  // standalone newsletter block into a contact form.
  const contactHit = hits.find((h) => h.section.type === "contact");
  const newsletterHit = hits.find((h) => h.section.type === "newsletter");
  const between = contactHit && newsletterHit
    ? scope.slice(Math.min(contactHit.pos, newsletterHit.pos),
        Math.max(contactHit.pos, newsletterHit.pos)) : "";
  const inOneBreath = Boolean(contactHit && newsletterHit) &&
    between.length <= 32 &&
    !/\b(gallery|reviews?|testimonials?|services|menu|about|pricing|faqs?|footer|hero|hours|location)\b/i
      .test(between.replace(/^(?:contact|newsletter)\b/i, ""));
  let ordered = hits.sort((a, b) => a.pos - b.pos).map((h) => h.section);
  if (inOneBreath) {
    const firstPos = Math.min(
      hits.find((h) => h.section.type === "contact")!.pos,
      hits.find((h) => h.section.type === "newsletter")!.pos);
    ordered = ordered.filter((s) => s.type !== "contact" && s.type !== "newsletter");
    const combined: BriefSection = {
      type: "contact-newsletter", heading: "Contact & newsletter",
      purpose: "Contact details plus newsletter email signup",
    };
    const insertAt = ordered.findIndex((s) =>
      (hits.find((h) => h.section.type === s.type)?.pos ?? Infinity) > firstPos);
    if (insertAt < 0) ordered.push(combined); else ordered.splice(insertAt, 0, combined);
  }
  // Hero first, footer last, whatever order the brief listed them in.
  const hero = ordered.filter((s) => s.type === "hero");
  const footer = ordered.filter((s) => s.type === "footer");
  const middle = ordered.filter((s) => s.type !== "hero" && s.type !== "footer" &&
    !(s.type === "menu" && ordered.some((x) => x.type === "live-menu")));
  return [...hero, ...middle, ...footer];
}

/* ---------------- menu categories ---------------- */

// Multi-word names first in spirit: "Seasonal Specials" is ONE
// category, never "Seasonal" + "Specials" (overlap suppression below
// keeps the longest name covering a span).
const CATEGORY_NAMES = [
  "Seasonal Specials", "Daily Specials", "Chef Specials", "Main Course",
  "Hot Drinks", "Cold Drinks", "Fresh Juices", "Baked Goods",
  "Ice Cream", "Street Food", "North Indian", "South Indian",
  "Coffee", "Tea", "Pastries", "Seasonal", "Breakfast", "Desserts",
  "Drinks", "Snacks", "Lunch", "Dinner", "Cakes", "Breads", "Starters",
  "Mains", "Beverages", "Specials",
];

/**
 * Explicit category list: "categories for Coffee, Tea, Pastries and
 * Seasonal Specials, each item with…" / "categories Coffee, Tea,
 * Pastries and Seasonal, gallery, reviews…". Category names are the
 * capitalised phrases in sequence; the list ends at the first
 * lowercase phrase ("each item…", "gallery…"), which is prose or the
 * next section, not a category. Multi-word names stay whole.
 */
function explicitCategoryList(prompt: string): string[] {
  const anchor = prompt.match(
    /\bcategor(?:y|ies)\b\s*(?:for|are|include|includes|:|-)?\s*/i);
  if (!anchor || anchor.index === undefined) return [];
  let rest = prompt.slice(anchor.index + anchor[0].length);
  const names: string[] = [];
  for (;;) {
    // The last category is often followed by lowercase prose —
    // "Hair, Skin and Bridal each item with…", "Strength, Cardio and
    // Yoga each with price" — that prose ends the list, it does not
    // erase the category before it.
    const m = rest.match(
      /^([A-Z][\w'’-]*(?:\s+(?:[A-Z][\w'’-]*|&)){0,3})\s*(,\s*(?:and\s+)?|\s+and\s+|\s*[.;]\s*|\s+(?=[a-z])|\s*$)/);
    if (!m) break;
    const name = m[1].replace(/\s+/g, " ").trim();
    // A capitalised section word after the list ("…, Gallery: …")
    // ends it rather than joining it.
    if (/^(gallery|reviews?|testimonials?|location|contact|newsletter|footer|about|hero)$/i.test(name))
      break;
    if (!names.some((n) => n.toLowerCase() === name.toLowerCase())) names.push(name);
    rest = rest.slice(m[0].length);
    if (!/,\s*(?:and\s+)?$|\s+and\s+$/.test(m[0]) && !m[2].includes(",")) break;
    if (names.length >= 8) break;
  }
  return names.length >= 2 ? names : [];
}

function extractMenuCategories(prompt: string, industry: string): MenuCategory[] {
  const kb = getIndustry(industry).menuCategories ?? [];
  // Categories named in the brief, in brief order. Longest span wins
  // per position, so "Seasonal Specials" is not also counted as
  // "Seasonal" and "Specials".
  const spans = CATEGORY_NAMES
    .map((name) => {
      const m = prompt.match(new RegExp(`\\b${name.replace(/ /g, "\\s+")}\\b`, "i"));
      return m && m.index !== undefined
        ? { name, pos: m.index, len: m[0].length } : null;
    })
    .filter((c): c is { name: string; pos: number; len: number } => c !== null);
  const accepted: typeof spans = [];
  for (const c of [...spans].sort((a, b) => b.len - a.len)) {
    if (!accepted.some((a) => c.pos < a.pos + a.len && a.pos < c.pos + c.len))
      accepted.push(c);
  }
  const named = accepted.sort((a, b) => a.pos - b.pos).map((c) => c.name);
  const explicit = explicitCategoryList(prompt);
  const inMenuContext = /\bmenu\b/i.test(prompt);
  if (!inMenuContext && named.length < 2 && explicit.length < 2) return [];
  const wanted = explicit.length >= 2 ? explicit
    : named.length >= 2 ? named : kb.map((c) => c.name);
  const out: MenuCategory[] = [];
  for (const name of wanted) {
    // Exact KB category, else the KB category the brief's name
    // extends ("Seasonal Specials" serves the Seasonal items under
    // the brief's own heading).
    const fromKb = kb.find((c) => c.name.toLowerCase() === name.toLowerCase())
      ?? kb.find((c) =>
        name.toLowerCase().startsWith(c.name.toLowerCase() + " ") ||
        c.name.toLowerCase().startsWith(name.toLowerCase() + " "));
    if (fromKb) {
      out.push({ name, items: fromKb.items.map((i) => ({
        ...i, dietary: i.dietary ?? inferDietary(i.name, i.desc) })) });
      continue;
    }
    // Unknown category: honest starter items from the catalogue.
    const items = getIndustry(industry).services.slice(0, 3)
      .map((i) => ({ ...i, dietary: i.dietary ?? inferDietary(i.name, i.desc) }));
    if (items.length) out.push({ name, items });
  }
  return out;
}

/* ---------------- address / story / origin / gallery topics ---------------- */

function extractAddress(text: string): string | null {
  const labelled = text.match(
    /\b(?:address|located at|situated at|find us at|visit us at)\s*(?:is|:|-)?\s*([^.;]{6,120})/i);
  const street = text.match(
    /\b(\d{1,5}[A-Za-z]?\s+(?:[A-Z][\w'.]*\s+){0,4}?(?:Road|Street|Lane|Avenue|Nagar|Layout|Cross|Highway|Marg|Salai)(?:\s*,\s*[A-Z][\w'.]*(?:\s+[A-Z][\w'.]*){0,2})?)/);
  const raw = (labelled?.[1] ?? street?.[1] ?? "").trim()
    .replace(/\s+(?:opening hours|hours|phone|contact|footer)\b.*$/i, "")
    .replace(/[,\s]+$/, "");
  if (!raw || raw.split(" ").length < 2 || isPlaceholderSlot(raw) ||
      /\b(address|opening hours|phone)\b/i.test(raw)) return null;
  return raw;
}

function extractStory(text: string): string | null {
  const labelled = text.match(
    /\b(?:our story|about us|story)\s*(?:is|:|-)\s*([^.;]{20,240})/i);
  const founded = text.match(
    /\b((?:family[- ]run|founded|started|established|serving)[^.;]{8,160})/i);
  const raw = (labelled?.[1] ?? founded?.[1] ?? "").trim();
  // "About: a short story of the shop" describes the section, it is
  // not story content.
  if (!raw || /^(a\s+)?(short\s+)?story\b/i.test(raw) ||
      /\bstory of the\b/i.test(raw)) return null;
  return raw.replace(/[,\s]+$/, "");
}

function extractOrigin(text: string): string | null {
  const m = text.match(
    /([^.;]*\b(?:beans?|coffee|produce|ingredients?)\b[^.;]*\b(?:from|estate|origin|grown|sourced|roasted|roasting)\b[^.;]*)/i)
    ?? text.match(/([^.;]*\bsingle[- ]origin\b[^.;]*)/i)
    ?? text.match(/([^.;]*\b(?:sourced|grown) (?:from|in|at)\b[^.;]*)/i);
  const raw = (m?.[1] ?? "").trim()
    .replace(/^.*\b(?:sections?|about|menu|gallery)\s*:\s*/i, "")
    .replace(/[,\s]+$/, "");
  return raw && raw.split(" ").length >= 4 ? raw : null;
}

/**
 * Gallery sub-topics for image-search expansion. A single query
 * ("coffee shop") rarely yields 6-8 relevant verified photos; the
 * brief's own subjects (menu categories, food-and-drink photography,
 * the space, the people) each get a query.
 */
function extractGalleryTopics(
  text: string, businessType: string | null, industry: string,
  menuCategories: MenuCategory[],
): string[] {
  const topics: string[] = [];
  const add = (t: string) => {
    const clean = t.trim().toLowerCase();
    if (clean && !topics.includes(clean)) topics.push(clean);
  };
  const subject = businessType ?? getIndustry(industry).label;
  const galleryClause = text.match(/\bgallery\b[^.;]*/i)?.[0] ?? "";
  const scope = `${galleryClause} ${text}`;
  if (/\b(interior|space|seating|ambience|atmosphere|inside|corner)\b/i.test(scope))
    add(`${subject} interior`);
  if (/\bbaristas?\b/i.test(scope) || industry === "cafe") add("barista pouring latte art");
  if (/\b(food and drink|food|drinks?)\b/i.test(scope)) add(`${subject} food and drink`);
  for (const cat of menuCategories) add(cat.name.toLowerCase());
  if (industry === "cafe") {
    add("coffee shop interior");
    add("coffee cup cafe table");
    add("fresh pastries bakery counter");
    add("coffee beans roasting");
  }
  if (/\b(people|customers?|guests?|team|staff)\b/i.test(scope))
    add(`${subject} customers`);
  if (/\b(exterior|storefront|outside|street)\b/i.test(scope))
    add(`${subject} storefront`);
  add(`${subject} interior`);
  return topics.slice(0, 6);
}

/* ---------------- nav + integration flows ---------------- */

/** Nav label -> block type it anchors to. */
export function navTargetForLabel(label: string): string {
  const t = label.toLowerCase().trim();
  if (/^(home|top)$/.test(t)) return "hero";
  if (/about|story|who we are/.test(t)) return "about";
  if (/menu/.test(t)) return "live-menu";
  if (/order|shop|cart|buy/.test(t)) return "order";
  if (/reserve|reservation|book/.test(t)) return "reservation";
  if (/catering|custom|party|bulk/.test(t)) return "catering";
  if (/support|help|ticket/.test(t)) return "support";
  if (/review|testimonial/.test(t)) return "reviews";
  if (/gallery|photos?|portfolio/.test(t)) return "gallery";
  if (/newsletter|subscribe/.test(t)) return "newsletter";
  if (/whatsapp|chat/.test(t)) return "whatsapp-cta";
  if (/quote/.test(t)) return "quote";
  if (/appointment|calendar/.test(t)) return "appointment";
  if (/carousel|slider/.test(t)) return "carousel";
  if (/enquir/.test(t)) return "enquiry";
  if (/location|visit|find us|directions|hours/.test(t)) return "location";
  if (/contact/.test(t)) return "location";
  if (/pricing|prices/.test(t)) return "pricing";
  if (/services?/.test(t)) return "services";
  if (/products?/.test(t)) return "products";
  if (/faq|questions/.test(t)) return "faq";
  return t.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "hero";
}

const NAV_LABEL_OK =
  /^[A-Za-z][A-Za-z0-9 &'’\-]{0,28}$/;
/**
 * Explicit nav list: "Nav: Menu, Order, Reserve, Catering, Support,
 * Reviews, Contact", "navigation items (Menu, Order, …)", "header
 * links to Home, About and Contact". The labels ARE the nav, in
 * order — generation must reproduce them exactly, not invent its own.
 */
export function extractNav(text: string): string[] {
  const clause = text.match(
    /\b(?:nav(?:igation)?(?:\s+(?:items?|links?|menu|bar))?|header\s+(?:nav(?:igation)?|links?)|menu bar)\b\s*(?:items?|links?)?\s*(?:are|is|with|to|include[sd]?|:|-)?\s*(?:\(([^)]{3,200})\)|([^.;\n]{3,200}))/i);
  const raw = clause?.[1] ?? clause?.[2];
  if (!raw) return [];
  const labels: string[] = [];
  for (const part of raw.split(/\s*[,|•·]\s*|\s+and\s+|\s*&\s*/i)) {
    const label = part
      .replace(/["“”']/g, "")
      .replace(/^(?:to|links?\s+to|items?\s*:?)\s+/i, "")
      .split(":")[0]
      .replace(/\s+(?:sections?|pages?|links?)$/i, "")
      .replace(/[.!?]+$/, "")
      .trim();
    if (!label || !NAV_LABEL_OK.test(label)) continue;
    if (label.split(/\s+/).length > 4) continue;
    if (/^(hero|footer|sections?|pages?|the|with|and)$/i.test(label)) continue;
    if (/\b(should|must|include|includes|showing|sticky|fixed|top)\b/i.test(label)) continue;
    // Preserve the brief's casing; title-case an all-lowercase label.
    const cased = label === label.toLowerCase() ? titleCase(label) : label;
    if (!labels.some((l) => l.toLowerCase() === cased.toLowerCase()))
      labels.push(cased);
    if (labels.length >= 10) break;
  }
  return labels.length >= 2 ? labels : [];
}

const FLOW_DEFS: {
  key: BriefFlowKey; heading: string; purpose: string;
  pattern: RegExp;
  options?: (text: string) => Record<string, boolean | number>;
}[] = [
  { key: "live-menu", heading: "Our menu",
    purpose: "Live menu bound to inventory — items, prices and availability update from stock, never hard-coded",
    pattern: /\b(live menu|menu (?:from|synced|linked|connected|pulled|updated)[^.;]{0,50}\b(?:inventory|stock|products?)\b|(?:inventory|stock)[- ](?:linked|synced|driven) menu|real[- ]time menu|menu (?:items? )?(?:from|in) (?:our |the )?inventory)\b/i,
    options: () => ({ inventory: true, live: true }) },
  { key: "order", heading: "Order online",
    purpose: "Online ordering with cart and checkout, bound to inventory/orders",
    pattern: /\b(online order(?:ing|s)?|order online|add to cart|shopping cart|checkout|place (?:an )?order online|take orders online|ordering (?:system|flow))\b/i,
    options: (t) => ({
      cart: /\bcart\b/i.test(t), checkout: /\bcheckout\b/i.test(t),
      delivery: /\bdelivery\b/i.test(t), pickup: /\b(pickup|pick[- ]up|takeaway)\b/i.test(t),
      onlinePayment: /\b(pay online|online payment|upi|razorpay|cards?)\b/i.test(t),
    }) },
  { key: "products", heading: "Popular picks",
    purpose: "Product catalogue bound to Inventory — products and prices update from stock",
    // "products" / "product catalogue" in a page brief is a request
    // for the catalogue block, not prose. Bare "catalogue" is not:
    // a course catalogue is the courses section, not inventory.
    pattern: /\b(products|products? catalogue|products? catalog|shop section|best ?sellers)\b/i,
    options: (t) => ({
      catalogue: /\bcatalogue|catalog\b/i.test(t),
      inventory: true,
    }) },
  { key: "reservation", heading: "Reserve a table",
    purpose: "Table reservation with date, time and party size",
    pattern: /\b(table reservations?|reserve a table|book a table|reservations?|reserve (?:your|a) (?:table|slot|seat))\b/i,
    options: (t) => ({ table: /\btable\b/i.test(t) }) },
  { key: "enquiry", heading: "Send an enquiry",
    purpose: "Enquiry form with visible fields; submissions become CRM leads",
    pattern: /\b(enquiry (?:form|lead|section)|enquiries (?:go|into|to|become)[^.;]{0,40}\b(?:crm|leads?)\b|lead capture|contact form|enquiry lead)\b/i,
    options: (t) => ({ crmLead: /\b(crm|lead)\b/i.test(t) }) },
  { key: "catering", heading: "Catering & custom orders",
    purpose: "Catering / custom-order enquiry with event date, guests and details",
    pattern: /\b(catering|custom cakes?|party orders?|bulk orders?|custom orders?)\b/i,
    options: (t) => ({ customCake: /\bcustom cakes?\b/i.test(t) }) },
  { key: "support", heading: "Support",
    purpose: "Support ticket submission with status tracking",
    pattern: /\b(support tickets?|raise a ticket|ticket (?:tracking|status)|track (?:your |my |a )?ticket|help ?desk|support (?:section|form|page))\b/i,
    options: (t) => ({ tracking: /\btrack(?:ing)?\b|\bstatus\b/i.test(t) }) },
  { key: "reviews-submit", heading: "Leave a review",
    purpose: "Review submission with rating, held for approval before publishing",
    pattern: /\b((?:submit|leave|write|post) (?:a |your )?review|review submission|collect reviews|rate us|review form)\b/i,
    options: () => ({ moderation: true }) },
  { key: "newsletter", heading: "Join our newsletter",
    purpose: "Newsletter signup by email",
    pattern: /\b(newsletter|mailing list)\b/i,
    options: (t) => ({
      doubleOptIn: /\bdouble[- ]opt[- ]in\b|\bconfirm(?:ation)? (?:email|link)\b/i.test(t),
    }) },
  { key: "whatsapp-cta", heading: "Chat on WhatsApp",
    purpose: "Visible WhatsApp click-to-chat button",
    pattern: /\b(whatsapp (?:click[- ]to[- ]chat|chat|button|us|number|ordering|message)|click[- ]to[- ]chat|chat on whatsapp|floating whatsapp|message us on whatsapp|order (?:on|via) whatsapp)\b/i,
    options: (t) => ({ clickToChat: true, floating: /\bfloating\b/i.test(t) }) },
  { key: "location", heading: "Location & hours",
    purpose: "Address, opening hours, phone and map/directions",
    pattern: /\b(location(?:\s+(?:map|and|&))?|opening hours|find us|directions|map (?:and|&) (?:address|directions))\b/i,
    options: (t) => ({
      map: /\bmap\b/i.test(t), hours: /\bhours\b/i.test(t),
      phone: /\bphone\b/i.test(t), address: /\baddress\b/i.test(t),
    }) },
  { key: "gallery", heading: "Gallery",
    purpose: "Photo gallery at the briefed count",
    pattern: /\b(gallery|photo grid)\b/i },
  { key: "reviews", heading: "Customer reviews",
    purpose: "Customer reviews (real, or clearly sample-labelled until real ones exist)",
    pattern: /\b(customer reviews|reviews section|testimonials?)\b/i },
  { key: "carousel", heading: "Highlights",
    purpose: "Auto-playing carousel/slider with arrows, dots, swipe and keyboard",
    pattern: /\b(carousel|slider|slideshow|slide show)\b/i,
    options: (t) => ({
      quotes: /\b(testimonials?|reviews?|quotes?)\b[^.;]{0,40}\b(carousel|slider)\b|\b(carousel|slider)\b[^.;]{0,40}\b(testimonials?|reviews?|quotes?)\b/i.test(t),
      photos: /\b(photos?|gallery|images?|pictures?)\b[^.;]{0,40}\b(carousel|slider|slideshow)\b|\b(carousel|slider|slideshow)\b[^.;]{0,40}\b(photos?|gallery|images?|pictures?)\b/i.test(t),
    }) },
  { key: "quote", heading: "Request a quote",
    purpose: "Quote-request form (service, budget, date) into CRM leads",
    pattern: /\b(quote request|request (?:a |an )?quote|get (?:a |an )?(?:quote|estimate)|quotation (?:form|request))\b/i },
  { key: "appointment", heading: "Book an appointment",
    purpose: "Appointment/calendar booking request (service, date, time) into CRM leads; owner confirms the slot",
    pattern: /\b(appointment (?:booking|form|request|section)|book (?:a|an) (?:appointment|slot|consultation|visit)|calendar booking|schedule (?:a|an) (?:appointment|visit|consultation|slot)|appointments? section)\b/i },
  { key: "analytics", heading: "Analytics",
    purpose: "Page-view / conversion analytics on the published site",
    pattern: /\b(analytics|google analytics|track (?:visits|page ?views|conversions|traffic)|page[- ]view tracking|visitor tracking)\b/i,
    options: (t) => ({
      pageViews: /\b(page ?views|visits|traffic)\b/i.test(t),
      conversions: /\bconversions?\b/i.test(t),
    }) },
];

/**
 * Requested flows from prose, labelled sections and nav labels. A nav
 * item is evidence: "Support" in the nav means a support flow must
 * exist for it to anchor to (same for Order / Reserve / Catering).
 * Plain "reviews" in a nav is the display block; submission needs its
 * own wording. Plain "menu" in a nav is NOT a live menu.
 */
export function extractFlows(
  text: string, sections: BriefSection[], nav: string[],
  galleryCount: { min: number; max: number } | null,
): BriefFlow[] {
  const navTargets = new Set(nav.map(navTargetForLabel));
  const sectionTypes = new Set(sections.map((s) => s.type));
  const flows: BriefFlow[] = [];
  for (const def of FLOW_DEFS) {
    const fromText = def.pattern.test(text);
    const fromSection = sectionTypes.has(def.key) ||
      (def.key === "reviews" && sectionTypes.has("testimonials")) ||
      (def.key === "newsletter" && sectionTypes.has("contact-newsletter"));
    const fromNav = navTargets.has(def.key) &&
      !["live-menu", "reviews-submit", "analytics", "newsletter"].includes(def.key);
    if (!fromText && !fromSection && !fromNav) continue;
    flows.push({
      key: def.key, blockType: def.key, heading: def.heading,
      purpose: def.purpose,
      options: {
        ...(def.options?.(text) ?? {}),
        ...(def.key === "gallery" && galleryCount
          ? { count: galleryCount.max, minCount: galleryCount.min } : {}),
      },
    });
  }
  return flows;
}

/**
 * Canonical page rank per block/section type. Display sections keep
 * brief order; functional flow blocks (often listed in a separate
 * "flows:" clause, after the sections) are interleaved by rank so
 * Order sits after the menu, Enquiry/Support before Location, and
 * Newsletter/WhatsApp just before the footer.
 */
export const FLOW_RANK: Record<string, number> = {
  hero: 0, about: 10, "live-menu": 20, menu: 20, services: 20,
  order: 30, reservation: 40, catering: 50, products: 55, pricing: 58,
  gallery: 60, carousel: 62, reviews: 70, testimonials: 70, "reviews-submit": 80,
  appointment: 45, quote: 92,
  enquiry: 90, form: 90, support: 100, faq: 105, location: 110,
  contact: 110, "contact-newsletter": 115, newsletter: 120,
  cta: 125, "whatsapp-cta": 130, whatsapp: 130, footer: 140,
};

/** Flows that make a brief an integration brief (exact block types). */
const INTEGRATION_FLOWS = new Set<BriefFlowKey>([
  "live-menu", "order", "reservation", "catering", "support",
  "reviews-submit", "whatsapp-cta", "analytics", "quote", "appointment",
]);

/* ---------------- main extractor ---------------- */

/** Business-type phrases with the industry each belongs to. The
 *  type is only taken when it AGREES with the detected industry —
 *  the old priority-ordered list was split-brain: "coffee shop"
 *  anywhere in the brief set the copy's business type while a stray
 *  earlier keyword set the catalogue industry, producing coffee
 *  copy over salon services. */
const BUSINESS_TYPES: [RegExp, string, string][] = [
  [/\b(?:coffee shop|coffee house)\b/i, "coffee shop", "cafe"],
  [/\bcaf[eé]\b/i, "café", "cafe"],
  [/\bbakery\b/i, "bakery", "cafe"],
  [/\brestaurant\b/i, "restaurant", "restaurant"],
  [/\bsalon\b/i, "salon", "salon"],
  [/\bdental clinic\b/i, "dental clinic", "clinic"],
  [/\bclinic\b/i, "clinic", "clinic"],
  [/\b(?:gym|fitness studio)\b/i, "gym", "gym"],
  [/\bphotography studio\b/i, "photography studio", "photography"],
  [/\bschool\b/i, "school", "school"],
  [/\b(?:hotel|resort)\b/i, "hotel", "hotel"],
  [/\bboutique\b/i, "boutique", "boutique"],
  [/\b(?:jewellery shop|jewelry shop)\b/i, "jewellery shop", "jewellery"],
];

const GENERATED_TAGLINES: Record<string, string> = {
  cafe: "Slow mornings, honest coffee.",
  restaurant: "Cooked fresh, served with love.",
  salon: "Walk in tired. Walk out glowing.",
  clinic: "Care you can trust, close to home.",
  gym: "Stronger every day, together.",
  generic: "Quality you can trust, service with a smile.",
};

export function extractBriefSpec(prompt: string): BriefSpec {
  const raw = prompt.slice(0, 4000);
  const placeholders = bracketPlaceholders(raw);
  // Extract from the resolved brief: "[warm and cozy / modern …]"
  // reads as "warm and cozy", "[e.g. espresso brown, cream and a
  // sage green accent]" as that palette, and placeholders vanish —
  // so no extractor downstream can pick up a bracket literal as a
  // name, vibe, colour, button or tagline.
  const text = resolveBracketSlots(raw);
  const industry = detectIndustryKey(text);
  const businessType = BUSINESS_TYPES
    .find(([re, , key]) => key === industry && re.test(text))?.[1]
    ?? (industry !== "generic" ? getIndustry(industry).label : null);

  const called = text.match(
    /\b(?:called|named)\s+["']?([A-Z][\w&'.]*(?:\s+(?:[A-Z][\w&'.]*|&)){0,3})/);
  const businessName = called &&
    !/^(shop|business|company|city|name)$/i.test(called[1].trim()) &&
    !isPlaceholderSlot(called[1].trim())
    ? stripBracketPlaceholders(called[1]).replace(/[.!?,;:]+$/, "") || null
    : null;

  let city: string | null = null;
  if (!placeholders.some((p) => /city|location|town/i.test(p))) {
    const sorted = [...CITIES].sort((a, b) => b.length - a.length);
    for (const c of sorted) {
      if (new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text)) {
        city = c === "Bangalore" ? "Bengaluru" : c === "Gurgaon" ? "Gurugram" : c;
        break;
      }
    }
  }

  // Vibe: first option wins ("vibe: cozy / modern / rustic" -> cozy;
  // "vibe: cozy, warm and welcoming" -> cozy, warm and welcoming).
  let vibe: string | null = null;
  const vibeMatch = text.match(
    /\b(?:vibe|mood|feel|atmosphere|style)\s*(?:is|:|-)?\s*([^.;]+)/i);
  if (vibeMatch) {
    vibe = vibeMatch[1].split(/\s*\/\s*|\s+or\s+/i)[0]
      .replace(/\b(colou?r palette|palette|typography|fonts?|sections?)\b.*$/i, "")
      .replace(/[\[\]]/g, "")
      .trim().replace(/,$/, "") || null;
    if (vibe && vibe.split(" ").length > 6) vibe = vibe.split(",")[0].trim();
    if (vibe && isPlaceholderSlot(vibe)) vibe = null;
  }
  const tone = !vibe ? null
    : /cozy|cosy|warm|welcoming|relaxed|friendly|homely/i.test(vibe) ? "friendly"
    : /premium|luxury|elegant|upscale/i.test(vibe) ? "premium"
    : /bold|vibrant|energetic/i.test(vibe) ? "bold"
    : /traditional|heritage|classic|rustic/i.test(vibe) ? "traditional"
    : /modern|sleek|minimal/i.test(vibe) ? "modern"
    : /budget|affordable/i.test(vibe) ? "budget" : null;

  const palette = extractPalette(text);
  const fonts = extractFonts(text);
  const bg = palette.find((c) => c.role === "bg");
  const primary = palette.find((c) => c.role === "primary");
  const accent = palette.find((c) => c.role === "accent");
  const design: BriefSpec["design"] = {
    ...(bg ? { bg: bg.hex } : {}),
    ...(primary ? { brand: primary.hex, button: primary.hex, text: primary.hex } : {}),
    ...(bg && primary ? { buttonText: bg.hex } : {}),
    ...(accent ? { buttonText: accent.hex } : {}),
    ...(fonts.heading ? { headingFont: fonts.heading } : {}),
    ...(fonts.body ? { bodyFont: fonts.body } : {}),
  };
  // Button text must contrast the button: cream on espresso reads;
  // sage on espresso does not. Keep the light colour when we have one.
  if (bg) design.buttonText = bg.hex;

  // The services/menu section is only a "menu" for food businesses.
  // A clinic has treatments, a gym has programs, a salon has
  // services — heading them "Our menu" is template thinking.
  // The brief's own section label wins ("Rooms:" -> "Our rooms");
  // otherwise the industry's label. Never "Our menu" outside food.
  const offeringsLabel = text.match(
    /(?:^|[.;\n]\s*|:\s*)(courses|rooms|collections|packages|listings|treatments|programs|services|menu)\s*:/i)?.[1]
    .toLowerCase();
  const menuHeading =
    offeringsLabel ? `Our ${offeringsLabel}`
    : industry === "cafe" || industry === "restaurant" ? "Our menu"
    : industry === "clinic" || /\btreatments?\b/i.test(text) ? "Our treatments"
    : industry === "gym" || /\bprograms?\b/i.test(text) ? "Our programs"
    : industry === "coaching" || industry === "school" ? "Our courses"
    : industry === "hotel" ? "Our rooms"
    : industry === "boutique" ? "Our collections"
    : industry === "photography" ? "Our packages"
    : industry === "realestate" ? "Our listings"
    : "Our services";
  const sections = extractSections(text).map((s) =>
    s.type === "menu" ? { ...s, heading: menuHeading } : s);
  const menuCategories = extractMenuCategories(text, industry);

  // Named buttons: quoted labels near "button", plus the canonical
  // café pair when the brief names them in prose.
  const buttons: string[] = [];
  for (const m of text.matchAll(/["“']([^"”'.,;:]{2,40})["”']/g)) {
    const label = resolveBracketSlots(m[1].trim());
    // A quoted slot ("[your tagline]", resolved to `""`) near the
    // word "buttons" is the tagline slot, never a button label;
    // labels are short phrases, not sentence fragments.
    if (!label || /[\[\]]/.test(label) || isPlaceholderSlot(label) ||
        !/^[A-Za-z][A-Za-z0-9 &'’\-]*$/.test(label) ||
        label.split(/\s+/).length > 6 ||
        /\btagline|slogan\b/i.test(label)) continue;
    const around = text.slice(Math.max(0, (m.index ?? 0) - 60), (m.index ?? 0) + 80);
    if (/\bbutton|cta\b/i.test(around) && !buttons.includes(label)) buttons.push(label);
  }
  for (const label of ["View Menu", "Visit Us", "Book Now", "Order Now",
    "See Menu", "Get Directions", "Call Us", "Book a Table"]) {
    if (new RegExp(`\\b${label}\\b`, "i").test(text) &&
        !buttons.some((b) => b.toLowerCase() === label.toLowerCase()))
      buttons.push(label);
  }

  const taglinePlaceholder = placeholders.some((p) => /tagline|slogan/i.test(p));
  const quotedTagline = text.match(/\btagline\s*(?:is|:|-)?\s*["“]([^"”]{3,80})["”]/i);
  const quotedTaglineText = quotedTagline
    ? resolveBracketSlots(quotedTagline[1].trim()) : "";
  // "[your tagline]" resolves to nothing above, so a generated
  // tagline fills the slot — the literal never reaches hero/SEO.
  const tagline = quotedTaglineText && !isPlaceholderSlot(quotedTaglineText)
    ? quotedTaglineText
    : taglinePlaceholder || /\btagline\b/i.test(text)
      ? GENERATED_TAGLINES[industry] ?? GENERATED_TAGLINES.generic
      : null;

  // "Gallery: a grid of 6 to 8 photos" / "gallery 8 photos" /
  // "gallery of eight photos" / "8-photo gallery".
  const WORD_NUM: Record<string, number> = {
    two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
    nine: 9, ten: 10, twelve: 12,
  };
  const num = (s: string) => WORD_NUM[s.toLowerCase()] ?? parseInt(s, 10);
  const NUM = "(\\d{1,2}|two|three|four|five|six|seven|eight|nine|ten|twelve)";
  const galleryRange = text.match(new RegExp(
    `\\bgallery\\b[^.;]{0,60}?${NUM}\\s*(?:to|-|–)\\s*${NUM}\\s*(?:photos?|images?|pictures?)`, "i"))
    ?? text.match(new RegExp(
      `\\b${NUM}\\s*(?:to|-|–)\\s*${NUM}\\s*(?:photos?|images?|pictures?)\\b[^.;]{0,40}?\\bgallery\\b`, "i"));
  const gallerySingle = !galleryRange && (text.match(new RegExp(
    `\\bgallery\\b[^.;]{0,60}?${NUM}\\s*(?:photos?|images?|pictures?)`, "i"))
    ?? text.match(new RegExp(
      `\\b${NUM}[- ](?:photos?|images?|pictures?)\\s+gallery\\b`, "i")));
  const galleryCount = galleryRange
    ? { min: Math.min(num(galleryRange[1]), num(galleryRange[2])),
        max: Math.max(num(galleryRange[1]), num(galleryRange[2])) }
    : gallerySingle
      ? { min: num(gallerySingle[1]), max: num(gallerySingle[1]) }
      : null;

  const hoursMatch = text.match(
    /\b(?:open(?:ing hours)?|hours|timings?)\s*(?:are|:|-)?\s*([^.;]{4,60})/i);
  const hours = hoursMatch && /\d|am|pm|daily|every day|mon/i.test(hoursMatch[1])
    ? stripBracketPlaceholders(hoursMatch[1].trim()) || null
    : null;

  const social = [
    ...(/\bInstagram\b|\bInsta\b|\bIG\b/.test(text) ? ["Instagram"] : []),
    ...(/\bFacebook\b|\bFB\b/.test(text) ? ["Facebook"] : []),
    // WhatsApp click-to-chat is a button, not a footer social link —
    // it only joins socials when named in a footer/social clause.
    ...((/(?:footer|social)[^.;]{0,80}\bwhatsapp\b|\bwhatsapp\b[^.;]{0,40}(?:footer|social)/i
      .test(text)) ? ["WhatsApp"] : []),
    ...["YouTube", "Twitter"]
      .filter((s) => new RegExp(`\\b${s}\\b`, "i").test(text)),
  ];
  const socialGeneric = /\bsocial (links?|media|icons?)\b/i.test(text);

  const nav = extractNav(text);
  const extractedFlows = extractFlows(text, sections, nav, galleryCount);
  const integration = nav.length >= 3 ||
    extractedFlows.some((f) => INTEGRATION_FLOWS.has(f.key)) ||
    extractedFlows.some((f) => f.key === "newsletter" && f.options.doubleOptIn) ||
    extractedFlows.some((f) => f.key === "enquiry" && f.options.crmLead);
  // blockType names the exact block generation emits. Integration
  // briefs get the functional types (reviews, location); a classic
  // brief keeps the legacy section types (testimonials, contact)
  // for the same asks — claiming "reviews" there made the site
  // validator report a missing flow block that was present under
  // its legacy name.
  const flows = integration ? extractedFlows : extractedFlows.map((f) =>
    f.key === "reviews" ? { ...f, blockType: "testimonials" }
    : f.key === "location" ? { ...f, blockType: "contact" }
    : f);
  const navItems: BriefNavItem[] = nav.map((label) => {
    const target = navTargetForLabel(label);
    return { label, target, href: `#section-${target}` };
  });
  // A real email only: "[owner@email]" resolved away above, and an
  // example/placeholder domain is never a contact address.
  const emailMatch = text.match(/[\w.+-]+@[\w-]+\.[\w.]+/)?.[0] ?? null;
  const email = emailMatch && !isPlaceholderSlot(emailMatch) &&
    !/@(example|email|domain)\./i.test(emailMatch) ? emailMatch : null;

  const explicit =
    (raw.length > 160 &&
      (sections.length >= 3 || palette.length >= 2 || Boolean(vibe) ||
        menuCategories.length >= 2 || placeholders.length > 0)) ||
    (integration && (sections.length >= 2 || nav.length >= 3));

  return {
    explicit, businessType, industry, businessName, placeholders, city,
    vibe, tone, palette, design, fonts, sections, menuCategories, buttons,
    tagline, taglineWasPlaceholder: taglinePlaceholder, hours,
    social: social.length ? social : socialGeneric ? ["Instagram", "Facebook"] : [],
    newsletter: sections.some((s) => s.type === "newsletter" || s.type === "contact-newsletter") ||
      flows.some((f) => f.key === "newsletter"),
    reviews: sections.some((s) => s.type === "testimonials") ||
      flows.some((f) => f.key === "reviews"),
    gallery: sections.some((s) => s.type === "gallery") ||
      flows.some((f) => f.key === "gallery"),
    galleryCount,
    galleryTopics: extractGalleryTopics(text, businessType, industry, menuCategories),
    locationHours: sections.some((s) => s.type === "location") ||
      flows.some((f) => f.key === "location"),
    address: extractAddress(text),
    phone: text.match(/(?<!\d)(?:\+91[\s-]?)?([6-9]\d{9})(?!\d)/)?.[1] ?? null,
    story: extractStory(text),
    origin: extractOrigin(text),
    nav, navItems, flows, integration, email,
    analytics: flows.some((f) => f.key === "analytics"),
    whatsapp: flows.some((f) => f.key === "whatsapp-cta"),
    carousel: sections.some((s) => s.type === "carousel") ||
      flows.some((f) => f.key === "carousel"),
    carouselKind: (() => {
      const flow = flows.find((f) => f.key === "carousel");
      if (!flow && !sections.some((s) => s.type === "carousel")) return null;
      // Nearest keyword to the carousel word wins: "photo carousel,
      // testimonials" is a photo carousel, not a testimonial one.
      const at = text.search(/\b(carousel|slider|slideshow|slide show)\b/i);
      const nearest = (re: RegExp) => {
        let best = Infinity;
        for (const m of text.matchAll(re))
          if (m.index !== undefined)
            best = Math.min(best, Math.abs(m.index - at));
        return best;
      };
      const quoteDist = nearest(/\b(testimonials?|customer reviews|quotes?)\b/gi);
      const photoDist = nearest(/\b(photos?|gallery|images?|pictures?)\b/gi);
      if (quoteDist <= 60 && quoteDist < photoDist) return "quotes" as const;
      if (photoDist <= 60 && photoDist < quoteDist) return "photos" as const;
      if (flow?.options.quotes && !flow?.options.photos) return "quotes" as const;
      if (flow?.options.photos && !flow?.options.quotes) return "photos" as const;
      return "cards" as const;
    })(),
    quote: sections.some((s) => s.type === "quote") ||
      flows.some((f) => f.key === "quote"),
    appointment: sections.some((s) => s.type === "appointment") ||
      flows.some((f) => f.key === "appointment"),
  };
}

export { titleCase as briefTitleCase };
