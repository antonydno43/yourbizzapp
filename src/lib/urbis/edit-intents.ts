/**
 * Urbis follow-up edit intents — "add another button that opens
 * WhatsApp", "make the hero premium", "move pricing above the form".
 *
 * Deterministic, previewable, undoable: the input blocks array is
 * never mutated; the result carries the new blocks plus human summary
 * lines for the confirm card. When the instruction is genuinely
 * ambiguous the result is `needsClarification` with blocks unchanged
 * — Urbis asks instead of guessing (§31 edit mode, §18.4: follow-up
 * chat changes the page without losing accepted sections).
 *
 * Buttons live in block.buttons: [{id,label,href,kind}] alongside the
 * legacy block.cta/ctaHref primary (kept in sync for the current
 * renderer, which renders cta; integrators render buttons[] for
 * secondary actions). Theme/colour intents return `theme`/`design`
 * for the integrator to persist on the page, since theme is
 * page-level, not block-level, in the existing schema.
 */
import {
  blockId, BLOCK_VARIANTS, createPaletteBlock, PAGE_THEMES,
  type PageBlock, type PageDesign, type PageTheme,
} from "./generate.ts";

export interface EditButton {
  id: string;
  label: string;
  href: string;
  kind: "primary" | "whatsapp" | "call" | "email" | "link" | "anchor";
}

export interface EditIntentOptions {
  /** Business phone (call/WhatsApp button targets). */
  phone?: string;
  whatsappPhone?: string;
  email?: string;
  businessName?: string;
  /** Slug of an existing form to bind an added form section to. */
  formSlug?: string;
  /** Verified-loadable image URLs for an added gallery (never faked). */
  verifiedImages?: string[];
  /** Known page slugs for "button that goes to <page>" targets. */
  pageSlugs?: string[];
  /** Current page title, so a name/title rename can rewrite it too.
   *  Integrators should pass this and persist `result.pageTitle`. */
  pageTitle?: string;
  /** The workspace's custom modules, so "embed my Classes module"
   *  binds to the real module (and an unknown name offers the real
   *  ones as choices instead of inventing a binding). */
  customModules?: { name: string; slug: string }[];
}

/** A pending section action a did-you-mean chip can apply. */
export type SectionAction =
  | "delete" | "hide" | "show" | "duplicate" | "edit" | "rename-heading"
  | "move-up" | "move-down" | "move-top" | "move-bottom"
  | "move-before" | "move-after";

/** One tappable did-you-mean choice. Either it carries a pending
 *  section action (applySectionAction) or a canonical prompt that
 *  re-runs unambiguously through applyEditIntent/applyPagePrompt. */
export interface EditChoice {
  label: string;
  hint?: string;
  sectionId?: string;
  action?: SectionAction;
  /** New heading for action "rename-heading". */
  value?: string;
  /** Anchor section for move-before/move-after. */
  anchorId?: string;
  prompt?: string;
}

/** One tappable suggestion chip; `prompt` is a real edit instruction
 *  the editor re-runs through the same machinery on click. */
export interface EditSuggestion {
  label: string;
  prompt: string;
}

export interface EditIntentResult {
  blocks: PageBlock[];
  /** Human change-summary lines for the confirm card. */
  summary: string[];
  /** Matched intent name, e.g. "add-button", "add-section", "theme". */
  intent: string;
  /** Set when Urbis must ask instead of guessing; blocks unchanged. */
  needsClarification?: string;
  /** Did-you-mean choices for the editor to render as chips when the
   *  named section/record was ambiguous or unmatched — never a
   *  dead-end "couldn't tell" while a plausible target exists. */
  choices?: EditChoice[];
  /** Suggestion chips (style options, next steps) for the editor. */
  suggestions?: EditSuggestion[];
  /** Page-level theme/design change for the integrator to persist. */
  theme?: PageTheme;
  design?: PageDesign;
  /** New page title when a name/title rename changed it — the
   *  integrator persists this alongside the blocks. */
  pageTitle?: string;
  /** Ids of sections created or modified. */
  changedSectionIds: string[];
}

const clone = (blocks: PageBlock[]): PageBlock[] =>
  JSON.parse(JSON.stringify(blocks)) as PageBlock[];
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const digits = (v: string): string => v.replace(/\D/g, "");

/**
 * Section types a user can name, using the palette's own block-type
 * names (generate.ts BLOCK_PALETTE) — functional embeds included:
 * "catering form" is the catering block, not the enquiry form, and
 * "support ticket form" is Desk support. Earliest mention wins in
 * sectionTypeIn, so the specific modifier ("catering", "support")
 * beats the generic trailing "form"; list order breaks exact ties
 * ("contact form" -> form, "leave a review" -> reviews-submit).
 */
const SECTION_SYNONYMS: [string, RegExp][] = [
  ["catering", /\bcatering\b/],
  ["support", /\b(support( ticket)?|help ?desk|raise a ticket|ticket form)\b/],
  ["newsletter", /\b(newsletter|mailing list|email signup|subscribe)\b/],
  ["appointment", /\b(appointments?|booking section|book an appointment|schedule a (visit|call|appointment))\b/],
  ["reservation", /\b(reservations?|reserve a table|table booking)\b/],
  ["live-menu", /\b(live menu|menu)\b/],
  ["order", /\b(online ordering|ordering|order online|online orders?|checkout)\b/],
  ["quote", /\b(quote( request)?|request a quote|get a quote)\b/],
  ["reviews-submit", /\b(leave a review|review form|submit a review)\b/],
  ["reviews", /\b(customer reviews|reviews)\b/],
  ["testimonials", /\b(testimonials?|customer (stories|quotes))\b/],
  ["faq", /\b(faqs?|frequently asked questions|questions( section)?)\b/],
  ["gallery", /\b(gallery|photos?|portfolio|pictures?)\b/],
  ["carousel", /\b(carousel|slider|slideshow)\b/],
  ["pricing", /\b(pricing|prices?|plans?|rate card)\b/],
  ["form", /\b(enquiry form|inquiry form|lead form|contact form|booking form|feedback form|form)\b/],
  ["location", /\b(location( section)?|find us)\b/],
  ["contact", /\b(contact( section| details| info)?|address section)\b/],
  ["whatsapp", /\bwhatsapp( button| section)?\b/],
  ["services", /\b(services?( section)?|what we (do|offer))\b/],
  ["products", /\b(products?|catalogue|catalog|shop section)\b/],
  ["about", /\b(about( us)?( section)?|our story)\b/],
  ["cta", /\b(call to action|cta( section| banner)?)\b/],
  ["hero", /\b(hero|banner|header)( section)?\b/],
  ["custom-list", /\b(custom (module|list)|module list)\b/],
  ["footer", /\bfooter\b/],
];
export const EDIT_SECTION_LABELS: Record<string, string> = {
  hero: "Hero", about: "About", services: "Services", pricing: "Pricing",
  gallery: "Gallery", testimonials: "Testimonials", faq: "FAQ",
  contact: "Contact", form: "Enquiry form", products: "Products",
  cta: "Call to action", whatsapp: "WhatsApp button", footer: "Footer",
  catering: "Catering", enquiry: "Enquiry", "live-menu": "Live menu",
  menu: "Menu", location: "Location & hours", reservation: "Reservation",
  order: "Order online", newsletter: "Newsletter signup", reviews: "Customer reviews",
  "reviews-submit": "Leave a review", carousel: "Carousel",
  quote: "Quote request", appointment: "Appointment booking", support: "Support tickets",
  "custom-list": "Custom module list", "whatsapp-cta": "WhatsApp button",
  "app-screen": "App screens",
};
function sectionTypeIn(text: string): string | null {
  // Earliest mention wins: "move the form before the faq" moves the
  // form, not the faq. Exact ties keep list order ("contact form"
  // is a form, not the contact section).
  let best: string | null = null;
  let bestPos = Infinity;
  for (const [type, re] of SECTION_SYNONYMS) {
    const m = text.match(re);
    if (m && m.index !== undefined && m.index < bestPos) {
      best = type; bestPos = m.index;
    }
  }
  return best;
}

interface SectionMention { type: string; index: number; end: number }
/** Every section type named in the text, in order, overlaps removed
 *  (longest span wins a tie: "contact form" is one form mention).
 *  A bare trailing "form" after a functional modifier ("catering
 *  form", "support ticket form") is part of that section's name,
 *  not a second enquiry-form mention. */
function sectionMentions(text: string): SectionMention[] {
  const t = text.toLowerCase();
  const raw: SectionMention[] = [];
  for (const [type, re] of SECTION_SYNONYMS) {
    const global = new RegExp(re.source, "gi");
    for (const m of t.matchAll(global)) {
      if (m.index !== undefined) {
        raw.push({ type, index: m.index, end: m.index + m[0].length });
      }
    }
  }
  raw.sort((a, b) => a.index - b.index || (b.end - b.index) - (a.end - a.index));
  const kept: SectionMention[] = [];
  for (const mention of raw) {
    if (kept.some((k) => mention.index < k.end && k.index < mention.end)) continue;
    if (mention.type === "form" &&
        /\b(catering|support|ticket|quote|request|booking|feedback|enquiry|inquiry|contact|lead)\s+$/
          .test(t.slice(0, mention.index))) continue;
    kept.push(mention);
  }
  return kept.sort((a, b) => a.index - b.index);
}
function findSection(
  blocks: PageBlock[], selectedId: string | undefined, type?: string | null,
): PageBlock | undefined {
  if (selectedId) {
    const selected = blocks.find((b) => b.id === selectedId);
    if (selected && (!type || selected.type === type)) return selected;
    if (selected && !type) return selected;
  }
  return type ? blocks.find((b) => b.type === type) : undefined;
}
function buttonsOf(block: PageBlock): EditButton[] {
  const existing = Array.isArray(block.buttons)
    ? (block.buttons as EditButton[]).filter((b) => b && str(b.label))
    : [];
  if (existing.length) return existing.map((b) => ({ ...b }));
  // Seed from the legacy primary CTA so adding a second button never
  // loses the first one.
  if (str(block.cta)) {
    return [{ id: blockId(), label: str(block.cta),
      href: str(block.ctaHref) || "#enquire", kind: "primary" }];
  }
  return [];
}
function phoneFrom(blocks: PageBlock[], opts: EditIntentOptions): string {
  const candidates = [
    opts.whatsappPhone ?? "", opts.phone ?? "",
    str(blocks.find((b) => b.type === "whatsapp")?.phone),
    str(blocks.find((b) => b.type === "contact")?.phone),
  ];
  for (const c of candidates) if (digits(c).length >= 10) return digits(c);
  return "";
}

type Result = (
  blocks: PageBlock[], intent: string, summary: string[],
  extra?: Partial<EditIntentResult>,
) => EditIntentResult;
const result: Result = (blocks, intent, summary, extra = {}) => ({
  blocks, intent, summary, changedSectionIds: [], ...extra,
});
const clarify = (
  blocks: PageBlock[], intent: string, question: string,
  extra: Partial<EditIntentResult> = {},
): EditIntentResult => result(blocks, intent, [],
  { needsClarification: question, ...extra });

/* ---------------- fuzzy section matching (did-you-mean) ----------------
 * ram typed "delete the catering form" and got a dead reply because
 * the section is titled "Catering & custom orders" and only an exact
 * type/full-name lookup existed. Sections are now matched the way a
 * person refers to them: partial heading words, the section type,
 * synonyms (form/enquiry, menu/services…), prefixes and small typos.
 * One strong match proposes the edit; several/weak matches return
 * tappable choices; no match lists the real section names. */

export function sectionDisplayName(block: PageBlock): string {
  return str(block.heading) || EDIT_SECTION_LABELS[block.type] || block.type;
}

const MATCH_STOP = new Set([
  "the", "a", "an", "section", "block", "part", "area", "please", "my",
  "this", "that", "it", "one", "of", "on", "in",
]);
function matchTokens(text: string): string[] {
  return text.toLowerCase().replace(/&/g, " and ")
    .replace(/[^a-z0-9\s-]/g, " ").split(/[\s-]+/)
    .map((w) => w.length > 4 && w.endsWith("ies") ? `${w.slice(0, -3)}y`
      : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w)
    .filter((w) => w && !MATCH_STOP.has(w));
}
/** Words a user may use for a section they cannot name exactly. */
const TOKEN_SYNONYMS: Record<string, string[]> = {
  // Deliberately NOT catering/support/newsletter/appointment: those
  // are distinctive section names, and letting the generic word
  // "form" synonym-match them (or them match a plain form block)
  // is what made "delete the catering form" delete the enquiry
  // form instead. The modifier token must win on its own.
  form: ["enquiry", "inquiry", "quote", "booking", "lead"],
  ticket: ["support"],
  signup: ["newsletter"],
  subscribe: ["newsletter", "signup"],
  ordering: ["order", "checkout"],
  checkout: ["order", "ordering"],
  catalogue: ["product"],
  catalog: ["product"],
  slider: ["carousel", "gallery"],
  carousel: ["gallery", "slider"],
  help: ["support"],
  table: ["reservation"],
  enquiry: ["form", "inquiry", "quote", "contact"],
  inquiry: ["form", "enquiry"],
  quote: ["form", "enquiry", "pricing"],
  booking: ["form", "appointment", "reservation"],
  menu: ["live", "product", "service", "offer", "offering", "food", "dish", "catering"],
  offer: ["service", "menu", "offering", "product"],
  offering: ["service", "offer", "menu"],
  service: ["offer", "menu", "offering"],
  product: ["menu", "catalogue", "catalog", "shop"],
  photo: ["gallery", "image", "picture"],
  picture: ["gallery", "photo", "image"],
  review: ["testimonial", "rating"],
  testimonial: ["review"],
  price: ["pricing", "rate", "plan", "cost"],
  pricing: ["price", "rate", "plan"],
  question: ["faq"],
  location: ["contact", "address", "hour", "visit", "map"],
  contact: ["location", "visit", "address"],
  address: ["contact", "location"],
  hour: ["location", "contact"],
  story: ["about"],
  catering: ["food", "menu", "order", "custom"],
  order: ["form", "menu", "product"],
  top: ["hero", "banner", "header"],
  banner: ["hero"],
  bottom: ["footer"],
};
function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1,
        prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length];
}
function tokenScore(query: string, candidate: string): number {
  if (query === candidate) return 3;
  if (Math.min(query.length, candidate.length) >= 3 &&
      (candidate.startsWith(query) || query.startsWith(candidate))) return 2.2;
  const d = editDistance(query, candidate);
  if (d === 1 && query.length >= 4) return 2;
  if (d === 2 && query.length >= 7) return 1.2;
  if ((TOKEN_SYNONYMS[query] ?? []).includes(candidate) ||
      (TOKEN_SYNONYMS[candidate] ?? []).includes(query)) return 1.6;
  return 0;
}

