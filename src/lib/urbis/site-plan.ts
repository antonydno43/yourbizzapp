/**
 * Studio site plan + multi-page generation (§31 Plan→Build, §32.1,
 * §32.4 anti-dump, §40 structured output).
 *
 * Lifecycle: buildSitePlan(brief) produces a reviewable plan
 * (sitemap, per-page section plan, theme/brand, assumptions, guided
 * questions for refinement) WITHOUT building pages. After the user
 * accepts/refines it, generateSiteFromPlan(plan, ctx) builds the
 * pages as existing pages.blocks jsonb arrays, wired with nav links
 * between slugs, per-page SEO, and a validation report.
 *
 * Image rule: only ctx.verifiedImages (URLs the caller verified
 * loadable — see images.ts verifyImageUrls / searchLiveImages) are
 * placed. With none, heroes are text-led and there is no gallery:
 * the public renderer shows letter-placeholder tiles behind missing
 * split/banner/grid images and pads hero grids, so generated data
 * must never rely on that. An empty gallery section renders as null
 * in the public renderer, which is why omitting it is safe.
 * generateSiteWithLiveImages() does the verified search for you.
 *
 * Testimonials rule: KB sample reviews are NOT published as if real
 * (§32.4). They appear when ctx.testimonials / hasTestimonials says
 * real reviews exist, or — when the brief explicitly asks for a
 * reviews section — clearly sample-labelled until real ones replace
 * them.
 */
import {
  analyzePrompt, blockId, generateGuidedPage, guidedQuestions,
  PAGE_THEMES, type GuidedAnswers, type GuidedQuestion, type PageBlock,
  type PageDesign, type PageTheme, type WorkspaceContext,
} from "./generate.ts";
import { getIndustry, industryKeywords } from "./knowledge.ts";
import { validateSite, type SiteIssue } from "./validate-site.ts";
import {
  gallerySubtopicQueries, searchLiveImagesExpanded,
  type ImageSearchOptions,
} from "./images.ts";
import {
  extractBriefSpec, stripBracketPlaceholders, type BriefSpec,
} from "./brief-spec.ts";
export type { BriefSpec };

export interface SiteBrief {
  prompt: string;
  /** Explicit generation seed (reproducible); omit for fresh variation. */
  seed?: number | string;
  businessName?: string;
  /** Workspace name — fallback only, never overrides a brief name. */
  fallbackName?: string;
  answers?: GuidedAnswers;
  /** Explicit page slugs/titles, e.g. ["home","services","contact"]. */
  pages?: string[];
}

export interface PlannedSection { type: string; heading: string; purpose: string }
export interface PlannedPage {
  slug: string;
  title: string;
  purpose: string;
  sections: PlannedSection[];
  seoTitle: string;
  seoDescription: string;
}
export interface SitePlan {
  /** Original brief, kept so Build is reproducible from the plan. */
  prompt: string;
  /** Generation seed pinned at plan time so plan and build agree;
   *  a new plan for the same brief gets a fresh seed (variation). */
  seed?: number | string;
  businessName: string;
  industry: string;
  subject: string | null;
  goal: string;
  tone: string;
  location: string | null;
  audience: string | null;
  theme: PageTheme;
  brand: {
    name: string;
    palette: { label: string; bg: string; surface: string; text: string;
      muted: string; primary: string; accent: string };
    headingFont?: string;
    bodyFont?: string;
    radius?: number;
  };
  design: PageDesign;
  /** Sitemap in nav order. */
  pages: PlannedPage[];
  navLinks: { label: string; href: string; slug: string }[];
  imageQuery: string;
  /** Extracted brief spec (palette/fonts/sections/menu/buttons). */
  briefSpec?: BriefSpec;
  tagline?: string | null;
  /** Sensible defaults taken where the brief was silent (§31). */
  assumptions: string[];
  /** Only-the-missing-slots questions for the refine step (§18.2). */
  questions: GuidedQuestion[];
  answers: GuidedAnswers;
}

export interface VerifiedImage { url: string; alt?: string; credit?: string }
export interface SiteContext extends Omit<WorkspaceContext, "orgName"> {
  orgName?: string;
  /** Override the plan's generation seed. */
  seed?: number | string;
  /** URLs verified loadable (images.ts). Strings or rich objects. */
  verifiedImages?: (string | VerifiedImage)[];
  /** Existing form slug to bind enquiry sections to. */
  formSlug?: string;
  /** Real reviews; without these no testimonials section is generated. */
  testimonials?: { name: string; quote: string; role?: string }[];
}

export interface GeneratedSitePage {
  slug: string;
  title: string;
  blocks: PageBlock[];
  theme: PageTheme;
  design: PageDesign;
  seoTitle: string;
  seoDescription: string;
  navLinks: { label: string; href: string; slug: string }[];
}
export interface GeneratedSite {
  businessName: string;
  theme: PageTheme;
  design: PageDesign;
  brand: SitePlan["brand"];
  navLinks: SitePlan["navLinks"];
  pages: GeneratedSitePage[];
  assumptions: string[];
  /** validateSite() report for the generated site (errors first). */
  validation: SiteIssue[];
}

