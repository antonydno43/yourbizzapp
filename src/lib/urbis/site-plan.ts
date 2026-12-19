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
 * (§32.4). They appear only when ctx.testimonials / hasTestimonials
 * says real reviews exist.
 */
import {
  analyzePrompt, blockId, generateGuidedPage, guidedQuestions,
  PAGE_THEMES, type GuidedAnswers, type GuidedQuestion, type PageBlock,
  type PageDesign, type PageTheme, type WorkspaceContext,
} from "./generate.ts";
import { getIndustry, industryKeywords } from "./knowledge.ts";
import { validateSite, type SiteIssue } from "./validate-site.ts";
import { searchLiveImages, type ImageSearchOptions } from "./images.ts";

export interface SiteBrief {
  prompt: string;
  businessName?: string;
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
    palette: (typeof PAGE_THEMES)[PageTheme];
    headingFont?: string;
    bodyFont?: string;
    radius?: number;
  };
  design: PageDesign;
  /** Sitemap in nav order. */
  pages: PlannedPage[];
  navLinks: { label: string; href: string; slug: string }[];
  imageQuery: string;
  /** Sensible defaults taken where the brief was silent (§31). */
  assumptions: string[];
  /** Only-the-missing-slots questions for the refine step (§18.2). */
  questions: GuidedQuestion[];
  answers: GuidedAnswers;
}