export interface SectionMatch { block: PageBlock; score: number }

/** Rank sections against a free-text reference ("catering form",
 *  "menu", "what we offer"). Heading words weigh most, then the
 *  section type/label, then sub-copy and item names. */
export function rankSectionMatches(
  blocks: PageBlock[], query: string,
): SectionMatch[] {
  const qTokens = matchTokens(query);
  if (!qTokens.length) return [];
  const qPhrase = qTokens.join(" ");
  const typeHint = sectionTypeIn(query.toLowerCase());
  const matches: SectionMatch[] = [];
  for (const block of blocks) {
    const fields: [string[], number][] = [
      [matchTokens(str(block.heading)), 1],
      [matchTokens(`${block.type} ${EDIT_SECTION_LABELS[block.type] ?? ""}`), 1],
      [matchTokens(str(block.sub)), 0.5],
      [matchTokens(Array.isArray(block.items)
        ? (block.items as Record<string, unknown>[])
          .map((i) => str(i.name) || str(i.q)).join(" ") : ""), 0.4],
    ];
    let score = 0;
    let covered = 0;
    for (const q of qTokens) {
      let best = 0;
      for (const [tokens, weight] of fields) {
        for (const c of tokens) best = Math.max(best, tokenScore(q, c) * weight);
      }
      score += best;
      if (best >= 1.6) covered++;
    }
    const headingPhrase = matchTokens(str(block.heading)).join(" ");
    if (headingPhrase && qPhrase.length > 2) {
      if (headingPhrase.includes(qPhrase)) score += 3;
      else if (qPhrase.includes(headingPhrase)) score += 2;
    }
    if (covered === qTokens.length && qTokens.length > 1) score += 1;
    // "the form"/"photos" naming a known type is a real signal, but
    // equal for every section of that type — ties stay ambiguous.
    if (typeHint && block.type === typeHint) score += 1.5;
    // The hero heading is usually the business name ("Sri Catering")
    // and the footer a copyright line: "delete catering" means the
    // catering section, not the hero — unless the user said
    // hero/banner/footer or used the full heading.
    if ((block.type === "hero" || block.type === "footer") &&
        headingPhrase !== qPhrase &&
        !qTokens.some((q) => ["hero", "banner", "header", "footer",
          "top", "bottom"].includes(q))) {
      score *= 0.55;
    }
    if (score > 0) matches.push({ block, score });
  }
  return matches.sort((a, b) => b.score - a.score);
}

type SectionResolution =
  | { kind: "strong"; block: PageBlock; matches: SectionMatch[] }
  | { kind: "choices"; matches: SectionMatch[] }
  | { kind: "none"; matches: SectionMatch[] };

function resolveSection(blocks: PageBlock[], query: string): SectionResolution {
  const matches = rankSectionMatches(blocks, query)
    .filter((m) => m.score >= 1.2);
  if (!matches.length) return { kind: "none", matches };
  const [top, second] = matches;
  const strong = top.score >= 3 &&
    (!second || top.score - second.score >= 1.2);
  return strong
    ? { kind: "strong", block: top.block, matches }
    : { kind: "choices", matches };
}

const ACTION_VERB: Record<string, string> = {
  delete: "Delete", hide: "Hide", show: "Show", duplicate: "Duplicate",
  edit: "Edit", "rename-heading": "Rename",
  "move-up": "Move up", "move-down": "Move down",
  "move-top": "Move to top", "move-bottom": "Move to bottom",
  "move-before": "Move before", "move-after": "Move after",
};

/** Did-you-mean result: tappable choices, blocks untouched. With no
 *  plausible match the choices are the page's real section names. */
function sectionChoices(
  blocks: PageBlock[], intent: string, action: SectionAction,
  query: string, matches: SectionMatch[],
  extra: { value?: string; anchorId?: string } = {},
): EditIntentResult {
  // Only near-ties are real candidates; distant synonym hits would
  // just clutter the chips.
  const plausible = matches
    .filter((m) => !matches.length || m.score >= matches[0].score - 2.5)
    .slice(0, 5);
  const pool = plausible.length ? plausible.map((m) => m.block) : blocks;
  const choices: EditChoice[] = pool.slice(0, 10).map((block) => ({
    label: `${ACTION_VERB[action]} “${sectionDisplayName(block)}”`,
    hint: EDIT_SECTION_LABELS[block.type] ?? block.type,
    sectionId: block.id, action,
    value: extra.value, anchorId: extra.anchorId,
  }));
  const question = plausible.length
    ? `Did you mean ${plausible.map((m) => `“${sectionDisplayName(m.block)}”`).join(" or ")}? Tap one and I'll ${ACTION_VERB[action].toLowerCase()} it.`
    : `I couldn't find a “${query}” section. This page has: ${blocks.map(sectionDisplayName).join(", ")}. Tap the one you meant.`;
  return clarify(blocks, intent, question, { choices });
}

/** Apply a pending section action chosen from a did-you-mean chip
 *  (or resolved strongly from a prompt). Pure, like every edit. */
export function applySectionAction(
  blocks: PageBlock[], action: SectionAction, sectionId: string,
  _opts: EditIntentOptions = {},
  extra: { value?: string; anchorId?: string } = {},
): EditIntentResult {
  const next = clone(blocks);
  const idx = next.findIndex((b) => b.id === sectionId);
  if (idx < 0) {
    return clarify(blocks, "section-action",
      "That section is no longer on the page — tell me the change again.");
  }
  const target = next[idx];
  const name = sectionDisplayName(target);
  const label = EDIT_SECTION_LABELS[target.type] ?? target.type;
  switch (action) {
    case "delete": {
      const kept = next.filter((b) => b.id !== sectionId);
      const warn = target.type === "hero"
        ? " The page now has no primary heading — add a hero before publishing." : "";
      return result(kept, "remove-section",
        [`Removed “${name}” (${label} section, undo available).${warn}`],
        { changedSectionIds: [sectionId] });
    }
    case "hide":
    case "show":
      target.hidden = action === "hide";
      return result(next, action === "hide" ? "hide-section" : "show-section",
        [`${action === "hide" ? "Hid" : "Showed"} “${name}” (${label} section).`],
        { changedSectionIds: [sectionId] });
    case "duplicate": {
      const copy = clone([target])[0];
      copy.id = blockId();
      if (Array.isArray(copy.buttons)) {
        copy.buttons = (copy.buttons as EditButton[])
          .map((b) => ({ ...b, id: blockId() }));
      }
      next.splice(idx + 1, 0, copy);
      const note = target.type === "form"
        ? " Both copies use the same form — rename one heading so visitors can tell them apart." : "";
      return result(next, "duplicate-section",
        [`Duplicated “${name}” (${label} section) right below it.${note}`],
        { changedSectionIds: [copy.id] });
    }
    case "edit":
      return result(next, "select-section",
        [`Selected “${name}” (${label} section) — tell me what to change, e.g. “change its heading to …”, “centre it” or “hide it”.`],
        { changedSectionIds: [sectionId],
          suggestions: [
            { label: `Hide “${name}”`, prompt: `hide the "${name}" section` },
            { label: `Duplicate “${name}”`, prompt: `duplicate the "${name}" section` },
            { label: "Improve its copy", prompt: "improve copy" },
          ] });
    case "rename-heading": {
      const to = str(extra.value);
      if (!to) return clarify(blocks, "change-heading",
        `What should “${name}” be renamed to?`);
      target.heading = to;
      return result(next, "change-heading",
        [`Heading “${name}” → “${to}”`], { changedSectionIds: [sectionId] });
    }
    default: {
      // move-*
      let to: number;
      let where: string;
      if (action === "move-up") { to = Math.max(0, idx - 1); where = "up"; }
      else if (action === "move-down") {
        to = Math.min(next.length - 1, idx + 1); where = "down";
      } else if (action === "move-top") {
        to = next[0]?.type === "hero" && target.type !== "hero" ? 1 : 0;
        where = "to the top";
      } else if (action === "move-bottom") {
        const footerIdx = next.findIndex((b) => b.type === "footer");
        to = footerIdx >= 0 && target.type !== "footer"
          ? footerIdx - 1 : next.length - 1;
        where = "to the bottom";
      } else {
        const anchorIdx = next.findIndex((b) => b.id === extra.anchorId);
        if (anchorIdx < 0 || extra.anchorId === sectionId) {
          return clarify(blocks, "reorder",
            `Move “${name}” ${action === "move-before" ? "before" : "after"} which section?`,
            { choices: next.filter((b) => b.id !== sectionId).slice(0, 10)
              .map((b) => ({
                label: `${action === "move-before" ? "Before" : "After"} “${sectionDisplayName(b)}”`,
                hint: EDIT_SECTION_LABELS[b.type] ?? b.type,
                sectionId, action, anchorId: b.id,
              })) });
        }
        const anchor = next[anchorIdx];
        to = action === "move-before" ? anchorIdx : anchorIdx + 1;
        if (idx < to) to -= 1;
        where = `${action === "move-before" ? "before" : "after"} “${sectionDisplayName(anchor)}”`;
      }
      if (to === idx) {
        return result(next, "reorder",
          [`“${name}” is already ${where} — no change.`]);
      }
      const [moved] = next.splice(idx, 1);
      next.splice(to, 0, moved);
      return result(next, "reorder",
        [`Moved “${name}” (${label} section) ${where}.`],
        { changedSectionIds: [sectionId] });
    }
  }
}

/** Did-you-mean choices that re-run as canonical prompts (for edits
 *  applySectionAction does not cover: set text, carousel, align…). */
function promptChoices(
  blocks: PageBlock[], intent: string, query: string,
  matches: SectionMatch[],
  makePrompt: (block: PageBlock) => string,
  verbLabel: string,
): EditIntentResult {
  const plausible = matches
    .filter((m) => !matches.length || m.score >= matches[0].score - 2.5)
    .slice(0, 5);
  const pool = plausible.length ? plausible.map((m) => m.block) : blocks;
  const question = plausible.length
    ? `Did you mean ${plausible.map((m) => `“${sectionDisplayName(m.block)}”`).join(" or ")}? Tap one and I'll ${verbLabel} it.`
    : `I couldn't find a “${query}” section. This page has: ${blocks.map(sectionDisplayName).join(", ")}. Tap the one you meant.`;
  return clarify(blocks, intent, question, {
    choices: pool.slice(0, 10).map((block) => ({
      label: `${verbLabel[0].toUpperCase()}${verbLabel.slice(1)} “${sectionDisplayName(block)}”`,
      hint: EDIT_SECTION_LABELS[block.type] ?? block.type,
      sectionId: block.id, prompt: makePrompt(block),
    })),
  });
}

/**
 * Explicit field edits naming their section: "rename the catering
 * form heading to Party orders", "change the heading of the plans
 * section to …", "change the catering section text to …". The
 * named section is resolved fuzzily; duplicates/unknown names offer
 * choices instead of silently editing the first/hero section, and
 * a text edit sets the section's body/sub copy — never its heading.
 * Returns null when the prompt is not one of these shapes.
 */
