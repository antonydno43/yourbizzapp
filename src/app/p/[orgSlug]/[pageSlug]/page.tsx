import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, permanentRedirect, redirect } from "next/navigation";
import { createServiceClient, createClient } from "@/lib/supabase/server";
import {
  resolveDesign, sectionStyleFor, type PageBlock, type PageDesign,
} from "@/lib/urbis/generate";
import { PageImg } from "@/components/public-page/PageImg";
import { CarouselBlock } from "@/components/public-page/Carousel";
import { CustomListBlock } from "@/components/public-page/CustomListBlock";
import {
  enquiryErrorMessage,
  enquiryRedirectPath,
} from "@/lib/page-enquiry";
import { PublicNav } from "@/components/public-page/PublicNav";
import { Reveal } from "@/components/public-page/Reveal";
import { HoneypotFields } from "@/components/honeypot";
import { DynamicFormFields } from "@/components/dynamic-form-fields";
import type { FormField } from "@/lib/form-fields";
import { submitWebForm } from "@/app/f/actions";
import { subscribeNewsletter, submitCustomModuleFlow, submitPageEnquiry } from "@/app/p/actions";
import { DietaryBadges, FieldControl, inputCls } from "@/components/page-flows/fields";
import { CartProvider, LiveMenuBlock, OrderBlock } from "@/components/page-flows/MenuOrder";
import {
  AppointmentBlock, CateringBlock, EnquiryBlock, NewsletterBlock,
  QuoteBlock, ReservationBlock, ReviewSubmitBlock, SupportBlock,
  type KbFaq,
} from "@/components/page-flows/Forms";
import { LocationBlock, WhatsAppCtaBlock } from "@/components/page-flows/StaticBlocks";
import { UtmCapture } from "@/components/page-flows/Analytics";
import { QaPanel } from "@/components/page-flows/QaPanel";
import {
  loadCustomModuleBlocks, loadFlow, loadQaData, resolveMenuCategories,
  workspaceOwner,
} from "@/components/page-flows/server";
import { AppScreenBlock } from "@/components/page-flows/AppScreens";
import { CustomModuleBlock } from "@/components/page-flows/CustomModuleBlock";
import type {
  FlowBlockContext, MenuCategoryData, QaData,
} from "@/components/page-flows/types";
import {
  autoSectionNav, mergeNavLinks, resolveNavLinks, resolvePageLink,
  resolveStoredLink, type LinkContext,
} from "@/lib/page-links";
import {
  embeddedFormSlugs, resolveEmbeddedForm,
} from "@/lib/cross-app-embeds";

async function loadPage(orgSlug: string, pageSlug: string) {
  let supabase;
  try { supabase = await createServiceClient(); } catch { supabase = await createClient(); }
  const { data: org } = await supabase.from("organizations").select("id, name, slug").eq("slug", orgSlug).maybeSingle();
  if (!org) return null;
  const first = await supabase.from("pages").select("*")
    .eq("org_id", org.id).eq("slug", pageSlug).eq("is_published", true).is("deleted_at", null).maybeSingle()
    .then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
  let page = first.data;
  if (!page) {
    // Fallback ONLY when deleted_at does not exist yet (pre Pages-pro
    // migration). A deleted/unpublished/missing page must 404, never
    // resurface through an unfiltered retry.
    const err = (first as { error?: { message: string } | null }).error;
    if (err && /deleted_at|column|schema cache|PGRST204/i.test(err.message)) {
      ({ data: page } = await supabase.from("pages").select("*")
        .eq("org_id", org.id).eq("slug", pageSlug).eq("is_published", true).maybeSingle());
    }
  }
  if (!page || (page as Record<string, unknown>).deleted_at) return null;
  const allBlocks = (Array.isArray(page.blocks) ? page.blocks : []) as PageBlock[];
  const hasBlock = (...types: string[]) =>
    allBlocks.some((b) => types.includes(b?.type));
  const productLimit = hasBlock("live-menu", "order") ? 500 : 12;
  const [{ data: testimonials }, productsResult] = await Promise.all([
    supabase.from("testimonials").select("customer_name, quote").eq("org_id", org.id).eq("approved", true).limit(6)
      .then((r) => r, () => ({ data: [] })),
    // Include menu_published/dietary so the fallback merge can respect
    // them; pre-migration columns degrade to the basic select.
    supabase.from("products")
      .select("id, name, price_paise, description, stock_quantity, active, sku, menu_published, dietary_tags")
      .eq("org_id", org.id)
      .limit(productLimit)
      .then((r) => r, () => ({ data: null, error: { message: "query failed" } })),
  ]);
  let products = productsResult.data as Record<string, unknown>[] | null;
  if (!products) {
    ({ data: products } = await supabase.from("products")
      .select("id, name, price_paise, description, stock_quantity, active, sku")
      .eq("org_id", org.id)
      .limit(productLimit)
      .then((r) => r, () => ({ data: [] })));
  }
  // Functional-block server data, only when the page uses those blocks:
  // live menu from inventory (flow module), KB FAQs for support, and
  // approved reviews. Each degrades to the block-config fallback.
  let liveMenu: MenuCategoryData[] | null = null;
  let liveMenuEmptyMessage: string | null = null;
  let kbFaqs: KbFaq[] = [];
  let approvedReviews: { quote: string; name: string; rating: number }[] = [];
  if (hasBlock("live-menu", "order")) {
    const fn = await loadFlow("menu").catch(() => null);
    if (fn) {
      try {
        const res = (await fn(supabase, org.id, {} as never)) as unknown as {
          ok?: boolean; empty?: boolean; emptyMessage?: string | null;
          categories?: { name: string; items: Record<string, unknown>[] }[];
        };
        const cats = (res?.categories ?? []).map((c) => ({
          name: c.name,
          items: (c.items ?? []).map((i) => ({
            id: String(i.id), productId: String(i.id),
            name: String(i.name),
            desc: typeof i.description === "string" ? i.description : undefined,
            price: Math.round(Number(i.pricePaise ?? 0)) / 100,
            dietary: Array.isArray(i.dietaryTags)
              ? i.dietaryTags.filter((t): t is string => typeof t === "string") : [],
            soldOut: i.soldOut === true,
          })),
        })).filter((c) => c.items.length);
        // A successful live-menu read wins even when EMPTY: falling
        // back to block items/products would resurrect unpublished
        // or sold-out items checkout would reject. Fallback below is
        // only for when the flow itself is unavailable/failing.
        if (res?.ok !== false) {
          liveMenu = cats;
          liveMenuEmptyMessage = res?.emptyMessage ??
            (cats.length ? null
              : "Our menu is being updated — please check back shortly, or contact us to order.");
        }
      } catch { /* fall back to block config + products below */ }
    }
  }
  if (hasBlock("support")) {
    const fn = await loadFlow("support", "support-kb").catch(() => null);
    if (fn) {
      try {
        const res = (await fn(supabase, org.id, { limit: 8 } as never)) as unknown as {
          articles?: { title: string; body: string | null; category?: string }[];
        };
        kbFaqs = (res?.articles ?? [])
          .filter((a) => a.title && a.body)
          .map((a) => ({ title: a.title, body: String(a.body), category: a.category }));
      } catch { /* FAQ section simply does not render */ }
    }
  }
  if (hasBlock("reviews", "testimonials")) {
    const fn = await loadFlow("reviews", "reviews-list").catch(() => null);
    if (fn) {
      try {
        const res = (await fn(supabase, org.id, { limit: 12 } as never)) as unknown as {
          reviews?: { text: string; name: string; stars: number }[];
        };
        approvedReviews = (res?.reviews ?? [])
          .filter((r) => r.text)
          .map((r) => ({ quote: r.text, name: r.name, rating: r.stars }));
      } catch { /* testimonials table fallback stays */ }
    }
  }
  // Embedded Forms records: EVERY distinct form the page references
  // (page-level connected form + each form block's own formSlug) is
  // loaded live from web_forms, so each block renders its own single
  // Forms record — editing it in Forms changes this page, and two
  // blocks embedding different forms no longer collapse into one.
  // Org-checked so a slug can never embed another workspace's form;
  // inactive/missing falls back to the block's inline/built-in fields.
  const blocks = Array.isArray(page.blocks) ? page.blocks : [];
  const connectedFormSlug =
    String((page as Record<string, unknown>).connected_form_slug ?? "");
  type EmbeddedForm = { slug: string; fields: FormField[]; mode: string; submitLabel: string | null };
  const embeddedForms = new Map<string, EmbeddedForm>();
  const wantedSlugs = embeddedFormSlugs(blocks, connectedFormSlug);
  if (wantedSlugs.length) {
    const { data: wfs } = await supabase.from("web_forms")
      .select("org_id, slug, is_active, status, fields, display_mode, submit_label")
      .in("slug", wantedSlugs).limit(50)
      .then((r) => r, () => ({ data: null }));
    for (const wf of (wfs ?? []) as Record<string, unknown>[]) {
      if (wf.org_id === org.id && wf.is_active &&
          (!wf.status || wf.status === "published") &&
          Array.isArray(wf.fields) && wf.fields.length) {
        embeddedForms.set(String(wf.slug), {
          slug: String(wf.slug), fields: wf.fields as FormField[],
          mode: String(wf.display_mode ?? "classic"),
          submitLabel: (wf.submit_label as string | null) ?? null,
        });
      }
    }
  }
  // Sibling pages + forms of THIS workspace: page/form links resolve
  // only to targets that really exist and are live (dead links drop).
  const loadSiblings = async () => {
    // Public nav/link targets: published AND not deleted. The
    // deleted_at filter is dropped only if the column is missing.
    const withDeleted = await supabase.from("pages").select("slug, title")
      .eq("org_id", org.id).eq("is_published", true).is("deleted_at", null).limit(100)
      .then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
    if (withDeleted.data) return withDeleted;
    const err = (withDeleted as { error?: { message: string } | null }).error;
    if (!err || !/deleted_at|column|schema cache|PGRST204/i.test(err.message))
      return { data: [] as { slug: string; title: string }[] };
    return supabase.from("pages").select("slug, title")
      .eq("org_id", org.id).eq("is_published", true).limit(100)
      .then((r) => r, () => ({ data: [] }));
  };
  const [{ data: siblingPages }, { data: activeForms }] = await Promise.all([
    loadSiblings(),
    supabase.from("web_forms").select("slug")
      .eq("org_id", org.id).eq("is_active", true).limit(100)
      .then((r) => r, () => ({ data: [] })),
  ]);
  // Live custom-module blocks (owner-bound custom-list only): records
  // read permission-safely by the flow; unbound blocks stay static.
  const customModuleBlocks = await loadCustomModuleBlocks(
    supabase, org.id, allBlocks as unknown as Record<string, unknown>[])
    .catch(() => new Map());
  return { org, page, testimonials: testimonials ?? [], products: products ?? [],
    embeddedForms, connectedFormSlug, liveMenu, liveMenuEmptyMessage, kbFaqs, approvedReviews,
    customModuleBlocks,
    siblingPages: (siblingPages ?? []) as { slug: string; title: string }[],
    formSlugs: ((activeForms ?? []) as { slug: string }[]).map((f) => f.slug) };
}