export interface VerifiedImage { url: string; alt?: string; credit?: string }
export interface SiteContext extends Omit<WorkspaceContext, "orgName"> {
  orgName?: string;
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
  const list = t.match(/\b(?:include|includes|including|pages?|sections?)\s*[:\-]?\s*([^.;]+)/);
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

function sectionPlan(slug: string, visual: boolean, hasReviews: boolean): PlannedSection[] {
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
  const a = analyzePrompt(b.prompt, b.businessName ?? "");
  const businessName = (b.businessName ?? "").trim() || a.businessNameHint || "My Business";
  // Theme/design/goal come from the same deterministic engine that
  // will build the pages, so plan and build never disagree.
  const draft = generateGuidedPage(b.prompt, businessName, answers);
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
      sections: sectionPlan(slug, visual, Boolean(opts.hasTestimonials)),
      seoTitle: slug === "home"
        ? draft.meta.seoTitle
        : `${def.title} — ${businessName}${a.location ? ` in ${a.location}` : ""}`,
      seoDescription: slug === "home"
        ? draft.meta.seoDescription
        : `${def.title} at ${businessName}: ${subjectLabel}${a.location ? ` in ${a.location}` : ""}. Clear pricing, easy enquiry, work we stand behind.`,
    };
  });
  const assumptions: string[] = [];
  if (!b.businessName && !a.businessNameHint) {
    assumptions.push("Business name not given — using a placeholder name to replace.");
  }
  if (!a.location) assumptions.push("Location not given — copy stays location-neutral until you add it.");
  if (a.goal === null && !answers.goal) {
    assumptions.push(`Primary visitor action assumed: ${draft.meta.goal} (industry default).`);
  }
  assumptions.push("Catalogue services/prices are starting points — confirm your real prices before publishing.");
  if (!opts.hasTestimonials) {
    assumptions.push("No testimonials section until real customer reviews exist (samples are never published as real).");
  }
  assumptions.push("Photos are placed only after load verification; without verified photos the site is text-led with no gallery.");
  return {
    prompt: b.prompt, businessName, industry: a.industry, subject: a.subject,
    goal: draft.meta.goal, tone: draft.meta.tone, location: draft.meta.location,
    audience: a.audience, theme: draft.theme,
    brand: { name: businessName, palette: PAGE_THEMES[draft.theme],
      headingFont: draft.design.headingFont, bodyFont: draft.design.bodyFont,
      radius: draft.design.radius },
    design: draft.design, pages,
    navLinks: pages.map((p) => ({ label: p.title, href: `/${p.slug}`, slug: p.slug })),
    imageQuery: a.imageQuery, assumptions,
    questions: guidedQuestions(b.prompt), answers,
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
  const draft = generateGuidedPage(plan.prompt, plan.businessName, plan.answers,
    { ...ctx, orgName: ctx.orgName ?? plan.businessName });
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
    text: `© ${plan.businessName}${plan.location ? ` · ${plan.location}` : ""}`,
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
    heading: string, sub: string, opts: { image?: VerifiedImage; eyebrow?: string } = {},
  ): PageBlock => {
    const draftHero = byType("hero");
    const cta = String(draftHero?.cta ?? "Send an enquiry");
    const layout = opts.image
      ? (draft.meta.layout === "banner" ? "banner" : "split")
      : "center";
    return { id: blockId(), type: "hero", heading, sub, cta,
      ctaHref: "#enquire",
      buttons: [{ id: "btn-primary", label: cta, href: "#enquire", kind: "primary" }],
      layout, align: layout === "split" ? "left" : "center",
      eyebrow: opts.eyebrow,
      navLinks: plan.navLinks,
      ...(opts.image ? { image: opts.image.url,
        imageAlt: opts.image.alt || altFor(subjectLabel),
        ...(opts.image.credit ? { imageCredit: opts.image.credit } : {}) } : {}) };
  };
  const galleryBlock = (images: VerifiedImage[]): PageBlock | null =>
    images.length >= 2 ? { id: blockId(), type: "gallery",
      heading: "See our work", variant: "grid",
      images: images.map((i) => i.url),
      alts: images.map((i, n) => i.alt || `${altFor(subjectLabel)} — photo ${n + 1}`),
      credits: images.map((i) => i.credit ?? "").filter(Boolean) } : null;
  const testimonialsBlock = (): PageBlock | null => {
    const real = ctx.testimonials?.filter((t) => t.quote && t.name) ?? [];
    if (!real.length && !ctx.hasTestimonials) return null;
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
    if (!faq || !Array.isArray(faq.items) || !faq.items.length) return null;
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
      .map((i) => ({ name: String(i.name ?? ""), price: Number(i.price), desc: "", features: [] }));
    return items.length ? { id: blockId(), type: "pricing", heading,
      variant: "list", items } : null;
  };
  const contactBlock = (): PageBlock | null => {
    const contact = byType("contact");
    const block: PageBlock = { id: blockId(), type: "contact",
      heading: "Visit or talk to us",
      phone, email: ctx.email || String(contact?.email ?? ""),
      address: ctx.address || String(contact?.address ?? ""),
      location: plan.location ?? "" };
    return block.phone || block.email || block.address ? block : null;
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
        add(heroBlock(homeHeading, homeSub, { image: nextImage(),
          eyebrow: typeof draftHero?.eyebrow === "string" ? draftHero.eyebrow : undefined }));
        add(servicesBlock("What we offer"));
        add(galleryBlock(verified.slice(imgCursor, imgCursor + 4)));
        imgCursor += Math.min(4, Math.max(0, verified.length - imgCursor));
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
        add(servicesBlock("What we offer"));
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
  if (!phone && !ctx.email && !ctx.address) {
    assumptions.push("No phone/email/address yet — contact details section omitted until added; enquiry form still captures leads.");
  }
  const serviceNames = (Array.isArray(byType("services")?.items)
    ? byType("services")!.items as Record<string, unknown>[] : [])
    .map((i) => String(i.name ?? ""));
  const validation = validateSite(pages, {
    businessName: plan.businessName, industry: plan.industry,
    subject: plan.subject, keywords: industryKeywords(plan.industry),
    serviceNames,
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
  const live = await searchLiveImages(plan.imageQuery, { count: 6, ...opts });
  return generateSiteFromPlan(plan, {
    ...ctx,
    verifiedImages: live.map((i) => ({ url: i.url, alt: i.title || undefined,
      credit: i.attribution })),
  });
}
