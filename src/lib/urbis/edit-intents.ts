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
  blockId, PAGE_THEMES, type PageBlock, type PageDesign, type PageTheme,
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
}

export interface EditIntentResult {
  blocks: PageBlock[];
  /** Human change-summary lines for the confirm card. */
  summary: string[];
  /** Matched intent name, e.g. "add-button", "add-section", "theme". */
  intent: string;
  /** Set when Urbis must ask instead of guessing; blocks unchanged. */
  needsClarification?: string;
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

const SECTION_SYNONYMS: [string, RegExp][] = [
  ["testimonials", /\b(testimonials?|reviews?|customer (stories|quotes))\b/],
  ["faq", /\b(faqs?|frequently asked questions|questions( section)?)\b/],
  ["gallery", /\b(gallery|photos?|portfolio|pictures?)\b/],
  ["pricing", /\b(pricing|prices?|plans?( and| &) prices?|rate card)\b/],
  ["form", /\b(enquiry form|lead form|contact form|booking form|form)\b/],
  ["contact", /\b(contact( section| details| info)?|address section)\b/],
  ["whatsapp", /\bwhatsapp( button| section)?\b/],
  ["services", /\b(services?( section)?|what we (do|offer))\b/],
  ["products", /\b(products?|catalogue|catalog|shop section)\b/],
  ["about", /\b(about( us)?( section)?|our story)\b/],
  ["cta", /\b(call to action|cta( section| banner)?)\b/],
  ["hero", /\b(hero|banner section|header section)\b/],
  ["footer", /\bfooter\b/],
];
export const EDIT_SECTION_LABELS: Record<string, string> = {
  hero: "Hero", about: "About", services: "Services", pricing: "Pricing",
  gallery: "Gallery", testimonials: "Testimonials", faq: "FAQ",
  contact: "Contact", form: "Enquiry form", products: "Products",
  cta: "Call to action", whatsapp: "WhatsApp button", footer: "Footer",
};
function sectionTypeIn(text: string): string | null {
  // Earliest mention wins: "move the form before the faq" moves the
  // form, not the faq.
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
): EditIntentResult => result(blocks, intent, [], { needsClarification: question });

/* ---------------- rename / replace text ---------------- */

/**
 * Split a compound prompt into edit clauses: "change name to X and
 * add FAQ and make hero centered" → three clauses. A split only
 * happens where the next part starts with an edit verb, so a value
 * like "Fish and Chips" is never torn apart; double-quoted spans
 * are masked while splitting for the same reason.
 */
const CLAUSE_VERBS =
  "add|make|change|chnage|cahnge|rename|renmae|replace|remove|hide|show|move|set|update|centre|center|improve|connect|put|insert|delete|switch|edit|fix|correct";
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
    `^(?:please\\s+)?(?:${RENAME_VERB}|set|make)\\s+(?:the\\s+|this\\s+|my\\s+)?` +
    `(?:(hero|faq|gallery|pricing|services?|products?|about|contact|form|footer|testimonials?|cta)\\s+)?` +
    `(business\\s+name|page\\s+name|page\\s+title|name|title|heading|headline|` +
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
        return clarify(blocks, "change-button-text",
          `I couldn't find a “${from}” button on this page — check the button text and try again.`);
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
      return clarify(blocks, "rename-text",
        `I couldn't find “${from}” anywhere on this page, so nothing was changed. Check the spelling, or say “change the name to ${to}”.`);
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
  } else if (/\b(book|enquir|form|quote|appointment|register|sign ?up)\b/.test(t)) {
    label = /book|appointment/.test(t) ? "Book now" : "Send an enquiry";
    href = hasForm ? "#enquire" : "";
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
    default:
      return { block: { id: blockId(), type, heading: EDIT_SECTION_LABELS[type] ?? type } };
  }
}

