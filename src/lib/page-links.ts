/**
 * Page-to-page linking — one resolver for every public-page link:
 * site nav, hero/CTA buttons, secondary buttons, footer nav.
 *
 * Stored link values (block JSON, no schema change) may be:
 *   page:<slug> | /<slug> | <slug> | /p/<org>/<slug>  another page of
 *                                                     this workspace's site
 *   form:<slug> | /f/<slug>                           a published form
 *   action:order|reserve|support|enquiry|menu|…       an on-page app
 *                                                     section anchor
 *   #section-<type> | #enquire | #top                 on-page anchor
 *   https://… | mailto:… | tel:…                      external / contact
 *   whatsapp:<phone> | wa:<phone>                     WhatsApp chat
 * Anything else (javascript:, data:, protocol-relative, bare words
 * that are not a known sibling slug, dead page/form targets when the
 * caller supplies the known sets) resolves to null so renderers drop
 * the link instead of shipping a dead/unsafe href.
 *
 * Preview mode rewrites page links to the sibling's private draft
 * preview (/dashboard/pages/<id>/preview) so multi-page navigation
 * works before publishing; form/action/external links are unchanged.
 */

export type LinkKind =
  | "page" | "form" | "action" | "anchor" | "external" | "whatsapp" | "phone" | "email";

export interface ResolvedLink { href: string; kind: LinkKind; external: boolean }

export interface LinkContext {
  orgSlug: string;
  /** Slugs of pages that exist (public: published; preview: all). When
   *  supplied, page links to unknown slugs are dropped as dead. */
  pageSlugs?: ReadonlySet<string> | readonly string[];
  /** Slugs of active forms; when supplied, unknown forms drop. */
  formSlugs?: ReadonlySet<string> | readonly string[];
  /** Block types present on the current page; action/section links to
   *  a missing section drop (no nav promise to nothing). */
  blockTypes?: ReadonlySet<string> | readonly string[];
  mode?: "public" | "preview";
  /** Preview only: page slug -> page id, for draft-preview hrefs. */
  previewIdBySlug?: Readonly<Record<string, string>>;
  currentSlug?: string;
}

/** App actions a button can trigger on the same page (section anchors). */
export const PAGE_ACTIONS: Record<string, { blockType: string; label: string }> = {
  order: { blockType: "order", label: "Order online section" },
  reserve: { blockType: "reservation", label: "Reserve / booking section" },
  reservation: { blockType: "reservation", label: "Reserve / booking section" },
  support: { blockType: "support", label: "Support section" },
  enquiry: { blockType: "enquiry", label: "Enquiry section" },
  enquire: { blockType: "enquiry", label: "Enquiry section" },
  menu: { blockType: "live-menu", label: "Menu section" },
  catering: { blockType: "catering", label: "Catering section" },
  newsletter: { blockType: "newsletter", label: "Newsletter section" },
  reviews: { blockType: "reviews-submit", label: "Leave-a-review section" },
  contact: { blockType: "contact", label: "Contact section" },
  location: { blockType: "location", label: "Location section" },
};

const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;
const asSet = (v?: ReadonlySet<string> | readonly string[]) =>
  v == null ? null : v instanceof Set ? v : new Set(v);

function pageHref(slug: string, ctx: LinkContext): ResolvedLink | null {
  if (!SLUG.test(slug)) return null;
  const known = asSet(ctx.pageSlugs);
  if (known && !known.has(slug)) return null; // dead sibling link
  if (ctx.mode === "preview") {
    const id = ctx.previewIdBySlug?.[slug];
    // No preview id known: keep the public href rather than guessing.
    if (id) return { href: `/dashboard/pages/${id}/preview`, kind: "page", external: false };
  }
  return { href: `/p/${ctx.orgSlug}/${slug}`, kind: "page", external: false };
}

function formHref(slug: string, ctx: LinkContext): ResolvedLink | null {
  if (!SLUG.test(slug)) return null;
  const known = asSet(ctx.formSlugs);
  if (known && !known.has(slug)) return null;
  return { href: `/f/${slug}`, kind: "form", external: false };
}