function sectionFieldIntent(
  blocks: PageBlock[], prompt: string,
): EditIntentResult | null {
  const p = prompt.trim().replace(/[.]\s*$/, "");
  const verb = "(?:please\\s+)?(?:rename|renmae|change|chnage|cahnge|edit|set|update)";
  const field = "(heading|headline|sub-?heading|subtitle|subtext|body text|text|description|paragraph|copy)";
  let ref = "";
  let fieldName = "";
  let value = "";
  let m = p.match(new RegExp(
    `^${verb}\\s+(?:the\\s+)?${field}\\s+of\\s+(?:the\\s+|my\\s+)?(.+?)\\s+(?:to|into)\\s+(.+)$`, "i"));
  if (m) { fieldName = m[1]; ref = m[2]; value = m[3]; }
  else {
    m = p.match(new RegExp(
      `^${verb}\\s+(?:the\\s+|my\\s+)?(.+?)\\s+${field}\\s+(?:to|into)\\s+(.+)$`, "i"));
    if (!m) return null;
    ref = m[1]; fieldName = m[2]; value = m[3];
  }
  ref = ref.replace(/^["“']|["”']$/g, "")
    .replace(/\s+(section|block|part)$/i, "").trim();
  value = cleanValue(value);
  if (!ref || !value) return null;
  // No named section ("change the heading/text to Y" — the optional
  // "the" backtracks into the ref) or a button ("change button
  // text to Y"): those belong to the selected-section/button paths.
  if (/^(the|a|an|this|that|it|button|cta)$/i.test(ref)) return null;
  // "change the page title to Y" / business-name renames belong to
  // parseRename, which rewrites the name everywhere.
  if (/^(page|business|shop|store|company|brand|name|title)$/i.test(ref) &&
      !/^(heading|headline)$/i.test(fieldName)) return null;
  const kind = /^(heading|headline)$/i.test(fieldName) ? "heading"
    : /^(sub|subtitle)/i.test(fieldName) ? "subheading" : "text";
  const intent = kind === "heading" ? "change-heading" : "change-text";
  // "rename the business heading to Y" means the hero heading.
  const resolved = /^(business|shop|store|company|brand)$/i.test(ref)
    ? (() => {
        const hero = blocks.find((b) => b.type === "hero");
        return hero
          ? { kind: "strong" as const, block: hero, matches: [] as SectionMatch[] }
          : resolveSection(blocks, ref);
      })()
    : resolveSection(blocks, ref);
  if (resolved.kind !== "strong") {
    if (kind === "heading") {
      return sectionChoices(blocks, intent, "rename-heading", ref,
        resolved.matches, { value });
    }
    const fieldWord = kind === "subheading" ? "sub-heading" : "text";
    return promptChoices(blocks, intent, ref, resolved.matches,
      (b) => `change the "${sectionDisplayName(b)}" section ${fieldWord} to ${value}`,
      `change the ${fieldWord} of`);
  }
  const target = resolved.block;
  const name = sectionDisplayName(target);
  if (kind === "heading") {
    target.heading = value;
    return result(blocks, intent,
      [`Heading “${name}” → “${value}”`], { changedSectionIds: [target.id] });
  }
  if (kind === "subheading") {
    target.sub = value;
    return result(blocks, intent,
      [`Sub-heading of “${name}” → “${value}”`],
      { changedSectionIds: [target.id] });
  }
  // Body text lives in `text` for about/footer, `sub` elsewhere.
  if ((target.type === "about" || target.type === "footer") &&
      "text" in target) {
    target.text = value;
  } else {
    target.sub = value;
  }
  return result(blocks, intent,
    [`Text of “${name}” updated → “${value}”`],
    { changedSectionIds: [target.id] });
}

/**
 * "make the gallery a carousel", "turn the testimonials into a
 * carousel", "show the photos as a slider" — set the named
 * section's variant to carousel (a real rendered variant for
 * gallery/testimonials/reviews/services/pricing/products/custom
 * lists). Never hijacked by the show-section verb.
 */
function carouselIntent(
  blocks: PageBlock[], prompt: string, selectedId?: string,
): EditIntentResult | null {
  const p = prompt.trim().replace(/[.]\s*$/, "");
  const m = p.match(
    /^(?:please\s+)?(?:make|turn|convert|change|show|display|set)\s+(?:the\s+|my\s+)?(.+?)\s+(?:into\s+|to\s+|as\s+)?(?:a\s+|an\s+)?(?:carousel|slider|slideshow)$/i);
  if (!m) return null;
  const ref = m[1].replace(/^["“']|["”']$/g, "")
    .replace(/\s+(section|block|part)$/i, "").trim();
  if (!ref) return null;
  const selected = /^(it|this|that|section)$/i.test(ref) && selectedId
    ? blocks.find((b) => b.id === selectedId) : undefined;
  if (/^(it|this|that|section)$/i.test(ref) && !selected) return null;
  const resolved = selected
    ? { kind: "strong" as const, block: selected, matches: [] as SectionMatch[] }
    : resolveSection(blocks, ref);
  if (resolved.kind !== "strong") {
    return promptChoices(blocks, "carousel", ref, resolved.matches,
      (b) => `make the "${sectionDisplayName(b)}" section a carousel`,
      "make a carousel of");
  }
  const target = resolved.block;
  const name = sectionDisplayName(target);
  if (!(BLOCK_VARIANTS[target.type] ?? []).includes("carousel")) {
    const gallery = blocks.find((b) =>
      (BLOCK_VARIANTS[b.type] ?? []).includes("carousel"));
    return clarify(blocks, "carousel",
      `“${name}” (${EDIT_SECTION_LABELS[target.type] ?? target.type}) can't slide as a carousel — galleries, reviews, services, pricing and products can. Tap one:`,
      { suggestions: [
        ...(gallery ? [{ label: `Make “${sectionDisplayName(gallery)}” a carousel`,
          prompt: `make the "${sectionDisplayName(gallery)}" section a carousel` }] : []),
        { label: "Add a carousel section", prompt: "add a carousel section" },
      ] });
  }
  if (target.variant === "carousel") {
    return result(blocks, "carousel",
      [`“${name}” is already a carousel — no change.`],
      { changedSectionIds: [target.id] });
  }
  target.variant = "carousel";
  target.hidden = false;
  return result(blocks, "carousel",
    [`“${name}” is now a carousel (slider with arrows and dots).`],
    { changedSectionIds: [target.id] });
}

/* ---------------- suggestion chips ---------------- */

const FONT_PAIRINGS: { label: string; heading: string; body: string }[] = [
  { label: "Elegant serif + clean body", heading: "display", body: "instrument" },
  { label: "Modern geometric", heading: "geometric", body: "humanist" },
  { label: "Friendly rounded", heading: "rounded", body: "open" },
  { label: "Classic book serif", heading: "book", body: "lato" },
  { label: "Bold condensed", heading: "condensed", body: "instrument" },
];
const fontPairingChips = (): EditSuggestion[] => FONT_PAIRINGS.map((p) => ({
  label: p.label,
  prompt: `use ${p.heading} heading font and ${p.body} body font`,
}));
const themeChips = (exclude?: string): EditSuggestion[] =>
  (["dark", "ocean", "rose", "cream", "royal", "terracotta"] as PageTheme[])
    .filter((t) => t !== exclude).slice(0, 4)
    .map((t) => ({ label: `${PAGE_THEMES[t].label} theme`,
      prompt: `change theme to ${t}` }));
const alignChips = (): EditSuggestion[] => [
  { label: "Align left", prompt: "align left" },
  { label: "Centre it", prompt: "centre it" },
  { label: "Align right", prompt: "align right" },
];

/** 2–3 relevant next steps after a successful edit. Every chip is a
 *  prompt the editor can really run — no decorative suggestions. */
export function nextStepSuggestions(
  blocks: PageBlock[], intent: string,
): EditSuggestion[] {
  const out: EditSuggestion[] = [];
  const has = (type: string) => blocks.some((b) => b.type === type);
  if (intent === "theme") out.push(...themeChips().slice(0, 2),
    fontPairingChips()[0]);
  else if (intent === "align") out.push(...alignChips());
  else if (intent === "font") out.push(...fontPairingChips().slice(0, 3));
  else {
    if (!has("form")) out.push({ label: "Add an enquiry form",
      prompt: "add an enquiry form section" });
    else if (!has("whatsapp") && !has("whatsapp-cta")) {
      // Only offer the WhatsApp button when it can actually be
      // added (a phone on the page, or a contact section to point
      // at) — a chip that clarifies instead of applying is a dead
      // chip. Without either, the contact section comes first.
      const hasPhone = blocks.some((b) =>
        digits(str(b.phone)).length >= 10);
      if (hasPhone || has("contact")) {
        out.push({ label: "Add a WhatsApp button",
          prompt: "add a WhatsApp button" });
      } else {
        out.push({ label: "Add a contact section",
          prompt: "add a contact section" });
      }
    }
    if (!/improve|copy/.test(intent)) out.push({ label: "Improve copy",
      prompt: "improve copy" });
    if (out.length < 3 && !has("faq")) out.push({ label: "Add an FAQ section",
      prompt: "add a faq section" });
    if (out.length < 3) out.push({ label: "Improve layout",
      prompt: "improve layout" });
  }
  return out.slice(0, 3);
}

/* ---------------- rename / replace text ---------------- */

/**
 * Split a compound prompt into edit clauses: "change name to X and
 * add FAQ and make hero centered" → three clauses. A split only
 * happens where the next part starts with an edit verb, so a value
 * like "Fish and Chips" is never torn apart; double-quoted spans
 * are masked while splitting for the same reason.
 */
const CLAUSE_VERBS =
  "add|embed|make|change|chnage|cahnge|rename|renmae|replace|remove|hide|show|move|set|update|centre|center|improve|connect|put|insert|delete|switch|edit|fix|correct|turn|convert|give";
export function splitEditClauses(prompt: string): string[] {
  const quoted: string[] = [];
  const masked = prompt.replace(/["“][^"”]*["”]/g, (m) => {
    quoted.push(m);
    return `\u0001${quoted.length - 1}\u0001`;
  });
  const parts = masked
    .split(/[;\n•]+/)
    .flatMap((part) => part.split(new RegExp(
      `\\s*,?\\s+(?:and\\s+then|then|and\\s+also|also|and)\\s+(?=(?:please\\s+)?(?:${CLAUSE_VERBS})\\b)` +
      `|,\\s*(?=(?:please\\s+)?(?:${CLAUSE_VERBS})\\b)`, "i")));
  const clauses = parts
    .map((p) => p.replace(/\u0001(\d+)\u0001/g, (_, i) => quoted[Number(i)])
      .trim().replace(/[.]\s*$/, "").trim())
    .filter(Boolean);
  return clauses.length ? clauses : [prompt.trim()];
}

/** Connector between old and new text, typo-tolerant: ram typed
 *  "change the name from srii ro sri" (ro = to) and got a shrug. */
const CONNECTOR = "(?:to|ro|ot|tto|into|in\\s+to|as|with|->|=>|→)";
const RENAME_VERB = "(?:change|chnage|cahnge|rename|renmae|replace|update|edit|correct|fix)";

function cleanValue(raw: string): string {
  return raw.trim()
    .replace(/^["“']+|["”']+$/g, "")
    .replace(/\s+please$/i, "")
    .replace(/[.]\s*$/, "")
    .trim();
}

interface RenameParse {
  kind: "global" | "name" | "title" | "heading" | "subheading" | "button";
  from?: string;
  to: string;
  sectionType?: string;
}

/** Words that name a thing to restyle, not literal text to replace:
 *  "change theme to dark" / "change the hero to premium" must fall
 *  through to their own intents, never find-replace the word. */
const NOT_LITERAL = new Set([
  "theme", "colour", "color", "colours", "colors", "palette", "look",
  "hero", "banner", "faq", "gallery", "pricing", "form", "contact",
  "footer", "services", "service", "products", "about", "it", "this",
  "that", "page", "section", "layout", "design", "style", "font",
  "business", "shop", "store", "company", "brand",
  "phone", "email", "number", "background", "phone number",
  "whatsapp number", "email address", "address", "text", "paragraph",
  "description", "sub heading", "sub-heading", "subtitle",
]);

function parseRename(prompt: string): RenameParse | null {
  const p = prompt.trim().replace(/[.]\s*$/, "");
  // "<verb> the Book now button to Reserve" — label before "button".
  let m = p.match(new RegExp(
    `^(?:please\\s+)?${RENAME_VERB}\\s+(?:the\\s+)?(.+?)\\s+button\\s+${CONNECTOR}\\s+(.+)$`, "i"));
  if (m && !NOT_LITERAL.has(cleanValue(m[1]).toLowerCase())) {
    return { kind: "button", from: cleanValue(m[1]), to: cleanValue(m[2]) };
  }
  // Field form: change/rename/set/make [section] name|title|heading|
  // button text … [from X] to Y. "rename this page to Y" is a name.
  m = p.match(new RegExp(
    `^(?:please\\s+)?(?:${RENAME_VERB}|set|make)\\s+(?:the\\s+|this\\s+|my\\s+|our\\s+)?` +
    `(?:(hero|faq|gallery|pricing|services?|products?|about|contact|form|footer|testimonials?|cta)\\s+)?` +
    // "rename the business from X to Y": bare business/shop/brand
    // is the business name, renamed everywhere (hero, footer,
    // title) — not just the hero heading.
    `(business\\s+name|page\\s+name|page\\s+title|business|shop|store|company|brand|name|title|heading|headline|` +
    `sub-?heading|subtitle|subtext|button\\s+text|button\\s+label|cta\\s+text|button|cta|page)` +
    `(?:\\s+of\\s+(?:the\\s+)?(hero|faq|gallery|pricing|services?|products?|about|contact|form|footer|testimonials?|cta)(?:\\s+section)?)?` +
    `\\s+(?:from\\s+(.+?)\\s+${CONNECTOR}\\s+(.+)|${CONNECTOR}\\s+(.+)|(.+?)\\s+${CONNECTOR}\\s+(.+))$`, "i"));
  if (m) {
    const field = m[2].toLowerCase().replace(/\s+/g, " ");
    const rawSection = (m[1] ?? m[3])?.toLowerCase();
    const sectionType = rawSection === "service" ? "services"
      : rawSection === "product" ? "products"
      : rawSection === "testimonial" ? "testimonials" : rawSection;
    const from = m[4] !== undefined ? cleanValue(m[4])
      : m[7] !== undefined ? cleanValue(m[7]) : undefined;
    const to = cleanValue(m[5] ?? m[6] ?? m[8] ?? "");
    if (!to || to.length > 200 || (from !== undefined && (!from || from.length > 80))) {
      return null;
    }
    const kind: RenameParse["kind"] =
      field === "heading" || field === "headline" ? "heading"
      : field.startsWith("sub") ? "subheading"
      : field.startsWith("button") || field.startsWith("cta") ? "button"
      : field === "title" || field === "page title" ? "title"
      : "name"; // name / business name / page name / page
    return { kind, from, to, sectionType };
  }
  // Bare form: replace/rename/change X to|with Y (quotes optional).
  m = p.match(new RegExp(
    `^(?:please\\s+)?${RENAME_VERB}\\s+(?:the\\s+)?(?:word\\s+|text\\s+)?` +
    `(?:from\\s+)?(.+?)\\s+${CONNECTOR}\\s+(.+)$`, "i"));
  if (m) {
    const from = cleanValue(m[1]);
    const to = cleanValue(m[2]);
    const quotedFrom = /^["“']/.test(m[1].trim());
    if (!from || !to || from.length > 80 || to.length > 200) return null;
    if (!quotedFrom && NOT_LITERAL.has(from.toLowerCase())) return null;
    return { kind: "global", from, to };
  }
  return null;
}

const SKIP_KEYS = new Set([
  "id", "type", "kind", "layout", "variant", "align", "bg", "binding",
  "key", "theme", "image", "images", "src", "phone", "email", "slug",
  "formslug", "href", "ctahref", "secondaryctahref", "url", "icon",
]);
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Replace literal text in every visible string of every block
 *  (headings, body, items, button labels, nav labels, footer…).
 *  Structural values — ids, hrefs, slugs, image URLs, phone/email —
 *  are never touched, so renaming "srii" cannot break a link. */
function replaceTextEverywhere(
  blocks: PageBlock[], from: string, to: string,
): { count: number; changedIds: string[] } {
  const re = new RegExp(
    `(?<![A-Za-z0-9])${escapeRegExp(from)}(?![A-Za-z0-9])`, "gi");
  let count = 0;
  const changedIds: string[] = [];
  const walk = (value: unknown, key: string): unknown => {
    if (typeof value === "string") {
      if (SKIP_KEYS.has(key.toLowerCase()) || /(href|url|slug)$/i.test(key)) return value;
      if (/^(https?:|mailto:|tel:|#|\/)/i.test(value.trim())) return value;
      return value.replace(re, () => { count++; return to; });
    }
    if (Array.isArray(value)) return value.map((v) => walk(v, key));
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = walk(v, k);
      }
      return out;
    }
    return value;
  };
  for (const block of blocks) {
    const before = count;
    const replaced = walk(block, "") as PageBlock;
    if (count > before) {
      changedIds.push(block.id);
      for (const k of Object.keys(block)) delete block[k];
      Object.assign(block, replaced);
    }
  }
  return { count, changedIds };
}

function replaceInTitle(
  title: string | undefined, from: string, to: string,
): string | undefined {
  if (!title) return undefined;
  const re = new RegExp(
    `(?<![A-Za-z0-9])${escapeRegExp(from)}(?![A-Za-z0-9])`, "gi");
  return re.test(title) ? title.replace(re, to) : undefined;
}

const nameLike = (s: string): boolean =>
  !!s && s.split(/\s+/).length <= 6 && !/[.!?]$/.test(s);

/**
 * Apply a rename/replace instruction, or return null when the prompt
 * is not one (other intents then get their turn). A rename whose old
 * text is nowhere on the page clarifies honestly instead of faking
 * success — except an explicit name/title rename, which still sets
 * the page title.
 */
function applyRename(
  blocks: PageBlock[], prompt: string, selectedId: string | undefined,
  opts: EditIntentOptions,
): EditIntentResult | null {
  const parsed = parseRename(prompt);
  if (!parsed) return null;
  const { kind, from, to } = parsed;
  if (from && from === to) {
    return result(blocks, "rename-text",
      [`It is already “${to}” — no change needed.`]);
  }
  const hero = blocks.find((b) => b.type === "hero");

  if (kind === "heading" || kind === "subheading") {
    if (parsed.sectionType &&
        !blocks.some((b) => b.type === parsed.sectionType)) {
      // Named a section this page doesn't have: offer the real ones
      // instead of silently renaming the hero.
      return sectionChoices(blocks, "change-heading", "rename-heading",
        EDIT_SECTION_LABELS[parsed.sectionType] ?? parsed.sectionType,
        [], { value: to });
    }
    const target = (parsed.sectionType
      ? blocks.find((b) => b.type === parsed.sectionType) : undefined) ??
      findSection(blocks, selectedId) ?? hero;
    if (!target) {
      return clarify(blocks, "change-heading",
        "This page has no section to rename yet — generate the page first.");
    }
    const key = kind === "heading" ? "heading" : "sub";
    const old = str(target[key]);
    target[key] = to;
    return result(blocks, kind === "heading" ? "change-heading" : "change-text",
      [`${kind === "heading" ? "Heading" : "Sub-heading"}${old ? ` “${old}”` : ""} → “${to}”`],
      { changedSectionIds: [target.id] });
  }

  if (kind === "button") {
    if (from) {
      // Rename that specific button wherever it appears.
      const changed: string[] = [];
      for (const b of blocks) {
        let hit = false;
        if (Array.isArray(b.buttons)) {
          b.buttons = (b.buttons as EditButton[]).map((btn) =>
            str(btn.label).toLowerCase() === from.toLowerCase()
              ? (hit = true, { ...btn, label: to }) : btn);
        }
        if (str(b.cta).toLowerCase() === from.toLowerCase()) { b.cta = to; hit = true; }
        if (str(b.secondaryCta).toLowerCase() === from.toLowerCase()) {
          b.secondaryCta = to; hit = true;
        }
        if (hit) changed.push(b.id);
      }
      if (!changed.length) {
        // Ambiguous/partial button reference ("rename the Book button
        // to Reserve" with Book now + Book a table): suggest, don't
        // dead-end.
        const labels = [...new Set(blocks.flatMap((b) => [
          str(b.cta), str(b.secondaryCta),
          ...(Array.isArray(b.buttons)
            ? (b.buttons as EditButton[]).map((x) => str(x.label)) : []),
        ]).filter(Boolean))];
        const qTokens = matchTokens(from);
        const scored = labels.map((label) => ({
          label,
          score: qTokens.reduce((sum, q) => sum + Math.max(0,
            ...matchTokens(label).map((c) => tokenScore(q, c))), 0),
        })).filter((s) => s.score >= 1.6)
          .sort((a, b) => b.score - a.score);
        if (scored.length === 1 && scored[0].score >= 3) {
          return applyRename(blocks,
            `rename the "${scored[0].label}" button to ${to}`,
            selectedId, opts);
        }
        if (scored.length) {
          return clarify(blocks, "change-button-text",
            `Did you mean the ${scored.map((s) => `“${s.label}”`).join(" or ")} button? Tap one and I'll rename it to “${to}”.`,
            { choices: scored.slice(0, 5).map((s) => ({
              label: `Rename “${s.label}” → “${to}”`,
              prompt: `rename the "${s.label}" button to ${to}`,
            })) });
        }
        return clarify(blocks, "change-button-text",
          labels.length
            ? `I couldn't find a “${from}” button. This page's buttons are: ${labels.join(", ")}. Tap one to rename it to “${to}”.`
            : `I couldn't find a “${from}” button — this page has no buttons yet.`,
          { choices: labels.slice(0, 5).map((label) => ({
            label: `Rename “${label}” → “${to}”`,
            prompt: `rename the "${label}" button to ${to}`,
          })) });
      }
      return result(blocks, "change-button-text",
        [`Button “${from}” → “${to}”`], { changedSectionIds: changed });
    }
    const target = findSection(blocks, selectedId) ?? hero ??
      blocks.find((b) => str(b.cta));
    if (!target) {
      return clarify(blocks, "change-button-text",
        "This page has no button to rename yet — add one first?");
    }
    const buttons = buttonsOf(target);
    if (buttons.length) buttons[0] = { ...buttons[0], label: to };
    target.buttons = buttons;
    target.cta = to;
    return result(blocks, "change-button-text",
      [`Button text → “${to}”`], { changedSectionIds: [target.id] });
  }

  // global / name / title: find-replace across the whole page.
  const summary: string[] = [];
  let pageTitle: string | undefined;
  let changedIds: string[] = [];
  if (from) {
    const replaced = replaceTextEverywhere(blocks, from, to);
    changedIds = replaced.changedIds;
    const titleHit = replaceInTitle(opts.pageTitle, from, to);
    if (titleHit !== undefined) pageTitle = titleHit;
    else if (kind !== "global" && !opts.pageTitle) pageTitle = to;
    if (!replaced.count && pageTitle === undefined) {
      // "change the what we offer name to what we" / "rename the
      // catering section to …": the old text names a section by its
      // heading (plus a trailing name/heading/section word), it is
      // not literal copy. Fuzzy-match the heading and rename that.
      const namedSection = /\s+(name|heading|title|section|block)$/i.test(from);
      const query = from.replace(
        /\s+(name|heading|title|section|block)$/i, "").trim();
      const resolved = resolveSection(blocks, query);
      const headingCovered = (b: PageBlock) => {
        const h = matchTokens(str(b.heading));
        const q = matchTokens(query);
        // "rename the catering section to …" explicitly names a
        // section, so one heading word is enough; a bare word swap
        // must cover most of the heading before we rewrite it whole.
        return h.length > 0 && q.length > 0 &&
          h.filter((tok) => q.some((x) => tokenScore(x, tok) >= 1.6))
            .length / h.length >= (namedSection ? 0.3 : 0.6);
      };
      if (resolved.kind === "strong" && headingCovered(resolved.block)) {
        const old = sectionDisplayName(resolved.block);
        resolved.block.heading = to;
        return result(blocks, "change-heading",
          [`Heading “${old}” → “${to}”`],
          { changedSectionIds: [resolved.block.id] });
      }
      if (resolved.kind !== "none") {
        const plausible = resolved.matches
          .filter((m) => headingCovered(m.block));
        if (plausible.length) {
          return sectionChoices(blocks, "change-heading",
            "rename-heading", query, plausible, { value: to });
        }
      }
      return clarify(blocks, "rename-text",
        `I couldn't find “${from}” anywhere on this page, so nothing was changed. Check the spelling, or say “change the name to ${to}”.`,
        { suggestions: [
          { label: `Change the name to “${to}”`,
            prompt: `change the name to ${to}` },
          { label: "Improve copy", prompt: "improve copy" },
        ] });
    }
    summary.push(replaced.count
      ? `Renamed “${from}” → “${to}” everywhere on the page (${replaced.count} place${replaced.count > 1 ? "s" : ""}).`
      : `Page name “${from}” → “${to}”.`);
    if (pageTitle !== undefined && replaced.count) {
      summary.push(`Page title → “${pageTitle}”.`);
    }
  } else {
    // "change the name/title to Y": the old name is the hero heading
    // (usually the business name) and/or the current page title.
    const oldHero = str(hero?.heading);
    const old = nameLike(oldHero) ? oldHero : str(opts.pageTitle);
    if (old && old.toLowerCase() !== to.toLowerCase()) {
      const replaced = replaceTextEverywhere(blocks, old, to);
      changedIds = replaced.changedIds;
      pageTitle = replaceInTitle(opts.pageTitle, old, to) ?? to;
      summary.push(`Renamed “${old}” → “${to}” everywhere on the page` +
        `${replaced.count ? ` (${replaced.count} place${replaced.count > 1 ? "s" : ""})` : ""}, page title included.`);
    } else {
      pageTitle = to;
      if (hero && nameLike(oldHero)) {
        hero.heading = to;
        changedIds = [hero.id];
      }
      summary.push(`Page ${kind === "title" ? "title" : "name"} → “${to}”.`);
    }
  }
  return result(blocks, kind === "global" ? "rename-text" : `rename-${kind}`,
    summary, { changedSectionIds: changedIds, pageTitle });
}

/* ---------------- add button ---------------- */

function addButton(
  blocks: PageBlock[], prompt: string, selectedId: string | undefined,
  opts: EditIntentOptions,
): EditIntentResult {
  const t = prompt.toLowerCase();
  const target =
    findSection(blocks, selectedId) ??
    blocks.find((b) => b.type === "hero") ??
    blocks.find((b) => b.type === "cta") ??
    blocks[0];
  if (!target) return clarify(blocks, "add-button", "This page has no sections yet — generate the page first, then I can add a button.");

  const phone = phoneFrom(blocks, opts);
  const hasContact = blocks.some((b) => b.type === "contact");
  const hasForm = blocks.some((b) => b.type === "form");
  let kind: EditButton["kind"] = "anchor";
  let href = "";
  let label = "";

  const urlMatch = prompt.match(/https?:\/\/[^\s"']+/i);
  const pageSlug = (opts.pageSlugs ?? []).find((s) =>
    new RegExp(`\\b${s.replace(/[-/]/g, "[- ]")}\\b`, "i").test(t));
  if (/whatsapp/.test(t)) {
    kind = "whatsapp"; label = "Chat on WhatsApp";
    href = phone ? `https://wa.me/${phone}` : hasContact ? "#section-contact" : "";
  } else if (/\b(calls?|calling|phone|ring|dial)\b/.test(t)) {
    kind = "call"; label = "Call us";
    href = phone ? `tel:+${phone}` : hasContact ? "#section-contact" : "";
  } else if (/\b(email|mail us|write to us)\b/.test(t)) {
    const email = opts.email || str(blocks.find((b) => b.type === "contact")?.email);
    kind = "email"; label = "Email us";
    href = email ? `mailto:${email}` : hasContact ? "#section-contact" : "";
  } else if (urlMatch) {
    kind = "link"; href = urlMatch[0]; label = "Learn more";
  } else if (/\b(contact|get in touch|reach us)\b/.test(t) && !/contact form/.test(t)) {
    label = "Contact us";
    href = hasContact ? "#section-contact" : hasForm ? "#enquire" : "";
  } else if (/\b(pricing|prices|plans)\b/.test(t)) {
    label = "See pricing";
    href = blocks.some((b) => b.type === "pricing") ? "#section-pricing"
      : blocks.some((b) => b.type === "services") ? "#section-services" : "";
  } else if (/\b(services|what we do)\b/.test(t)) {
    label = "Our services";
    href = blocks.some((b) => b.type === "services") ? "#section-services" : "";
  } else if (/\b(gallery|photos|portfolio|work)\b/.test(t)) {
    label = "See our work";
    href = blocks.some((b) => b.type === "gallery") ? "#section-gallery" : "";
  } else if (/\b(book(ing)?|enquir\w*|form|quote|appointments?|register|sign ?up)\b/.test(t)) {
    // "add a booking button": point at the appointment section when
    // there is one, else the enquiry form — never clarify while a
    // booking target exists on the page.
    label = /book|appointment/.test(t) ? "Book now" : "Send an enquiry";
    href = blocks.some((b) => b.type === "appointment")
      ? "#section-appointment"
      : blocks.some((b) => b.type === "reservation")
        ? "#section-reservation"
        : hasForm ? "#enquire"
        : blocks.some((b) => b.type === "catering") ? "#section-catering"
        : hasContact ? "#section-contact" : "";
  } else if (/\b(directions|map|visit us|find us|location)\b/.test(t)) {
    label = "Get directions";
    href = hasContact ? "#section-contact" : "";
  } else if (pageSlug) {
    kind = "link"; href = `/${pageSlug}`;
    label = pageSlug.replace(/[-/]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  }

  // Explicit label wins: 'saying "Book a demo"', "labelled Book now",
  // 'with text "Call today"'.
  const labelMatch = prompt.match(
    /(?:saying|labelled|labeled|with (?:the )?text|named|called)\s+["“']([^"”']{2,40})["”']/i,
  ) ?? prompt.match(/(?:saying|labelled|labeled|with (?:the )?text)\s+([A-Z][\w &'-]{1,38}?)(?:\s+that\b|\s+to\b|$)/);
  if (labelMatch) label = labelMatch[1].trim();

  if (!href) {
    if (kind === "whatsapp" || kind === "call") {
      return clarify(blocks, "add-button",
        `What ${kind === "whatsapp" ? "WhatsApp" : "phone"} number should the button use? Add it to the contact section or tell me the number.`);
    }
    return clarify(blocks, "add-button",
      "Where should the new button go — WhatsApp, a phone call, the contact section, pricing, or the enquiry form?");
  }
  if (!label) label = "Learn more";

  const buttons = buttonsOf(target);
  if (buttons.some((b) => b.label.toLowerCase() === label.toLowerCase() && b.href === href)) {
    return result(blocks, "add-button",
      [`A “${label}” button already exists on the ${EDIT_SECTION_LABELS[target.type] ?? target.type} section — no duplicate added.`]);
  }
  const button: EditButton = { id: blockId(), label, href, kind };
  buttons.push(button);
  target.buttons = buttons;
  // Mirror the first secondary button for renderers that only read
  // cta/secondaryCta fields.
  if (!str(target.secondaryCta)) {
    target.secondaryCta = label;
    target.secondaryCtaHref = href;
  }
  const note = (kind === "whatsapp" || kind === "call") && !phone
    ? " It points to the contact section until you add a phone number."
    : "";
  return result(blocks, "add-button",
    [`Added “${label}” button to the ${EDIT_SECTION_LABELS[target.type] ?? target.type} section → ${href}.${note}`],
    { changedSectionIds: [target.id] });
}

/* ---------------- add section ---------------- */

function newSection(
  type: string, blocks: PageBlock[], opts: EditIntentOptions,
  module?: { name: string; slug: string },
): { block: PageBlock; note?: string } {
  const services = blocks.find((b) => b.type === "services");
  const serviceItems = Array.isArray(services?.items)
    ? (services.items as Record<string, unknown>[]) : [];
  switch (type) {
    case "pricing": {
      const items = serviceItems.filter((i) => Number(i.price) > 0)
        .map((i) => ({ name: str(i.name), price: Number(i.price),
          desc: str(i.desc), features: Array.isArray(i.features) ? i.features : [] }));
      return { block: { id: blockId(), type, heading: "Simple, honest pricing",
          variant: "cards",
          items: items.length ? items : [
            { name: "Standard", price: 0, desc: "Set your price in the editor.", features: ["Transparent pricing"] },
            { name: "Premium", price: 0, desc: "Set your price in the editor.", features: ["Priority handling"] }] },
        note: items.length ? undefined : "Prices are placeholders to set in the editor — I did not invent prices." };
    }
    case "faq":
      return { block: { id: blockId(), type, heading: "Questions, answered",
        variant: "accordion",
        items: [
          { q: "How do I get started?", a: "Send the enquiry form or WhatsApp us — we confirm the next step within working hours." },
          { q: "What payment methods do you accept?", a: "UPI, cards and cash, with GST invoice on request." }] } };
    case "gallery": {
      const images = (opts.verifiedImages ?? []).filter((u) => /^https:\/\//.test(u));
      if (images.length >= 2) {
        return { block: { id: blockId(), type, heading: "See our work",
          variant: "grid", images: images.slice(0, 6),
          alts: images.slice(0, 6).map((_, i) => `Gallery photo ${i + 1}`) } };
      }
      // No verified photos: add the section hidden rather than fake
      // letter-placeholder tiles. The editor can unhide it once real
      // photos are uploaded/selected.
      return { block: { id: blockId(), type, heading: "See our work",
          variant: "grid", images: [], alts: [], hidden: true },
        note: "Gallery added hidden — add real photos, then unhide it. No placeholder tiles were created." };
    }
    case "form":
      return { block: { id: blockId(), type, heading: "Get a callback in minutes",
        sub: "Tell us what you need and we will call you back within working hours.",
        formSlug: opts.formSlug ?? "", bound: true,
        binding: opts.formSlug ? "form" : "inline-enquiry",
        fields: [
          { id: "name", key: "name", label: "Your name", type: "name", required: true },
          { id: "phone", key: "phone", label: "Phone / WhatsApp", type: "phone", required: true },
          { id: "message", key: "message", label: "What do you need?", type: "textarea", required: false }] } };
    case "testimonials":
      return { block: { id: blockId(), type, heading: "Loved by our customers",
          variant: "cards",
          items: [{ name: "Your customer", role: "Sample — replace with a real review",
            quote: "Replace this sample with a real customer review before publishing.", rating: 5 }] },
        note: "Testimonial is a clearly-marked sample — replace it with a real review; I did not invent one." };
    case "contact": {
      const phone = opts.phone ?? opts.whatsappPhone ?? "";
      return { block: { id: blockId(), type, heading: "Visit or talk to us",
        phone, email: opts.email ?? "", address: "" },
        note: phone || opts.email ? undefined
          : "Add your phone, email and address — the section stays hidden on the live page until then." };
    }
    case "services":
      return { block: { id: blockId(), type, heading: "Services & pricing",
        variant: "cards",
        items: [{ name: "Your service", price: 0,
          desc: "Describe the service and set its price in the editor.",
          features: ["Transparent pricing"] }] },
        note: "Service is a starter to rename and price in the editor." };
    case "about":
      return { block: { id: blockId(), type, heading: "Why customers choose us",
        text: opts.businessName
          ? `${opts.businessName} is built on repeat customers: clear quotes before we begin, honest timelines, and support after. Edit this text to tell your story.`
          : "We are built on repeat customers: clear quotes before we begin, honest timelines, and support after. Edit this text to tell your story." } };
    case "cta":
      return { block: { id: blockId(), type, heading: "Ready to start?",
        sub: "Send an enquiry and we will confirm the next step within working hours.",
        cta: "Send an enquiry", ctaHref: "#enquire", align: "center", bg: "accent",
        buttons: [{ id: "btn-primary", label: "Send an enquiry", href: "#enquire", kind: "primary" }] } };
    case "whatsapp": {
      const phone = opts.whatsappPhone ?? opts.phone ?? "";
      return { block: { id: blockId(), type, heading: "Chat on WhatsApp", phone },
        note: phone ? undefined : "Add your WhatsApp number — the button stays hidden until then." };
    }
    case "products":
      return { block: { id: blockId(), type, heading: "Popular right now",
        variant: "grid",
        items: serviceItems.slice(0, 6).map((i) => ({
          name: str(i.name), price: Number(i.price) || 0, desc: str(i.desc) })) },
        note: serviceItems.length ? undefined : "Connect inventory products or add items in the editor." };
    case "hero":
      return { block: { id: blockId(), type, heading: opts.businessName || "Welcome",
        sub: "", cta: "Send an enquiry", ctaHref: "#enquire",
        layout: "center", align: "center",
        buttons: [{ id: "btn-primary", label: "Send an enquiry", href: "#enquire", kind: "primary" }] } };
    case "footer":
      return { block: { id: blockId(), type,
        text: `© ${opts.businessName || "Your business"}` } };
    default: {
      // Functional embeds (catering, newsletter, support,
      // appointment, live menu, ordering, quote, reservation,
      // reviews, location, carousel, custom module…) come from
      // the palette factory, so the block the editor adds is the
      // same real, wired block the palette adds — no duplicate
      // template definitions here.
      const palette = createPaletteBlock(type, {
        businessName: opts.businessName ||
          str(blocks.find((b) => b.type === "hero")?.heading) || undefined,
        phone: opts.phone ?? opts.whatsappPhone,
        email: opts.email,
        formSlug: opts.formSlug,
        moduleName: module?.name,
        moduleSlug: module?.slug,
      });
      if (palette) {
        const notes: Record<string, string> = {
          "live-menu": "It reads live from Inventory — add products there and they appear here.",
          order: "Cart and checkout are bound to Inventory and Orders; add products in Inventory to start taking orders.",
          reviews: "Approved reviews appear automatically once you approve one in Reviews.",
          "custom-list": module
            ? `Pointed at your ${module.name} module — pick it in the section settings to show live records and accept submissions.`
            : "Pick your custom module in the section settings to show its records.",
          location: "Add your address and hours in the section settings; the map follows them.",
          carousel: "Slides are samples to replace with your photos, quotes or offers.",
        };
        return { block: palette, note: notes[type] };
      }
      return { block: { id: blockId(), type, heading: EDIT_SECTION_LABELS[type] ?? type } };
    }
  }
}

function insertSection(blocks: PageBlock[], block: PageBlock, afterId?: string): void {
  if (afterId) {
    const at = blocks.findIndex((b) => b.id === afterId);
    if (at >= 0) { blocks.splice(at + 1, 0, block); return; }
  }
  if (block.type === "footer") { blocks.push(block); return; }
  if (block.type === "hero") { blocks.unshift(block); return; }
  // Canonical spots: functional forms before contact (fewer lost
  // leads), pricing after services, WhatsApp just above the footer
  // (the footer always stays last).
  const beforeType = ["form", "enquiry", "quote", "appointment",
    "support", "newsletter", "catering", "reservation", "order",
    "whatsapp", "whatsapp-cta"].includes(block.type) ? "contact" : null;
  const afterType = block.type === "pricing" ? "services"
    : block.type === "contact" ? "form" : null;
  if (afterType) {
    const at = blocks.findIndex((b) => b.type === afterType);
    if (at >= 0) { blocks.splice(at + 1, 0, block); return; }
  }
  if (beforeType) {
    const at = blocks.findIndex((b) => b.type === beforeType);
    if (at >= 0) { blocks.splice(at, 0, block); return; }
  }
  const footerIdx = blocks.findIndex((b) => b.type === "footer");
  if (footerIdx >= 0) blocks.splice(footerIdx, 0, block);
  else blocks.push(block);
}

/** Add one section type unless the page already has it (no silent
 *  duplicates). Returns the summary line + new block id, if any. */
function addOneSection(
  blocks: PageBlock[], type: string, selectedId: string | undefined,
  opts: EditIntentOptions, wantsAnother: boolean,
  module?: { name: string; slug: string },
): { summary: string; id?: string } {
  const label = EDIT_SECTION_LABELS[type] ?? type;
  const equivalent = type === "whatsapp"
    ? ["whatsapp", "whatsapp-cta"] : [type];
  const existing = blocks.find((b) => equivalent.includes(b.type) &&
    !b.hidden &&
    (type !== "custom-list" || !module ||
      str(b.moduleSlug) === module.slug ||
      str(b.moduleName).toLowerCase() === module.name.toLowerCase()));
  if (existing && !wantsAnother && type !== "cta") {
    const article = /^[aeiou]/i.test(label) ? "an" : "a";
    return { summary: `This page already has ${article} ${label} section — I did not add a duplicate. Tell me how to change the existing one, or say "add another ${label.toLowerCase()} section".` };
  }
  const { block, note } = newSection(type, blocks, opts, module);
  insertSection(blocks, block, selectedId);
  return { summary: `Added ${label} section.${note ? ` ${note}` : ""}`,
    id: block.id };
}

const slugifyModule = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * "embed my Classes module in this page", "add the classes custom
 * module", "put my Classes list on this page" — a named custom
 * module lands as a custom-list block for that module. With the
 * workspace's module list in opts, an unknown name offers the real
 * modules; without it, the block is named for the module and the
 * summary says to connect it in the section settings (live records
 * are never switched on for a merely-named module).
 */
function customModuleIntent(
  blocks: PageBlock[], prompt: string, selectedId: string | undefined,
  opts: EditIntentOptions,
): EditIntentResult | null {
  const p = prompt.trim().replace(/[.]\s*$/, "");
  const m = p.match(
    /^(?:please\s+)?(?:add|embed|insert|put|include)\s+(?:my\s+|the\s+|a\s+|an\s+)?(.+?)\s+(custom\s+module|module|custom\s+list|list)(?:\s+(?:in|into|on|to)\s+(?:this|the|my)\s+(?:page|website|site))?(?:\s+section)?$/i);
  if (!m) return null;
  const rawName = m[1].replace(/^["“']|["”']$/g, "").trim();
  const noun = m[2].toLowerCase();
  // "add a price list" / "add a menu list" are not custom modules.
  if (/^(price|menu|product|products|service|services|gallery|photo|faq|pricing)$/i
      .test(rawName)) return null;
  const wantsAnother = /\b(another|second|one more|additional)\b/i.test(prompt);
  if (!rawName || /^(custom|a|an|the|my)$/i.test(rawName)) {
    if (opts.customModules?.length) {
      return clarify(blocks, "add-section",
        `Which custom module should I embed — ${opts.customModules.map((x) => x.name).join(", ")}? Tap one:`,
        { choices: opts.customModules.slice(0, 10).map((x) => ({
          label: `Embed ${x.name} module`,
          prompt: `embed my ${x.name} module in this page`,
        })) });
    }
    return clarify(blocks, "add-section",
      "Which custom module? Say its name, e.g. “embed my Classes module in this page”.");
  }
  // A bare "<name> list" only means a custom module when it is
  // phrased as the user's own ("my Classes list"); "add a classes
  // list" still reads that way in the editor, so both apply.
  void noun;
  const name = rawName.replace(/\bcustom$/i, "").trim()
    .replace(/^[a-z]/, (c) => c.toUpperCase());
  const known = opts.customModules?.find((x) =>
    x.name.toLowerCase() === name.toLowerCase() ||
    x.slug === slugifyModule(name));
  if (opts.customModules?.length && !known) {
    return clarify(blocks, "add-section",
      `I couldn't find a “${name}” custom module. Yours are: ${opts.customModules.map((x) => x.name).join(", ")}. Tap one to embed it:`,
      { choices: opts.customModules.slice(0, 10).map((x) => ({
        label: `Embed ${x.name} module`,
        prompt: `embed my ${x.name} module in this page`,
      })) });
  }
  const module = known ?? { name, slug: slugifyModule(name) };
  const added = addOneSection(blocks, "custom-list", selectedId, opts,
    wantsAnother, module);
  return result(blocks, "add-section", [added.summary],
    { changedSectionIds: added.id ? [added.id] : [] });
}

function addSectionIntent(
  blocks: PageBlock[], prompt: string, selectedId: string | undefined,
  opts: EditIntentOptions,
): EditIntentResult {
  const custom = customModuleIntent(blocks, prompt, selectedId, opts);
  if (custom) return custom;
  const wantsAnother = /\b(another|second|one more|additional)\b/i.test(prompt);
  // Embed a pair: "embed live menu and table reservation into this
  // page" adds both, in the order named, skipping ones already here.
  if (/\b(embed|add|insert|put|include)\b/i.test(prompt) &&
      /\band\b/i.test(prompt) &&
      /\b(?:into|in|on|to)\s+(?:this|the|my)\s+(?:page|website|site)\b/i
        .test(prompt)) {
    const types = [...new Set(sectionMentions(prompt).map((x) => x.type))]
      .filter((type) => type !== "custom-list");
    if (types.length >= 2) {
      const summary: string[] = [];
      const changed: string[] = [];
      let afterId: string | undefined;
      for (const type of types) {
        const added = addOneSection(blocks, type, afterId, opts,
          wantsAnother);
        summary.push(added.summary);
        if (added.id) { changed.push(added.id); afterId = added.id; }
      }
      return result(blocks, "add-section", summary,
        { changedSectionIds: changed });
    }
  }
  const type = sectionTypeIn(prompt.toLowerCase());
  if (!type) {
    return clarify(blocks, "add-section",
      "Which section should I add — enquiry form, catering form, newsletter signup, appointment booking, support ticket form, live menu, online ordering, quote request, pricing, FAQ, gallery, testimonials, contact, or services? Tap one:",
      { suggestions: [
        { label: "Catering form", prompt: "add a catering form section" },
        { label: "Newsletter signup", prompt: "add a newsletter signup" },
        { label: "Appointment booking", prompt: "add an appointment booking section" },
        { label: "Support ticket form", prompt: "add a support ticket form" },
        { label: "Live menu", prompt: "add a live menu section" },
        { label: "Online ordering", prompt: "add online ordering to this page" },
        { label: "Enquiry form", prompt: "add an enquiry form section" },
        { label: "Gallery", prompt: "add a gallery section" },
      ] });
  }
  const added = addOneSection(blocks, type, selectedId, opts, wantsAnother);
  return result(blocks, "add-section", [added.summary],
    { changedSectionIds: added.id ? [added.id] : [] });
}

/* ---------------- theme / premium hero ---------------- */

const THEME_WORDS: [PageTheme, RegExp][] = [
  ["charcoal", /\bcharcoal\b/], ["dark", /\b(dark|black)\b/],
  ["minimal", /\b(minimal|minimalist|plain white|white)\b/],
  ["rose", /\b(rose|blush|pink)\b/],
  ["sky", /\bsky( blue)?\b/], ["navy", /\bnavy\b/],
  ["ocean", /\b(ocean|blue)\b/],
  ["lavender", /\b(lavender|purple|violet)\b/], ["plum", /\bplum\b/],
  ["royal", /\b(royal|indigo)\b/],
  ["terracotta", /\b(terracotta|earthy|orange)\b/],
  ["coral", /\bcoral\b/], ["peach", /\bpeach\b/],
  ["sunshine", /\b(sunshine|yellow|bright)\b/], ["amber", /\bamber\b/],
  ["slate", /\b(slate|grey|gray)\b/],
  ["forest", /\b(forest|green)\b/], ["mint", /\bmint\b/],
  ["matcha", /\bmatcha\b/], ["teal", /\bteal\b/],
  ["burgundy", /\b(burgundy|wine)\b/], ["sand", /\bsand\b/],
  ["ink", /\bink\b/], ["cream", /\b(cream|warm)\b/],
];
function themeIntent(blocks: PageBlock[], prompt: string): EditIntentResult {
  const t = prompt.toLowerCase();
  const hex = prompt.match(/#[0-9a-f]{6}\b/i)?.[0];
  if (hex) {
    const design: PageDesign = { brand: hex, button: hex };
    return result(blocks, "theme",
      [`Brand/button colour set to ${hex}.`], { design });
  }
  const theme = THEME_WORDS.find(([, re]) => re.test(t))?.[0];
  if (!theme) {
    return clarify(blocks, "theme",
      "Which colour look do you want? Tap one and I'll apply it — or name a colour like blue, pink or #14532D.",
      { suggestions: themeChips() });
  }
  const palette = PAGE_THEMES[theme];
  return result(blocks, "theme",
    [`Theme changed to ${palette.label}.`],
    { theme, design: { bg: palette.bg, text: palette.text,
        brand: palette.primary, button: palette.primary,
        buttonText: palette.accent },
      suggestions: themeChips(theme) });
}

function premiumHero(blocks: PageBlock[], selectedId?: string): EditIntentResult {
  const hero = findSection(blocks, selectedId, "hero") ??
    blocks.find((b) => b.type === "hero");
  if (!hero) return clarify(blocks, "premium-hero", "This page has no hero section to upgrade — add one first?");
  const summary: string[] = [];
  // Banner needs a real image; without one a centred minimal hero is
  // premium without letter-tile placeholders.
  const layout = str(hero.image) ? "banner" : "minimal";
  if (hero.layout !== layout) {
    hero.layout = layout;
    summary.push(layout === "banner"
      ? "Hero is now a full-bleed banner over its photo"
      : "Hero is now a minimal, editorial layout (no photo, so no placeholder tile)");
  }
  if (hero.align !== "center") { hero.align = "center"; summary.push("Hero centred"); }
  hero.premium = true;
  summary.push("Display serif heading + tighter corners for a premium feel");
  return result(blocks, "premium-hero", summary,
    { changedSectionIds: [hero.id],
      design: { headingFont: "display", radius: 10 } });
}

/* ---------------- section actions by name (fuzzy) ---------------- */

const SECTION_ACTION_VERBS: [SectionAction, RegExp][] = [
  ["delete", /^(?:please\s+)?(?:delete|remove|drop|get rid of|take out)\s+(?:the\s+|this\s+|my\s+)?(.+)$/i],
  ["hide", /^(?:please\s+)?hide\s+(?:the\s+|this\s+|my\s+)?(.+)$/i],
  ["show", /^(?:please\s+)?(?:show|unhide|bring back)\s+(?:the\s+|this\s+|my\s+)?(.+)$/i],
  ["duplicate", /^(?:please\s+)?(?:duplicate|copy|clone)\s+(?:the\s+|this\s+|my\s+)?(.+)$/i],
  ["edit", /^(?:please\s+)?(?:edit|change|update)\s+(?:the\s+|this\s+|my\s+)?(.+)$/i],
];

/**
 * "delete the catering form", "hide the menu section", "duplicate
 * pricing", "move the form above the menu", "edit the catering
 * form" — resolved fuzzily against headings/types (see
 * rankSectionMatches). Returns null when the prompt is not a section
 * action at all; ambiguous/unmatched references return did-you-mean
 * choices, never a dead end.
 */
function sectionActionIntent(
  blocks: PageBlock[], prompt: string, selectedId: string | undefined,
  opts: EditIntentOptions,
): EditIntentResult | null {
  const p = prompt.trim().replace(/[.]\s*$/, "");
  const t = p.toLowerCase();
  // "remove background" / "delete the button text" are not sections.
  if (/\b(background|button text|heading|sub-?heading|title|name)\b/.test(t) &&
      !/\bsection\b/.test(t)) return null;
  // Generic style/text asks belong to styleIntent, not section edit.
  if (/^(?:please\s+)?(?:edit|change|update|delete|remove|hide|show)\s+(?:the\s+)?(text|words|copy|content|style|design|look|font|colou?r|alignment|spacing|theme|palette)$/.test(t)) {
    return null;
  }

  // Move: direction or anchor may be named fuzzily too.
  const moveMatch = p.match(
    /^(?:please\s+)?(?:move|shift|reorder|put)\s+(?:the\s+|this\s+|my\s+)?(.+?)(?:\s+(up|down|to the top|to the bottom|first|last|before|above|after|below)(?:\s+(?:the\s+)?(.+))?)?$/i);
  if (moveMatch && /\b(move|shift|reorder)\b/.test(t)) {
    const [, queryRaw, dirRaw, anchorRaw] = moveMatch;
    const dir = (dirRaw ?? "").toLowerCase();
    const action: SectionAction =
      dir === "up" ? "move-up" : dir === "down" ? "move-down"
      : dir === "to the top" || dir === "first" ? "move-top"
      : dir === "to the bottom" || dir === "last" ? "move-bottom"
      : dir === "before" || dir === "above" ? "move-before"
      : dir === "after" || dir === "below" ? "move-after" : "move-down";
    const query = queryRaw.replace(/\s+section$/i, "").trim();
    const selfRef = /^(it|this|that|section)$/i.test(query);
    const resolved = selfRef && selectedId
      ? { kind: "strong" as const,
          block: blocks.find((b) => b.id === selectedId)!,
          matches: [] as SectionMatch[] }
      : resolveSection(blocks, query);
    if (resolved.kind !== "strong") {
      return sectionChoices(blocks, "reorder", action, query,
        resolved.matches);
    }
    if ((action === "move-before" || action === "move-after")) {
      if (!anchorRaw) {
        return applySectionAction(blocks, action, resolved.block.id, opts);
      }
      const anchorQuery = anchorRaw.replace(/\s+section$/i, "").trim();
      const anchor = resolveSection(
        blocks.filter((b) => b.id !== resolved.block.id), anchorQuery);
      if (anchor.kind !== "strong") {
        return clarify(blocks, "reorder",
          anchor.matches.length
            ? `Move “${sectionDisplayName(resolved.block)}” ${action === "move-before" ? "before" : "after"} which one — ${anchor.matches.slice(0, 5).map((m) => `“${sectionDisplayName(m.block)}”`).join(" or ")}?`
            : `I couldn't find a “${anchorQuery}” section to move it ${action === "move-before" ? "before" : "after"}. Tap the section you meant.`,
          { choices: (anchor.matches.length
              ? anchor.matches.map((m) => m.block)
              : blocks.filter((b) => b.id !== resolved.block.id))
              .slice(0, 10).map((b) => ({
                label: `${action === "move-before" ? "Before" : "After"} “${sectionDisplayName(b)}”`,
                hint: EDIT_SECTION_LABELS[b.type] ?? b.type,
                sectionId: resolved.block.id, action, anchorId: b.id,
              })) });
      }
      return applySectionAction(blocks, action, resolved.block.id, opts,
        { anchorId: anchor.block.id });
    }
    if (!dir) {
      return clarify(blocks, "reorder",
        `Move “${sectionDisplayName(resolved.block)}” which way?`,
        { suggestions: [
          { label: "Move it up", prompt: `move the "${sectionDisplayName(resolved.block)}" section up` },
          { label: "Move it down", prompt: `move the "${sectionDisplayName(resolved.block)}" section down` },
          { label: "Move it to the top", prompt: `move the "${sectionDisplayName(resolved.block)}" section to the top` },
        ] });
    }
    return applySectionAction(blocks, action, resolved.block.id, opts);
  }

  for (const [action, re] of SECTION_ACTION_VERBS) {
    const m = p.match(re);
    if (!m) continue;
    let query = m[1].trim();
    // Bare "edit/change X" only: "change X to Y" is a rename and was
    // already handled; anything with a value falls through.
    if (action === "edit" &&
        (/\s+(to|into|with)\s+/i.test(query) || query.split(/\s+/).length > 6)) {
      return null;
    }
    if (action === "delete" && /\bbutton\b/i.test(query)) {
      return deleteButtonIntent(blocks, query.replace(/\s*button\s*$/i, ""));
    }
    query = query.replace(/^["“']|["”']$/g, "")
      .replace(/\s+(section|block|part)$/i, "").trim();
    const intent = action === "delete" ? "remove-section"
      : action === "hide" ? "hide-section"
      : action === "show" ? "show-section"
      : action === "duplicate" ? "duplicate-section" : "select-section";
    if (/^(it|this|that|section)$/i.test(query) || !query) {
      const selected = selectedId
        ? blocks.find((b) => b.id === selectedId) : undefined;
      if (selected) return applySectionAction(blocks, action, selected.id, opts);
      return sectionChoices(blocks, intent, action, "that section", []);
    }
    const resolved = resolveSection(blocks, query);
    if (resolved.kind === "strong") {
      return applySectionAction(blocks, action, resolved.block.id, opts);
    }
    return sectionChoices(blocks, intent, action, query, resolved.matches);
  }
  return null;
}

/** "delete the Book button" with Book now + Book a table present. */
function deleteButtonIntent(
  blocks: PageBlock[], query: string,
): EditIntentResult {
  const q = query.replace(/^the\s+/i, "").trim().toLowerCase();
  const found: { block: PageBlock; label: string; score: number }[] = [];
  for (const block of blocks) {
    for (const btn of buttonsOf(block)) {
      const score = matchTokens(q).reduce((sum, tok) => sum + Math.max(0,
        ...matchTokens(btn.label).map((c) => tokenScore(tok, c))), 0);
      if (score >= 1.6) found.push({ block, label: btn.label, score });
    }
  }
  const unique = [...new Map(found.map((f) => [f.label, f])).values()]
    .sort((a, b) => b.score - a.score);
  if (!unique.length) {
    return clarify(blocks, "remove-button",
      `I couldn't find a “${query}” button on this page.`);
  }
  if (unique.length > 1 && unique[0].score - unique[1].score < 1.2) {
    return clarify(blocks, "remove-button",
      `Did you mean the ${unique.map((u) => `“${u.label}”`).join(" or ")} button? Tap one to delete it.`,
      { choices: unique.slice(0, 5).map((u) => ({
        label: `Delete “${u.label}” button`,
        prompt: `delete the "${u.label}" button`,
      })) });
  }
  const label = unique[0].label;
  const next = clone(blocks);
  const changed: string[] = [];
  for (const block of next) {
    const before = buttonsOf(block);
    const kept = before.filter(
      (b) => b.label.toLowerCase() !== label.toLowerCase());
    if (kept.length !== before.length) {
      block.buttons = kept;
      if (str(block.cta).toLowerCase() === label.toLowerCase()) {
        block.cta = kept[0]?.label ?? "";
        block.ctaHref = kept[0]?.href ?? "";
      }
      if (str(block.secondaryCta).toLowerCase() === label.toLowerCase()) {
        block.secondaryCta = "";
        block.secondaryCtaHref = "";
      }
      changed.push(block.id);
    }
  }
  return result(next, "remove-button",
    [`Deleted the “${label}” button (undo available).`],
    { changedSectionIds: changed });
}

/* ---------------- style asks + suggestion chips ---------------- */

const FONT_WORDS: [string, RegExp][] = [
  ["display", /\b(display|playfair|premium serif)\b/],
  ["serif", /\b(serif|elegant|classic serif)\b/],
  ["rounded", /\b(rounded|friendly|playful)\b/],
  ["geometric", /\b(geometric|poppins|montserrat)\b/],
  ["condensed", /\b(condensed|oswald|narrow|bold)\b/],
  ["mono", /\b(mono|tech|typewriter)\b/],
  ["book", /\b(book|editorial)\b/],
  ["instrument", /\b(instrument|modern|minimal sans|clean)\b/],
  ["classic", /\b(classic|arial|helvetica)\b/],
];

/**
 * Vague or specific text/style/font/colour/alignment asks. Specific
 * ones apply; vague ones answer with tappable suggestion chips
 * (font pairings, theme colours, alignments) instead of a shrug.
 * Returns null when the prompt is not a style ask.
 */
function styleIntent(
  blocks: PageBlock[], prompt: string, selectedId: string | undefined,
): EditIntentResult | null {
  const t = prompt.toLowerCase();
  // Canonical chip prompt: "use display heading font and instrument body font".
  const pair = t.match(/use\s+(\w+)\s+heading font and\s+(\w+)\s+body font/);
  if (pair) {
    return result(blocks, "font",
      [`Fonts changed — ${pair[1]} headings, ${pair[2]} body text.`],
      { design: { headingFont: pair[1], bodyFont: pair[2] },
        suggestions: fontPairingChips() });
  }
  if (/\b(font|typeface|typography|lettering)\b/.test(t)) {
    const font = FONT_WORDS.find(([, re]) => re.test(t))?.[0];
    if (font && /\b(change|set|use|make|switch|to)\b/.test(t)) {
      const pairing = FONT_PAIRINGS.find((p) => p.heading === font);
      return result(blocks, "font",
        [`Heading font changed to ${font}${pairing ? `, body to ${pairing.body}` : ""}.`],
        { design: { headingFont: font,
            ...(pairing ? { bodyFont: pairing.body } : {}) },
          suggestions: fontPairingChips() });
    }
    return clarify(blocks, "font",
      "Which font feel do you want? Tap a pairing and I'll apply it:",
      { suggestions: fontPairingChips() });
  }
  if (/\b(colou?rs?|palette|theme)\b/.test(t) &&
      /\b(change|make|set|switch|different|new|other)\b/.test(t)) {
    // A named colour/theme was already applied by themeIntent above;
    // reaching here means the ask was vague ("change the colour").
    return clarify(blocks, "theme",
      "Which colour look do you want? Tap one and I'll apply it — or name a colour like blue, pink or #14532D.",
      { suggestions: themeChips() });
  }
  if (/\balign(ment|ed)?\b/.test(t) &&
      !/\b(left|right|cent(er|re))\b/.test(t)) {
    return clarify(blocks, "align",
      "How should it be aligned? Tap one:",
      { suggestions: alignChips() });
  }
  if (/\b(bigger|smaller|larger|font size|text size|heading size)\b/.test(t)) {
    // Honest: heading size is not a separate rendered setting, so
    // offer the real levers instead of faking a size change.
    return clarify(blocks, "style",
      "Heading size follows the design, so I can't set it on its own — these give the same effect. Tap one:",
      { suggestions: [
        { label: "Display serif headings",
          prompt: "use display heading font and instrument body font" },
        { label: "More spacing around sections", prompt: "add more spacing" },
        { label: "Make the hero premium", prompt: "make the hero premium" },
      ] });
  }
  if (/\bspacing\b/.test(t) && /\b(more|less|increase|reduce|add|change)\b/.test(t)) {
    const less = /\b(less|reduce|decrease|tighter)\b/.test(t);
    const scope = selectedId
      ? blocks.filter((b) => b.id === selectedId) : blocks;
    for (const b of scope) {
      const cur = typeof b.paddingY === "number" ? b.paddingY : 12;
      b.paddingY = Math.min(96, Math.max(0, cur + (less ? -16 : 20)));
    }
    return result(blocks, "spacing",
      [`${less ? "Reduced" : "Added"} spacing ${selectedId ? "on the selected section" : "around every section"}.`],
      { changedSectionIds: scope.map((b) => b.id),
        suggestions: [
          { label: less ? "Add more spacing" : "Reduce spacing",
            prompt: less ? "add more spacing" : "reduce spacing" },
          { label: "Improve layout", prompt: "improve layout" },
        ] });
  }
  if (/\b(style|design|look)\b/.test(t) &&
      /\b(change|make|different|new|better|improve|update)\b/.test(t)) {
    return clarify(blocks, "style",
      "Here are looks that work well on this page — tap one, or tell me a colour/font:",
      { suggestions: [
        { label: "Make the hero premium", prompt: "make the hero premium" },
        ...themeChips().slice(0, 2),
        fontPairingChips()[0],
      ] });
  }
  if (/\b(change|edit|update|rewrite)\b[^.]{0,20}\b(text|words|copy|content)\b/.test(t) &&
      !/\bto\b/.test(t)) {
    return clarify(blocks, "change-text",
      "I can rewrite the words for you, or set exact text — say “change the heading to …”. Tap one:",
      { suggestions: [
        { label: "Improve copy", prompt: "improve copy" },
        { label: "Centre the hero", prompt: "centre the hero" },
        fontPairingChips()[1],
      ] });
  }
  return null;
}

/* ---------------- main entry ---------------- */

function applySingleEditIntent(
  blocks: PageBlock[], prompt: string, selectedSectionId?: string,
  opts: EditIntentOptions = {},
): EditIntentResult {
  const original = blocks;
  const next = clone(blocks);
  const t = prompt.toLowerCase().trim();
  if (!t) return clarify(original, "unknown", "Tell me what to change — for example “add a WhatsApp button” or “make the hero premium”.");

  // Add button (before add-section: "add a whatsapp button" is a
  // button, not a WhatsApp section) — unless it is an embed pair
  // ("embed catering form and whatsapp button into this page"),
  // which addSectionIntent handles as two sections.
  const isEmbedPair = /\b(embed|add|insert|put|include)\b/.test(t) &&
    /\band\b/.test(t) &&
    /\b(?:into|in|on|to)\s+(?:this|the|my)\s+(?:page|website|site)\b/.test(t) &&
    new Set(sectionMentions(prompt).map((x) => x.type)).size >= 2;
  if (!isEmbedPair &&
      (/\b(add|embed|insert|put|include)\b[^.]{0,40}\bbutton\b/.test(t) ||
      /\bbutton\b[^.]{0,30}\b(that|which|to)\b/.test(t) && /\badd\b/.test(t))) {
    return addButton(next, prompt, selectedSectionId, opts);
  }

  // Carousel/slider conversion and explicit named-section field
  // edits, before rename/show verbs can hijack them ("show the
  // photos as a slider" is not unhide; "change the catering
  // section text to …" is not a heading rename).
  const carousel = carouselIntent(next, prompt, selectedSectionId);
  if (carousel) return carousel;
  const fieldEdit = sectionFieldIntent(next, prompt);
  if (fieldEdit) return fieldEdit;

  // Rename / replace text anywhere: "change the name from srii ro
  // sri", "replace X with Y", "change heading/button text to Y".
  // Before theme/add-section so a rename value is never mistaken for
  // a section or colour; theme/section words themselves are guarded
  // inside parseRename and fall through to their own intents.
  const renamed = applyRename(next, prompt, selectedSectionId, opts);
  if (renamed) return renamed;

  // Premium hero.
  if (/\b(hero|banner|top section)\b/.test(t) &&
      /\b(premium|luxury|luxurious|elegant|upscale|high-?end)\b/.test(t)) {
    return premiumHero(next, selectedSectionId);
  }

  // Theme / colours — only when a colour/look is actually named;
  // a vague "change the colour" falls to styleIntent's chips.
  // "make the page rose/lavender/royal/…" is a theme change too.
  if ((/\b(theme|colou?rs?|palette|dark mode|light mode|look and feel)\b/.test(t) &&
      (/#[0-9a-f]{6}\b/.test(t) || THEME_WORDS.some(([, re]) => re.test(t)))) ||
      (/^(?:please\s+)?(?:make|turn|switch|change|set)\s+(?:the\s+)?(?:page|site|website|it|this)\b/.test(t) &&
        THEME_WORDS.some(([, re]) => re.test(t)))) {
    return themeIntent(next, prompt);
  }

  // Add / embed a section: "embed the enquiry form in this page",
  // "put a catering form on this page", "insert the live menu…".
  if (/\b(add|embed|insert|include|put|create)\b/.test(t) &&
      (sectionTypeIn(t) || /\b(section|module|list)\b/.test(t))) {
    return addSectionIntent(next, prompt, selectedSectionId, opts);
  }

  // Delete / hide / show / duplicate / move / edit a section named
  // the way a person names it ("delete the catering form" for the
  // section titled "Catering & custom orders"): fuzzy heading/type
  // match, did-you-mean choices when ambiguous or unmatched.
  const sectionAction = sectionActionIntent(next, prompt, selectedSectionId, opts);
  if (sectionAction) return sectionAction;

  // Change heading / text / button text.
  const quoted = prompt.match(/["“']([^"”']{2,160})["”']/)?.[1];
  const valueAfterTo = prompt.match(
    new RegExp(`\\b${CONNECTOR}\\s+["“']?(.+?)["”']?\\s*$`, "i"))?.[1]?.trim();
  const newValue = (quoted ?? valueAfterTo ?? "").replace(/[.]\s*$/, "").trim();
  if (/\b(change|set|rename|update|make)\b/.test(t) && newValue) {
    if (/\b(button|cta)\b/.test(t) && /\b(text|label|say|to)\b/.test(t)) {
      const target = findSection(next, selectedSectionId) ??
        next.find((b) => b.type === "hero") ?? next.find((b) => str(b.cta));
      if (target) {
        const buttons = buttonsOf(target);
        if (buttons.length) buttons[0] = { ...buttons[0], label: newValue };
        target.buttons = buttons;
        target.cta = newValue;
        return result(next, "change-button-text",
          [`Button text → “${newValue}”`], { changedSectionIds: [target.id] });
      }
    }
    if (/\b(sub-?heading|subtitle|subtext)\b/.test(t)) {
      const target = findSection(next, selectedSectionId) ??
        next.find((b) => b.type === "hero");
      if (target) {
        target.sub = newValue;
        return result(next, "change-text",
          [`Sub-heading → “${newValue}”`], { changedSectionIds: [target.id] });
      }
    }
    if (/\b(heading|headline|title)\b/.test(t)) {
      const target = findSection(next, selectedSectionId) ??
        next.find((b) => b.type === "hero");
      if (target) {
        const old = str(target.heading);
        target.heading = newValue;
        return result(next, "change-heading",
          [`Heading “${old}” → “${newValue}”`], { changedSectionIds: [target.id] });
      }
    }
    if (/\b(text|paragraph|description|about)\b/.test(t)) {
      const target = findSection(next, selectedSectionId) ??
        next.find((b) => b.type === "about");
      if (target) {
        if (target.type === "about" || "text" in target) target.text = newValue;
        else target.sub = newValue;
        return result(next, "change-text",
          [`Text updated on the ${EDIT_SECTION_LABELS[target.type] ?? target.type} section.`],
          { changedSectionIds: [target.id] });
      }
    }
    if (/\b(phone|whatsapp number|number)\b/.test(t)) {
      const phone = prompt.match(/(\+?[\d][\d\s-]{8,}\d)/)?.[1]?.trim() ?? "";
      if (phone) {
        const changed: string[] = [];
        for (const b of next) {
          if (b.type === "contact" || b.type === "whatsapp") {
            b.phone = phone; changed.push(b.id);
          }
        }
        if (changed.length) {
          return result(next, "change-contact",
            [`Phone/WhatsApp number → ${phone}`], { changedSectionIds: changed });
        }
      }
    }
    if (/\b(email)\b/.test(t)) {
      const email = prompt.match(/[\w.+-]+@[\w-]+\.[\w.]+/)?.[0] ?? "";
      const contact = next.find((b) => b.type === "contact");
      if (email && contact) {
        contact.email = email;
        return result(next, "change-contact",
          [`Email → ${email}`], { changedSectionIds: [contact.id] });
      }
    }
  }

  // Connect form to CRM.
  if (/\b(connect|link|bind|send)\b/.test(t) && /\b(form|enquir)/.test(t) &&
      /\b(crm|leads?)\b/.test(t)) {
    const form = next.find((b) => b.type === "form");
    if (!form) {
      return clarify(original, "bind-form",
        "There is no form section yet — add an enquiry form first, then I can connect it to CRM leads.");
    }
    form.bound = true;
    form.binding = "crm-lead";
    return result(next, "bind-form",
      ["Enquiry form connected to CRM — submissions create leads."],
      { changedSectionIds: [form.id] });
  }

  // Alignment / section background, scoped to the NAMED section:
  // "give the catering section an accent background" and "make the
  // enquiry section right aligned" touch only that section. A
  // named-but-unmatched section clarifies with choices — it never
  // leaks onto every section. No name = selected section, else all.
  if (/\bcent(er|re)(d|ed)?\b/.test(t) || /\b(left|right)[- ]align/.test(t) ||
      /\balign(ed|ment)?\b/.test(t) && /\b(left|right|cent(er|re))\b/.test(t) ||
      /\baccent background\b/.test(t) || /\b(remove|no) background\b/.test(t)) {
    const action = /accent background/.test(t) ? "accent"
      : /(remove|no) background/.test(t) ? "no-bg"
      : /cent(er|re)/.test(t) ? "center"
      : /\bright\b/.test(t) ? "right" : "left";
    const canonical = (name: string): string =>
      action === "accent" ? `give the "${name}" section an accent background`
      : action === "no-bg" ? `remove the background from the "${name}" section`
      : action === "center" ? `centre the "${name}" section`
      : `make the "${name}" section ${action} aligned`;
    const verbLabel = action === "accent" ? "give an accent background to"
      : action === "no-bg" ? "remove the background from"
      : action === "center" ? "centre" : `align ${action}`;
    // Pull the section reference out of the phrasing.
    const refPatterns = [
      /^(?:please\s+)?give\s+(?:the\s+|my\s+)?(.+?)\s+(?:an?\s+)?accent background$/i,
      /^(?:please\s+)?(?:add|put)\s+(?:an?\s+)?accent background\s+(?:on|to)\s+(?:the\s+)?(.+)$/i,
      /^(?:please\s+)?remove\s+(?:the\s+)?background\s+(?:from|on)\s+(?:the\s+)?(.+)$/i,
      /^(?:please\s+)?make\s+(?:the\s+|my\s+)?(.+?)\s+(?:right[- ]aligned|left[- ]aligned|cent(?:ered|red|er|re)|aligned\s+(?:right|left))$/i,
      /^(?:please\s+)?(?:centre|center|left[- ]align|right[- ]align|align)\s+(?:the\s+|my\s+)?(.+?)(?:\s+(?:to\s+the\s+|to\s+)?(?:left|right|cent(?:er|re)))?$/i,
      /^(?:please\s+)?change\s+(?:the\s+)?alignment\s+of\s+(?:the\s+)?(.+?)\s+to\s+(?:the\s+)?(?:left|right|cent(?:er|re))$/i,
    ];
    let ref = "";
    for (const re of refPatterns) {
      const m = prompt.trim().replace(/[.\s]+$/, "").match(re);
      if (m) { ref = m[1]; break; }
    }
    ref = ref.replace(/^["\u201c']|["\u201d']$/g, "")
      .replace(/\s+(section|block|part)$/i, "")
      .replace(/\s+(left|right|cent(?:er|re))$/i, "")
      .replace(/^(left|right|cent(?:er|re))$/i, "").trim();
    const selected = selectedSectionId
      ? next.find((b) => b.id === selectedSectionId) : undefined;
    let scope: PageBlock[];
    if (!ref || /^(it|this|that|section)$/i.test(ref)) {
      scope = selected ? [selected] : next;
    } else if (/^(page|all( sections)?|everything|whole page)$/i.test(ref)) {
      scope = next;
    } else {
      const resolved = resolveSection(next, ref);
      if (resolved.kind !== "strong") {
        return promptChoices(original, "align", ref, resolved.matches,
          (b) => canonical(sectionDisplayName(b)), verbLabel);
      }
      scope = [resolved.block];
    }
    if (!scope.length) {
      return clarify(original, "align", "Select a section first.");
    }
    const scopeLabel = scope.length === 1
      ? `\u201c${sectionDisplayName(scope[0])}\u201d section`
      : "All sections";
    let summary = "";
    if (action === "center") { scope.forEach((b) => { b.align = "center"; }); summary = `${scopeLabel} centred`; }
    else if (action === "left") { scope.forEach((b) => { b.align = "left"; }); summary = `${scopeLabel} left aligned`; }
    else if (action === "right") { scope.forEach((b) => { b.align = "right"; }); summary = `${scopeLabel} right aligned`; }
    else if (action === "accent") { scope.forEach((b) => { b.bg = "accent"; }); summary = `Accent background applied to ${scopeLabel}`; }
    else { scope.forEach((b) => { b.bg = "none"; }); summary = `Background removed from ${scopeLabel}`; }
    return result(next, "align", [summary],
      { changedSectionIds: scope.map((b) => b.id) });
  }

  // Vague/specific style, font, colour, alignment, text asks:
  // specific ones apply, vague ones answer with suggestion chips.
  const styled = styleIntent(next, prompt, selectedSectionId);
  if (styled) return styled;

  return clarify(original, "unknown",
    "I could not tell exactly what to change. Try “add a WhatsApp button”, “add a pricing section”, “make the hero premium”, “change the heading to …”, “change the name from … to …”, or select a section and tell me the change.",
    { suggestions: [
      { label: "Improve copy", prompt: "improve copy" },
      { label: "Improve layout", prompt: "improve layout" },
      { label: "Change the font", prompt: "change the font" },
    ] });
}

/**
 * Apply a follow-up prompt to a page's blocks. Handles: rename/
 * replace text anywhere (typo-tolerant connectors, page title
 * included), add button (label/target parsed), change heading/text/
 * button text, add/remove/hide/show section, theme/colours, premium
 * hero, reorder, align, contact-detail updates, form-to-CRM binding.
 * Compound prompts ("change name to X and add FAQ and make hero
 * centered") apply every clause in order; a clause that cannot be
 * understood is reported in the summary, never silently dropped.
 * Anything wholly unrecognised returns needsClarification with the
 * page untouched.
 */
export function applyEditIntent(
  blocks: PageBlock[], prompt: string, selectedSectionId?: string,
  opts: EditIntentOptions = {},
): EditIntentResult {
  const clauses = splitEditClauses(prompt);
  if (clauses.length <= 1) {
    const single = applySingleEditIntent(blocks, prompt, selectedSectionId, opts);
    // After a successful edit, offer 2–3 relevant next steps.
    if (!single.needsClarification && !single.suggestions?.length) {
      single.suggestions = nextStepSuggestions(single.blocks, single.intent);
    }
    return single;
  }
  let current = blocks;
  let pageTitle = opts.pageTitle;
  const summary: string[] = [];
  const intents: string[] = [];
  const changed = new Set<string>();
  let theme: PageTheme | undefined;
  let design: PageDesign | undefined;
  const failed: string[] = [];
  let firstClarification = "";
  let firstChoices: EditChoice[] | undefined;
  let firstSuggestions: EditSuggestion[] | undefined;
  for (const clause of clauses) {
    const r = applySingleEditIntent(current, clause, selectedSectionId,
      { ...opts, pageTitle });
    if (r.needsClarification) {
      failed.push(clause);
      if (!firstClarification) {
        firstClarification = r.needsClarification;
        firstChoices = r.choices;
        firstSuggestions = r.suggestions;
      }
      continue;
    }
    current = r.blocks;
    summary.push(...r.summary);
    intents.push(r.intent);
    r.changedSectionIds.forEach((id) => changed.add(id));
    if (r.theme) theme = r.theme;
    if (r.design) design = { ...design, ...r.design };
    if (r.pageTitle !== undefined) pageTitle = r.pageTitle;
  }
  if (!intents.length) {
    return clarify(blocks, "unknown", firstClarification ||
      "I could not tell exactly what to change.",
      { choices: firstChoices, suggestions: firstSuggestions });
  }
  for (const clause of failed) {
    summary.push(`I couldn't do “${clause}” — try that part on its own.`);
  }
  const intent = [...new Set(intents)].join("+");
  return result(current, intent, summary, {
    changedSectionIds: [...changed], theme, design,
    pageTitle: pageTitle !== opts.pageTitle ? pageTitle : undefined,
    // A clause that needs a did-you-mean pick still surfaces its
    // choices alongside the edits that did apply.
    choices: firstChoices,
    suggestions: firstSuggestions?.length ? firstSuggestions
      : nextStepSuggestions(current, intent),
  });
}