function insertSection(blocks: PageBlock[], block: PageBlock, afterId?: string): void {
  if (afterId) {
    const at = blocks.findIndex((b) => b.id === afterId);
    if (at >= 0) { blocks.splice(at + 1, 0, block); return; }
  }
  if (block.type === "footer" || block.type === "whatsapp") { blocks.push(block); return; }
  if (block.type === "hero") { blocks.unshift(block); return; }
  // Canonical spots: form before contact, pricing after services.
  const beforeType = block.type === "form" ? "contact" : null;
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

function addSectionIntent(
  blocks: PageBlock[], prompt: string, selectedId: string | undefined,
  opts: EditIntentOptions,
): EditIntentResult {
  const type = sectionTypeIn(prompt.toLowerCase());
  if (!type) {
    return clarify(blocks, "add-section",
      "Which section should I add — pricing, FAQ, gallery, enquiry form, testimonials, contact, or services?");
  }
  const wantsAnother = /\b(another|second|one more|additional)\b/i.test(prompt);
  const existing = blocks.find((b) => b.type === type && !b.hidden);
  if (existing && !wantsAnother && type !== "cta") {
    return result(blocks, "add-section",
      [`This page already has a ${EDIT_SECTION_LABELS[type]} section — I did not add a duplicate. Tell me how to change the existing one, or say "add another ${EDIT_SECTION_LABELS[type].toLowerCase()} section".`],
      { changedSectionIds: [] });
  }
  const { block, note } = newSection(type, blocks, opts);
  insertSection(blocks, block, selectedId);
  return result(blocks, "add-section",
    [`Added ${EDIT_SECTION_LABELS[type] ?? type} section.${note ? ` ${note}` : ""}`],
    { changedSectionIds: [block.id] });
}

/* ---------------- theme / premium hero ---------------- */

const THEME_WORDS: [PageTheme, RegExp][] = [
  ["dark", /\b(dark|black)\b/], ["minimal", /\b(minimal|minimalist|plain white|white)\b/],
  ["rose", /\b(rose|blush|pink)\b/], ["ocean", /\b(ocean|blue)\b/],
  ["lavender", /\b(lavender|purple|violet)\b/], ["royal", /\b(royal|indigo)\b/],
  ["terracotta", /\b(terracotta|earthy|orange)\b/], ["sunshine", /\b(sunshine|yellow|bright)\b/],
  ["slate", /\b(slate|grey|gray)\b/], ["cream", /\b(cream|green|warm)\b/],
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
      `Which look — ${Object.values(PAGE_THEMES).map((p) => p.label).join(", ")}? Or give me a colour like #14532D.`);
  }
  const palette = PAGE_THEMES[theme];
  return result(blocks, "theme",
    [`Theme changed to ${palette.label}.`],
    { theme, design: { bg: palette.bg, text: palette.text,
        brand: palette.primary, button: palette.primary,
        buttonText: palette.accent } });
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
  // button, not a WhatsApp section).
  if (/\b(add|insert|put|include)\b[^.]{0,40}\bbutton\b/.test(t) ||
      /\bbutton\b[^.]{0,30}\b(that|which|to)\b/.test(t) && /\badd\b/.test(t)) {
    return addButton(next, prompt, selectedSectionId, opts);
  }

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

  // Theme / colours.
  if (/\b(theme|colou?rs?|palette|dark mode|light mode|look and feel)\b/.test(t) &&
      /\b(change|make|set|use|switch|apply|to|dark|light)\b/.test(t) ||
      /^make (it|the page|this) (dark|light|minimal|pink|blue|green|purple|yellow|orange|grey|gray)\b/.test(t)) {
    return themeIntent(next, prompt);
  }

  // Add section / form.
  if (/\b(add|insert|include|put|create)\b/.test(t) &&
      (sectionTypeIn(t) || /\bsection\b/.test(t))) {
    return addSectionIntent(next, prompt, selectedSectionId, opts);
  }

  // Remove / hide / show section.
  const removeMatch = /\b(remove|delete|drop|get rid of)\b/.test(t);
  const hideMatch = /\b(hide)\b/.test(t);
  const showMatch = /\b(show|unhide|bring back)\b/.test(t);
  if (removeMatch || hideMatch || showMatch) {
    const type = sectionTypeIn(t);
    const target = findSection(next, selectedSectionId, type) ??
      (type ? next.find((b) => b.type === type) : undefined);
    if (!target) {
      return clarify(original, "remove-section",
        "Which section — select it, or name it (pricing, gallery, FAQ, …)?");
    }
    const label = EDIT_SECTION_LABELS[target.type] ?? target.type;
    if (removeMatch) {
      const kept = next.filter((b) => b.id !== target.id);
      const warn = target.type === "hero"
        ? " The page now has no primary heading — add a hero before publishing." : "";
      return result(kept, "remove-section",
        [`Removed the ${label} section (undo available).${warn}`],
        { changedSectionIds: [target.id] });
    }
    target.hidden = hideMatch;
    return result(next, hideMatch ? "hide-section" : "show-section",
      [`${hideMatch ? "Hid" : "Showed"} the ${label} section.`],
      { changedSectionIds: [target.id] });
  }

  // Reorder: move X before/after Y, up/down, to top/bottom.
  if (/\b(move|put|shift|reorder)\b/.test(t)) {
    const moveType = sectionTypeIn(t);
    const moving = findSection(next, selectedSectionId, moveType) ??
      (moveType ? next.find((b) => b.type === moveType) : undefined);
    if (!moving) {
      return clarify(original, "reorder", "Which section should move — select it, or name it?");
    }
    const from = next.findIndex((b) => b.id === moving.id);
    const label = EDIT_SECTION_LABELS[moving.type] ?? moving.type;
    let to: number | null = null;
    let where = "";
    const rel = t.match(/\b(before|above|after|below)\b\s+(?:the\s+)?(.+)$/);
    if (/\b(to the top|first|at the top)\b/.test(t)) {
      to = next[0]?.type === "hero" && moving.type !== "hero" ? 1 : 0; where = "to the top";
    } else if (/\b(to the bottom|last|at the bottom|end)\b/.test(t)) {
      const footerIdx = next.findIndex((b) => b.type === "footer");
      to = footerIdx >= 0 && moving.type !== "footer" ? footerIdx - 1 : next.length - 1;
      where = "to the bottom";
    } else if (/\bup\b/.test(t)) { to = Math.max(0, from - 1); where = "up"; }
    else if (/\bdown\b/.test(t)) { to = Math.min(next.length - 1, from + 1); where = "down"; }
    else if (rel) {
      const anchorType = sectionTypeIn(rel[2]);
      const anchor = anchorType ? next.find((b) => b.type === anchorType) : undefined;
      if (!anchor || anchor.id === moving.id) {
        return clarify(original, "reorder",
          `Move the ${label} section ${rel[1]} which section?`);
      }
      const anchorIdx = next.findIndex((b) => b.id === anchor.id);
      to = rel[1] === "before" || rel[1] === "above" ? anchorIdx : anchorIdx + 1;
      if (from < to) to -= 1;
      where = `${rel[1]} the ${EDIT_SECTION_LABELS[anchor.type] ?? anchor.type} section`;
    }
    if (to === null || to === from) {
      return result(next, "reorder",
        [`The ${label} section is already ${where || "there"} — no change.`]);
    }
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    return result(next, "reorder",
      [`Moved the ${label} section ${where}.`],
      { changedSectionIds: [moving.id] });
  }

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

  // Alignment / section background (existing editor behaviours).
  // "centred" as well as "centered"; a named section ("make the hero
  // centered") scopes to that section, not the whole page.
  if (/\bcent(er|re)(d|ed)?\b/.test(t) || /\b(left|right)[- ]align/.test(t) ||
      /\balign(ed)?\s+(to\s+the\s+)?(left|right|cent(er|re))\b/.test(t) ||
      /\baccent background\b/.test(t) || /\b(remove|no) background\b/.test(t)) {
    const namedType = sectionTypeIn(t);
    const selected = selectedSectionId
      ? next.find((b) => b.id === selectedSectionId) : undefined;
    const scope = namedType && selected?.type !== namedType
      ? next.filter((b) => b.type === namedType)
      : selected ? [selected] : next;
    if (!scope.length) {
      return clarify(original, "align", namedType
        ? `This page has no ${EDIT_SECTION_LABELS[namedType] ?? namedType} section to align.`
        : "Select a section first.");
    }
    const scopeLabel = scope.length === 1
      ? `${EDIT_SECTION_LABELS[scope[0].type] ?? scope[0].type} section`
      : "All sections";
    let summary = "";
    if (/cent(er|re)/.test(t)) { scope.forEach((b) => { b.align = "center"; }); summary = `${scopeLabel} centred`; }
    else if (/left/.test(t)) { scope.forEach((b) => { b.align = "left"; }); summary = `${scopeLabel} left aligned`; }
    else if (/right/.test(t)) { scope.forEach((b) => { b.align = "right"; }); summary = `${scopeLabel} right aligned`; }
    else if (/accent background/.test(t)) { scope.forEach((b) => { b.bg = "accent"; }); summary = "Accent background applied"; }
    else { scope.forEach((b) => { b.bg = "none"; }); summary = "Background removed"; }
    return result(next, "align", [summary],
      { changedSectionIds: scope.map((b) => b.id) });
  }

  return clarify(original, "unknown",
    "I could not tell exactly what to change. Try “add a WhatsApp button”, “add a pricing section”, “make the hero premium”, “change the heading to …”, “change the name from … to …”, or select a section and tell me the change.");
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
    return applySingleEditIntent(blocks, prompt, selectedSectionId, opts);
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
  for (const clause of clauses) {
    const r = applySingleEditIntent(current, clause, selectedSectionId,
      { ...opts, pageTitle });
    if (r.needsClarification) {
      failed.push(clause);
      if (!firstClarification) firstClarification = r.needsClarification;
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
      "I could not tell exactly what to change.");
  }
  for (const clause of failed) {
    summary.push(`I couldn't do “${clause}” — try that part on its own.`);
  }
  return result(current, [...new Set(intents)].join("+"), summary, {
    changedSectionIds: [...changed], theme, design,
    pageTitle: pageTitle !== opts.pageTitle ? pageTitle : undefined,
  });
}