/**
 * Retired-address redirect (page_redirects, migration
 * 20261222140000): only consulted when no published page owns the
 * slug, so a live page always wins. The target must itself be a
 * published, non-deleted page — a redirect never exposes a draft and
 * can never loop. Returns the target slug or null (plain 404).
 * Pre-migration the table read errors and this returns null.
 */
async function findRedirectTarget(orgSlug: string, pageSlug: string): Promise<string | null> {
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(pageSlug)) return null;
  let supabase;
  try { supabase = await createServiceClient(); } catch { supabase = await createClient(); }
  const { data: org } = await supabase.from("organizations").select("id").eq("slug", orgSlug).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!org) return null;
  const { data: row, error } = await supabase.from("page_redirects")
    .select("to_slug").eq("org_id", org.id).eq("from_slug", pageSlug).maybeSingle()
    .then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
  const toSlug = (row as { to_slug?: string } | null)?.to_slug;
  if (error || !toSlug || toSlug === pageSlug ||
      !/^[a-z0-9][a-z0-9-]{0,79}$/.test(toSlug)) return null;
  const target = await supabase.from("pages").select("id, deleted_at")
    .eq("org_id", org.id).eq("slug", toSlug).eq("is_published", true).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!target.data || (target.data as Record<string, unknown>).deleted_at) return null;
  return toSlug;
}

export async function generateMetadata({ params }: { params: Promise<{ orgSlug: string; pageSlug: string }> }): Promise<Metadata> {
  const { orgSlug, pageSlug } = await params;
  const data = await loadPage(orgSlug, pageSlug);
  if (!data) return { title: "Page not found" };
  const page = data.page as Record<string, unknown>;
  return {
    title: data.page.seo_title || data.page.title,
    description: data.page.seo_description || undefined,
    robots: page.noindex ? { index: false, follow: false } : undefined,
    openGraph: page.social_image_url
      ? { title: data.page.seo_title || data.page.title,
          description: data.page.seo_description || undefined,
          images: [String(page.social_image_url)] }
      : undefined,
  };
}

async function submitEnquiry(orgId: string, pageId: string, back: string, formData: FormData) {
  "use server";
  // Core lives in src/app/p/actions.ts (shared with the enquiry flow
  // block); this wrapper only maps the outcome to the legacy banner
  // redirect so existing form/contact blocks behave exactly as before.
  const res = await submitPageEnquiry(orgId, pageId, formData);
  redirect(enquiryRedirectPath(back,
    res.ok ? "sent" : ((res.error ?? "unavailable") as "rate" | "fields" | "unavailable")));
}

// ---- block rendering helpers (layout/image/variant are all optional;
// older blocks without them render as before, unknown values fall back) ----
const str = (v: unknown) => (typeof v === "string" ? v : "");
const strArr = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : [];
const HERO_LAYOUTS = ["center", "left", "split", "banner", "minimal", "grid"];
const VARIANTS: Record<string, string[]> = {
  services: ["cards", "list", "grid", "carousel"],
  pricing: ["grid", "cards", "list", "carousel"],
  testimonials: ["quotes", "grid", "list", "carousel"],
  reviews: ["quotes", "grid", "list", "carousel"],
  products: ["grid", "cards", "list", "carousel"],
  faq: ["accordion", "open", "grid"],
  gallery: ["grid", "masonry", "list", "carousel"],
};
type Theme = ReturnType<typeof resolveDesign>;

/** Canvas spacing: block.imageWidth (40-100%) caps hero/about/gallery
 *  imagery, centred. Absent/invalid = full width as before. */
function imageWidthStyle(b: PageBlock): React.CSSProperties | undefined {
  const w = Number(b.imageWidth);
  if (!Number.isFinite(w) || w >= 100) return undefined;
  return { maxWidth: `${Math.max(40, Math.min(100, w))}%`, marginInline: "auto" };
}

/** Menu descs often repeat their category ("Coffee · rich...") —
 *  drop that prefix under the category heading. */
function stripCategoryPrefix(desc: string, category: string): string {
  const at = desc.indexOf("·");
  if (at > 0 && desc.slice(0, at).trim().toLowerCase() === category.trim().toLowerCase())
    return desc.slice(at + 1).trim();
  return desc;
}

/** Gallery images may be plain URLs or {src|url, alt} objects. */
function galleryImages(b: PageBlock, brand: string): { src: string; alt: string }[] {
  const alts = strArr(b.alts);
  const raw = Array.isArray(b.images) ? b.images : [];
  return raw.flatMap((img, i) => {
    if (typeof img === "string" && img.trim())
      return [{ src: img, alt: alts[i] || `${brand} — photo ${i + 1}` }];
    if (img && typeof img === "object") {
      const o = img as Record<string, unknown>;
      const src = str(o.src) || str(o.url);
      if (src) return [{ src, alt: str(o.alt) || alts[i] || `${brand} — photo ${i + 1}` }];
    }
    return [];
  });
}

/** Unedited placeholder copy ("123 Your Street…") renders muted, and is
 *  never sent to the map embed as if it were a real address. */
const isPlaceholder = (v: string) =>
  /your (address|street|city|location)|placeholder|example\.|123 (main|your)|address (here|line)|tbd|xxx|lorem/i.test(v);

/** Keyless map embed for an address/query (Google output=embed needs no
 *  API key; OSM's embed needs coordinates we do not have). Blocked by
 *  CSP frame-src until next.config allows it — see coordinator note. */
const mapEmbedUrl = (q: string) =>
  `https://www.google.com/maps?q=${encodeURIComponent(q)}&output=embed`;
const directionsUrl = (q: string) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;

