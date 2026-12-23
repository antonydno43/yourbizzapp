/**
 * Urbis in-editor transforms: deterministic, previewable, undoable.
 * Every function returns a NEW blocks array + human summary lines;
 * the editor shows the diff summary and only applies on confirm.
 */
import {
  blockId, createPaletteBlock,
  type PageBlock, type PageDesign, type PageTheme,
} from "./generate.ts";
import {
  applyEditIntent, nextStepSuggestions, splitEditClauses,
  type EditChoice, type EditIntentOptions, type EditSuggestion,
} from "./edit-intents.ts";

export type { EditChoice, EditSuggestion };

export interface TransformResult {
  blocks: PageBlock[];
  summary: string[];
  /** Did-you-mean question when the named section/record was
   *  ambiguous or unmatched; blocks are unchanged and `choices`
   *  carries the tappable picks. The editor shows this instead of
   *  the old dead-end "couldn't tell what to change". */
  clarification?: string;
  choices?: EditChoice[];
  /** Suggestion chips (style options / next steps) for the editor. */
  suggestions?: EditSuggestion[];
  /** Page-level theme/design change (colour intents) to persist. */
  theme?: PageTheme;
  design?: PageDesign;
  /** New page title when a name/title rename changed it — the
   *  editor persists this alongside the blocks. */
  pageTitle?: string;
  changedSectionIds?: string[];
  intent?: string;
}
const clone = (blocks: PageBlock[]): PageBlock[] =>
  blocks.map((b) => ({ ...b, items: Array.isArray(b.items) ? (b.items as object[]).map((i) => ({ ...i })) : b.items,
    images: Array.isArray(b.images) ? [...(b.images as string[])] : b.images }));

const HEADING_UPGRADES: Record<string, string> = {
  "about us": "Why customers choose us",
  services: "Services & pricing",
  pricing: "Simple, honest pricing",
  faqs: "Questions, answered",
  faq: "Questions, answered",
  contact: "Visit or talk to us",
  "send an enquiry": "Get a callback in minutes",
  "what customers say": "Loved by our customers",
  gallery: "See our work",
  products: "Popular right now",
};
const CTA_UPGRADES: Record<string, string> = {
  "enquire now": "Get a free callback",
  "book / enquire": "Book your slot",
  enquire: "Get a free callback",
  choose: "Book this",
  submit: "Send enquiry",
};

const CTA_CYCLE = ["Book your slot", "Get a free callback", "Reserve your spot", "Enquire on WhatsApp"];
const HEADING_SUFFIXES = [" — done right", ", made simple", " you can trust", " — book in minutes"];
/** Next heading in the qualifier cycle; always different from the current one. */
function cycleHeading(heading: string): string {
  const base = HEADING_SUFFIXES.reduce(
    (h, s) => (h.endsWith(s) ? h.slice(0, -s.length) : h), heading.trim());
  const current = HEADING_SUFFIXES.findIndex((s) => heading.trim().endsWith(s));
  return base + HEADING_SUFFIXES[(current + 1) % HEADING_SUFFIXES.length];
}

/**
 * Improve copy: stronger headings/CTAs, benefit-led sub-copy.
 * Guaranteed to change something in scope (a button that silently does
 * nothing reads as broken): when no canned upgrade applies it cycles
 * the heading qualifier / CTA wording or fills empty item descriptions,
 * so every click produces a visible, undoable diff.
 */