function sectionHref(blockType: string, ctx: LinkContext): ResolvedLink | null {
  const present = asSet(ctx.blockTypes);
  // Enquiry has two homes: functional block (#section-enquiry) or the
  // legacy form/contact form (#enquire). Accept either.
  if (blockType === "enquiry" && present && !present.has("enquiry")) {
    return present.has("form") || present.has("contact")
      ? { href: "#enquire", kind: "action", external: false } : null;
  }
  if (present && !present.has(blockType)) return null;
  return { href: `#section-${blockType}`, kind: "action", external: false };
}

export function resolvePageLink(
  raw: unknown, ctx: LinkContext,
): ResolvedLink | null {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return null;

  const prefixed = value.match(/^(page|form|action|whatsapp|wa):(.+)$/i);
  if (prefixed) {
    const [, kind, rest] = prefixed;
    const target = rest.trim();
    switch (kind.toLowerCase()) {
      case "page": return pageHref(target.replace(/^\//, ""), ctx);
      case "form": return formHref(target.replace(/^\//, ""), ctx);
      case "action": {
        const action = PAGE_ACTIONS[target.toLowerCase()];
        return action ? sectionHref(action.blockType, ctx) : null;
      }
      default: { // whatsapp / wa
        const digits = target.replace(/\D/g, "");
        return digits.length >= 7 && digits.length <= 15
          ? { href: `https://wa.me/${digits}`, kind: "whatsapp", external: true }
          : null;
      }
    }
  }

  if (value.startsWith("#")) {
    if (!/^#[a-z0-9][a-z0-9-]*$/i.test(value)) return null;
    if (value === "#top" || value === "#enquire") {
      if (value === "#enquire") {
        const present = asSet(ctx.blockTypes);
        if (present && !present.has("form") && !present.has("contact") &&
            !present.has("enquiry")) return null;
        if (present?.has("enquiry") && !present.has("form") && !present.has("contact"))
          return { href: "#section-enquiry", kind: "anchor", external: false };
      }
      return { href: value, kind: "anchor", external: false };
    }
    const section = value.match(/^#section-([a-z0-9-]+)$/);
    if (section) {
      const present = asSet(ctx.blockTypes);
      if (present && !present.has(section[1])) return null;
      return { href: value, kind: "anchor", external: false };
    }
    return { href: value, kind: "anchor", external: false };
  }

  if (/^https:\/\//i.test(value) || /^www\./i.test(value)) {
    const href = /^www\./i.test(value) ? `https://${value}` : value;
    // Reject whitespace/quotes/control chars and credential-bearing
    // or hostless URLs instead of shipping them as hrefs.
    if (/[\s"'<>\\\u0000-\u001f]/.test(href)) return null;
    try {
      const u = new URL(href);
      if (u.protocol !== "https:" || !u.hostname.includes(".") ||
          u.username || u.password) return null;
    } catch { return null; }
    return { href, kind: "external", external: true };
  }
  if (/^mailto:[^@\s]+@[^@\s]+\.[^@\s]+$/i.test(value))
    return { href: value, kind: "email", external: false };
  if (/^tel:\+?[\d\s-]{7,}$/i.test(value))
    return { href: `tel:${value.slice(4).replace(/[^\d+]/g, "")}`, kind: "phone", external: false };

  // Already-public paths for THIS workspace / forms.
  const publicPage = value.match(/^\/p\/([^/]+)\/([a-z0-9-]+)\/?$/);
  if (publicPage)
    return publicPage[1] === ctx.orgSlug ? pageHref(publicPage[2], ctx) : null;
  const publicForm = value.match(/^\/f\/([a-z0-9-]+)\/?$/);
  if (publicForm) return formHref(publicForm[1], ctx);

  // Site-relative page slug: "/menu" (multi-page site nav convention)
  // or a bare slug that is a known sibling. A bare word that is not a
  // known page is NOT guessed into a link.
  if (value.startsWith("/") && !value.startsWith("//"))
    return pageHref(value.slice(1).replace(/\/$/, ""), ctx);
  if (SLUG.test(value)) {
    const known = asSet(ctx.pageSlugs);
    return known?.has(value) ? pageHref(value, ctx) : null;
  }
  return null;
}

/** First resolvable of several stored fields (href/url/link/slug). */
export function resolveStoredLink(
  entry: Record<string, unknown>, ctx: LinkContext,
): ResolvedLink | null {
  for (const key of ["href", "url", "link", "ctaHref"]) {
    const resolved = resolvePageLink(entry[key], ctx);
    if (resolved) return resolved;
  }
  const slug = typeof entry.slug === "string" ? entry.slug : "";
  return slug ? pageHref(slug, ctx) : null;
}

export interface NavLink { label: string; href: string; current: boolean; kind: LinkKind }

/**
 * Resolve a stored navLinks config exactly in order, dropping dead or
 * duplicate destinations and flagging the current page. Labels are
 * never invented — an entry without a label is dropped.
 */
export function resolveNavLinks(raw: unknown, ctx: LinkContext): NavLink[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: NavLink[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const label = typeof record.label === "string"
      ? record.label.trim().slice(0, 80) : "";
    if (!label) continue;
    const resolved = resolveStoredLink(record, ctx);
    if (!resolved || seen.has(resolved.href)) continue;
    seen.add(resolved.href);
    // Preview hrefs end in /preview, so recover the slug from the
    // preview id map or the stored target, not the href tail.
    const previewSlug = ctx.mode === "preview" && ctx.previewIdBySlug
      ? Object.entries(ctx.previewIdBySlug)
          .find(([, id]) => resolved.href === `/dashboard/pages/${id}/preview`)?.[0]
      : undefined;
    const decoded = decodeLinkTarget(
      typeof record.href === "string" ? record.href
        : typeof record.url === "string" ? record.url : "");
    const slug = typeof record.slug === "string" && record.slug
      ? record.slug
      : previewSlug ?? (decoded.kind === "page" ? decoded.value
        : resolved.kind === "page"
          ? resolved.href.split("/").filter(Boolean).pop() ?? "" : "");
    out.push({
      label, href: resolved.href, kind: resolved.kind,
      current: !!ctx.currentSlug && slug === ctx.currentSlug,
    });
  }
  return out;
}

/** Stored value the editor writes for a picked target. */
export function encodeLinkTarget(
  kind: "page" | "form" | "action" | "url" | "whatsapp" | "phone" | "email" | "none",
  value: string,
): string {
  const v = value.trim();
  if (!v || kind === "none") return "";
  switch (kind) {
    case "page": return `page:${v.replace(/^\//, "")}`;
    case "form": return `form:${v.replace(/^\//, "")}`;
    case "action": return `action:${v}`;
    case "whatsapp": return `whatsapp:${v.replace(/\D/g, "")}`;
    case "phone": return `tel:${v.replace(/[^\d+]/g, "")}`;
    case "email": return `mailto:${v}`;
    case "url": return /^https:\/\//i.test(v) ? v : `https://${v.replace(/^www\./i, "www.")}`;
  }
}

/** Editor: classify a stored value back into picker kind + raw value. */
export function decodeLinkTarget(raw: unknown): {
  kind: "page" | "form" | "action" | "url" | "whatsapp" | "phone" | "email" | "anchor" | "none";
  value: string;
} {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return { kind: "none", value: "" };
  const prefixed = value.match(/^(page|form|action|whatsapp|wa):(.+)$/i);
  if (prefixed) {
    const kind = prefixed[1].toLowerCase();
    return {
      kind: kind === "wa" ? "whatsapp" : kind as "page" | "form" | "action" | "whatsapp",
      value: prefixed[2],
    };
  }
  if (value.startsWith("#")) {
    const section = value.match(/^#section-([a-z0-9-]+)$/);
    const action = section
      ? Object.entries(PAGE_ACTIONS).find(([, a]) => a.blockType === section[1])?.[0]
      : value === "#enquire" ? "enquiry" : undefined;
    return action ? { kind: "action", value: action } : { kind: "anchor", value };
  }
  if (/^tel:/i.test(value)) return { kind: "phone", value: value.slice(4) };
  if (/^mailto:/i.test(value)) return { kind: "email", value: value.slice(7) };
  if (/^https:\/\/wa\.me\/(\d+)/i.test(value))
    return { kind: "whatsapp", value: value.match(/^https:\/\/wa\.me\/(\d+)/i)![1] };
  if (/^https:\/\//i.test(value)) return { kind: "url", value };
  const publicPage = value.match(/^\/p\/[^/]+\/([a-z0-9-]+)\/?$/);
  if (publicPage) return { kind: "page", value: publicPage[1] };
  const publicForm = value.match(/^\/f\/([a-z0-9-]+)\/?$/);
  if (publicForm) return { kind: "form", value: publicForm[1] };
  if (value.startsWith("/") && SLUG.test(value.slice(1)))
    return { kind: "page", value: value.slice(1) };
  if (SLUG.test(value)) return { kind: "page", value };
  return { kind: "url", value };
}

/* ---- site nav vs section nav: both, never either/or ---- */

/** Block types that earn an automatic in-page section link. */
export const SECTION_NAV_LABELS: Record<string, string> = {
  about: "About", services: "Services", pricing: "Pricing", products: "Products",
  gallery: "Gallery", testimonials: "Reviews", reviews: "Reviews",
  faq: "FAQs", contact: "Contact", location: "Location",
  "live-menu": "Menu", order: "Order", reservation: "Reserve",
  enquiry: "Enquire", catering: "Catering", support: "Support",
};

/**
 * Automatic section anchors for a page's blocks, in page order, first
 * block of each type (the one that gets the #section-<type> anchor),
 * labelled by its heading when short. Hidden blocks earn no link.
 */
export function autoSectionNav(
  blocks: readonly Record<string, unknown>[],
): NavLink[] {
  const seen = new Set<string>();
  const out: NavLink[] = [];
  for (const b of blocks) {
    const type = typeof b?.type === "string" ? b.type : "";
    if (!SECTION_NAV_LABELS[type] || seen.has(type) || b.hidden) continue;
    seen.add(type);
    const heading = typeof b.heading === "string" ? b.heading.trim() : "";
    out.push({
      label: heading && heading.length <= 24 ? heading : SECTION_NAV_LABELS[type],
      href: `#section-${type}`, kind: "anchor", current: false,
    });
  }
  return out;
}

/**
 * Header nav = stored site nav (sibling pages etc.) MERGED with the
 * automatic section anchors. Ticking one sibling page in the editor
 * must never nuke About/Menu/Contact; a section already linked from
 * the stored nav is not duplicated. Stored order wins, sections
 * follow in page order.
 */
export function mergeNavLinks(
  siteNav: readonly NavLink[], sectionNav: readonly NavLink[],
): NavLink[] {
  const seen = new Set<string>();
  const out: NavLink[] = [];
  for (const link of [...siteNav, ...sectionNav]) {
    if (seen.has(link.href)) continue;
    seen.add(link.href);
    out.push(link);
  }
  return out;
}

/** Link targets / nav rows: every page except the one being edited. */
export function otherPages<T extends { id?: string; slug: string }>(
  pages: readonly T[], current: { id?: string; slug?: string },
): T[] {
  return pages.filter((p) =>
    !(current.id && p.id === current.id) &&
    !(current.slug && p.slug === current.slug));
}

export interface StoredNavEntry { label: string; href: string; slug?: string }
export interface NavPageRow { label: string; slug: string }

/** Page rows of a stored navLinks config (anchor/external rows aside). */
export function storedNavPageRows(raw: unknown): NavPageRow[] {
  if (!Array.isArray(raw)) return [];
  const rows: NavPageRow[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const decoded = decodeLinkTarget(
      typeof record.href === "string" ? record.href
        : typeof record.url === "string" ? record.url : "");
    const slug = typeof record.slug === "string" && record.slug
      ? record.slug : decoded.kind === "page" ? decoded.value : "";
    if (!slug || rows.some((r) => r.slug === slug)) continue;
    const label = typeof record.label === "string" && record.label.trim()
      ? record.label.trim() : slug;
    rows.push({ label, slug });
  }
  return rows;
}

/**
 * Rewrite a stored navLinks config from the editor's page rows
 * WITHOUT dropping its non-page entries (section anchors, form or
 * external links a brief put there): page rows take the position of
 * the first old page entry, everything else keeps its place.
 * Unticked pages drop; nothing else does.
 */
export function buildStoredNav(
  existingRaw: unknown, pageRows: readonly NavPageRow[],
): StoredNavEntry[] {
  const pageEntries: StoredNavEntry[] = pageRows.map((r) => ({
    label: r.label, href: `/${r.slug}`, slug: r.slug,
  }));
  if (!Array.isArray(existingRaw)) return pageEntries;
  const out: StoredNavEntry[] = [];
  const seen = new Set<string>();
  let pagesPlaced = false;
  const placePages = () => {
    if (pagesPlaced) return;
    pagesPlaced = true;
    for (const e of pageEntries) {
      if (!seen.has(e.href)) { seen.add(e.href); out.push(e); }
    }
  };
  for (const entry of existingRaw) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const href = typeof record.href === "string" ? record.href
      : typeof record.url === "string" ? record.url : "";
    const decoded = decodeLinkTarget(href);
    const isPage = (typeof record.slug === "string" && !!record.slug) ||
      decoded.kind === "page";
    if (isPage) { placePages(); continue; }
    const label = typeof record.label === "string" ? record.label.trim() : "";
    if (!label || !href || seen.has(href)) continue;
    seen.add(href);
    out.push({ label, href });
  }
  placePages();
  return out;
}

/**
 * A site menu must contain the page it was built on, or sibling
 * pages synced with it link everywhere except back here. The editor
 * never offers the current page as a tick-box (it is not a target),
 * so its row is carried automatically once any sibling is ticked.
 */
export function withSelfNavRow(
  rows: readonly NavPageRow[], self: NavPageRow,
): NavPageRow[] {
  const others = rows.filter((r) => r.slug !== self.slug);
  if (!others.length) return [];
  const existing = rows.find((r) => r.slug === self.slug);
  return [existing ?? self, ...others];
}

/** Server-side gate for a synced menu: known slugs only, deduped. */
export function sanitizeNavLinks(
  raw: unknown, validSlugs: ReadonlySet<string> | readonly string[],
): StoredNavEntry[] {
  const valid = asSet(validSlugs) ?? new Set<string>();
  const out: StoredNavEntry[] = [];
  for (const row of storedNavPageRows(raw)) {
    if (!valid.has(row.slug) || out.length >= 12) continue;
    out.push({
      label: row.label.slice(0, 60), href: `/${row.slug}`, slug: row.slug,
    });
  }
  return out;
}

/**
 * Put a menu on a page's blocks: hero and footer carry navLinks.
 * Pages with neither are reported untouched, never given a surprise
 * hero section just to hold a menu.
 */
export function applyNavLinksToBlocks<T extends Record<string, unknown>>(
  blocks: readonly T[], navLinks: readonly StoredNavEntry[],
): { blocks: T[]; touched: boolean } {
  let touched = false;
  const next = blocks.map((b) => {
    if (b?.type === "hero" || b?.type === "footer") {
      touched = true;
      return { ...b, navLinks: navLinks.map((n) => ({ ...n })) };
    }
    return b;
  });
  return { blocks: next, touched };
}