export default async function PublicPage({ params, searchParams }: {
  params: Promise<{ orgSlug: string; pageSlug: string }>;
  searchParams: Promise<{ sent?: string; error?: string; subscribed?: string; nerror?: string; qa?: string }>;
}) {
  const { orgSlug, pageSlug } = await params;
  const sp = await searchParams;
  const data = await loadPage(orgSlug, pageSlug);
  if (!data) {
    // Old address of a renamed page (or a manual redirect): permanent
    // redirect to the current address, query string preserved. Next's
    // permanentRedirect emits 308 — the permanent, method-preserving
    // successor of 301; search engines treat it the same.
    const toSlug = await findRedirectTarget(orgSlug, pageSlug);
    if (toSlug) {
      const qs = new URLSearchParams(
        Object.entries(sp).filter(([, v]) => typeof v === "string") as [string, string][],
      ).toString();
      permanentRedirect(`/p/${orgSlug}/${toSlug}${qs ? `?${qs}` : ""}`);
    }
    notFound();
  }
  const { org, page, testimonials, products, embeddedForms, connectedFormSlug, liveMenu, liveMenuEmptyMessage, kbFaqs, approvedReviews, siblingPages, formSlugs, customModuleBlocks } = data;
  const theme = resolveDesign(page.theme, (page as Record<string, unknown>).design as PageDesign | null);
  const blocks = ((page.blocks ?? []) as PageBlock[]).filter((b) => !b.hidden);
  // View count — PUBLIC visits only, and never silently broken.
  // Root cause of "Analytics always zero": this used ONLY the
  // service-role client, which throws when SUPABASE_SECRET_KEY is
  // unset (page still renders via the anon fallback in loadPage),
  // and the catch swallowed it; supabase rpc() also returns
  // { error } instead of throwing, so RPC failures were invisible.
  // The increment_page_view RPC is granted to anon + authenticated
  // precisely for public counting, so count with the ordinary
  // client first and only fall back to the service client.
  // Excluded: owner QA (?qa=1), post-submit redirects (?sent/?error/
  // ?subscribed/?nerror — the visit was already counted), link
  // prefetches, and bots/crawlers. Draft preview is a different
  // authenticated route and never reaches this code.
  const isRedirectBack = !!(sp.qa || sp.sent || sp.error || sp.subscribed || sp.nerror);
  if (!isRedirectBack) {
    try {
      const h = await headers();
      const purpose = `${h.get("purpose") ?? ""} ${h.get("sec-purpose") ?? ""}`;
      const ua = h.get("user-agent") ?? "";
      const isPrefetch = /prefetch|prerender/i.test(purpose) ||
        h.get("next-router-prefetch") === "1";
      // Note: WhatsApp/Telegram in-app browsers are real visitors
      // and must count; only their link-preview crawlers (which
      // identify as facebookexternalhit / TelegramBot) are excluded.
      const isBot = /bot|crawler|spider|slurp|bingpreview|facebookexternalhit|headless|lighthouse|pingdom|uptime/i.test(ua);
      if (!isPrefetch && !isBot) {
        const args = { p_org_id: org.id, p_slug: pageSlug };
        const anon = await createClient();
        const first = await anon.rpc("increment_page_view", args);
        if (first.error) {
          try {
            const svc = await createServiceClient();
            const second = await svc.rpc("increment_page_view", args);
            if (second.error)
              console.warn("increment_page_view failed (anon + service):",
                first.error.message, "/", second.error.message);
          } catch (e) {
            console.warn("increment_page_view failed (anon; no service client):",
              first.error.message, "/",
              e instanceof Error ? e.message : String(e));
          }
        }
      }
    } catch (e) {
      // Counting must never block rendering, but it must be visible
      // in Vercel logs instead of masquerading as "zero views".
      console.warn("increment_page_view skipped:",
        e instanceof Error ? e.message : String(e));
    }
  }
  const back = `/p/${orgSlug}/${pageSlug}`;
  // Owner QA panel (?qa=1): server-side auth + workspace-owner role
  // check. Anyone else gets a 404 — the panel's existence, the page
  // and its submissions are not revealed to non-owners.
  let qa: { ownerEmail: string; data: QaData } | null = null;
  if (sp.qa === "1") {
    const owner = await workspaceOwner(org.id);
    if (!owner) notFound();
    let qaData: QaData;
    try {
      const svc = await createServiceClient();
      qaData = await loadQaData(svc, org.id, String(page.id), owner.userId);
    } catch {
      qaData = { submissions: [], matrix: [], gaps: [],
        unavailable: "QA data could not be loaded just now — please refresh to retry." };
    }
    qa = { ownerEmail: owner.email, data: qaData };
  }
  const inr = (n: number) => `₹${Number(n).toLocaleString("en-IN")}`;
  const errorMessage = enquiryErrorMessage(sp.error) ??
    (sp.error === "invalid" || sp.error === "consent"
      ? "Please check the form — a required field is missing or invalid."
      : sp.error === "closed"
        ? "This form is closed and no longer accepting submissions."
        : null);
  const hasEnquiryForm = blocks.some((b) => b.type === "form" || b.type === "enquiry") ||
    blocks.some((b) => b.type === "contact" && b.showForm === true);
  // Duplicate-form dedupe: functional enquiry/newsletter blocks win
  // over legacy form/contact forms for the same job (renderer below).
  const hasEnquiryBlock = blocks.some((b) => b.type === "enquiry");
  const hasNewsletterBlock = blocks.some((b) => b.type === "newsletter");
  const firstBlockIdOf = (type: string) =>
    blocks.find((b) => b.type === type)?.id;
  const hero = blocks.find((b) => b.type === "hero");
  const whatsappPhone = str(blocks.find((b) =>
    b.type === "whatsapp" || b.type === "whatsapp-cta")?.phone).replace(/\D/g, "");
  const contactPhone = str(blocks.find((b) =>
    b.type === "contact" || b.type === "location")?.phone).replace(/[^\d+]/g, "");
  const ctaHref = blocks.some((b) => b.type === "enquiry") ? "#section-enquiry"
    : hasEnquiryForm ? "#enquire"
    : blocks.some((b) => b.type === "order") ? "#section-order"
    : blocks.some((b) => b.type === "reservation") ? "#section-reservation"
    : whatsappPhone ? `https://wa.me/${whatsappPhone}`
    : contactPhone ? `tel:${contactPhone}` : "#enquire";
  const brand = theme.brandName || org.name || page.title;
  // One resolver for nav/buttons/CTAs: page:<slug> -> sibling page,
  // form:<slug> -> /f/<slug>, action:order|reserve|support -> section
  // anchor, whatsapp:/tel:/https pass through; dead/unsafe drop.
  const linkCtx: LinkContext = {
    orgSlug, currentSlug: pageSlug,
    pageSlugs: siblingPages.map((x) => x.slug),
    formSlugs,
    blockTypes: blocks.map((b) => b.type),
  };
  const defaultCta = resolvePageLink(ctaHref, linkCtx) ??
    { href: "#top", kind: "anchor" as const, external: false };
  /** A block's primary button target: explicit ctaHref, else its first
   *  stored button, else the page default. Never a raw stored href. */
  const blockCta = (b?: PageBlock) => {
    if (!b) return defaultCta;
    const direct = resolvePageLink(str(b.ctaHref), linkCtx);
    if (direct) return direct;
    const first = (Array.isArray(b.buttons) ? b.buttons : [])
      .find((x): x is Record<string, unknown> => !!x && typeof x === "object");
    return (first && resolveStoredLink(first, linkCtx)) || defaultCta;
  };
  const heroCta = blockCta(hero);
  const flowCtx: FlowBlockContext = {
    orgId: org.id, pageId: String(page.id), pageUrl: back, brand,
    theme: { bg: theme.bg, surface: theme.surface, text: theme.text,
      muted: theme.muted, primary: theme.primary, accent: theme.accent,
      button: theme.button, buttonText: theme.buttonText,
      radius: theme.radius, headingFont: theme.headingFont },
  };
  // Live menu: inventory flow data wins; block-config items merged
  // with live products are the fallback (never invented items).
  const menuBlock = blocks.find((b) => b.type === "live-menu");
  const menuCategories: MenuCategoryData[] = liveMenu ??
    (menuBlock ? resolveMenuCategories(menuBlock as Record<string, unknown>,
      products as never) : []);
  const supportBlock = blocks.find((b) => b.type === "support");
  const supportFaqs: KbFaq[] = kbFaqs.length ? kbFaqs
    : ((Array.isArray(supportBlock?.faqs) ? supportBlock.faqs
        : Array.isArray(supportBlock?.items) ? supportBlock.items : []) as Record<string, unknown>[])
        .map((f) => ({ title: str(f.title) || str(f.q),
          body: str(f.body) || str(f.a) }))
        .filter((f) => f.title && f.body);
  // Automatic section anchors (About/Menu/Contact…), in page order.
  const navLinks = autoSectionNav(blocks as Record<string, unknown>[]).filter((n) =>
    n.href !== "#section-contact" ||
    blocks.some((b) => b.type === "contact" &&
      (str(b.address) || str(b.phone) || str(b.email) || str(b.hours) ||
       (b.showForm === true && !hasEnquiryBlock) ||
       (b.newsletter === true && !hasNewsletterBlock))));
  // Stored site nav (sibling pages), rendered as configured and then
  // MERGED with the automatic section anchors for the header — ticking
  // one sibling in the editor never nukes About/Menu/Contact. The
  // footer keeps the stored site menu only.
  // Anchor/external hrefs pass through verbatim; a bare "/<slug>" or
  // slug-only entry resolves inside this workspace's public pages.
  const footerBlock = blocks.find((b) => b.type === "footer");
  const navConfigRaw =
    (Array.isArray(hero?.navLinks) && hero.navLinks.length ? hero.navLinks : null) ??
    (Array.isArray(footerBlock?.navLinks) && footerBlock.navLinks.length
      ? footerBlock.navLinks : null) ??
    (Array.isArray((page as Record<string, unknown>).navLinks)
      ? (page as Record<string, unknown>).navLinks as unknown[] : []);
  const siteNav = resolveNavLinks(navConfigRaw, linkCtx)
    // No nav promise to a section that will not render (WhatsApp
    // with no phone, contact fully deduped away, empty reviews/
    // gallery are omitted cleanly below).
    .filter((n) => {
      if (n.href === "#section-whatsapp-cta") return Boolean(whatsappPhone);
      if (n.href === "#section-contact")
        return blocks.some((b) => b.type === "contact" &&
          (str(b.address) || str(b.phone) || str(b.email) || str(b.hours) ||
           (b.showForm === true && !hasEnquiryBlock) ||
           (b.newsletter === true && !hasNewsletterBlock)));
      if (n.href === "#section-testimonials" || n.href === "#section-reviews")
        return approvedReviews.length > 0 || testimonials.length > 0 ||
          blocks.some((b) => (b.type === "testimonials" || b.type === "reviews") &&
            Array.isArray(b.items) && b.items.length > 0);
      if (n.href === "#section-gallery")
        return blocks.some((b) => b.type === "gallery" &&
          Array.isArray(b.images) && b.images.length > 0);
      return true;
    });
  // Brand goes to the site home page when this is a sibling page.
  const homeSlug = siblingPages.some((x) => x.slug === "home") ? "home"
    : siteNav.find((n) => n.kind === "page")?.href.split("/").pop();
  const brandHref = homeSlug && homeSlug !== pageSlug
    ? `/p/${orgSlug}/${homeSlug}` : "#top";
  // Secondary buttons added by chat edits (buttons[1..] / secondaryCta).
  const extraButtons = (b: PageBlock) => {
    const btns = (Array.isArray(b.buttons) ? b.buttons : [])
      .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
      .slice(1)
      .flatMap((x) => {
        const label = str(x.label) || str(x.text);
        const resolved = resolveStoredLink(x, linkCtx);
        return label && resolved ? [{ label, ...resolved }] : [];
      });
    if (!btns.length && str(b.secondaryCta)) {
      const resolved = resolvePageLink(str(b.secondaryHref), linkCtx);
      if (resolved) btns.push({ label: str(b.secondaryCta), ...resolved });
    }
    return btns.map((x) => (
      <a key={x.label + x.href} href={x.href}
        {...(x.external ? { target: "_blank", rel: "noreferrer" } : {})}
        className="mt-7 ml-3 inline-block max-w-full border-2 px-6 py-3.5 text-center font-semibold break-words sm:px-7"
        style={{ borderColor: theme.primary, color: theme.primary, borderRadius: theme.radius }}>{x.label}</a>
    ));
  };
  // Shown at the form (the #enquire anchor target); at the top only when the
  // page has no inline enquiry form to anchor to.
  const enquiryBanner = sp.sent ? (
    <p role="status" className="my-6 rounded-2xl bg-emerald-900 px-5 py-3 text-center font-medium text-yellow-200">✓ Thanks! We received your enquiry and will contact you shortly.</p>
  ) : errorMessage ? (
    <p role="alert" className="my-6 rounded-2xl bg-red-100 px-5 py-3 text-center font-medium text-red-800">{errorMessage}</p>
  ) : null;
  const newsletterBanner = sp.subscribed ? (
    <p role="status" className="my-4 rounded-2xl bg-emerald-900 px-5 py-3 text-center font-medium text-yellow-200">{sp.subscribed === "already"
      ? "✓ You're already subscribed — no need to confirm again."
      : "✓ Almost there — please check your email and click the confirmation link to finish subscribing."}</p>
  ) : sp.nerror ? (
    <p role="alert" className="my-4 rounded-2xl bg-red-100 px-5 py-3 text-center font-medium text-red-800">
      {sp.nerror === "rate"
        ? "You've tried a few times already — please wait a little while before subscribing."
        : sp.nerror === "fields"
          ? "Please add a valid email and tick the consent box to subscribe."
          : "Sorry, we couldn't subscribe you just now. Please try again in a moment."}
    </p>
  ) : null;
  const hasNewsletter = blocks.some((b) =>
    b.type === "newsletter" ||
    (b.type === "form" && str(b.purpose) === "newsletter") ||
    (b.type === "contact" && b.newsletter === true));
  // Newsletter signup: email + explicit consent -> campaign subscriber
  // (contacts row + suppression cleared, see src/app/p/actions.ts).
  const newsletterForm = (anchor: string, withName = false) => (
    <form action={subscribeNewsletter.bind(null, org.id, String(page.id), back, anchor)}
      className="relative mt-5 grid grid-cols-1 gap-3 [&>*]:min-w-0 sm:grid-cols-[1fr_auto]">
      <HoneypotFields />
      {withName && (
        <label className="block text-left text-sm font-medium sm:col-span-2">Your name
          <span className="mt-1 block"><input name="name" autoComplete="name" className={inputCls} /></span>
        </label>)}
      <label className="block text-left text-sm font-medium">Email for our newsletter *
        <span className="mt-1 block">
          <input name="email" type="email" required autoComplete="email"
            placeholder="you@example.com" className={inputCls} />
        </span>
      </label>
      <button className="self-end px-6 py-3 font-semibold"
        style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>
        Subscribe</button>
      <label className="flex items-start gap-2 text-left text-sm sm:col-span-2" style={{ color: theme.muted }}>
        <input type="checkbox" name="consent" required className="mt-0.5 h-4 w-4" />
        <span>I agree to receive occasional emails from {brand}. Unsubscribe anytime.</span>
      </label>
    </form>
  );
  // Contact/enquiry fields: name, phone, message (+ optional email when
  // the block asks for the fuller set). Posts to the existing enquiry
  // action, which creates/updates the CRM lead.
  const enquiryForm = (withEmail: boolean) => (
    <form action={submitEnquiry.bind(null, org.id, String(page.id), back)}
      className="relative mt-5 grid grid-cols-1 gap-3 [&>*]:min-w-0 sm:grid-cols-2">
      <HoneypotFields />
      <label className="block text-left text-sm font-medium">Your name *
        <span className="mt-1 block"><input name="name" required autoComplete="name" className={inputCls} /></span>
      </label>
      <label className="block text-left text-sm font-medium">Phone / WhatsApp{withEmail ? "" : " *"}
        <span className="mt-1 block"><input name="phone" type="tel" required={!withEmail} autoComplete="tel" className={inputCls} /></span>
      </label>
      {withEmail && (
        <label className="block text-left text-sm font-medium sm:col-span-2">Email (optional)
          <span className="mt-1 block"><input name="email" type="email" autoComplete="email" className={inputCls} /></span>
        </label>)}
      <label className="block text-left text-sm font-medium sm:col-span-2">Message
        <span className="mt-1 block"><textarea name="message" rows={3}
          placeholder="What do you need?" className={inputCls} /></span>
      </label>
      <label className="flex items-start gap-2 text-left text-sm sm:col-span-2" style={{ color: theme.muted }}>
        <input type="checkbox" name="consent" required className="mt-0.5 h-4 w-4" />
        <span>I agree to be contacted about this enquiry on phone/WhatsApp/email.</span>
      </label>
      <button className="px-6 py-3 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 sm:col-span-2"
        style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>
        Send enquiry</button>
    </form>
  );
  const seenTypes = new Set<string>();
  let formBlockCount = 0;
  let newsletterBannerShown = false;
  const sectionId = (type: string) => {
    if (seenTypes.has(type)) return undefined;
    seenTypes.add(type);
    return `section-${type}`;
  };
  const head = (b: PageBlock, fallback: string) => (
    <h2 className="text-2xl font-bold sm:text-3xl" style={{ fontFamily: theme.headingFont }}>
      {str(b.heading) || fallback}
    </h2>
  );
  const ctaButton = (label: string, b?: PageBlock) => { const target = blockCta(b); return (
    <>
      <a href={target.href}
        {...(target.external ? { target: "_blank", rel: "noreferrer" } : {})}
        className="mt-7 inline-block max-w-full px-6 py-3.5 text-center font-semibold break-words shadow sm:px-7"
        style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>{label}</a>
      {b ? extraButtons(b) : null}
    </>
  ); };

  const heroSection = (b: PageBlock) => {
    const image = str(b.image);
    const images = strArr(b.images);
    const layout = HERO_LAYOUTS.includes(str(b.layout))
      ? str(b.layout) : image || images.length ? "split" : "center";
    const eyebrow = str(b.eyebrow) ? (
      <p className="mb-3 text-xs font-bold uppercase tracking-[0.2em]" style={{ color: theme.primary }}>
        {str(b.eyebrow)}</p>) : null;
    const heading = (
      <>{eyebrow}
      <h1 className="text-4xl font-bold tracking-tight sm:text-6xl" style={{ fontFamily: theme.headingFont }}>
        {str(b.heading) || page.title}
      </h1>
      {str(b.tagline) && (
        <p className="mt-3 text-lg font-medium" style={{ color: theme.primary }}>{str(b.tagline)}</p>)}
      </>);
    const sub = (cls: string, style?: React.CSSProperties) =>
      str(b.sub) ? <p className={cls} style={style}>{str(b.sub)}</p> : null;
    const cta = ctaButton(str(b.cta) || "Enquire now", b);
    switch (layout) {
      case "left": return (
        <section>
          <div className="max-w-2xl">{heading}{sub("mt-4 text-lg", { color: theme.muted })}{cta}</div>
          {image && <PageImg src={image} alt="" primary={theme.primary} accent={theme.accent} eager
            style={imageWidthStyle(b)}
            className="mt-10 aspect-video w-full rounded-3xl shadow-lg" />}
        </section>);
      case "split": return (
        <section className="grid items-center gap-10 sm:grid-cols-2">
          <div>{heading}{sub("mt-4 text-lg", { color: theme.muted })}{cta}</div>
          <PageImg src={image} alt="" primary={theme.primary} accent={theme.accent} eager
            style={imageWidthStyle(b)}
            className="aspect-[4/3] w-full rounded-3xl shadow-lg" />
        </section>);
      case "banner": return (
        <section className="relative left-1/2 w-screen max-w-[100vw] -translate-x-1/2">
          <PageImg src={image} alt="" primary={theme.primary} accent={theme.accent} eager
            className="absolute inset-0 h-full w-full" />
          <div aria-hidden className="absolute inset-0"
            style={{ background: "linear-gradient(to top, rgba(0,0,0,.72), rgba(0,0,0,.25) 55%, transparent)" }} />
          <div className="relative mx-auto flex min-h-[440px] max-w-5xl flex-col justify-end px-5 py-12 text-white sm:min-h-[520px] [&_h1+p]:!text-white/90">
            {heading}{sub("mt-3 max-w-2xl text-lg text-white/90")}<div>{cta}</div>
          </div>
        </section>);
      case "minimal": return (
        <section className="py-6">
          <p className="text-xs font-bold uppercase tracking-[0.2em]" style={{ color: theme.primary }}>{str(b.eyebrow) || brand}</p>
          <div className="mt-3 max-w-2xl">
            <h1 className="text-3xl font-bold tracking-tight sm:text-5xl" style={{ fontFamily: theme.headingFont }}>
              {str(b.heading) || page.title}
            </h1>
            {str(b.tagline) && <p className="mt-2 text-lg font-medium" style={{ color: theme.primary }}>{str(b.tagline)}</p>}
            {sub("mt-3 text-lg", { color: theme.muted })}
            <a href={blockCta(b).href} className="mt-5 inline-block font-semibold underline underline-offset-4"
              style={{ color: theme.primary }}>{str(b.cta) || "Enquire now"} →</a>
          </div>
          {image && <PageImg src={image} alt="" primary={theme.primary} accent={theme.accent} eager
            style={imageWidthStyle(b)} className="mt-10 h-52 w-full rounded-3xl" />}
        </section>);
      case "grid": {
        const tiles = (images.length ? images : image ? [image] : []).slice(0, 4);
        return (
          <section className="text-center">
            {heading}{sub("mx-auto mt-4 max-w-2xl text-lg", { color: theme.muted })}{cta}
            <div className="mt-10 grid grid-cols-2 gap-3 sm:grid-cols-4" style={imageWidthStyle(b)}>
              {tiles.map((src, i) => (
                <PageImg key={`${src}-${i}`} src={src} alt="" primary={theme.primary} accent={theme.accent}
                  className="aspect-square w-full rounded-2xl" />
              ))}
              {Array.from({ length: Math.max(0, 4 - tiles.length) }).map((_, i) => (
                <PageImg key={`tile-${i}`} src="" alt="" primary={i % 2 ? theme.accent : theme.primary} accent={i % 2 ? theme.primary : theme.accent}
                  className="aspect-square w-full rounded-2xl" />
              ))}
            </div>
          </section>);
      }
      default: return ( // center
        <section className="text-center">
          {heading}{sub("mx-auto mt-4 max-w-2xl text-lg", { color: theme.muted })}{cta}
          {image && <PageImg src={image} alt="" primary={theme.primary} accent={theme.accent} eager
            style={imageWidthStyle(b)}
            className="mt-10 aspect-video w-full rounded-3xl shadow-lg" />}
        </section>);
    }
  };

  const pricedSection = (b: PageBlock, kind: "services" | "pricing") => {
    const items = (Array.isArray(b.items) ? b.items : []) as Record<string, unknown>[];
    const v = VARIANTS[kind].includes(str(b.variant)) ? str(b.variant) : kind === "pricing" ? "grid" : "cards";
    const sec = sectionStyleFor(b, theme);
    if (v === "carousel") {
      const cats = (Array.isArray(b.categories) ? b.categories : [])
        .filter((c): c is Record<string, unknown> => !!c && typeof c === "object");
      const flat = cats.length
        ? cats.flatMap((c) => (Array.isArray(c.items) ? c.items : []) as Record<string, unknown>[])
        : items;
      if (!flat.length) return null;
      return <CarouselBlock theme={theme} brand={brand}
        block={{ ...b, slides: flat.map((it) => ({
          title: str(it.name), text: str(it.desc) || str(it.description),
          image: str(it.image),
          price: Number(it.price) > 0 ? Number(it.price) : undefined,
          sample: it.sample === true })) }} />;
    }
    const desc = (it: Record<string, unknown>) => str(it.desc) || str(it.description);
    let body: React.ReactNode;
    if (v === "list") {
      body = (
        <div className="mt-4 divide-y divide-black/10">
          {items.map((it, i) => (
            <div key={i} className="flex items-baseline justify-between gap-4 py-4">
              <span><span className="font-medium">{str(it.name)}</span>
                {desc(it) && <span className="block text-sm" style={{ color: theme.muted }}>{desc(it)}</span>}
                <DietaryBadges dietary={strArr(it.dietary)} /></span>
              {Number(it.price) > 0 && <span className="shrink-0 font-bold" style={{ color: theme.primary }}>{inr(Number(it.price))}</span>}
            </div>))}
        </div>);
    } else if (v === "grid") {
      body = (
        <div className="mt-6 grid gap-4 sm:grid-cols-3">
          {items.map((it, i) => (
            <div key={i} className={`${sec.cardClassName} text-center`} style={sec.cardStyle}>
              <p className="font-semibold">{str(it.name)}</p>
              <span className="flex justify-center"><DietaryBadges dietary={strArr(it.dietary)} /></span>
              {Number(it.price) > 0 && <p className="mt-2 text-3xl font-bold">{inr(Number(it.price))}</p>}
              {desc(it) && <p className="mt-1 text-sm" style={{ color: theme.muted }}>{desc(it)}</p>}
              {strArr(it.features).length > 0 && (
                <ul className="mt-3 space-y-1 text-sm" style={{ color: theme.muted }}>
                  {strArr(it.features).map((f) => <li key={f}>✓ {f}</li>)}
                </ul>)}
              {kind === "pricing" && (
                <a href={(resolveStoredLink(it, linkCtx) ?? defaultCta).href}
                  className="mt-4 inline-block px-5 py-2 text-sm font-semibold"
                  style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>Choose</a>)}
            </div>))}
        </div>);
    } else { // cards
      body = (
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {items.map((it, i) => (
            <div key={i} className={sec.cardClassName} style={sec.cardStyle}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-semibold">{str(it.name)}</span>
                {Number(it.price) > 0 && <span className="shrink-0 font-bold" style={{ color: theme.primary }}>{inr(Number(it.price))}</span>}
              </div>
              {desc(it) && <p className="mt-1 text-sm" style={{ color: theme.muted }}>{desc(it)}</p>}
              <DietaryBadges dietary={strArr(it.dietary)} />
              {strArr(it.features).length > 0 && (
                <ul className="mt-2 space-y-1 text-sm" style={{ color: theme.muted }}>
                  {strArr(it.features).map((f) => <li key={f}>✓ {f}</li>)}
                </ul>)}
            </div>))}
        </div>);
    }
    const categories = (Array.isArray(b.categories) ? b.categories : [])
      .filter((c): c is Record<string, unknown> => !!c && typeof c === "object")
      .map((c) => ({ name: str(c.name),
        items: (Array.isArray(c.items) ? c.items : []) as Record<string, unknown>[] }))
      .filter((c) => c.items.length);
    if (categories.length) {
      return (
        <section>{head(b, "Our menu")}
          {categories.map((cat) => (
            <div key={cat.name} className="mt-8">
              {cat.name && <h3 className="text-lg font-bold" style={{ fontFamily: theme.headingFont }}>{cat.name}</h3>}
              <div className="mt-2 divide-y divide-black/10">
                {cat.items.map((it, i) => (
                  <div key={i} className="flex items-baseline justify-between gap-4 py-3.5">
                    <span><span className="font-medium">{str(it.name)}</span>
                      {desc(it) && <span className="block text-sm" style={{ color: theme.muted }}>
                        {stripCategoryPrefix(desc(it), cat.name)}
                      </span>}
                      <DietaryBadges dietary={strArr(it.dietary)} /></span>
                    {Number(it.price) > 0 && <span className="shrink-0 font-bold" style={{ color: theme.primary }}>{inr(Number(it.price))}</span>}
                  </div>))}
              </div>
            </div>))}
        </section>
      );
    }
    return (
      <section>{head(b, kind === "pricing" ? "Pricing" : "Services")}{body}</section>
    );
  };

  return (
    <main id="top" style={{ background: theme.bg, color: theme.text, fontFamily: theme.bodyFont }}
      className="min-h-dvh overflow-x-clip">
      <PublicNav brand={brand} brandHref={brandHref}
        links={mergeNavLinks(siteNav, navLinks)}
        ctaLabel={str(hero?.cta) || "Enquire"} ctaHref={heroCta.href}
        ctaExternal={heroCta.external}
        bg={theme.bg} text={theme.text} muted={theme.muted}
        button={theme.button} buttonText={theme.buttonText}
        radius={theme.radius} headingFont={theme.headingFont} />
      <UtmCapture orgId={org.id} pageId={String(page.id)} />
      <div className="mx-auto max-w-5xl px-5 py-10 sm:py-14">
        {qa && (
          <QaPanel orgId={org.id} pageId={String(page.id)}
            pageTitle={page.title} pageUrl={back}
            ownerEmail={qa.ownerEmail} data={qa.data} />
        )}
        {!hasEnquiryForm && enquiryBanner}
        {!hasNewsletter && newsletterBanner}
        {(sp.sent || sp.error || sp.subscribed || sp.nerror) && (
          <script dangerouslySetInnerHTML={{ __html:
            // Strip ?sent/?error once shown so a refresh or shared link
            // does not reshow a stale banner. Keeps #enquire. (Broken
            // images hide themselves via PageImg's onError.)
            "history.replaceState(null,'',location.pathname+location.hash)"
          }} />)}
        <CartProvider>
        <div className="space-y-16 sm:space-y-20">
          {blocks.map((b) => {
            const items = (Array.isArray(b.items) ? b.items : []) as Record<string, unknown>[];
            const isBanner = b.type === "hero" && str(b.layout) === "banner";
            // Shared align/bg semantics; banner hero stays full-bleed.
            const sec = sectionStyleFor(b, theme);
            const wrapCls = `${isBanner ? "" : sec.className} scroll-mt-24`;
            const padY = Number(b.paddingY);
            const wrapStyle: React.CSSProperties = {
              ...(isBanner ? {} : sec.style),
              ...(Number.isFinite(padY)
                ? { paddingTop: Math.max(0, Math.min(96, padY)),
                    paddingBottom: Math.max(0, Math.min(96, padY)) }
                : {}),
            };
            const inner = (() => {
            switch (b.type) {
              case "hero": return heroSection(b);
              case "about": {
                const image = str(b.image);
                const text = (
                  <div>{head(b, "About")}
                    <p className="mt-3 leading-relaxed whitespace-pre-line" style={{ color: theme.muted }}>{str(b.text)}</p>
                  </div>);
                if (!image) return <section>{text}</section>;
                const img = <PageImg src={image} alt="" primary={theme.primary} accent={theme.accent}
                  style={imageWidthStyle(b)}
                  className="aspect-[4/3] w-full rounded-3xl shadow" />;
                return (
                  <section className="grid items-center gap-10 sm:grid-cols-2">
                    {str(b.variant) === "image-left" ? <>{img}{text}</> : <>{text}{img}</>}
                  </section>);
              }
              case "services": return pricedSection(b, "services");
              case "pricing": return pricedSection(b, "pricing");
              case "gallery": {
                const allImages = galleryImages(b, brand);
                const countCap = Number(b.count ?? b.maxCount ?? b.limit ??
                  b.maxImages ?? b.imageCount);
                const images = Number.isFinite(countCap) && countCap > 0
                  ? allImages.slice(0, Math.floor(countCap)) : allImages;
                if (!images.length) return null;
                const v = VARIANTS.gallery.includes(str(b.variant)) ? str(b.variant) : "grid";
                if (v === "carousel") return (
                  <CarouselBlock theme={theme} brand={brand}
                    block={{ ...b,
                      images: images.map((img) => img.src),
                      alts: images.map((img) => img.alt) }} />);
                const tile = (img: { src: string; alt: string }, i: number, cls: string) => (
                  <PageImg key={`${img.src}-${i}`} src={img.src} alt={img.alt}
                    primary={theme.primary} accent={theme.accent} className={cls} />
                );
                return (
                  <section>{head(b, "Gallery")}
                    <div style={imageWidthStyle(b)}>
                    {v === "masonry" ? (
                      <div className="mt-6 columns-2 gap-3 sm:columns-3">
                        {images.map((img, i) => tile(img, i,
                          `mb-3 w-full break-inside-avoid rounded-2xl ${["aspect-[4/3]", "aspect-square", "aspect-[3/4]"][i % 3]}`))}
                      </div>
                    ) : v === "list" ? (
                      <div className="mt-6 space-y-4">
                        {images.map((img, i) => tile(img, i, "aspect-video w-full rounded-3xl"))}
                      </div>
                    ) : (
                      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3">
                        {images.map((img, i) => tile(img, i, "aspect-square w-full rounded-2xl"))}
                      </div>
                    )}
                    </div>
                  </section>);
              }
              case "testimonials": case "reviews": {
                // Approved REAL reviews take precedence over generated
                // block items; block items are always sample-labelled
                // (stars hidden) and only show when no real review
                // exists. Invented reviews never render as real.
                const own = items
                  .map((it) => ({ quote: str(it.quote) || str(it.text),
                    name: str(it.name) || str(it.author) || str(it.customer_name),
                    sample: true,
                    rating: 0 }))
                  .filter((q) => q.quote);
                const real = [
                  ...approvedReviews.map((r) => ({ quote: r.quote, name: r.name,
                    sample: false, rating: r.rating })),
                  ...testimonials.map((t) => ({ quote: t.quote, name: t.customer_name,
                    sample: false, rating: 0 })),
                ].filter((q) => q.quote);
                const quotes = real.length ? real : own;
                if (!quotes.length) return null;
                const v = VARIANTS.testimonials.includes(str(b.variant)) ? str(b.variant) : "quotes";
                if (v === "carousel") return (
                  <CarouselBlock theme={theme} brand={brand}
                    heading={str(b.heading) || "What customers say"}
                    block={{ ...b, slides: quotes }} />);
                return (
                  <section>{head(b, "What customers say")}
                    {v === "list" ? (
                      <div className="mt-4 divide-y divide-black/10">
                        {quotes.map((q, i) => (
                          <blockquote key={i} className="py-5">
                            <p className="text-lg">“{q.quote}”</p>
                            <footer className="mt-1 text-sm font-semibold">
                              {q.name ? `— ${q.name}` : ""}
                              {q.sample && <span className="ml-2 rounded-full border border-current px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide opacity-70">Sample review</span>}
                            </footer>
                          </blockquote>))}
                      </div>
                    ) : (
                      <div className={`mt-6 grid gap-4 ${v === "grid" ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
                        {quotes.map((q, i) => (
                          <blockquote key={i} className={sec.cardClassName} style={sec.cardStyle}>
                            {!q.sample && q.rating > 0 && (
                              <p aria-label={`${q.rating} out of 5 stars`} className="text-2xl leading-none" style={{ color: theme.primary }}>
                                {"★".repeat(q.rating)}{"☆".repeat(5 - q.rating)}</p>)}
                            <p className="mt-2">“{q.quote}”</p>
                            <footer className="mt-3 text-sm font-semibold">
                              {q.name ? `— ${q.name}` : ""}
                              {q.sample && <span className="ml-2 rounded-full border border-current px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide opacity-70">Sample review</span>}
                            </footer>
                          </blockquote>))}
                      </div>
                    )}
                  </section>);
              }
              case "faq": {
                const v = VARIANTS.faq.includes(str(b.variant)) ? str(b.variant) : "accordion";
                const qa = items.map((it, i) => (
                  <details key={i} open={v === "open"} className={sec.cardClassName} style={sec.cardStyle}>
                    <summary className="cursor-pointer font-medium">{str(it.q)}</summary>
                    <p className="mt-2" style={{ color: theme.muted }}>{str(it.a)}</p>
                  </details>));
                return (
                  <section>{head(b, "FAQs")}
                    {v === "grid"
                      ? <div className="mt-5 grid items-start gap-3 sm:grid-cols-2">{qa}</div>
                      : <div className="mt-5 space-y-3">{qa}</div>}
                  </section>);
              }
              case "products": {
                const sellable = (products as {
                  name: string; description: string | null;
                  price_paise: number; active?: boolean | null;
                  menu_published?: boolean | null;
                }[]).filter((p) =>
                  p.active !== false && p.menu_published !== false);
                if (sellable.length && str(b.variant) === "carousel") return (
                  <CarouselBlock theme={theme} brand={brand}
                    heading={str(b.heading) || "Products"}
                    block={{ ...b, slides: sellable.slice(0, 12).map((p) => ({
                      title: p.name, text: p.description ?? "",
                      price: Math.round(p.price_paise / 100) })) }} />);
                return sellable.length ? (
                <section>{head(b, "Products")}
                  <div className="mt-6 grid gap-4 sm:grid-cols-3">
                    {sellable.slice(0, 12).map((p, i) => (
                      <div key={i} className={sec.cardClassName} style={sec.cardStyle}>
                        <p className="font-semibold">{p.name}</p>
                        {p.description && <p className="mt-1 text-sm" style={{ color: theme.muted }}>{p.description}</p>}
                        <p className="mt-2 font-bold">{inr(Math.round(p.price_paise / 100))}</p>
                      </div>))}
                  </div></section>) : null;
              }
              case "form": {
                // Dedupe: functional enquiry/newsletter blocks win.
                if (str(b.purpose) === "newsletter" && hasNewsletterBlock)
                  return null;
                if (str(b.purpose) !== "newsletter" && hasEnquiryBlock)
                  return null;
                formBlockCount += 1;
                const formId = formBlockCount === 1 ? "enquire" : `enquire-${formBlockCount}`;
                const purpose = str(b.purpose);
                const fields = (Array.isArray(b.fields) ? b.fields : [])
                  .filter((f): f is Record<string, unknown> =>
                    !!f && typeof f === "object" && !!(str(f.key) || str(f.id)));
                // This block's own Forms record (or the page-level
                // connected form when the block has no reference).
                const embeddedForm = purpose === "newsletter" ? null
                  : resolveEmbeddedForm(b, embeddedForms, connectedFormSlug);
                const showNlBanner = purpose === "newsletter" && !newsletterBannerShown;
                if (showNlBanner) newsletterBannerShown = true;
                return (
                <section id={formId}
                  className="scroll-mt-24 rounded-3xl p-5 shadow-sm sm:p-8" style={{ background: theme.surface }}>
                  {head(b, purpose === "newsletter" ? "Join our newsletter" : "Send an enquiry")}
                  {str(b.sub) && <p className="mt-2" style={{ color: theme.muted }}>{str(b.sub)}</p>}
                  {purpose === "newsletter" ? (
                    <>{showNlBanner && newsletterBanner}
                      {newsletterForm(formId, fields.some((f) => (str(f.key) || str(f.id)) === "name"))}</>
                  ) : embeddedForm ? (
                    <>{formBlockCount === 1 && enquiryBanner}
                    <form action={submitWebForm.bind(null, embeddedForm.slug)}
                      className="relative mt-5 space-y-4">
                      <HoneypotFields />
                      {/* Stay on this page after submitting (validated
                          server-side as a /p/... path) instead of being
                          thrown to the standalone /f form page. */}
                      <input type="hidden" name="return_to" value={back} />
                      <DynamicFormFields fields={embeddedForm.fields}
                        mode={embeddedForm.mode} submitLabel={embeddedForm.submitLabel}
                        startSlug={embeddedForm.slug} />
                    </form></>
                  ) : fields.length ? (
                    <>{formBlockCount === 1 && enquiryBanner}
                    <form action={submitEnquiry.bind(null, org.id, String(page.id), back)}
                      className="relative mt-5 grid grid-cols-1 gap-3 [&>*]:min-w-0 sm:grid-cols-2">
                      <HoneypotFields />
                      {fields.map((f, i) => (
                        <div key={str(f.key) || str(f.id) || i}
                          className={str(f.type) === "textarea" || str(f.type) === "message" ? "sm:col-span-2" : ""}>
                          <FieldControl field={f} />
                        </div>))}
                      {!fields.some((f) => (str(f.key) || str(f.id)) === "consent") && (
                        <label className="flex items-start gap-2 text-left text-sm sm:col-span-2" style={{ color: theme.muted }}>
                          <input type="checkbox" name="consent" required className="mt-0.5 h-4 w-4" />
                          <span>I agree to be contacted about this enquiry on phone/WhatsApp/email.</span>
                        </label>)}
                      <button className="px-6 py-3 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 sm:col-span-2"
                        style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>
                        {str(b.cta) || "Send enquiry"}</button>
                    </form></>
                  ) : (
                    <>{formBlockCount === 1 && enquiryBanner}{enquiryForm(true)}</>
                  )}
                </section>);
              }
              case "contact": {
                const hours = str(b.hours);
                let address = str(b.address);
                if (hours && address.endsWith(hours))
                  address = address.slice(0, -hours.length).replace(/[\s·-]+$/, "");
                const phone = str(b.phone);
                const email = str(b.email);
                const city = str(b.city) || str(b.location);
                const showForm = b.showForm === true && !hasEnquiryBlock;
                const showNewsletter = b.newsletter === true && !hasNewsletterBlock;
                if (!address && !phone && !email && !hours && !showForm && !showNewsletter)
                  return null;
                const mapQuery = str(b.mapQuery) ||
                  (address && !isPlaceholder(address) ? address : "") ||
                  (city && !isPlaceholder(city) ? `${brand} ${city}` : "");
                const telHref = phone.replace(/[^\d+]/g, "");
                const details = (
                  <div className="space-y-3">
                    {address && (
                      <p className={isPlaceholder(address) ? "italic" : ""}
                        style={{ color: theme.muted }}>
                        📍 <span className="whitespace-pre-line">{address}</span>
                      </p>)}
                    {phone && (
                      <p>📞 <a href={`tel:${telHref}`} className="font-semibold underline-offset-4 hover:underline">
                        {phone}</a></p>)}
                    {email && (
                      <p>✉️ <a href={`mailto:${email}`} className="underline-offset-4 hover:underline">{email}</a></p>)}
                    {hours && <p style={{ color: theme.muted }}>🕐 {hours}
                      {(b.hoursPlaceholder === true ||
                        /^Open daily · 8:00 AM – 10:00 PM$/.test(hours.trim())) &&
                        !/to be confirmed/i.test(hours)
                        ? " (hours to be confirmed — edit in Pages)" : ""}</p>}
                    {mapQuery && (
                      <>
                        <iframe title={`Map — ${brand}${city ? `, ${city}` : ""}`}
                          src={mapEmbedUrl(mapQuery)} loading="lazy"
                          referrerPolicy="no-referrer-when-downgrade"
                          className="h-64 w-full rounded-2xl border border-black/10" />
                        <p><a href={directionsUrl(mapQuery)} target="_blank" rel="noreferrer"
                          className="text-sm font-semibold underline underline-offset-4"
                          style={{ color: theme.primary }}>Get directions →</a></p>
                      </>)}
                  </div>
                );
                const showNlBanner = showNewsletter && !newsletterBannerShown;
                if (showNewsletter) newsletterBannerShown = true;
                const side = (showForm || showNewsletter) ? (
                  <div id={!blocks.some((x) => x.type === "form") && showForm ? "enquire" : undefined}
                    className="scroll-mt-24 rounded-3xl p-5 shadow-sm sm:p-6" style={{ background: theme.surface }}>
                    {showForm && <>{enquiryBanner}{enquiryForm(false)}</>}
                    {showNewsletter && (
                      <div className={showForm ? "mt-8 border-t border-black/10 pt-6" : ""}>
                        <h3 className="font-bold" style={{ fontFamily: theme.headingFont }}>
                          Join our newsletter</h3>
                        {showNlBanner && newsletterBanner}
                        {newsletterForm("section-contact")}
                      </div>)}
                  </div>
                ) : null;
                return (
                  <section>{head(b, "Contact")}
                    <div className={`mt-5 grid grid-cols-1 gap-8 [&>*]:min-w-0 ${side ? "md:grid-cols-2" : "max-w-2xl"}`}>
                      {details}{side}
                    </div>
                  </section>);
              }
              case "live-menu": return (
                <LiveMenuBlock ctx={flowCtx}
                  heading={str(b.heading) || "Our menu"} sub={str(b.sub) || undefined}
                  categories={menuCategories}
                  emptyText={liveMenuEmptyMessage || str(b.emptyState) || undefined}
                  variant={str(b.variant) || undefined}
                  orderHref={resolvePageLink(str(b.orderHref) || "action:order", linkCtx)?.href} />);
              case "order": return (
                <OrderBlock ctx={flowCtx}
                  heading={str(b.heading) || "Order online"} sub={str(b.sub) || undefined}
                  fulfillment={strArr(b.fulfillment)}
                  razorpayConfigured={Boolean(
                    process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET)}
                  paymentMethods={strArr(b.payment).length ? strArr(b.payment)
                    : strArr(b.paymentMethods)} />);
              case "reservation": return (
                <ReservationBlock ctx={flowCtx}
                  heading={str(b.heading) || "Reserve a table"}
                  sub={str(b.sub) || undefined} />);
              case "enquiry": return b.id !== firstBlockIdOf("enquiry") ? null : (
                <EnquiryBlock ctx={flowCtx}
                  heading={str(b.heading) || "Send an enquiry"}
                  sub={str(b.sub) || undefined}
                  fields={(Array.isArray(b.fields) ? b.fields : [])
                    .filter((f): f is Record<string, unknown> =>
                      !!f && typeof f === "object")} />);
              case "catering": return (
                <CateringBlock ctx={flowCtx}
                  heading={str(b.heading) || "Catering & custom orders"}
                  sub={str(b.sub) || undefined} />);
              case "support": return (
                <SupportBlock ctx={flowCtx}
                  heading={str(b.heading) || "Support"}
                  sub={str(b.sub) || undefined} faqs={supportFaqs} />);
              case "reviews-submit": return (
                <ReviewSubmitBlock ctx={flowCtx}
                  heading={str(b.heading) || "Leave a review"}
                  sub={str(b.sub) || undefined} />);
              case "newsletter": return b.id !== firstBlockIdOf("newsletter") ? null : (
                <NewsletterBlock ctx={flowCtx}
                  heading={str(b.heading) || "Join our newsletter"}
                  sub={str(b.sub) || undefined}
                  withName={(Array.isArray(b.fields) ? b.fields : [])
                    .some((f) => !!f && typeof f === "object" &&
                      String((f as Record<string, unknown>).key ??
                        (f as Record<string, unknown>).id ?? "") === "name")} />);
              case "whatsapp-cta": {
                const phone = str(b.phone) || whatsappPhone;
                // No phone: section omitted cleanly (nav filtered too).
                if (!phone.replace(/\D/g, "")) return null;
                const digits = phone.replace(/\D/g, "");
                return (
                  <>
                    <WhatsAppCtaBlock ctx={flowCtx}
                      heading={str(b.heading) || "Chat on WhatsApp"}
                      sub={str(b.sub) || undefined}
                      phone={phone}
                      message={str(b.message) || undefined}
                      label={str(b.label) || str(b.buttonLabel) || str(b.cta) || undefined} />
                    <a href={`https://wa.me/${digits}${str(b.message) ? `?text=${encodeURIComponent(str(b.message))}` : ""}`}
                      target="_blank" rel="noreferrer" aria-label="Chat on WhatsApp"
                      className="fixed right-4 bottom-[max(1.25rem,env(safe-area-inset-bottom))] z-40 max-w-[calc(100vw-2rem)] rounded-full bg-[#25D366] px-5 py-3 font-semibold text-white shadow-xl focus-visible:outline-2 focus-visible:outline-offset-2 sm:right-5">
                      💬 WhatsApp</a>
                  </>);
              }
              case "location": return (
                <LocationBlock ctx={flowCtx}
                  heading={str(b.heading) || "Location & hours"}
                  address={str(b.address) || undefined}
                  hours={Array.isArray(b.hours) ? strArr(b.hours) : str(b.hours) || undefined}
                  hoursPlaceholder={(b.hoursPlaceholder === true ||
                    /^Open daily · 8:00 AM – 10:00 PM$/.test(str(b.hours).trim())) &&
                    !/to be confirmed/i.test(str(b.hours))}
                  phone={str(b.phone) || undefined}
                  email={str(b.email) || undefined}
                  city={str(b.city) || str(b.location) || undefined}
                  mapQuery={b.showMap === false ? undefined
                    : str(b.mapQuery) || undefined}
                  mapEmbedUrl={b.showMap === false ? undefined
                    : str(b.mapEmbedUrl) || undefined}
                  directionsHref={str(b.directionsHref) || undefined} />);
              case "cta": return (
                <section className="rounded-3xl p-6 text-center shadow sm:p-12" style={{ background: theme.primary, color: theme.accent }}>
                  <h2 className="text-2xl font-bold sm:text-3xl" style={{ fontFamily: theme.headingFont }}>
                    {str(b.heading) || "Ready to start?"}
                  </h2>
                  {str(b.sub) && <p className="mt-2 opacity-90">{str(b.sub)}</p>}
                  <a href={blockCta(b).href}
                    {...(blockCta(b).external ? { target: "_blank", rel: "noreferrer" } : {})}
                    className="mt-6 inline-block bg-white px-6 py-3 font-semibold text-emerald-950"
                    style={{ borderRadius: theme.radius }}>{str(b.cta) || "Enquire"}</a>
                  {extraButtons(b)}
                </section>);
              case "whatsapp": return b.phone &&
                !blocks.some((x) => x.type === "whatsapp-cta" &&
                  (str(x.phone) || whatsappPhone)) ? (
                <a key={b.id} href={`https://wa.me/${str(b.phone).replace(/\D/g, "")}`} target="_blank" rel="noreferrer"
                  className="fixed right-4 bottom-[max(1.25rem,env(safe-area-inset-bottom))] z-40 max-w-[calc(100vw-2rem)] rounded-full bg-[#25D366] px-5 py-3 font-semibold text-white shadow-xl sm:right-5">
                  💬 WhatsApp</a>) : null;
              case "footer": {
                const credits = [...new Set(blocks.flatMap((x) => [
                  ...(typeof x.imageCredit === "string" ? [x.imageCredit] : []),
                  ...(Array.isArray(x.credits) ? x.credits.filter((c): c is string => typeof c === "string") : []),
                ]))];
                // Socials: socialLinks [{label, href|url}] and/or social [label].
                // Only real https URLs become links; a bare label renders as
                // text (never a guessed profile URL).
                const rawSocial = [
                  ...(Array.isArray(b.socialLinks) ? b.socialLinks : []),
                  ...strArr(b.social).map((label) => ({ label })),
                ];
                const socials: { label: string; href: string }[] = [];
                for (const entry of rawSocial) {
                  const o = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
                  const label = str(o.label) || str(o.name);
                  if (!label || socials.some((x) => x.label.toLowerCase() === label.toLowerCase())) continue;
                  const href = str(o.href) || str(o.url);
                  socials.push({ label, href: /^https:\/\//.test(href) ? href : "" });
                }
                const socialIcon = (label: string) =>
                  /instagram/i.test(label) ? "◎" : /facebook/i.test(label) ? "f"
                  : /youtube/i.test(label) ? "▶" : /twitter|\bx\b/i.test(label) ? "𝕏"
                  : /linkedin/i.test(label) ? "in" : /whatsapp/i.test(label) ? "✆" : "↗";
                return (
                <footer className="border-t border-black/10 pt-6 text-center text-sm" style={{ color: theme.muted }}>
                  {socials.length > 0 && (
                    <nav aria-label="Social links" className="mb-4 flex flex-wrap justify-center gap-2">
                      {socials.map((x) => x.href ? (
                        <a key={x.label} href={x.href} target="_blank" rel="noreferrer"
                          className="rounded-full border border-black/10 px-4 py-2 font-semibold hover:underline"
                          style={{ background: theme.surface, color: theme.text }}>
                          <span aria-hidden className="mr-1.5">{socialIcon(x.label)}</span>{x.label}
                        </a>
                      ) : (
                        <span key={x.label} className="rounded-full border border-black/10 px-4 py-2 font-semibold"
                          style={{ background: theme.surface }}>
                          <span aria-hidden className="mr-1.5">{socialIcon(x.label)}</span>{x.label}
                        </span>
                      ))}
                    </nav>)}
                  {siteNav.length > 0 && (
                    <nav aria-label="Site pages" className="mb-4 flex flex-wrap justify-center gap-x-5 gap-y-2">
                      {siteNav.map((n) => (
                        <a key={n.href + n.label} href={n.href}
                          aria-current={n.current ? "page" : undefined}
                          className={n.current ? "font-bold underline underline-offset-4" : "font-medium hover:underline underline-offset-4"}>
                          {n.label}</a>
                      ))}
                    </nav>)}
                  {str(b.text) || `© ${org.name}`} · Powered by YourBizz
                  {credits.length > 0 && (
                    <span className="mt-1 block text-xs opacity-80">{credits.join(" · ")}</span>)}
                </footer>); }
              case "carousel": return (
                <CarouselBlock block={b} theme={theme} brand={brand} />);
              case "custom-list": {
                const live = customModuleBlocks.get(String(b.id));
                // Bound + module resolved: live records/screens/form.
                // Otherwise the static block items, exactly as before.
                if (live?.module) return (
                  <CustomModuleBlock ctx={flowCtx}
                    heading={str(b.heading) || live.module.name}
                    sub={str(b.sub) || undefined}
                    data={live}
                    submitLabel={str(b.submitLabel) || undefined}
                    action={b.allowSubmit === true
                      ? (fd) => submitCustomModuleFlow(
                          flowCtx.orgId, flowCtx.pageId,
                          String(b.moduleSlug ?? ""), fd)
                      : undefined} />);
                return (
                  <CustomListBlock block={b} theme={theme} brand={brand} />);
              }
              case "app-screen": return (
                <AppScreenBlock ctx={flowCtx} block={b} />);
              case "quote": return (
                <QuoteBlock ctx={flowCtx}
                  heading={str(b.heading) || "Request a quote"}
                  sub={str(b.sub) || undefined}
                  fields={(Array.isArray(b.fields) ? b.fields : [])
                    .filter((f): f is Record<string, unknown> =>
                      !!f && typeof f === "object")} />);
              case "appointment": return (
                <AppointmentBlock ctx={flowCtx}
                  heading={str(b.heading) || "Book an appointment"}
                  sub={str(b.sub) || undefined}
                  fields={(Array.isArray(b.fields) ? b.fields : [])
                    .filter((f): f is Record<string, unknown> =>
                      !!f && typeof f === "object")} />);
              default: return null;
            }
            })();
            if (!inner) return null;
            if (b.type === "whatsapp") return <div key={b.id}>{inner}</div>;
            return (
              <Reveal key={b.id} id={sectionId(b.type)} className={wrapCls} style={wrapStyle}>
                {inner}
              </Reveal>
            );
          })}
        </div>
        </CartProvider>
      </div>
    </main>
  );
}