export function improveCopy(blocks: PageBlock[], selectedId?: string): TransformResult {
  const next = clone(blocks);
  const summary: string[] = [];
  const business = String(next.find((b) => b.type === "hero")?.heading ?? "us");
  for (const b of next) {
    if (selectedId && b.id !== selectedId) continue;
    const before = summary.length;
    const heading = String(b.heading ?? "");
    const upgrade = HEADING_UPGRADES[heading.trim().toLowerCase()];
    if (upgrade && upgrade !== heading) {
      summary.push(`Heading “${heading}” → “${upgrade}”`);
      b.heading = upgrade;
    }
    const cta = String(b.cta ?? "");
    const ctaUpgrade = CTA_UPGRADES[cta.trim().toLowerCase()];
    if (ctaUpgrade && ctaUpgrade !== cta) {
      summary.push(`Button “${cta}” → “${ctaUpgrade}”`);
      b.cta = ctaUpgrade;
    }
    if (b.type === "hero") {
      if (!b.sub || String(b.sub).length < 30) {
        b.sub = `${business} — honest pricing, friendly service, and easy booking. Walk in or reserve your slot in one tap.`;
        summary.push("Hero sub-heading rewritten with benefits + booking nudge");
      } else if (!/book|reserve|callback|whatsapp/i.test(String(b.sub))) {
        b.sub = `${String(b.sub).replace(/\s+$/, "")} Book in one tap — we confirm within minutes.`;
        summary.push("Booking nudge added to the hero sub-heading");
      }
    }
    if (b.type === "about" && typeof b.text === "string" && b.text.length < 140
        && !b.text.includes("transparent pricing")) {
      b.text = `${b.text} Every customer gets transparent pricing before we start, on-time service, and support after — that's why most of our business comes from repeat customers and referrals.`.trim();
      summary.push("About text expanded with trust points");
    }
    if (b.type === "form" && b.heading === "Send an enquiry") {
      b.heading = "Get a callback in minutes";
      summary.push("Enquiry heading made benefit-led");
    }
    if ((b.type === "services" || b.type === "pricing") && Array.isArray(b.items)) {
      let filled = 0;
      for (const it of b.items as Record<string, unknown>[]) {
        if (!String(it.desc ?? it.description ?? "").trim() && String(it.name ?? "").trim()) {
          it.desc = `${String(it.name)} — transparent pricing, no hidden charges.`;
          filled++;
        }
      }
      if (filled) summary.push(`Benefit line added to ${filled} item${filled > 1 ? "s" : ""} without a description`);
    }
    if (b.type === "faq" && Array.isArray(b.items)) {
      let filled = 0;
      for (const it of b.items as Record<string, unknown>[]) {
        if (String(it.q ?? "").trim() && String(it.a ?? "").trim().length < 25) {
          it.a = `${String(it.a ?? "").trim()} Message us on WhatsApp and we'll confirm right away.`.trim();
          filled++;
        }
      }
      if (filled) summary.push(`Short FAQ answer${filled > 1 ? "s" : ""} expanded with a WhatsApp next step`);
    }
    if (b.type === "footer" && !String(b.text ?? "").trim()) {
      b.text = `© ${business} — honest pricing, friendly service.`;
      summary.push("Footer line written from your business name");
    }
    // Nothing canned applied to this section: cycle wording so the
    // click still visibly changes copy (and cycles again next click).
    if (summary.length === before) {
      if (cta) {
        const nextCta = CTA_CYCLE[(CTA_CYCLE.indexOf(cta) + 1) % CTA_CYCLE.length];
        summary.push(`Button “${cta}” → “${nextCta}”`);
        b.cta = nextCta;
      } else if (heading.trim()) {
        const nextHeading = cycleHeading(heading);
        summary.push(`Heading “${heading}” → “${nextHeading}”`);
        b.heading = nextHeading;
      } else if ("sub" in b) {
        b.sub = "Honest pricing, friendly service, easy booking.";
        summary.push("Sub-heading added");
      } else if (String(b.text ?? "").trim()) {
        const line = " · Book online in one tap.";
        b.text = String(b.text).includes(line)
          ? String(b.text).replace(line, " · Walk-ins welcome.")
          : `${String(b.text).replace(/\s+$/, "")}${line}`;
        summary.push("Footer line refreshed");
      }
    }
  }
  if (!summary.length) summary.push("Nothing to improve — add a section first.");
  return { blocks: next, summary };
}

const LAYOUT_VARIANTS: Record<string, string[]> = {
  services: ["cards", "list", "grid", "carousel"],
  pricing: ["grid", "cards", "list", "carousel"],
  testimonials: ["quotes", "grid", "list", "carousel"],
  reviews: ["quotes", "grid", "list", "carousel"],
  products: ["grid", "cards", "list", "carousel"],
  "custom-list": ["cards", "list", "grid", "carousel"],
  faq: ["accordion", "open", "grid"],
  gallery: ["grid", "masonry", "list", "carousel"],
};
const cycle = (options: string[], current: unknown) =>
  options[(options.indexOf(String(current ?? "")) + 1) % options.length];