const PAGE_DEFS: Record<string, { title: string; purpose: string }> = {
  home: { title: "Home", purpose: "Introduce the business, its offer and the primary action" },
  about: { title: "About", purpose: "Story, trust and why customers choose this business" },
  services: { title: "Services", purpose: "Full service list with prices and enquiry" },
  pricing: { title: "Pricing", purpose: "Transparent price list and plan comparison" },
  gallery: { title: "Gallery", purpose: "Real work/photos that prove quality" },
  testimonials: { title: "Reviews", purpose: "Real customer proof" },
  faq: { title: "FAQs", purpose: "Answer pre-sale questions" },
  contact: { title: "Contact", purpose: "Phone, WhatsApp, address and enquiry form" },
};
const PAGE_ALIASES: [string, RegExp][] = [
  ["home", /\bhome(page)?\b/], ["about", /\babout( us)?\b/],
  ["services", /\bservices?\b/], ["pricing", /\b(pricing|prices)\b/],
  ["gallery", /\b(gallery|portfolio|projects|our work)\b/],
  ["testimonials", /\b(testimonials?|reviews?)\b/],
  ["faq", /\b(faqs?|questions)\b/], ["contact", /\bcontact\b/],
];

function requestedPages(brief: SiteBrief): string[] | null {
  if (brief.pages?.length) {
    const slugs = brief.pages.map((p) => {
      const t = p.toLowerCase().trim();
      return PAGE_ALIASES.find(([, re]) => re.test(t))?.[0] ??
        t.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    }).filter(Boolean);
    return [...new Set(slugs)];
  }
  const t = brief.prompt.toLowerCase();
  if (/\b(single[- ]page|one[- ]page|landing page only|just a landing page)\b/.test(t)) {
    return ["home"];
  }
  // "Include Home, Services, Projects, About and Contact" — only an
  // explicit list counts; a passing mention is a section, not a page.
  // A "Sections:" list is page structure, NOT a sitemap — treating
  // "Sections: hero, story, menu, gallery, reviews, contact, footer"
  // as pages produced a site with no home page at all.
  const list = /\bsections?\s*[:\-]/.test(t) ? null
    : t.match(/\b(?:include|includes|including|pages?)\s*[:\-]?\s*([^.;]+)/);
  if (list && /,|\band\b/.test(list[1])) {
    const found = PAGE_ALIASES
      .map(([slug, re]) => ({ slug, pos: list[1].search(re) }))
      .filter((x) => x.pos >= 0)
      .sort((x, y) => x.pos - y.pos)
      .map((x) => x.slug);
    if (found.length >= 2) return [...new Set(found)];
  }
  return null;
}

