/**
 * Studio site validation — the deterministic quality gate every
 * generated/edited site must pass before it is shown as "ready"
 * (spec §32.4 anti-dump rules, §40 output contract, §44 website checks).
 *
 * Pure and dependency-free: it validates the existing pages.blocks
 * jsonb shape ({id, type, heading, sub, items, images, buttons, ...})
 * so it can run in generation, in the editor, and server-side before
 * publish. It never mutates its input.
 */

import { unsafeUrlReason } from "../hardening.ts";
import {
  detectIndustryKey, findForeignIndustryTerms,
} from "./knowledge.ts";

export interface SiteBlockLike {
  id: string;
  type: string;
  [k: string]: unknown;
}

export interface SitePageInput {
  slug: string;
  title: string;
  blocks: SiteBlockLike[];
  seoTitle?: string;
  seoDescription?: string;
  theme?: string;
  design?: Record<string, unknown>;
}

export interface SiteIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
  pageSlug: string;
  sectionId: string | null;
}

export interface ValidateContext {
  businessName?: string;
  industry?: string;
  /** Business subject in the user's words, e.g. "photography studio". */
  subject?: string | null;
  /** Words a coherent headline may anchor on (industry/service words). */
  keywords?: string[];
  serviceNames?: string[];
  /** Extra valid internal link targets (slugs) beyond `pages`. */
  knownSlugs?: string[];
  /** Gallery size the brief asked for ("6 to 8 photos"). */
  galleryCount?: { min: number; max: number } | null;
  /** Exact functional block types the brief requested (live-menu,
   *  order, reservation, …). Missing one is an error. */
  requestedFlows?: string[];
  /** Briefed nav labels, in order. Generated nav must match exactly. */
  nav?: string[];
  /** Exact phrases the user/workspace supplied (prompt-named
   *  services, brief buttons, real products). Industry coherence
   *  never flags user intent as leakage. */
  allowedPhrases?: string[];
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const norm = (s: string): string =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const words = (s: string): string[] => norm(s).split(" ").filter(Boolean);

/* ---------------- headline coherence ---------------- */

/**
 * Template-slot gibberish: style/theme/colour words slotted where the
 * business subject belongs. This is the class of failure behind
 * "Your neighbourhood with light and dark theme experts" (a photography
 * studio whose "with light and dark theme" clause was treated as the
 * subject). Any of these patterns makes a headline incoherent no
 * matter what business it is for.
 */
const GIBBERISH_PATTERNS: [RegExp, string][] = [
  [/\{[a-z]+\}/i, "unfilled template slot"],
  [/\b(light|dark|bright|minimal|modern|premium|elegant|bold|friendly|traditional|budget|affordable|cream|rose|ocean|royal|terracotta|lavender|slate|sunshine)\s+(and\s+(light|dark|bright)\s+)?(theme|mode|look|style|colou?rs?|palette)\b[^.]{0,24}\b(experts?|specialists?|professionals?|studio|services?)\b/i,
    "style/theme words used as the business subject"],
  [/\bneighbourhood\s+with\b/i, "subject slot filled with a 'with …' clause"],
  [/\bwith\s+(light|dark|a\s+light|a\s+dark)\b[^.]*\bexperts?\b/i,
    "subject slot filled with a theme clause"],
  [/\b(theme|colou?r|palette|font|layout|design)\s+experts?\b/i,
    "design words used as the business subject"],
  [/\b(lorem ipsum|placeholder|sample text|your (business|company) name|welcome to our website)\b/i,
    "placeholder copy"],
  [/\b(\w+)\s+\1\s+\1\b/i, "repeated-word filler"],
];

/** Benefit/verb words that make a short headline read as a real claim
 *  even when it names neither the business nor the service
 *  ("Walk in tired. Walk out glowing.", "More leads. Less guesswork."). */
const CLAIM_WORDS = new Set((
  "walk glowing glow sharp unstoppable leads guesswork sales trust trusted " +
  "honest clear transparent fresh hot strong stronger progress results " +
  "beautiful beautifully moments memories frame loved recommend quality " +
  "care cared handled sorted done right priced fairly ready start book " +
  "visit order taste learn grow growth convert remembered dream dreamy " +
  "perfect perfectly clean safe happy healthier better best loved love " +
  "enjoy relax relaxed recharge rest stay eat eats hungry planning " +
  "click clicks improve improved marks rank understand concepts"
).split(" "));

export interface CoherenceResult { ok: boolean; reason?: string }

/**
 * Is this headline coherent for this business? Rules, in order:
 *  1. Template-slot gibberish (above) is always incoherent.
 *  2. With context, the headline must anchor on the business name, the
 *     subject, an industry/service keyword, or read as a concrete
 *     benefit claim (CLAIM_WORDS). A headline anchored on none of
 *     these is cross-industry slot mixing and is rejected.
 *  3. Without context only rule 1 (plus emptiness/length) can be judged.
 */
export function headlineCoherence(
  heading: string, ctx: ValidateContext = {},
): CoherenceResult {
  const h = str(heading);
  if (!h) return { ok: false, reason: "empty headline" };
  if (h.length > 110) return { ok: false, reason: "headline too long to be a headline" };
  for (const [re, reason] of GIBBERISH_PATTERNS) {
    if (re.test(h)) return { ok: false, reason };
  }
  const anchors = new Set<string>();
  const addWords = (s?: string | null) => {
    for (const w of words(s ?? "")) if (w.length > 2) anchors.add(w);
  };
  addWords(ctx.businessName);
  addWords(ctx.subject);
  addWords(ctx.industry);
  for (const k of ctx.keywords ?? []) addWords(k);
  for (const s of ctx.serviceNames ?? []) addWords(s);
  if (!anchors.size) return { ok: true };
  const hw = words(h);
  // Anchor match with light stemming (photography/photos, salon/salons).
  const anchored = hw.some((w) =>
    anchors.has(w) ||
    [...anchors].some((a) =>
      (a.length >= 5 && w.startsWith(a.slice(0, 5))) ||
      (w.length >= 5 && a.startsWith(w.slice(0, 5)))));
  if (anchored) return { ok: true };
  if (hw.some((w) => CLAIM_WORDS.has(w))) return { ok: true };
  return {
    ok: false,
    reason: "headline mentions neither the business, its subject nor its services",
  };
}
export const isCoherentHeadline = (heading: string, ctx?: ValidateContext): boolean =>
  headlineCoherence(heading, ctx).ok;

/** Copy-level gibberish (sub/about/section text): slots + filler. */
export function copyGibberish(text: string): string | null {
  const t = str(text);
  if (!t) return null;
  for (const [re, reason] of GIBBERISH_PATTERNS) if (re.test(t)) return reason;
  if (/\bserving\s+with\b/i.test(t)) return "location slot left dangling";
  return null;
}

/* ---------------- images ---------------- */

// stocksnap.io mirrors BLOCKED_IMAGE_HOSTS in images.ts
// (isBlockedImageHost): hotlink-blocked in visitors' browsers, so a
// stored URL is as unusable as a placeholder. Not imported from
// images.ts — that module is server-only image search and this file
// reaches the client bundle via generate.ts.
const PLACEHOLDER_IMAGE =
  /(placehold\.co|placeholder|via\.placeholder|dummyimage|loremflickr|lorempixel|picsum\.photos|fakeimg|placekitten|placebear|unsplash\.source|(?:^|\.)stocksnap\.io(?:[/:?#]|$))/i;
export const isPlaceholderImageUrl = (url: string): boolean =>
  !url || PLACEHOLDER_IMAGE.test(url) || !/^https:\/\//i.test(url);

/* ---------------- links ---------------- */

function linkIssue(
  href: string, page: SitePageInput, slugs: Set<string>,
): string | null {
  const h = href.trim();
  if (!h || h === "#") return "dead '#' / empty link";
  const unsafe = unsafeUrlReason(h);
  if (unsafe) return unsafe;
  // Prefixed targets the builder itself writes (page-links.ts):
  // page:<slug> | form:<slug> | action:<name> | whatsapp:<phone>.
  const prefixed = h.match(/^(page|form|action|whatsapp|wa):(.+)$/i);
  if (prefixed) {
    const kind = prefixed[1].toLowerCase();
    const target = prefixed[2].trim().replace(/^\//, "");
    if (kind === "page")
      return slugs.has(target) || target === page.slug
        ? null : `internal link "${href}" does not resolve to a page in this site`;
    if (kind === "form")
      return /^[a-z0-9][a-z0-9-]{0,79}$/.test(target)
        ? null : `form link "${href}" has an invalid form slug`;
    if (kind === "whatsapp" || kind === "wa")
      return target.replace(/\D/g, "").length >= 7
        ? null : "WhatsApp link has no usable number";
    const actionBlocks: Record<string, string> = {
      order: "order", reserve: "reservation", reservation: "reservation",
      support: "support", enquiry: "enquiry", enquire: "enquiry",
      menu: "live-menu", catering: "catering", newsletter: "newsletter",
      reviews: "reviews-submit", contact: "contact", location: "location",
    };
    const blockType = actionBlocks[target.toLowerCase()];
    if (!blockType) return `unknown action link "${href}"`;
    return page.blocks.some((b) => b.type === blockType && !b.hidden)
      ? null : `link targets action:${target} but there is no ${blockType} section`;
  }
  if (/^(https?:\/\/|mailto:|tel:)/i.test(h)) {
    if (/^tel:/i.test(h) && h.replace(/\D/g, "").length < 7) return "phone link has no usable number";
    if (/^mailto:/i.test(h) && !/^mailto:[^@\s]+@[^@\s]+\.[^@\s]+$/i.test(h)) return "malformed email link";
    return null;
  }
  if (h.startsWith("#")) {
    const target = h.slice(1);
    if (target === "enquire") {
      return page.blocks.some((b) => !b.hidden &&
        (b.type === "form" || b.type === "enquiry" ||
          (b.type === "contact" && b.showForm === true)))
        ? null : "link targets #enquire but the page has no form/enquiry section";
    }
    if (target.startsWith("section-")) {
      const type = target.slice("section-".length);
      return page.blocks.some((b) => b.type === type && !b.hidden)
        ? null : `link targets #${target} but there is no ${type} section`;
    }
    return null; // other in-page anchors are the renderer's business
  }
  // Internal page link: "/about", "about", "/p/<org>/about".
  const slug = h.split("#")[0].replace(/^\//, "")
    .replace(/^p\/[^/]+\//, "").replace(/\/$/, "");
  if (slug && !slugs.has(slug) && slug !== page.slug) {
    return `internal link "${href}" does not resolve to a page in this site`;
  }
  return null;
}

/* ---------------- main validator ---------------- */

const KNOWN_TYPES = new Set([
  "hero", "about", "services", "pricing", "gallery", "testimonials",
  "faq", "contact", "form", "products", "cta", "whatsapp", "footer",
  // Functional integration blocks (exact type strings).
  "live-menu", "order", "reservation", "enquiry", "catering",
  "support", "reviews-submit", "newsletter", "whatsapp-cta",
  "location", "reviews",
  // Embed-palette blocks (Dec 22).
  "carousel", "quote", "appointment", "custom-list", "app-screen",
]);
const ITEM_TYPES = new Set(["services", "pricing", "products", "testimonials", "faq", "reviews", "custom-list"]);
/** Blocks whose visible fields ARE the function. */
const FIELD_TYPES = new Set([
  "order", "reservation", "enquiry", "catering", "support",
  "reviews-submit", "newsletter", "quote", "appointment",
]);
const PLACEHOLDER_LITERAL =
  /\[\s*(?:(?:your|my|our|the)\s+)?(?:shop|business|company|brand|store|owner|contact)?\s*(?:name|tagline|slogan|city|town|location|address|phone|email|palette|colou?rs?|fonts?)\s*\]|\[\s*[\w.+-]+@(?:email|example|domain)[^\]]*\]/i;

/**
 * Validate a whole site (one or more pages). Returns issues sorted
 * errors-first; an empty array means the site passed every check.
 * Hidden sections are skipped for content checks (the renderer omits
 * them) but still counted for duplicate hero/footer detection.
 */
export function validateSite(
  pages: SitePageInput[], ctx: ValidateContext = {},
): SiteIssue[] {
  const issues: SiteIssue[] = [];
  const push = (
    severity: SiteIssue["severity"], code: string, message: string,
    pageSlug: string, sectionId: string | null = null,
  ) => issues.push({ severity, code, message, pageSlug, sectionId });

  if (!pages.length) {
    push("error", "no-pages", "Site has no pages", "");
    return issues;
  }
  const slugs = new Set<string>([...pages.map((p) => p.slug), ...(ctx.knownSlugs ?? [])]);
  const seenSlugs = new Set<string>();
  const seenSeoTitles = new Map<string, string>();

  for (const page of pages) {
    const slug = page.slug || "(missing slug)";
    if (!page.slug) push("error", "missing-slug", "Page has no slug", slug);
    else if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(page.slug))
      push("error", "invalid-slug", `Page slug "${page.slug}" is not URL-safe`, slug);
    else if (seenSlugs.has(page.slug)) push("error", "duplicate-slug", `Duplicate page slug "${page.slug}"`, slug);
    seenSlugs.add(page.slug);
    if (!str(page.title)) push("error", "missing-title", "Page has no title", slug);

    // SEO (§44: title + description per page, unique across the site).
    if (!str(page.seoTitle)) push("warning", "missing-seo-title", "Page has no SEO title", slug);
    if (!str(page.seoDescription)) push("warning", "missing-seo-description", "Page has no SEO description", slug);
    if (str(page.seoTitle).length > 60)
      push("warning", "seo-title-long", "SEO title is over 60 characters (search results truncate it)", slug);
    if (str(page.seoDescription).length > 160)
      push("warning", "seo-description-long", "SEO description is over 160 characters (search results truncate it)", slug);
    const seoKey = norm(str(page.seoTitle));
    if (seoKey) {
      const first = seenSeoTitles.get(seoKey);
      if (first && first !== slug) {
        push("warning", "duplicate-seo-title", `SEO title duplicates the one on "${first}"`, slug);
      } else seenSeoTitles.set(seoKey, slug);
    }

    const blocks = page.blocks ?? [];
    const visible = blocks.filter((b) => !b.hidden);
    if (ctx.galleryCount && page === pages[0] &&
        !visible.some((b) => b.type === "gallery")) {
      push("warning", "missing-gallery",
        `Brief asked for a gallery of ${ctx.galleryCount.min}–${ctx.galleryCount.max} photos but no gallery section is placed (verified photos may be missing)`,
        slug);
    }
    if (!visible.length) push("error", "empty-page", "Page has no visible sections", slug);

    // Primary heading: exactly one hero with a coherent headline.
    const heroes = blocks.filter((b) => b.type === "hero");
    if (!heroes.length) {
      push("error", "missing-heading", "Page has no hero / primary heading", slug);
    } else if (heroes.length > 1) {
      push("error", "duplicate-hero", `Page has ${heroes.length} hero sections (one primary heading allowed)`, slug, heroes[1].id);
    }
    const footers = blocks.filter((b) => b.type === "footer");
    if (footers.length > 1) {
      push("error", "duplicate-footer", `Page has ${footers.length} footer sections`, slug, footers[1].id);
    }

    // Repeated section types (§32.4: no dump of identical sections).
    const typeCounts = new Map<string, number>();
    for (const b of visible) typeCounts.set(b.type, (typeCounts.get(b.type) ?? 0) + 1);
    for (const [type, n] of typeCounts) {
      if (n > 2 && type !== "cta") {
        push("warning", "repeated-section-type",
          `Section type "${type}" repeats ${n} times on one page`, slug);
      }
    }

    /* Industry coherence: services, CTA, eyebrow/category, FAQs and
     * testimonials must belong to THIS business's industry. The
     * screenshot failure — coffee-shop copy over salon services
     * ("Haircut & styling"), a salon CTA ("Book my chair") and a
     * "Spa & wellness" eyebrow — passed every structural check.
     * With ctx.industry (generation/site-plan) a mismatch is an
     * error; without it, the industry is inferred from the page's
     * own hero/about copy (never from the suspect blocks) and a
     * mismatch is a warning, so a stored page is still flagged at
     * publish without hard-blocking a deliberate hybrid. */
    {
      const heroBlock = visible.find((b) => b.type === "hero");
      const aboutBlock = visible.find((b) => b.type === "about");
      const copyIndustry = detectIndustryKey([
        str(page.title), str(page.seoTitle), str(page.seoDescription),
        str(heroBlock?.heading), str(heroBlock?.sub),
        str(aboutBlock?.text),
      ].join(" "));
      const industry = ctx.industry ?? ctx.subject
        ? (ctx.industry ?? detectIndustryKey(ctx.subject ?? ""))
        : copyIndustry;
      const severity = ctx.industry || ctx.subject ? "error" : "warning";
      if (industry && (industry !== "generic" ||
          ctx.industry === "generic" || ctx.subject)) {
        const check = (text: string, what: string, blockId: string) => {
          const foreign = findForeignIndustryTerms(text, industry, {
            subject: ctx.subject, allowed: ctx.allowedPhrases,
          });
          if (foreign.length)
            push(severity, "industry-mismatch",
              `${what} "${text.slice(0, 60)}" belongs to the ` +
              `${foreign[0].industry} catalogue ("${foreign[0].term}"), ` +
              `not this ${industry} business`,
              slug, blockId);
        };
        for (const b of visible) {
          if (b.type === "hero") {
            if (str(b.eyebrow)) check(str(b.eyebrow), "Hero eyebrow", b.id);
            if (str(b.cta)) check(str(b.cta), "Hero CTA", b.id);
            for (const raw of arr(b.buttons)) {
              const label = str((raw as Record<string, unknown>)?.label);
              if (label) check(label, "Hero button", b.id);
            }
          } else if (b.type === "cta") {
            if (str(b.cta)) check(str(b.cta), "CTA button", b.id);
          } else if (["services", "pricing", "products"].includes(b.type)) {
            for (const raw of arr(b.items)) {
              const item = (raw ?? {}) as Record<string, unknown>;
              const name = str(item.name);
              if (name) check(
                `${name} ${str(item.desc) || str(item.description)}`,
                `${b.type} item`, b.id);
              if (str(item.category))
                check(str(item.category), `${b.type} category`, b.id);
            }
            for (const raw of arr(b.categories)) {
              const cat = (raw ?? {}) as Record<string, unknown>;
              if (str(cat.name))
                check(str(cat.name), `${b.type} category`, b.id);
              for (const rawItem of arr(cat.items)) {
                const item = (rawItem ?? {}) as Record<string, unknown>;
                if (str(item.name)) check(
                  `${str(item.name)} ${str(item.desc)}`,
                  `${b.type} item`, b.id);
              }
            }
          } else if (b.type === "faq") {
            for (const raw of arr(b.items)) {
              const item = (raw ?? {}) as Record<string, unknown>;
              const text = `${str(item.q)} ${str(item.a)}`.trim();
              if (text) check(text, "FAQ", b.id);
            }
          } else if (b.type === "testimonials" || b.type === "reviews") {
            for (const raw of arr(b.items)) {
              const item = (raw ?? {}) as Record<string, unknown>;
              const text = `${str(item.quote)} ${str(item.role)}`.trim();
              // Sample-role boilerplate is not content.
              if (text && !/^sample review/i.test(str(item.role)))
                check(text, "Testimonial", b.id);
              else if (str(item.quote))
                check(str(item.quote), "Testimonial", b.id);
            }
          }
        }
      }
    }

    const seenHeadings = new Map<string, string>();
    // Duplicate filler copy is judged within a page (the same FAQ on
    // Home and About is normal; the same paragraph twice on one page
    // is dump filler).
    const seenCopy = new Map<string, string>();
    const seenImages = new Map<string, string>();

    for (const b of visible) {
      const at = (sev: SiteIssue["severity"], code: string, msg: string) =>
        push(sev, code, msg, slug, b.id);

      if (!KNOWN_TYPES.has(b.type)) {
        at("warning", "unknown-section-type", `Unknown section type "${b.type}" (renderer will skip it)`);
        continue;
      }

      // Headings: present, not duplicated, hero coherent.
      const heading = str(b.heading);
      if (b.type === "hero") {
        if (!heading) at("error", "missing-heading", "Hero has no headline");
        else {
          const coh = headlineCoherence(heading, ctx);
          if (!coh.ok) at("error", "incoherent-headline",
            `Headline "${heading}" is incoherent: ${coh.reason}`);
        }
        if (!str(b.sub)) at("warning", "missing-subheading", "Hero has no sub-heading");
        if (!str(b.cta) && !arr(b.buttons).length) {
          at("warning", "missing-cta", "Hero has no call-to-action button");
        }
        // Renderer pads hero "grid" to 4 tiles with letter placeholders
        // and shows a letter tile behind a missing/broken split/banner
        // image — generated data must never rely on that.
        const layout = str(b.layout);
        const heroImages = arr(b.images).map(str).filter(Boolean);
        for (const url of heroImages) {
          if (isPlaceholderImageUrl(url) || unsafeUrlReason(url))
            at("error", "placeholder-image",
              `Hero image is a placeholder or non-public/non-HTTPS URL: ${url.slice(0, 80)}`);
        }
        if (layout === "grid" && heroImages.length < 4 && !str(b.image)) {
          at("error", "placeholder-gallery",
            "Hero grid layout has fewer than 4 images (renderer would pad with letter tiles)");
        }
        if ((layout === "split" || layout === "banner") && !str(b.image)) {
          at("error", "placeholder-image",
            `Hero ${layout} layout has no image (renderer would show a letter tile)`);
        }
      } else if (b.type !== "footer" && b.type !== "whatsapp" &&
          b.type !== "whatsapp-cta" && !heading) {
        at("warning", "missing-section-heading", `${b.type} section has no heading`);
      }
      if (heading) {
        const key = norm(heading);
        const first = seenHeadings.get(key);
        if (first) at("warning", "duplicate-heading", `Heading "${heading}" duplicates an earlier section`);
        else seenHeadings.set(key, b.id);
      }

      // Empty sections / unbound forms / dead contact.
      if (ITEM_TYPES.has(b.type)) {
        const items = arr(b.items);
        // Live-bound blocks render real records (custom module /
        // inventory) with an honest empty state — empty items in the
        // stored block is correct there, not an empty section.
        const liveBound =
          (b.type === "custom-list" && b.liveRecords === true) ||
          (b.type === "products" &&
            (str(b.source) === "inventory" || str(b.binding) === "inventory"));
        if (!items.length && !liveBound)
          at("error", "empty-section", `${b.type} section has no items`);
        for (const it of items) {
          const item = (it ?? {}) as Record<string, unknown>;
          const label = str(item.name) || str(item.q) || str(item.quote);
          if (!label) at("warning", "empty-item", `${b.type} item has no name/question/quote`);
        }
      }
      if (b.type === "about" && !str(b.text)) at("error", "empty-section", "About section has no text");
      if (b.type === "gallery") {
        const images = arr(b.images);
        const usable = images.map(str).filter(Boolean);
        if (!usable.length) {
          at("error", "empty-gallery",
            "Gallery has no images (omit the section instead of showing placeholder tiles)");
        }
        if (usable.length !== images.length) {
          at("error", "placeholder-gallery", "Gallery contains empty/placeholder image entries");
        }
        for (const url of usable) {
          if (isPlaceholderImageUrl(url) || unsafeUrlReason(url)) {
            at("error", "placeholder-image", `Gallery image is a placeholder or non-public/non-HTTPS URL: ${url.slice(0, 80)}`);
          }
        }
        const alts = arr(b.alts).map(str);
        if (usable.length && alts.filter(Boolean).length < usable.length) {
          at("warning", "missing-alt", "Gallery images are missing alt text");
        }
        const wantMin = ctx.galleryCount?.min ??
          (typeof b.minCount === "number" ? b.minCount : undefined);
        const wantMax = ctx.galleryCount?.max ??
          (typeof b.requestedCount === "number" ? b.requestedCount : undefined);
        if (wantMin !== undefined && usable.length && usable.length < wantMin) {
          at("warning", "gallery-shortfall",
            `Gallery has ${usable.length} photos; the brief asked for ` +
            (wantMax !== undefined && wantMax !== wantMin
              ? `${wantMin}–${wantMax}` : `${wantMin}`));
        } else if (wantMax !== undefined && usable.length > wantMax) {
          at("warning", "gallery-count",
            `Gallery has ${usable.length} photos; the brief asked for at most ${wantMax}`);
        }
        const credits = arr(b.credits).map(str);
        if (credits.length && credits.length !== usable.length) {
          at("warning", "gallery-credits",
            "Gallery credits do not align with gallery images");
        }
      }
      if (b.type === "form") {
        // Bound = linked form, inline fields (renderer posts to CRM),
        // or an explicit binding marker from the integrator.
        const fields = arr(b.fields)
          .map((f) => (f ?? {}) as Record<string, unknown>);
        const bound = Boolean(str(b.formSlug)) || fields.length > 0 ||
          b.bound === true || Boolean(str(b.binding));
        if (!bound) at("error", "unbound-form",
          "Form section is not bound to a form or inline fields (submissions would go nowhere)");
        for (const f of fields) {
          if (!str(f.key) || !str(f.label) || !str(f.type)) {
            at("warning", "form-field-shape",
              "Form field is missing key, label or type");
            break;
          }
        }
        if (new Set(fields.map((f) => str(f.key))).size !== fields.length)
          at("error", "form-field-duplicate",
            "Form has duplicate field keys (submissions would overwrite each other)");
        const purpose = str(b.purpose);
        if ((purpose === "newsletter" || b.newsletter === true) &&
            fields.length && !fields.some((f) =>
              str(f.key) === "email" || str(f.type) === "email")) {
          at("warning", "newsletter-missing-email",
            "Newsletter form has no email field (signup cannot work)");
        }
        if (purpose && !fields.length && !str(b.formSlug)) {
          at("warning", "form-missing-fields",
            `Form purpose "${purpose}" has no inline fields and no linked form`);
        }
      }
      if (b.type === "contact") {
        if (!str(b.phone) && !str(b.email) && !str(b.address)) {
          at("warning", "empty-contact", "Contact section has no phone, email or address (renderer hides it)");
        }
        if (!str(b.address)) {
          at("warning", "contact-missing-address",
            "Contact section has no address");
        } else if (b.addressPlaceholder === true) {
          at("warning", "contact-address-placeholder",
            "Contact address is still the editable placeholder — replace it with the real address");
        }
        if (!str(b.hours)) {
          at("warning", "contact-missing-hours",
            "Contact section has no opening hours");
        }
        if (!str(b.mapQuery)) {
          at("warning", "contact-missing-map-query",
            "Contact section has no mapQuery (map/directions cannot render)");
        }
        if (b.newsletter === true && b.showForm !== true &&
            !visible.some((x) => x.type === "form")) {
          at("warning", "newsletter-missing-form",
            "Contact section asks for newsletter signup but no form is shown");
        }
      }
      if (b.type === "custom-list" &&
          (b.liveRecords === true || b.allowSubmit === true) &&
          !str(b.moduleSlug)) {
        at("error", "custom-list-unbound",
          "Custom-list block is live/submittable but names no module (moduleSlug) — it would render/submit nothing");
      }
      if (b.type === "carousel") {
        const images = arr(b.images).map(str).filter(Boolean);
        if (!images.length)
          at("error", "empty-carousel", "Carousel has no images");
        for (const url of images)
          if (isPlaceholderImageUrl(url) || unsafeUrlReason(url))
            at("error", "placeholder-image",
              `Carousel image is a placeholder or non-public/non-HTTPS URL: ${url.slice(0, 80)}`);
      }
      if (b.type === "whatsapp" && !str(b.phone)) {
        at("warning", "empty-whatsapp", "WhatsApp section has no phone number (renderer hides it)");
      }

      /* Functional integration blocks. */
      if (b.type === "live-menu") {
        if (str(b.source) !== "inventory" && str(b.binding) !== "inventory") {
          at("error", "live-menu-unbound",
            "Live menu is not bound to inventory (source/binding must be \"inventory\")");
        }
        if (arr(b.items).length) {
          at("warning", "live-menu-hardcoded-items",
            "Live menu carries hard-coded items — items must come from inventory at render time");
        }
      }
      if (FIELD_TYPES.has(b.type)) {
        const fields = arr(b.fields)
          .map((f) => (f ?? {}) as Record<string, unknown>);
        if (!fields.length) {
          at("error", "flow-missing-fields",
            `${b.type} block has no visible fields (the flow cannot be used)`);
        }
        for (const f of fields) {
          if (!str(f.key) || !str(f.label) || !str(f.type)) {
            at("warning", "form-field-shape",
              `${b.type} field is missing key, label or type`);
            break;
          }
        }
        const keys = new Set(fields.map((f) => str(f.key)));
        const need = (cond: boolean, what: string) => {
          if (fields.length && !cond) {
            at("warning", "flow-missing-field",
              `${b.type} block is missing ${what}`);
          }
        };
        if (b.type === "enquiry") {
          need(keys.has("name"), "a name field");
          need(keys.has("phone") || keys.has("email"), "a phone/email field");
          need(keys.has("message"), "a message field");
        }
        if (b.type === "reservation") {
          need(keys.has("date"), "a date field");
          need(keys.has("time"), "a time field");
          need(keys.has("guests") || keys.has("partySize") || keys.has("party_size"), "a guests/partySize field");
        }
        if (b.type === "catering") {
          need(keys.has("eventDate") || keys.has("event_date") || keys.has("date"), "an event date field");
          need(keys.has("guests"), "a guests field");
        }
        if (b.type === "support") {
          need(keys.has("subject") || keys.has("issue"), "a subject/issue field");
          need(keys.has("message"), "a message field");
          if (b.tracking !== true) {
            at("warning", "support-no-tracking",
              "Support block does not declare ticket tracking");
          }
        }
        if (b.type === "reviews-submit") {
          need(keys.has("rating") || keys.has("stars"), "a rating/stars field");
          need(keys.has("review") || keys.has("text") || keys.has("message"), "a review field");
        }
        if (b.type === "newsletter") {
          need(fields.some((f) => str(f.key) === "email" ||
            str(f.type) === "email"), "an email field");
        }
        if (b.type === "order") {
          if (b.cart !== true) at("warning", "order-no-cart",
            "Order block does not declare a cart");
          if (b.checkout !== true) at("warning", "order-no-checkout",
            "Order block does not declare checkout");
          if (str(b.source) !== "inventory" && str(b.binding) !== "orders") {
            at("warning", "order-unbound",
              "Order block is not bound to inventory/orders");
          }
        }
      }
      if (b.type === "location") {
        if (!str(b.address)) at("warning", "location-missing-address",
          "Location block has no address");
        else if (b.addressPlaceholder === true) {
          at("warning", "contact-address-placeholder",
            "Location address is still the editable placeholder — replace it with the real address");
        }
        if (!str(b.hours)) at("warning", "location-missing-hours",
          "Location block has no opening hours");
        if (!str(b.phone)) at("warning", "location-missing-phone",
          "Location block has no phone number");
        if (!str(b.mapQuery) && !str(b.mapEmbedUrl)) {
          at("warning", "location-missing-map",
            "Location block has no mapQuery/mapEmbedUrl (map cannot render)");
        }
      }
      if (b.type === "whatsapp-cta") {
        if (b.visible === false || b.hidden) {
          at("error", "whatsapp-cta-hidden",
            "WhatsApp click-to-chat button is not visible");
        }
        if (!str(b.label) && !str(b.buttonLabel) && !heading) {
          at("warning", "whatsapp-cta-no-label",
            "WhatsApp button has no visible label");
        }
        if (!str(b.phone)) {
          at("warning", "whatsapp-cta-no-phone",
            "WhatsApp button has no phone number yet — add it so click-to-chat opens a real chat");
        } else if (str(b.href) && !/^https:\/\/wa\.me\//.test(str(b.href))) {
          at("warning", "whatsapp-cta-bad-href",
            "WhatsApp button href is not a wa.me click-to-chat link");
        }
      }
      if (b.type === "reviews" && b.sample === true &&
          !/sample/i.test(heading) &&
          !arr(b.items).some((it) =>
            /sample/i.test(str((it as Record<string, unknown>)?.role)))) {
        at("warning", "reviews-sample-unlabelled",
          "Sample reviews are not labelled as sample");
      }
      // Bracket placeholder slots must never render literally.
      for (const field of ["heading", "sub", "text", "cta", "label"] as const) {
        const value = str(b[field]);
        if (value && PLACEHOLDER_LITERAL.test(value)) {
          at("error", "placeholder-literal",
            `${b.type} ${field} contains a bracket placeholder slot: "${value.slice(0, 60)}"`);
        }
      }

      // Single-image blocks: placeholder URL + missing alt.
      const image = str(b.image);
      if (image) {
        if (isPlaceholderImageUrl(image) || unsafeUrlReason(image)) {
          at("error", "placeholder-image", `Section image is a placeholder or non-public/non-HTTPS URL: ${image.slice(0, 80)}`);
        }
        if (!str(b.imageAlt) && !str(b.alt)) {
          at("warning", "missing-alt", `${b.type} image is missing alt text`);
        }
        const first = seenImages.get(image);
        if (first && first !== b.id) {
          at("warning", "repeated-image", "Same image reused across sections");
        } else seenImages.set(image, b.id);
      }

      // Buttons + links must be meaningful and wired (§18.14).
      for (const raw of arr(b.buttons)) {
        const btn = (raw ?? {}) as Record<string, unknown>;
        const label = str(btn.label) || str(btn.text);
        const href = str(btn.href) || str(btn.url) || str(btn.link);
        if (!label) at("error", "dead-button", "Button has no label");
        if (!href && !str(btn.action)) at("error", "dead-button", `Button "${label}" has no destination`);
        else if (href) {
          const problem = linkIssue(href, page, slugs);
          if (problem) at("error", "invalid-link", `Button "${label}": ${problem}`);
        }
      }
      for (const field of ["ctaHref", "href", "link", "url"] as const) {
        const href = str(b[field]);
        if (href) {
          const problem = linkIssue(href, page, slugs);
          if (problem) at("error", "invalid-link", `${field}: ${problem}`);
        }
      }
      for (const raw of arr(b.navLinks)) {
        const link = (raw ?? {}) as Record<string, unknown>;
        const href = str(link.href) || str(link.url);
        const problem = href ? linkIssue(href, page, slugs) : "nav link has no destination";
        if (problem) at("error", "invalid-link", `Nav link "${str(link.label)}": ${problem}`);
      }

      // Duplicate filler copy + gibberish in body copy.
      const copyFields: [string, string][] = [
        ["sub", str(b.sub)], ["text", str(b.text)],
      ];
      for (const it of arr(b.items)) {
        const item = (it ?? {}) as Record<string, unknown>;
        copyFields.push(["item", str(item.desc) || str(item.description) || str(item.quote) || str(item.a)]);
      }
      for (const [, text] of copyFields) {
        if (!text) continue;
        const gib = copyGibberish(text);
        if (gib) at("error", "incoherent-copy", `Copy looks like template filler: ${gib}`);
        if (text.length < 40) continue;
        const key = norm(text);
        const first = seenCopy.get(key);
        if (first && first !== `${slug}:${b.id}`) {
          at("warning", "duplicate-copy",
            `Copy duplicates filler already used at ${first}: "${text.slice(0, 60)}…"`);
        } else seenCopy.set(key, `${slug}:${b.id}`);
      }
    }
  }

  /* Brief-level checks: every requested flow block present (exact
   * type), and the generated nav matching the briefed nav exactly. */
  const home = pages.find((pg) => pg.slug === "home") ?? pages[0];
  if (ctx.requestedFlows?.length) {
    const present = new Set(pages.flatMap((pg) =>
      (pg.blocks ?? []).filter((b) => !b.hidden).map((b) => b.type)));
    const hasAnalytics = pages.some((pg) => (pg.blocks ?? []).some((b) =>
      (b.analytics as { enabled?: unknown } | undefined)?.enabled === true));
    for (const flow of ctx.requestedFlows) {
      if (flow === "analytics") {
        if (!hasAnalytics) {
          push("error", "missing-flow-block",
            "Brief requested analytics but no page carries an enabled analytics marker",
            home.slug);
        }
        continue;
      }
      if (!present.has(flow)) {
        push("error", "missing-flow-block",
          `Brief requested a "${flow}" flow but no visible ${flow} block is placed`,
          home.slug);
      }
    }
  }
  if (ctx.nav?.length) {
    const navOf = (b: SiteBlockLike | undefined): string[] =>
      arr(b?.navLinks)
        .map((l) => str((l as Record<string, unknown>)?.label))
        .filter(Boolean);
    const heroNav = navOf((home.blocks ?? []).find((b) => b.type === "hero"));
    const footerNav = navOf((home.blocks ?? []).find((b) => b.type === "footer"));
    const generated = heroNav.length ? heroNav : footerNav;
    const matches = (labels: string[]) =>
      labels.length === ctx.nav!.length &&
      labels.every((label, i) => label === ctx.nav![i]);
    if (!generated.length) {
      push("error", "nav-mismatch",
        `Brief nav (${ctx.nav.join(", ")}) is missing from the generated page`,
        home.slug);
    } else if (!matches(generated)) {
      push("error", "nav-mismatch",
        `Generated nav (${generated.join(", ")}) does not match the brief nav (${ctx.nav.join(", ")})`,
        home.slug);
    } else if (footerNav.length && !matches(footerNav)) {
      push("error", "nav-mismatch",
        `Footer nav (${footerNav.join(", ")}) does not match the brief nav (${ctx.nav.join(", ")})`,
        home.slug);
    }
  }

  return issues.sort((a, b) =>
    (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1));
}

/** Convenience: only the blocking issues. */
export const siteErrors = (pages: SitePageInput[], ctx?: ValidateContext): SiteIssue[] =>
  validateSite(pages, ctx).filter((i) => i.severity === "error");