/**
 * Improve layout: alignment rhythm, background contrast, section order.
 * Like improveCopy, guaranteed to change the scoped section: when the
 * best-practice rules already hold it cycles the section style
 * (variant / hero layout / background / padding) so the click is
 * always visible and undoable, never a silent no-op.
 */
export function improveLayout(blocks: PageBlock[], selectedId?: string): TransformResult {
  let next = clone(blocks);
  const summary: string[] = [];
  const scope = selectedId ? next.filter((b) => b.id === selectedId) : next;
  for (const b of scope) {
    const before = summary.length;
    if (b.type === "hero" && b.align !== "center") { b.align = "center"; summary.push("Hero centred"); }
    if (b.type === "cta") {
      if (b.align !== "center") { b.align = "center"; summary.push("Call-to-action centred"); }
      if (!b.bg || b.bg === "none") { b.bg = "accent"; summary.push("Call-to-action given accent background"); }
    }
    if ((b.type === "pricing" || b.type === "form") && (!b.bg || b.bg === "none")) {
      b.bg = "surface"; summary.push(`${b.type === "pricing" ? "Pricing" : "Enquiry form"} placed on a card background`);
    }
    if (b.type === "testimonials" && b.align !== "center") { b.align = "center"; summary.push("Testimonials centred"); }
    if (summary.length === before && selectedId) {
      // Already best-practice: restyle visibly instead of doing nothing.
      if (b.type === "hero") {
        const hasImage = !!String(b.image ?? "") || (Array.isArray(b.images) && b.images.length > 0);
        const options = hasImage
          ? ["center", "split", "left", "banner", "grid", "minimal"]
          : ["center", "left", "minimal"];
        const from = String(b.layout ?? (hasImage ? "split" : "center"));
        b.layout = cycle(options, from);
        summary.push(`Hero layout ${from} → ${String(b.layout)}`);
      } else if (LAYOUT_VARIANTS[b.type]) {
        const from = String(b.variant ?? LAYOUT_VARIANTS[b.type][0]);
        b.variant = cycle(LAYOUT_VARIANTS[b.type], from);
        summary.push(`${SECTION_LABELS[b.type] ?? b.type} style ${from} → ${String(b.variant)}`);
      } else {
        const from = String(b.bg ?? "none");
        b.bg = cycle(["none", "surface", "accent"], from);
        const pad = [12, 32, 56];
        const cur = typeof b.paddingY === "number" ? b.paddingY : 12;
        b.paddingY = pad[(pad.findIndex((p) => p >= cur) + 1) % pad.length] ?? 32;
        summary.push(`${SECTION_LABELS[b.type] ?? b.type} background ${from} → ${String(b.bg)}, spacing ${cur}px → ${String(b.paddingY)}px`);
      }
    }
  }
  if (!selectedId) {
    // Canonical order: hero first, footer last, form before contact/footer.
    const rank = (t: string) => t === "hero" ? 0 : t === "footer" ? 99 : t === "whatsapp" ? 98 : 50;
    const sorted = [...next].sort((a, b) => rank(a.type) - rank(b.type));
    if (sorted.some((b, i) => b.id !== next[i].id)) { next = sorted; summary.push("Hero moved to top, footer/WhatsApp to bottom"); }
    const formIdx = next.findIndex((b) => b.type === "form");
    const contactIdx = next.findIndex((b) => b.type === "contact");
    if (formIdx > -1 && contactIdx > -1 && contactIdx < formIdx) {
      const [form] = next.splice(formIdx, 1);
      next.splice(contactIdx, 0, form);
      summary.push("Enquiry form moved before Contact (fewer lost leads)");
    }
  }
  if (!summary.length && next.length) {
    // Whole page already canonical: restyle the hero so it still moves.
    const hero = next.find((b) => b.type === "hero") ?? next[0];
    return improveLayout(next, hero.id);
  }
  if (!summary.length) summary.push("Nothing to lay out — add a section first.");
  return { blocks: next, summary };
}

/** Move a section before/after another (drag-to-reorder). Pure. */
export function reorderBlocks(blocks: PageBlock[], fromId: string, toId: string,
  position: "before" | "after"): PageBlock[] {
  if (fromId === toId) return blocks;
  const from = blocks.findIndex((b) => b.id === fromId);
  if (from < 0 || !blocks.some((b) => b.id === toId)) return blocks;
  const next = [...blocks];
  const [moved] = next.splice(from, 1);
  const to = next.findIndex((b) => b.id === toId);
  next.splice(position === "after" ? to + 1 : to, 0, moved);
  return next;
}