function sectionPlan(slug: string, visual: boolean, hasReviews: boolean,
  spec?: BriefSpec, businessName = ""): PlannedSection[] {
  if (slug === "home" && spec?.explicit && spec.sections.length >= 3) {
    return spec.sections.map((sec) => ({
      type: sec.type === "menu" ? "services" : sec.type,
      heading: sec.type === "hero" ? businessName || sec.heading
        : sec.type === "menu" ? "Our menu" : sec.heading,
      purpose: sec.type === "hero"
        ? `${spec.tagline ? `Tagline: ${spec.tagline}. ` : ""}${spec.buttons.length ? `Buttons: ${spec.buttons.join(" / ")}` : sec.purpose}`
        : sec.type === "menu" && spec.menuCategories.length
          ? `Categories: ${spec.menuCategories.map((c) =>
              `${c.name} (${c.items.map((i) => `${i.name} ₹${i.price}`).join(", ")})`).join(" · ")}`
          : sec.type === "location"
            ? `Location${spec.city ? ` in ${spec.city}` : ""} and opening hours${spec.hours ? `: ${spec.hours}` : " (confirm hours)"}`
            : sec.type === "footer" && spec.social.length
              ? `Nav, credits and social links (${spec.social.join(", ")})`
              : sec.purpose,
    }));
  }
  const S = (type: string, heading: string, purpose: string): PlannedSection =>
    ({ type, heading, purpose });
  switch (slug) {
    case "home": return [
      S("hero", "Primary headline", "Who this is for + primary action"),
      S("services", "What we offer", "Core offer with prices"),
      ...(visual ? [S("gallery", "See our work", "Verified photos only; omitted until available")] : []),
      ...(hasReviews ? [S("testimonials", "Loved by our customers", "Real reviews only")] : []),
      S("faq", "Questions, answered", "Remove pre-sale doubts"),
      S("cta", "Ready when you are", "Second chance at the primary action"),
      S("form", "Send an enquiry", "Lead capture into CRM"),
      S("footer", "Footer", "Nav + credits"),
    ];
    case "about": return [
      S("hero", "About", "Page title + one-line promise"),
      S("about", "Why customers choose us", "Story and trust points"),
      S("faq", "Good to know", "Practical answers"),
      S("cta", "Ready when you are", "Primary action"),
      S("form", "Send an enquiry", "Lead capture into CRM"),
      S("footer", "Footer", "Nav + credits"),
    ];
    case "services": return [
      S("hero", "Services & pricing", "Page title + promise"),
      S("services", "What we offer", "Full catalogue with descriptions"),
      S("pricing", "Price list", "Scannable prices, no repeated copy"),
      S("form", "Send an enquiry", "Lead capture into CRM"),
      S("footer", "Footer", "Nav + credits"),
    ];
    case "pricing": return [
      S("hero", "Pricing", "Page title + transparency promise"),
      S("pricing", "Price list", "Scannable prices"),
      S("faq", "Pricing questions", "Payment/booking answers"),
      S("form", "Send an enquiry", "Lead capture into CRM"),
      S("footer", "Footer", "Nav + credits"),
    ];
    case "gallery": return [
      S("hero", "Our work", "Page title"),
      S("gallery", "Gallery", "Verified photos only"),
      S("cta", "Ready when you are", "Primary action"),
      S("footer", "Footer", "Nav + credits"),
    ];
    case "testimonials": return [
      S("hero", "Customer reviews", "Page title"),
      S("testimonials", "Loved by our customers", "Real reviews only"),
      S("cta", "Ready when you are", "Primary action"),
      S("footer", "Footer", "Nav + credits"),
    ];
    case "faq": return [
      S("hero", "Questions, answered", "Page title"),
      S("faq", "FAQs", "Full answer list"),
      S("form", "Still unsure? Ask us", "Lead capture into CRM"),
      S("footer", "Footer", "Nav + credits"),
    ];
    case "contact": return [
      S("hero", "Contact", "Page title + response promise"),
      S("contact", "Visit or talk to us", "Phone, email, address"),
      S("form", "Send an enquiry", "Lead capture into CRM"),
      S("footer", "Footer", "Nav + credits"),
    ];
    default: return [
      S("hero", PAGE_DEFS[slug]?.title ?? slug, "Page title"),
      S("about", "Details", "Page content"),
      S("cta", "Ready when you are", "Primary action"),
      S("footer", "Footer", "Nav + credits"),
    ];
  }
}

/**
 * Plan first (§31): sitemap, section plan, theme/brand, assumptions
 * and refinement questions from a brief. Deterministic; building is a
 * separate step so the user can refine the plan before anything is
 * generated (§18.2).
 */