const SECTION_TEMPLATES: Record<string, () => PageBlock> = {
  faq: () => ({ id: blockId(), type: "faq", heading: "Questions, answered",
    items: [{ q: "How do I book?", a: "Use the form below or WhatsApp us — we confirm within minutes." },
            { q: "What payment methods do you accept?", a: "UPI, cards and cash." }] }),
  // No invented testimonials/prices and no placeholder gallery tiles:
  // samples are marked as samples, gallery starts hidden until real
  // photos are added (renderer omits empty galleries anyway).
  testimonials: () => ({ id: blockId(), type: "testimonials", heading: "Loved by our customers",
    items: [{ name: "Your customer", role: "Sample — replace with a real review",
      quote: "Replace this sample with a real customer review before publishing.", rating: 5 }] }),
  gallery: () => ({ id: blockId(), type: "gallery", heading: "See our work",
    images: [], alts: [], hidden: true }),
  pricing: () => ({ id: blockId(), type: "pricing", heading: "Simple, honest pricing",
    items: [{ name: "Standard", price: 0, desc: "Set your price in the editor.", features: ["Transparent pricing"] },
            { name: "Premium", price: 0, desc: "Set your price in the editor.", features: ["Priority handling"] }] }),
  services: () => ({ id: blockId(), type: "services", heading: "Services & pricing",
    items: [{ name: "Your service", price: 0,
      desc: "Describe the service and set its price in the editor." }] }),
  form: () => ({ id: blockId(), type: "form", heading: "Get a callback in minutes",
    formSlug: "", bound: true, binding: "inline-enquiry",
    fields: [
      { id: "name", key: "name", label: "Your name", type: "name", required: true },
      { id: "phone", key: "phone", label: "Phone / WhatsApp", type: "phone", required: true },
      { id: "message", key: "message", label: "What do you need?", type: "textarea", required: false }] }),
  contact: () => ({ id: blockId(), type: "contact", heading: "Visit or talk to us", phone: "", email: "", address: "" }),
  whatsapp: () => ({ id: blockId(), type: "whatsapp", heading: "Chat on WhatsApp", phone: "" }),
  cta: () => ({ id: blockId(), type: "cta", heading: "Ready to start?", sub: "Book in one tap — no advance needed.", cta: "Book your slot", align: "center", bg: "accent" }),
  about: () => ({ id: blockId(), type: "about", heading: "Why customers choose us", text: "" }),
  products: () => ({ id: blockId(), type: "products", heading: "Popular right now" }),
  hero: () => ({ id: blockId(), type: "hero", heading: "Welcome", sub: "", cta: "Book your slot", align: "center" }),
  footer: () => ({ id: blockId(), type: "footer", text: "" }),
};
export const SECTION_LABELS: Record<string, string> = {
  hero: "Hero", about: "About", services: "Services", pricing: "Pricing",
  gallery: "Gallery", testimonials: "Testimonials", faq: "FAQ", contact: "Contact",
  form: "Enquiry form", products: "Products", cta: "Call to action",
  whatsapp: "WhatsApp button", footer: "Footer",
  catering: "Catering", newsletter: "Newsletter signup",
  support: "Support tickets", appointment: "Appointment booking",
  "live-menu": "Live menu", order: "Order online", quote: "Quote request",
  reservation: "Reservation", reviews: "Customer reviews",
  "reviews-submit": "Leave a review", enquiry: "Enquiry",
  location: "Location & hours", carousel: "Carousel",
  "custom-list": "Custom module list", "whatsapp-cta": "WhatsApp button",
  "app-screen": "App screens",
};
/** Sections this page is missing, most valuable first. */
export function suggestSections(blocks: PageBlock[]): string[] {
  const have = new Set(blocks.map((b) => b.type));
  return ["form", "pricing", "testimonials", "faq", "gallery", "whatsapp", "cta", "contact", "products", "about"]
    .filter((t) => !have.has(t));
}
export function addSection(blocks: PageBlock[], type: string, afterId?: string): TransformResult {
  const make = SECTION_TEMPLATES[type] as (() => PageBlock) | undefined;
  // Functional embeds (catering, newsletter, support, appointment,
  // live menu, ordering, quote, reservation, reviews, carousel,
  // custom module…) come from the palette factory — the same real,
  // wired block the palette adds, not a second template copy here.
  const palette = make ? null : createPaletteBlock(type, {
    businessName: String(blocks.find((b) => b.type === "hero")?.heading ?? "") || undefined,
    phone: String(blocks.find((b) => b.type === "contact")?.phone ?? "") || undefined,
    email: String(blocks.find((b) => b.type === "contact")?.email ?? "") || undefined,
  });
  if (!make && !palette) {
    return { blocks, summary: [
      `Unknown section “${type}”. Sections you can add: enquiry form, catering, newsletter signup, appointment booking, support tickets, live menu, online ordering, quote request, pricing, FAQ, gallery, testimonials, contact, services.`] };
  }
  const next = clone(blocks);
  const block = make ? make() : palette!;
  const at = afterId ? next.findIndex((b) => b.id === afterId) : -1;
  if (at >= 0) next.splice(at + 1, 0, block);
  else if (type === "footer") next.push(block);
  else {
    // Everything else (WhatsApp included) goes above the footer.
    const footerIdx = next.findIndex((b) => b.type === "footer");
    if (footerIdx >= 0) next.splice(footerIdx, 0, block); else next.push(block);
  }
  return { blocks: next, summary: [`Added ${SECTION_LABELS[type] ?? type} section`] };
}