export function buildSitePlan(
  brief: string | SiteBrief, opts: { hasTestimonials?: boolean } = {},
): SitePlan {
  const b: SiteBrief = typeof brief === "string" ? { prompt: brief } : brief;
  const answers = b.answers ?? {};
  const spec = extractBriefSpec(b.prompt);
  const a = analyzePrompt(b.prompt,
    spec.businessName ?? b.fallbackName ?? b.businessName ?? "");
  // Brief name first; workspace/org name is fallback only ([Shop Name]).
  // A placeholder passed as the name resolves to nothing and falls
  // through to the next candidate instead of rendering literally.
  const businessName = [spec.businessName, b.businessName, b.fallbackName,
    a.businessNameHint]
    .map((candidate) => stripBracketPlaceholders((candidate ?? "").trim()))
    .find(Boolean) || "My Business";
  // Theme/design/goal come from the same engine that will build the
  // pages, pinned to one seed so plan and build never disagree. A
  // fresh plan for the same brief gets a fresh seed, so repeating a
  // brief varies the design instead of returning an identical site.
  const seed = b.seed ?? answers.seed ??
    ((Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0);
  const draft = generateGuidedPage(b.prompt, businessName,
    { ...answers, tone: answers.tone ?? spec.tone ?? undefined },
    undefined, { seed });
  const ind = getIndustry(a.industry);
  const visual = ["salon", "restaurant", "cafe", "wedding", "photography",
    "hotel", "boutique", "construction", "realestate", "gym", "jewellery",
  ].includes(a.industry);
  const slugs = requestedPages(b) ?? ["home", "about", "services", "contact"];
  const ordered = [...new Set([
    ...(slugs.includes("home") ? ["home"] : []),
    ...slugs.filter((s) => s !== "home" && s !== "contact"),
    ...(slugs.includes("contact") ? ["contact"] : []),
  ])];
  const subjectLabel = a.subject ?? ind.label;
  const pages: PlannedPage[] = ordered.map((slug) => {
    const def = PAGE_DEFS[slug] ?? { title: slug.replace(/\b\w/g, (c) => c.toUpperCase()), purpose: "Custom page" };
    return {
      slug, title: def.title, purpose: def.purpose,
      sections: sectionPlan(slug, visual, Boolean(opts.hasTestimonials), spec, businessName)
        .map((sec) => slug === "services" && sec.type === "services" && spec.menuCategories.length
          ? { ...sec, heading: "Our menu",
              purpose: `Categories: ${spec.menuCategories.map((c) => c.name).join(", ")} with items and prices` }
          : slug === "contact" && sec.type === "contact" && spec.locationHours
            ? { ...sec, heading: "Location & hours" }
            : sec),
      seoTitle: slug === "home"
        ? draft.meta.seoTitle
        : `${def.title} — ${businessName}${a.location ? ` in ${a.location}` : ""}`,
      seoDescription: slug === "home"
        ? draft.meta.seoDescription
        : `${def.title} at ${businessName}: ${subjectLabel}${a.location ? ` in ${a.location}` : ""}. Clear pricing, easy enquiry, work we stand behind.`,
    };
  });
  const assumptions: string[] = [];
  if (spec.placeholders.some((x) => /name|shop|business/i.test(x)) && !spec.businessName) {
    assumptions.push(`Brief had a shop-name slot — using the workspace name "${businessName}" until you confirm the shop name.`);
  } else if (!spec.businessName && !b.businessName && !b.fallbackName && !a.businessNameHint) {
    assumptions.push("Business name not given — using a placeholder name to replace.");
  }
  if (spec.placeholders.some((x) => /city|location|town/i.test(x)) && !spec.city) {
    assumptions.push("Brief had a city slot — copy stays location-neutral until you confirm the city.");
  } else if (!a.location) {
    assumptions.push("Location not given — copy stays location-neutral until you add it.");
  }
  if (spec.palette.length)
    assumptions.push(`Palette from brief: ${spec.palette.map((c) => `${c.name} ${c.hex}`).join(", ")}.`);
  if (spec.fonts.heading || spec.fonts.body)
    assumptions.push(`Typography from brief: ${spec.fonts.heading ?? "default"} headings, ${spec.fonts.body ?? "default"} body.`);
  if (spec.vibe) assumptions.push(`Vibe from brief (first option): ${spec.vibe}.`);
  if (spec.taglineWasPlaceholder && spec.tagline)
    assumptions.push(`Tagline was a bracket slot — generated: "${spec.tagline}"`);
  if (spec.locationHours && !spec.hours)
    assumptions.push("Opening hours not given — showing daily 8:00 AM – 10:00 PM; confirm your real hours.");
  if (a.goal === null && !answers.goal) {
    assumptions.push(`Primary visitor action assumed: ${draft.meta.goal} (industry default).`);
  }
  assumptions.push("Catalogue services/prices are starting points — confirm your real prices before publishing.");
  if (!opts.hasTestimonials) {
    assumptions.push(spec.reviews
      ? "Reviews section uses clearly sample-labelled reviews until real customer reviews exist — replace before publishing."
      : "No testimonials section until real customer reviews exist (samples are never published as real).");
  }
  assumptions.push("Photos are placed only after load verification; without verified photos the site is text-led with no gallery.");
  if (spec.galleryCount) {
    assumptions.push(
      `Gallery: brief asked for ${spec.galleryCount.min}–${spec.galleryCount.max} photos; ` +
      `image search expands sub-topic queries (space, drinks, people, menu) ` +
      `to reach that count with verified relevant photos, and the build ` +
      `reports honestly if fewer are found.`);
  }
  if (!spec.address && (spec.locationHours || spec.sections.some(
      (x) => x.type === "contact" || x.type === "contact-newsletter"))) {
    assumptions.push(
      "Street address not in the brief — the location section uses your " +
      "workspace address if set, otherwise a clearly editable address " +
      "placeholder to replace before publishing.");
  }
  const basePalette = PAGE_THEMES[draft.theme];
  const palette = spec.palette.length ? {
    ...basePalette,
    bg: spec.design.bg ?? basePalette.bg,
    surface: spec.design.bg ?? basePalette.surface,
    text: spec.design.text ?? basePalette.text,
    primary: spec.design.brand ?? basePalette.primary,
    accent: spec.palette.find((c) => c.role === "accent")?.hex ?? basePalette.accent,
  } : basePalette;
  return {
    prompt: b.prompt, seed, businessName, industry: a.industry,
    subject: spec.businessType ?? a.subject,
    goal: draft.meta.goal, tone: spec.vibe ?? draft.meta.tone,
    location: spec.city ?? draft.meta.location,
    audience: a.audience, theme: draft.theme,
    brand: { name: businessName, palette,
      headingFont: draft.design.headingFont, bodyFont: draft.design.bodyFont,
      radius: draft.design.radius },
    design: draft.design, pages,
    navLinks: pages.map((p) => ({ label: p.title, href: `/${p.slug}`, slug: p.slug })),
    imageQuery: a.imageQuery, assumptions,
    questions: guidedQuestions(b.prompt), answers,
    ...(spec.explicit ? { briefSpec: spec, tagline: spec.tagline } : {}),
  };
}

/* ---------------- build ---------------- */

const cloneBlock = (b: PageBlock): PageBlock =>
  JSON.parse(JSON.stringify(b)) as PageBlock;

/**
 * Build the planned site. Pages are composed from the deterministic
 * draft engine's content (coherent copy, real catalogue) but with a
 * distinct structure per page purpose — not one long column copied
 * four times (§32.4). Runs validateSite() and returns the report.
 */
export function generateSiteFromPlan(
  plan: SitePlan, ctx: SiteContext = {},
): GeneratedSite {
  const spec = plan.briefSpec ?? extractBriefSpec(plan.prompt);
  const draft = generateGuidedPage(plan.prompt, plan.businessName, plan.answers,
    { ...ctx, orgName: ctx.orgName ?? plan.businessName },
    { seed: ctx.seed ?? plan.seed });
  const byType = (type: string) => draft.blocks.find((b) => b.type === type);
  const subjectLabel = plan.subject ?? getIndustry(plan.industry).label;
  const altFor = (what: string) =>
    `${what} at ${plan.businessName}${plan.location ? ` in ${plan.location}` : ""}`;

  const verified: VerifiedImage[] = (ctx.verifiedImages ?? [])
    .map((i) => typeof i === "string" ? { url: i } : i)
    .filter((i) => /^https:\/\//.test(i.url));
  let imgCursor = 0;
  const nextImage = (): VerifiedImage | undefined => verified[imgCursor++];

  const phone = ctx.phone || String(byType("contact")?.phone ?? "");
  const formBlock = (): PageBlock => {
    const form = byType("form");
    return form ? { ...cloneBlock(form), id: blockId(),
        // The home contact+newsletter form is not every page's enquiry
        // form: contact specifics stay on the contact section.
        ...(spec.explicit ? { heading: "Send an enquiry",
          sub: `Tell ${plan.businessName} what you need and we will reply within working hours.`,
          purpose: "enquiry", showForm: false, newsletter: false,
          address: undefined, mapQuery: undefined, hours: undefined,
          addressPlaceholder: undefined } : {}),
        formSlug: ctx.formSlug ?? String(form.formSlug ?? ""),
        bound: true, binding: ctx.formSlug ? "form" : "inline-enquiry" }
      : { id: blockId(), type: "form", heading: "Send an enquiry",
          formSlug: ctx.formSlug ?? "", bound: true, binding: "inline-enquiry",
          fields: [
            { id: "name", key: "name", label: "Your name", type: "name", required: true },
            { id: "phone", key: "phone", label: "Phone / WhatsApp", type: "phone", required: true },
            { id: "message", key: "message", label: "What do you need?", type: "textarea", required: false }] };
  };
  const footerBlock = (): PageBlock => ({
    id: blockId(), type: "footer",
    text: `© ${plan.businessName}${plan.location ? ` · ${plan.location}` : ""}${spec.social.length ? ` · Follow us on ${spec.social.join(" & ")}` : ""}`,
    ...(spec.social.length
      ? { social: spec.social, socialLinks: spec.social.map((label) => ({ label })) }
      : {}),
    navLinks: plan.navLinks,
  });
  const ctaBlock = (): PageBlock => {
    const cta = byType("cta");
    return cta ? { ...cloneBlock(cta), id: blockId() }
      : { id: blockId(), type: "cta", heading: "Ready when you are",
          sub: `Tell ${plan.businessName} what you need and we will confirm price and next steps before you commit.`,
          cta: "Send an enquiry", ctaHref: "#enquire", align: "center", bg: "accent",
          buttons: [{ id: "btn-primary", label: "Send an enquiry", href: "#enquire", kind: "primary" }] };
  };
  const heroBlock = (
    heading: string, sub: string,
    opts: { image?: VerifiedImage; eyebrow?: string; home?: boolean } = {},
  ): PageBlock => {
    const draftHero = byType("hero");
    const specButtons = opts.home && Array.isArray(draftHero?.buttons)
      ? draftHero.buttons as { id: string; label: string; href: string; kind: string }[]
      : null;
    const cta = specButtons?.[0]?.label ??
      (spec.explicit ? "Send an enquiry" : String(draftHero?.cta ?? "Send an enquiry"));
    const draftLayout = String(draftHero?.layout ?? draft.meta.layout);
    const layout = !opts.image ? "center"
      : draftLayout === "grid" && verified.length < 4 ? "split"
      : ["center", "left", "split", "banner", "minimal", "grid"]
          .includes(draftLayout) ? draftLayout : "split";
    return { id: blockId(), type: "hero", heading, sub, cta,
      ...(opts.home && spec.tagline ? { tagline: spec.tagline } : {}),
      ctaHref: specButtons?.[0]?.href ?? "#enquire",
      buttons: specButtons?.length ? specButtons
        : [{ id: "btn-primary", label: cta, href: "#enquire", kind: "primary" }],
      layout, align: layout === "split" || layout === "left" || layout === "minimal"
        ? "left" : "center",
      eyebrow: opts.eyebrow,
      navLinks: plan.navLinks,
      ...(layout === "grid" && opts.image
        ? { images: verified.slice(0, 4).map((i) => i.url) } : {}),
      ...(opts.image ? { image: opts.image.url,
        imageAlt: opts.image.alt || altFor(subjectLabel),
        ...(opts.image.credit ? { imageCredit: opts.image.credit } : {}) } : {}) };
  };
  const galleryBlock = (images: VerifiedImage[]): PageBlock | null =>
    images.length >= 2 ? { id: blockId(), type: "gallery",
      heading: spec.gallery ? "Gallery" : "See our work",
      variant: String(byType("gallery")?.variant ?? "grid"),
      images: images.map((i) => i.url),
      alts: images.map((i, n) => i.alt || `${altFor(subjectLabel)} — photo ${n + 1}`),
      credits: images.map((i) => i.credit ?? "").filter(Boolean) } : null;
  const testimonialsBlock = (): PageBlock | null => {
    const real = ctx.testimonials?.filter((t) => t.quote && t.name) ?? [];
    // Brief asked for reviews: real ones win; otherwise the draft's
    // clearly sample-labelled block (never passed off as real).
    if (!real.length && !ctx.hasTestimonials && !spec.reviews) return null;
    if (real.length) {
      return { id: blockId(), type: "testimonials",
        heading: "Loved by our customers", variant: "cards",
        items: real.slice(0, 6).map((t) => ({ ...t, rating: 5 })) };
    }
    const draftT = byType("testimonials");
    return draftT ? { ...cloneBlock(draftT), id: blockId() } : null;
  };
  const faqBlock = (heading: string, offset = 0): PageBlock | null => {
    const faq = byType("faq");
    if (!faq || !Array.isArray(faq.items) || !faq.items.length) {
      // Brief-ordered home has no FAQ block; other pages still get
      // the industry FAQ the plan promised.
      const items = getIndustry(plan.industry).faqs.slice(0, 4)
        .map(([q, a]) => ({ q, a }));
      return items.length
        ? { id: blockId(), type: "faq", heading, variant: "accordion", items }
        : null;
    }
    const items = faq.items as unknown[];
    const rotated = [...items.slice(offset), ...items.slice(0, offset)];
    return { ...cloneBlock(faq), id: blockId(), heading,
      items: rotated.slice(0, Math.min(4, items.length)) };
  };
  const servicesBlock = (heading: string): PageBlock | null => {
    const services = byType("services");
    return services ? { ...cloneBlock(services), id: blockId(), heading } : null;
  };
  const pricingBlock = (heading: string): PageBlock | null => {
    const services = byType("services");
    const items = (Array.isArray(services?.items) ? services.items : [])
      .map((i) => i as Record<string, unknown>)
      .filter((i) => Number(i.price) > 0)
      // Price list only — repeating service descriptions here is the
      // duplicate-filler pattern §32.4 bans.
      .map((i) => ({ name: String(i.name ?? ""), price: Number(i.price), desc: "",
        features: [],
        ...(Array.isArray(i.dietary) ? { dietary: i.dietary } : {}) }));
    return items.length ? { id: blockId(), type: "pricing", heading,
      variant: "list", items } : null;
  };
  const contactBlock = (): PageBlock | null => {
    const contact = byType("contact");
    const address = ctx.address || String(contact?.address ?? "") ||
      `Add your street address here${plan.location ? `, ${plan.location}` : ""} (edit me)`;
    const addressIsPlaceholder = !ctx.address &&
      (contact?.addressPlaceholder === true || !String(contact?.address ?? ""));
    const block: PageBlock = { id: blockId(), type: "contact",
      heading: spec.locationHours ? "Location & hours" : "Visit or talk to us",
      phone, email: ctx.email || String(contact?.email ?? ""),
      address, location: plan.location ?? "",
      hours: String(contact?.hours ?? "") ||
        spec.hours || "Open daily · 8:00 AM – 10:00 PM",
      mapQuery: ctx.address
        ? `${plan.businessName}, ${ctx.address}`
        : String(contact?.mapQuery ?? "") ||
          [plan.businessName, plan.location].filter(Boolean).join(", "),
      showForm: contact?.showForm === true || spec.newsletter,
      newsletter: contact?.newsletter === true || spec.newsletter,
      ...(addressIsPlaceholder ? { addressPlaceholder: true } : {}) };
    return block;
  };
  const whatsappBlock = (): PageBlock | null => phone
    ? { id: blockId(), type: "whatsapp", heading: "Chat on WhatsApp", phone }
    : null;

  const draftHero = byType("hero");
  const homeHeading = String(draftHero?.heading ?? plan.businessName);
  const homeSub = String(draftHero?.sub ?? "");
  const aboutDraft = byType("about");

  const buildPage = (planned: PlannedPage): GeneratedSitePage => {
    const blocks: PageBlock[] = [];
    const add = (b: PageBlock | null) => { if (b) blocks.push(b); };
    switch (planned.slug) {
      case "home": {
        if (spec.explicit && spec.sections.length >= 3) {
          // Built home = the brief's ordered sections, composed by the
          // draft engine, with verified photos substituted and the
          // gallery omitted until relevant verified photos exist.
          for (const sec of spec.sections) {
            switch (sec.type) {
              case "hero":
                add(heroBlock(homeHeading, homeSub, { image: nextImage(), home: true,
                  eyebrow: typeof draftHero?.eyebrow === "string" ? draftHero.eyebrow : undefined }));
                break;
              case "about": {
                if (aboutDraft) {
                  const img = nextImage();
                  add({ ...cloneBlock(aboutDraft), id: blockId(),
                    ...(img ? { image: img.url, imageAlt: img.alt || altFor(subjectLabel),
                        ...(img.credit ? { imageCredit: img.credit } : {}) }
                      : { image: undefined, imageAlt: undefined }) });
                }
                break;
              }
              case "menu":
                add(servicesBlock(spec.menuCategories.length ? "Our menu" : "What we offer"));
                break;
              case "gallery": {
                // Brief asked for a grid of 6 to 8 photos: place up
                // to the requested max from the verified pool (hero
                // and about already took theirs), not a fixed 4.
                const want = spec.galleryCount?.max ?? 4;
                const picks = verified.slice(imgCursor, imgCursor + want);
                imgCursor += picks.length;
                add(galleryBlock(picks));
                break;
              }
              case "testimonials": add(testimonialsBlock()); break;
              case "location": add(contactBlock()); break;
              case "contact": add(contactBlock()); break;
              case "newsletter":
              case "contact-newsletter": {
                const form = byType("form");
                add(form ? { ...cloneBlock(form), id: blockId(),
                    formSlug: ctx.formSlug ?? String(form.formSlug ?? ""),
                    bound: true, binding: ctx.formSlug ? "form" : "inline-enquiry" }
                  : formBlock());
                break;
              }
              case "faq": add(faqBlock(sec.heading)); break;
              case "pricing": add(pricingBlock(sec.heading)); break;
              case "products": {
                const products = byType("products");
                if (products) add({ ...cloneBlock(products), id: blockId() });
                break;
              }
              case "form": add(formBlock()); break;
              case "cta": add(ctaBlock()); break;
              case "footer": break; // appended below, always last
              default: break;
            }
          }
          if (!blocks.some((b) => b.type === "hero"))
            blocks.unshift(heroBlock(homeHeading, homeSub, { home: true }));
          break;
        }
        add(heroBlock(homeHeading, homeSub, { image: nextImage(), home: true,
          eyebrow: typeof draftHero?.eyebrow === "string" ? draftHero.eyebrow : undefined }));
        add(servicesBlock("What we offer"));
        const galleryWant = spec.galleryCount?.max ?? 4;
        add(galleryBlock(verified.slice(imgCursor, imgCursor + galleryWant)));
        imgCursor += Math.min(galleryWant, Math.max(0, verified.length - imgCursor));
        add(testimonialsBlock());
        add(faqBlock("Questions, answered"));
        add(ctaBlock());
        add(formBlock());
        break;
      }
      case "about": {
        add(heroBlock(`About ${plan.businessName}`,
          `${subjectLabel}${plan.location ? ` in ${plan.location}` : ""} — the people, the promise, and why customers come back.`));
        if (aboutDraft) {
          const img = nextImage();
          add({ ...cloneBlock(aboutDraft), id: blockId(),
            heading: "Why customers choose us",
            ...(img ? { image: img.url, imageAlt: img.alt || altFor(subjectLabel),
                ...(img.credit ? { imageCredit: img.credit } : {}) }
              : { image: undefined, imageAlt: undefined }) });
        }
        add(faqBlock("Good to know", 2));
        add(ctaBlock());
        add(formBlock());
        break;
      }
      case "services": {
        add(heroBlock(`${subjectLabel} — services & pricing`,
          `Everything ${plan.businessName} offers, with clear prices. Enquire and we confirm your slot and quote before you commit.`));
        add(servicesBlock(spec.menuCategories.length ? "Our menu" : "What we offer"));
        add(pricingBlock("Price list"));
        add(formBlock());
        break;
      }
      case "pricing": {
        add(heroBlock(`Pricing at ${plan.businessName}`,
          "Transparent prices, confirmed before we begin — no hidden charges later."));
        add(pricingBlock("Price list"));
        add(faqBlock("Pricing questions", 1));
        add(formBlock());
        break;
      }
      case "gallery": {
        add(heroBlock(`Our work at ${plan.businessName}`,
          `Recent ${subjectLabel} work — real photos, updated as we shoot.`));
        add(galleryBlock(verified.slice(imgCursor)));
        imgCursor = verified.length;
        add(ctaBlock());
        add(formBlock());
        break;
      }
      case "testimonials": {
        add(heroBlock(`Customer reviews for ${plan.businessName}`,
          "What real customers say after working with us."));
        add(testimonialsBlock());
        add(ctaBlock());
        add(formBlock());
        break;
      }
      case "faq": {
        add(heroBlock(`Questions about ${subjectLabel}, answered`,
          "The things customers ask us most — anything else, send an enquiry."));
        add(faqBlock("FAQs"));
        add(formBlock());
        break;
      }
      case "contact": {
        add(heroBlock(`Contact ${plan.businessName}`,
          "Call, WhatsApp or send the form — we respond within working hours."));
        add(contactBlock());
        add(formBlock());
        add(whatsappBlock());
        break;
      }
      default: {
        add(heroBlock(`${planned.title} — ${plan.businessName}`,
          `${planned.purpose}.`));
        if (aboutDraft) {
          add({ ...cloneBlock(aboutDraft), id: blockId(), heading: planned.title,
            image: undefined, imageAlt: undefined });
        }
        add(ctaBlock());
        add(formBlock());
      }
    }
    add(footerBlock());
    // Drop undefined-valued keys (jsonb cleanliness).
    for (const b of blocks) {
      for (const k of Object.keys(b)) if (b[k] === undefined) delete b[k];
    }
    return { slug: planned.slug, title: planned.title, blocks,
      theme: plan.theme, design: plan.design,
      seoTitle: planned.seoTitle, seoDescription: planned.seoDescription,
      navLinks: plan.navLinks };
  };

  const pages = plan.pages.map(buildPage);
  const assumptions = [...plan.assumptions];
  if (!verified.length) {
    assumptions.push("No verified photos yet — heroes are text-led and the gallery is omitted until photos are verified/uploaded.");
  }
  // Gallery count vs brief: never silently place 4 when 6-8 were
  // asked for (or omit the gallery without saying why).
  if (spec.galleryCount) {
    const home = pages.find((pg) => pg.slug === "home") ?? pages[0];
    const gallery = home?.blocks.find((b) => b.type === "gallery");
    const placed = Array.isArray(gallery?.images) ? gallery.images.length : 0;
    if (placed < spec.galleryCount.min) {
      assumptions.push(
        `Gallery: brief asked for ${spec.galleryCount.min}–${spec.galleryCount.max} photos; ` +
        (placed
          ? `${placed} verified relevant photos are placed. `
          : `the gallery is omitted because fewer than 2 verified relevant photos were available. `) +
        `Upload more photos to reach ${spec.galleryCount.min}.`);
    }
  }
  if (spec.reviews && !ctx.testimonials?.length && !ctx.hasTestimonials) {
    assumptions.push("Reviews are sample-labelled — replace with real customer reviews before publishing.");
  }
  const homeContact = pages[0]?.blocks.find((b) => b.type === "contact");
  if (homeContact?.addressPlaceholder === true) {
    assumptions.push(
      "Street address is an editable placeholder in the location section — " +
      "replace it with the real address before publishing.");
  }
  if (!phone) {
    assumptions.push(
      "No phone number yet — add it so the location/contact section can " +
      "show call and WhatsApp actions; the enquiry form still captures leads.");
  }
  const serviceNames = (Array.isArray(byType("services")?.items)
    ? byType("services")!.items as Record<string, unknown>[] : [])
    .map((i) => String(i.name ?? ""));
  const validation = validateSite(pages, {
    businessName: plan.businessName, industry: plan.industry,
    subject: plan.subject, keywords: industryKeywords(plan.industry),
    serviceNames,
    ...(spec.galleryCount ? { galleryCount: spec.galleryCount } : {}),
  });
  return { businessName: plan.businessName, theme: plan.theme,
    design: plan.design, brand: plan.brand, navLinks: plan.navLinks,
    pages, assumptions, validation };
}

/**
 * Build with live, licence-safe, load-verified photos (images.ts).
 * SERVER ONLY (network). Falls back to the text-led site when search
 * finds nothing verifiable — never placeholder tiles.
 */
export async function generateSiteWithLiveImages(
  plan: SitePlan, ctx: SiteContext = {}, opts: ImageSearchOptions = {},
): Promise<GeneratedSite> {
  if (ctx.verifiedImages?.length) return generateSiteFromPlan(plan, ctx);
  // No subject/industry: skip live search, stay curated/text-led.
  if (!plan.subject && plan.industry === "generic")
    return generateSiteFromPlan(plan, ctx);
  // Hero + about take photos first; a brief asking for a 6-8 photo
  // gallery needs that many more verified images than the default.
  // One query rarely yields that many relevant verified photos, so
  // expand per sub-topic from the brief (space/drinks/baristas/menu).
  const galleryMax = plan.briefSpec?.galleryCount?.max ?? 0;
  const queries = gallerySubtopicQueries(plan.imageQuery, {
    industry: plan.industry, subject: plan.subject,
    topics: plan.briefSpec?.galleryTopics,
    menuCategories: plan.briefSpec?.menuCategories.map((c) => c.name),
  });
  const live = await searchLiveImagesExpanded(queries,
    { count: Math.max(6, galleryMax + 2), ...opts });
  return generateSiteFromPlan(plan, {
    ...ctx,
    verifiedImages: live.map((i) => ({ url: i.url, alt: i.title || undefined,
      credit: i.attribution })),
  });
}