/**
 * Apply a free-text prompt to the whole page or the selected section.
 * Deterministic keyword operations; returns null when it cannot tell
 * what to do (editor then asks for a clearer instruction).
 */
export function applyPagePrompt(blocks: PageBlock[], prompt: string, selectedId?: string,
  opts: EditIntentOptions = {}): TransformResult | null {
  // Compound prompts apply every clause in order, including mixes
  // the edit engine alone cannot do ("improve copy and add FAQ and
  // change the name from srii ro sri"). A clause that cannot be
  // understood is named in the summary, never silently dropped.
  const clauses = splitEditClauses(prompt);
  if (clauses.length > 1) {
    let current = blocks;
    let pageTitle = opts.pageTitle;
    const summary: string[] = [];
    const intents: string[] = [];
    const changed = new Set<string>();
    let theme: PageTheme | undefined;
    let design: PageDesign | undefined;
    const failed: string[] = [];
    let clarification: string | undefined;
    let choices: EditChoice[] | undefined;
    let suggestions: EditSuggestion[] | undefined;
    for (const clause of clauses) {
      const r = applyPagePrompt(current, clause, selectedId,
        { ...opts, pageTitle });
      if (!r) { failed.push(clause); continue; }
      if (r.clarification && !clarification) {
        clarification = r.clarification;
        choices = r.choices;
        suggestions = r.suggestions;
        continue;
      }
      current = r.blocks;
      summary.push(...r.summary);
      if (r.intent) intents.push(r.intent);
      r.changedSectionIds?.forEach((id) => changed.add(id));
      if (r.theme) theme = r.theme;
      if (r.design) design = { ...design, ...r.design };
      if (r.pageTitle !== undefined) pageTitle = r.pageTitle;
      if (r.suggestions?.length) suggestions = r.suggestions;
    }
    if (!summary.length && !clarification) return null;
    for (const clause of failed) {
      summary.push(`I couldn't do “${clause}” — try that part on its own.`);
    }
    return { blocks: current, summary, theme, design,
      clarification, choices, suggestions,
      pageTitle: pageTitle !== opts.pageTitle ? pageTitle : undefined,
      changedSectionIds: [...changed],
      intent: intents.length ? [...new Set(intents)].join("+") : "multi-edit" };
  }
  const t = prompt.toLowerCase();
  if (/improve (the )?copy|rewrite|better (words|copy|text)/.test(t)) {
    const r = improveCopy(blocks, selectedId);
    return { ...r, intent: "improve-copy",
      suggestions: nextStepSuggestions(r.blocks, "improve-copy") };
  }
  if (/improve (the )?layout|better layout|rearrange|tidy/.test(t)) {
    const r = improveLayout(blocks, selectedId);
    return { ...r, intent: "improve-layout",
      suggestions: nextStepSuggestions(r.blocks, "improve-layout") };
  }
  // Follow-up edit intents ("add another button that opens WhatsApp",
  // premium hero, theme, reorder, …). A did-you-mean clarification
  // (ambiguous/unmatched section, vague style ask) is surfaced with
  // its choices/chips — never dropped into a dead reply. Only a
  // wholly unrecognised prompt falls through to legacy ops, then
  // null so the editor asks for a clearer instruction.
  const edit = applyEditIntent(blocks, prompt, selectedId, opts);
  if (!edit.needsClarification) {
    return { blocks: edit.blocks, summary: edit.summary,
      theme: edit.theme, design: edit.design, pageTitle: edit.pageTitle,
      choices: edit.choices, suggestions: edit.suggestions,
      changedSectionIds: edit.changedSectionIds, intent: edit.intent };
  }
  if (edit.choices?.length ||
      ["font", "theme", "align", "style", "change-text", "spacing",
        "remove-section", "hide-section", "show-section",
        "duplicate-section", "reorder", "select-section",
        "change-heading", "change-button-text", "remove-button",
        "rename-text", "add-section", "add-button", "carousel",
        "premium-hero", "bind-form"].includes(edit.intent)) {
    return { blocks, summary: [], clarification: edit.needsClarification,
      choices: edit.choices, suggestions: edit.suggestions,
      changedSectionIds: [], intent: edit.intent };
  }
  const addMatch = t.match(/(?:add|embed|insert|put|include) (?:a |an |the )?(catering form|support ticket form|newsletter signup|appointment booking|live menu|online ordering|quote request form|enquiry form|catering|newsletter|appointment|support|faq|pricing|gallery|testimonials?|services?|form|contact|whatsapp|cta|call to action|about|products?|hero|footer|carousel|reservation)/);
  if (addMatch) {
    const type = addMatch[1]
      .replace("catering form", "catering")
      .replace("support ticket form", "support")
      .replace("newsletter signup", "newsletter")
      .replace("appointment booking", "appointment")
      .replace("live menu", "live-menu")
      .replace("online ordering", "order")
      .replace("quote request form", "quote")
      .replace("enquiry form", "form")
      .replace(/s$/, "").replace("call to action", "cta")
      .replace("testimonial", "testimonials");
    return addSection(blocks,
      type === "service" ? "services" : type === "product" ? "products" : type,
      selectedId);
  }
  const next = clone(blocks);
  const scope = selectedId ? next.filter((b) => b.id === selectedId) : next;
  const summary: string[] = [];
  const headingMatch = prompt.match(/(?:change|set|rename)(?: the)? heading (?:to|ro|into) ["']?(.+?)["']?$/i);
  if (headingMatch && scope.length) {
    const target = scope.find((b) => "heading" in b) ?? scope[0];
    summary.push(`Heading “${String(target.heading ?? "")}” → “${headingMatch[1].trim()}”`);
    target.heading = headingMatch[1].trim();
    return { blocks: next, summary };
  }
  const ctaMatch = prompt.match(/(?:change|set)(?: the)? button(?: text)? (?:to|ro|into) ["']?(.+?)["']?$/i);
  if (ctaMatch && scope.length) {
    const target = scope.find((b) => "cta" in b) ?? scope[0];
    summary.push(`Button text → “${ctaMatch[1].trim()}”`);
    target.cta = ctaMatch[1].trim();
    return { blocks: next, summary };
  }
  if (/cent(er|re)/.test(t)) { scope.forEach((b) => { b.align = "center"; }); summary.push(selectedId ? "Section centred" : "All sections centred"); }
  else if (/left align/.test(t)) { scope.forEach((b) => { b.align = "left"; }); summary.push("Left aligned"); }
  else if (/accent|highlight|colou?r(ed)? background/.test(t)) { scope.forEach((b) => { b.bg = "accent"; }); summary.push("Accent background applied"); }
  else if (/remove background|no background|plain/.test(t)) { scope.forEach((b) => { b.bg = "none"; }); summary.push("Background removed"); }
  else if (/hide|remove this|delete this/.test(t) && selectedId) {
    return { blocks: next.filter((b) => b.id !== selectedId), summary: ["Section removed (undo available)"] };
  }
  if (summary.length) {
    return { blocks: next, summary,
      suggestions: nextStepSuggestions(next, "legacy-edit") };
  }
  return null;
}
