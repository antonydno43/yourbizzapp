import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { createServiceClient, createClient } from "@/lib/supabase/server";
import { resolveDesign, type PageBlock, type PageDesign } from "@/lib/urbis/generate";
import { scoreLead } from "@/lib/ai-engine";
import { cleanText, isValidEmail } from "@/lib/security";
import { rateLimitRequest } from "@/lib/rate-limit";
import {
  ENQUIRY_RATE_LIMIT,
  ENQUIRY_RATE_WINDOW_MS,
  classifyLeadInsertError,
  enquiryErrorMessage,
  enquiryRateKey,
  enquiryRedirectPath,
  validateEnquiry,
} from "@/lib/page-enquiry";
import { redirect } from "next/navigation";

async function loadPage(orgSlug: string, pageSlug: string) {
  let supabase;
  try { supabase = await createServiceClient(); } catch { supabase = await createClient(); }
  const { data: org } = await supabase.from("organizations").select("id, name, slug").eq("slug", orgSlug).maybeSingle();
  if (!org) return null;
  let { data: page } = await supabase.from("pages").select("*")
    .eq("org_id", org.id).eq("slug", pageSlug).eq("is_published", true).is("deleted_at", null).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!page) {
    // Pre Pages-pro migration fallback (no deleted_at column).
    ({ data: page } = await supabase.from("pages").select("*")
      .eq("org_id", org.id).eq("slug", pageSlug).eq("is_published", true).maybeSingle());
  }
  if (!page) return null;
  const [{ data: testimonials }, { data: products }] = await Promise.all([
    supabase.from("testimonials").select("customer_name, quote").eq("org_id", org.id).eq("approved", true).limit(6)
      .then((r) => r, () => ({ data: [] })),
    supabase.from("products").select("name, price_paise, description").eq("org_id", org.id).eq("active", true).limit(12)
      .then((r) => r, () => ({ data: [] })),
  ]);
  return { org, page, testimonials: testimonials ?? [], products: products ?? [] };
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
  if (String(formData.get("website") ?? "")) redirect(enquiryRedirectPath(back, "sent")); // honeypot
  // rateLimitRequest returns true when the request is ALLOWED (count <= limit).
  // Fail open if the limiter itself errors — never block a real enquiry on it.
  const allowed = await rateLimitRequest(
    enquiryRateKey(pageId), ENQUIRY_RATE_LIMIT, ENQUIRY_RATE_WINDOW_MS
  ).catch(() => true);
  if (!allowed) redirect(enquiryRedirectPath(back, "rate"));
  const name = cleanText(formData.get("name"), 120);
  const phone = cleanText(formData.get("phone"), 20);
  const email = cleanText(formData.get("email"), 160);
  const message = cleanText(formData.get("message"), 1000);
  if (validateEnquiry({ name, phone, email })) redirect(enquiryRedirectPath(back, "fields"));
  const validEmail = isValidEmail(email) ? email : null;
  try {
    const svc = await createServiceClient();
    const parts = name.split(/\s+/);
    const lead = {
      org_id: orgId, first_name: parts[0], last_name: parts.slice(1).join(" ") || "-",
      phone: phone || null, email: validEmail, source: "website",
      rating: "warm", score: scoreLead({ source: "website", status: "new", hasEmail: !!validEmail, hasPhone: !!phone,
        hasCompany: false, daysSinceCreated: 0, activityCount: 0, lastActivityDaysAgo: 0 }).score,
      ...(message ? { company: message.slice(0, 120) } : {}),
    };
    // Attribute the lead to this page; if leads.page_id is not migrated yet,
    // retry without it rather than losing the enquiry.
    let { error } = await svc.from("leads").insert({ ...lead, page_id: pageId });
    if (classifyLeadInsertError(error) === "missing-page-id") {
      ({ error } = await svc.from("leads").insert(lead));
    }
    const kind = classifyLeadInsertError(error);
    if (kind === "duplicate") {
      // Same email already a lead for this org (unique index): the enquiry
      // counts as received. Best-effort refresh of phone/message on the
      // existing lead so the new enquiry details are not lost.
      if (validEmail) {
        const patch: Record<string, string> = { updated_at: new Date().toISOString() };
        if (phone) patch.phone = phone;
        if (message) patch.company = message.slice(0, 120);
        await svc.from("leads").update(patch).eq("org_id", orgId)
          .ilike("email", validEmail.replace(/[%_\\]/g, "\\$&"))
          .then(() => undefined, () => undefined);
      }
    } else if (kind) {
      redirect(enquiryRedirectPath(back, "unavailable"));
    }
  } catch (err) {
    // redirect() throws NEXT_REDIRECT — let it through; anything else is a
    // real failure (e.g. service client unavailable).
    if (err && typeof err === "object" && "digest" in err &&
        String((err as { digest?: unknown }).digest).startsWith("NEXT_REDIRECT")) throw err;
    redirect(enquiryRedirectPath(back, "unavailable"));
  }
  redirect(enquiryRedirectPath(back, "sent"));
}

// ---- block rendering helpers (layout/image/variant are all optional;
// older blocks without them render as before, unknown values fall back) ----
const str = (v: unknown) => (typeof v === "string" ? v : "");
const strArr = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : [];
const HERO_LAYOUTS = ["center", "left", "split", "banner", "minimal", "grid"];
const VARIANTS: Record<string, string[]> = {
  services: ["cards", "list", "grid"],
  pricing: ["grid", "cards", "list"],
  testimonials: ["quotes", "grid", "list"],
  faq: ["accordion", "open", "grid"],
  gallery: ["grid", "masonry", "list"],
};
type Theme = ReturnType<typeof resolveDesign>;

/** Image over a gradient: a broken URL hides (script below) and the
 *  gradient + initial shows instead of a broken-image icon. */
function PageImg({ src, alt, className, theme, label, eager = false }: {
  src: string; alt: string; className: string; theme: Theme; label: string; eager?: boolean;
}) {
  return (
    <div className={`relative overflow-hidden ${className}`}
      style={{ background: `linear-gradient(135deg, ${theme.primary}, ${theme.accent})` }}>
      <span aria-hidden className="absolute inset-0 flex items-center justify-center text-5xl font-bold text-white/70">
        {(label.trim()[0] ?? "✦").toUpperCase()}
      </span>
      {src && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={alt} data-fb loading={eager ? "eager" : "lazy"}
          className="absolute inset-0 h-full w-full object-cover" />
      )}
    </div>
  );
}

export default async function PublicPage({ params, searchParams }: {
  params: Promise<{ orgSlug: string; pageSlug: string }>;
  searchParams: Promise<{ sent?: string; error?: string }>;
}) {
  const { orgSlug, pageSlug } = await params;
  const sp = await searchParams;
  const data = await loadPage(orgSlug, pageSlug);
  if (!data) notFound();
  const { org, page, testimonials, products } = data;
  const theme = resolveDesign(page.theme, (page as Record<string, unknown>).design as PageDesign | null);
  const blocks = ((page.blocks ?? []) as PageBlock[]).filter((b) => !b.hidden);
  // Best-effort view count (Pages-pro migration); never blocks rendering.
  try {
    const svc = await createServiceClient();
    await svc.rpc("increment_page_view", { p_org_id: org.id, p_slug: pageSlug });
  } catch { /* pre-migration */ }
  const back = `/p/${orgSlug}/${pageSlug}`;
  const inr = (n: number) => `₹${Number(n).toLocaleString("en-IN")}`;
  const errorMessage = enquiryErrorMessage(sp.error);
  const connectedForm = str((page as Record<string, unknown>).connected_form_slug);
  const hasEnquiryForm = blocks.some((b) => b.type === "form" && !b.formSlug && !connectedForm);
  const hero = blocks.find((b) => b.type === "hero");
  const whatsappPhone = str(blocks.find((b) => b.type === "whatsapp")?.phone).replace(/\D/g, "");
  const contactPhone = str(blocks.find((b) => b.type === "contact")?.phone).replace(/[^\d+]/g, "");
  const ctaHref = blocks.some((b) => b.type === "form") ? "#enquire"
    : whatsappPhone ? `https://wa.me/${whatsappPhone}`
    : contactPhone ? `tel:${contactPhone}` : "#enquire";
  const brand = theme.brandName || org.name || page.title;
  const navLinks = ([
    ["services", "Services"], ["pricing", "Pricing"], ["gallery", "Gallery"],
    ["testimonials", "Reviews"], ["faq", "FAQs"], ["contact", "Contact"],
  ] as const).filter(([type]) => blocks.some((b) => b.type === type));
  // Multi-page site nav (Studio): sibling pages stored on the hero block.
  const siteNav = (Array.isArray(hero?.navLinks) ? hero.navLinks : [])
    .filter((n): n is Record<string, unknown> => !!n && typeof n === "object")
    .map((n) => ({ label: str(n.label), slug: str(n.slug) }))
    .filter((n) => n.label && /^[a-z0-9][a-z0-9-]{0,79}$/.test(n.slug));
  // Secondary buttons added by chat edits (buttons[1..] / secondaryCta).
  const extraButtons = (b: PageBlock) => {
    const btns = (Array.isArray(b.buttons) ? b.buttons : [])
      .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
      .slice(1)
      .map((x) => ({ label: str(x.label), href: str(x.href) }))
      .filter((x) => x.label && /^(https:\/\/|mailto:|tel:|#|\/)/.test(x.href));
    if (!btns.length && str(b.secondaryCta) && str(b.secondaryHref))
      btns.push({ label: str(b.secondaryCta), href: str(b.secondaryHref) });
    return btns.map((x) => (
      <a key={x.label + x.href} href={x.href} className="mt-7 ml-3 inline-block border-2 px-7 py-3.5 font-semibold"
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
  const seenTypes = new Set<string>();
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
  const ctaButton = (label: string, b?: PageBlock) => (
    <>
      <a href={str(b?.ctaHref) || ctaHref} className="mt-7 inline-block px-7 py-3.5 font-semibold shadow"
        style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>{label}</a>
      {b ? extraButtons(b) : null}
    </>
  );

  const heroSection = (b: PageBlock) => {
    const image = str(b.image);
    const images = strArr(b.images);
    const layout = HERO_LAYOUTS.includes(str(b.layout))
      ? str(b.layout) : image || images.length ? "split" : "center";
    const heading = (
      <h1 className="text-4xl font-bold tracking-tight sm:text-6xl" style={{ fontFamily: theme.headingFont }}>
        {str(b.heading) || page.title}
      </h1>);
    const sub = (cls: string, style?: React.CSSProperties) =>
      str(b.sub) ? <p className={cls} style={style}>{str(b.sub)}</p> : null;
    const cta = ctaButton(str(b.cta) || "Enquire now", b);
    switch (layout) {
      case "left": return (
        <section>
          <div className="max-w-2xl">{heading}{sub("mt-4 text-lg", { color: theme.muted })}{cta}</div>
          {image && <PageImg src={image} alt="" label={brand} theme={theme} eager
            className="mt-10 aspect-video w-full rounded-3xl shadow-lg" />}
        </section>);
      case "split": return (
        <section className="grid items-center gap-10 sm:grid-cols-2">
          <div>{heading}{sub("mt-4 text-lg", { color: theme.muted })}{cta}</div>
          <PageImg src={image} alt="" label={brand} theme={theme} eager
            className="aspect-[4/3] w-full rounded-3xl shadow-lg" />
        </section>);
      case "banner": return (
        <section className="relative left-1/2 w-screen max-w-[100vw] -translate-x-1/2">
          <PageImg src={image} alt="" label={brand} theme={theme} eager
            className="absolute inset-0 h-full w-full" />
          <div aria-hidden className="absolute inset-0"
            style={{ background: "linear-gradient(to top, rgba(0,0,0,.72), rgba(0,0,0,.25) 55%, transparent)" }} />
          <div className="relative mx-auto flex min-h-[440px] max-w-5xl flex-col justify-end px-5 py-12 text-white sm:min-h-[520px]">
            {heading}{sub("mt-3 max-w-2xl text-lg text-white/90")}<div>{cta}</div>
          </div>
        </section>);
      case "minimal": return (
        <section className="py-6">
          <p className="text-xs font-bold uppercase tracking-[0.2em]" style={{ color: theme.primary }}>{brand}</p>
          <div className="mt-3 max-w-2xl">
            <h1 className="text-3xl font-bold tracking-tight sm:text-5xl" style={{ fontFamily: theme.headingFont }}>
              {str(b.heading) || page.title}
            </h1>
            {sub("mt-3 text-lg", { color: theme.muted })}
            <a href={ctaHref} className="mt-5 inline-block font-semibold underline underline-offset-4"
              style={{ color: theme.primary }}>{str(b.cta) || "Enquire now"} →</a>
          </div>
          {image && <PageImg src={image} alt="" label={brand} theme={theme} eager
            className="mt-10 h-52 w-full rounded-3xl" />}
        </section>);
      case "grid": {
        const tiles = (images.length ? images : image ? [image] : []).slice(0, 4);
        return (
          <section className="text-center">
            {heading}{sub("mx-auto mt-4 max-w-2xl text-lg", { color: theme.muted })}{cta}
            <div className="mt-10 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {tiles.map((src, i) => (
                <PageImg key={`${src}-${i}`} src={src} alt="" label={brand} theme={theme}
                  className="aspect-square w-full rounded-2xl" />
              ))}
              {Array.from({ length: Math.max(0, 4 - tiles.length) }).map((_, i) => (
                <PageImg key={`tile-${i}`} src="" alt="" label={i % 2 ? "✦" : brand} theme={theme}
                  className="aspect-square w-full rounded-2xl" />
              ))}
            </div>
          </section>);
      }
      default: return ( // center
        <section className="text-center">
          {heading}{sub("mx-auto mt-4 max-w-2xl text-lg", { color: theme.muted })}{cta}
          {image && <PageImg src={image} alt="" label={brand} theme={theme} eager
            className="mt-10 aspect-video w-full rounded-3xl shadow-lg" />}
        </section>);
    }
  };

  const pricedSection = (b: PageBlock, kind: "services" | "pricing") => {
    const items = (Array.isArray(b.items) ? b.items : []) as Record<string, unknown>[];
    const v = VARIANTS[kind].includes(str(b.variant)) ? str(b.variant) : kind === "pricing" ? "grid" : "cards";
    const desc = (it: Record<string, unknown>) => str(it.desc) || str(it.description);
    let body: React.ReactNode;
    if (v === "list") {
      body = (
        <div className="mt-4 divide-y divide-black/10">
          {items.map((it, i) => (
            <div key={i} className="flex items-baseline justify-between gap-4 py-4">
              <span><span className="font-medium">{str(it.name)}</span>
                {desc(it) && <span className="block text-sm" style={{ color: theme.muted }}>{desc(it)}</span>}</span>
              {Number(it.price) > 0 && <span className="shrink-0 font-bold" style={{ color: theme.primary }}>{inr(Number(it.price))}</span>}
            </div>))}
        </div>);
    } else if (v === "grid") {
      body = (
        <div className="mt-6 grid gap-4 sm:grid-cols-3">
          {items.map((it, i) => (
            <div key={i} className="rounded-3xl p-6 text-center shadow-sm" style={{ background: theme.surface }}>
              <p className="font-semibold">{str(it.name)}</p>
              {Number(it.price) > 0 && <p className="mt-2 text-3xl font-bold">{inr(Number(it.price))}</p>}
              {desc(it) && <p className="mt-1 text-sm" style={{ color: theme.muted }}>{desc(it)}</p>}
              {strArr(it.features).length > 0 && (
                <ul className="mt-3 space-y-1 text-sm" style={{ color: theme.muted }}>
                  {strArr(it.features).map((f) => <li key={f}>✓ {f}</li>)}
                </ul>)}
              {kind === "pricing" && (
                <a href={ctaHref} className="mt-4 inline-block px-5 py-2 text-sm font-semibold"
                  style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>Choose</a>)}
            </div>))}
        </div>);
    } else { // cards
      body = (
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {items.map((it, i) => (
            <div key={i} className="rounded-3xl p-5 shadow-sm" style={{ background: theme.surface }}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-semibold">{str(it.name)}</span>
                {Number(it.price) > 0 && <span className="shrink-0 font-bold" style={{ color: theme.primary }}>{inr(Number(it.price))}</span>}
              </div>
              {desc(it) && <p className="mt-1 text-sm" style={{ color: theme.muted }}>{desc(it)}</p>}
              {strArr(it.features).length > 0 && (
                <ul className="mt-2 space-y-1 text-sm" style={{ color: theme.muted }}>
                  {strArr(it.features).map((f) => <li key={f}>✓ {f}</li>)}
                </ul>)}
            </div>))}
        </div>);
    }
    return (
      <section>{head(b, kind === "pricing" ? "Pricing" : "Services")}{body}</section>
    );
  };

  return (
    <main style={{ background: theme.bg, color: theme.text, fontFamily: theme.bodyFont }}
      className="min-h-dvh overflow-x-clip">
      <header className="sticky top-0 z-30 border-b border-black/5 backdrop-blur"
        style={{ background: `color-mix(in srgb, ${theme.bg} 88%, transparent)` }}>
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-5 py-3">
          <span className="truncate text-lg font-bold" style={{ fontFamily: theme.headingFont }}>{brand}</span>
          <nav className="hidden items-center gap-5 text-sm font-medium md:flex" style={{ color: theme.muted }}>
            {siteNav.map((n) => (
              <a key={n.slug} href={`/p/${orgSlug}/${n.slug}`} aria-current={n.slug === pageSlug ? "page" : undefined}
                className={n.slug === pageSlug ? "font-bold underline" : "hover:underline"}>{n.label}</a>
            ))}
            {!siteNav.length && navLinks.map(([type, label]) => (
              <a key={type} href={`#section-${type}`} className="hover:underline">{label}</a>
            ))}
          </nav>
          <a href={ctaHref} className="shrink-0 px-5 py-2.5 text-sm font-semibold shadow"
            style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>
            {str(hero?.cta) || "Enquire"}
          </a>
        </div>
      </header>
      <div className="mx-auto max-w-5xl px-5 py-10 sm:py-14">
        {!hasEnquiryForm && enquiryBanner}
        <script dangerouslySetInnerHTML={{ __html:
          // Smooth anchor scrolling; hide broken images (gradient behind
          // shows); strip ?sent/?error once shown so a refresh or shared
          // link does not reshow a stale banner. Keeps #enquire.
          "document.documentElement.style.scrollBehavior='smooth';" +
          "document.querySelectorAll('img[data-fb]').forEach(function(i){" +
          "var hide=function(){i.style.display='none'};" +
          "i.addEventListener('error',hide);" +
          "if(i.complete&&i.naturalWidth===0)hide()});" +
          ((sp.sent || sp.error) ? "history.replaceState(null,'',location.pathname+location.hash)" : "")
        }} />
        <div className="space-y-16 sm:space-y-20">
          {blocks.map((b) => {
            const items = (Array.isArray(b.items) ? b.items : []) as Record<string, unknown>[];
            const isBanner = b.type === "hero" && str(b.layout) === "banner";
            const wrapCls = `${b.type !== "hero" && b.align === "center" ? "text-center [&_h2]:text-center" : b.type !== "hero" && b.align === "right" ? "text-right" : ""} ${!isBanner && b.bg && b.bg !== "none" ? "rounded-3xl p-6 sm:p-8" : ""} scroll-mt-24`;
            const wrapStyle = b.bg === "surface" ? { background: theme.surface } : b.bg === "accent" ? { background: theme.accent } : undefined;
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
                const img = <PageImg src={image} alt="" label={brand} theme={theme}
                  className="aspect-[4/3] w-full rounded-3xl shadow" />;
                return (
                  <section className="grid items-center gap-10 sm:grid-cols-2">
                    {str(b.variant) === "image-left" ? <>{img}{text}</> : <>{text}{img}</>}
                  </section>);
              }
              case "services": return pricedSection(b, "services");
              case "pricing": return pricedSection(b, "pricing");
              case "gallery": {
                const images = strArr(b.images);
                if (!images.length) return null;
                const v = VARIANTS.gallery.includes(str(b.variant)) ? str(b.variant) : "grid";
                return (
                  <section>{head(b, "Gallery")}
                    {v === "masonry" ? (
                      <div className="mt-6 columns-2 gap-3 sm:columns-3">
                        {images.map((src, i) => (
                          <PageImg key={`${src}-${i}`} src={src} alt="" label={brand} theme={theme}
                            className={`mb-3 w-full break-inside-avoid rounded-2xl ${["aspect-[4/3]", "aspect-square", "aspect-[3/4]"][i % 3]}`} />
                        ))}
                      </div>
                    ) : v === "list" ? (
                      <div className="mt-6 space-y-4">
                        {images.map((src, i) => (
                          <PageImg key={`${src}-${i}`} src={src} alt="" label={brand} theme={theme}
                            className="aspect-video w-full rounded-3xl" />
                        ))}
                      </div>
                    ) : (
                      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3">
                        {images.map((src, i) => (
                          <PageImg key={`${src}-${i}`} src={src} alt="" label={brand} theme={theme}
                            className="aspect-square w-full rounded-2xl" />
                        ))}
                      </div>
                    )}
                  </section>);
              }
              case "testimonials": {
                const own = items
                  .map((it) => ({ quote: str(it.quote) || str(it.text),
                    name: str(it.name) || str(it.author) || str(it.customer_name) }))
                  .filter((q) => q.quote);
                const quotes = own.length ? own
                  : testimonials.map((t) => ({ quote: t.quote, name: t.customer_name }));
                if (!quotes.length) return null;
                const v = VARIANTS.testimonials.includes(str(b.variant)) ? str(b.variant) : "quotes";
                return (
                  <section>{head(b, "What customers say")}
                    {v === "list" ? (
                      <div className="mt-4 divide-y divide-black/10">
                        {quotes.map((q, i) => (
                          <blockquote key={i} className="py-5">
                            <p className="text-lg">“{q.quote}”</p>
                            {q.name && <footer className="mt-1 text-sm font-semibold">— {q.name}</footer>}
                          </blockquote>))}
                      </div>
                    ) : (
                      <div className={`mt-6 grid gap-4 ${v === "grid" ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
                        {quotes.map((q, i) => (
                          <blockquote key={i} className="rounded-3xl p-6 shadow-sm" style={{ background: theme.surface }}>
                            <p aria-hidden className="text-2xl leading-none" style={{ color: theme.primary }}>★★★★★</p>
                            <p className="mt-2">“{q.quote}”</p>
                            {q.name && <footer className="mt-3 text-sm font-semibold">— {q.name}</footer>}
                          </blockquote>))}
                      </div>
                    )}
                  </section>);
              }
              case "faq": {
                const v = VARIANTS.faq.includes(str(b.variant)) ? str(b.variant) : "accordion";
                const qa = items.map((it, i) => (
                  <details key={i} open={v === "open"} className="rounded-2xl p-4" style={{ background: theme.surface }}>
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
              case "products": return products.length ? (
                <section>{head(b, "Products")}
                  <div className="mt-6 grid gap-4 sm:grid-cols-3">
                    {products.map((p, i) => (
                      <div key={i} className="rounded-3xl p-5 shadow-sm" style={{ background: theme.surface }}>
                        <p className="font-semibold">{p.name}</p>
                        {p.description && <p className="mt-1 text-sm" style={{ color: theme.muted }}>{p.description}</p>}
                        <p className="mt-2 font-bold">{inr(Math.round(p.price_paise / 100))}</p>
                      </div>))}
                  </div></section>) : null;
              case "form": return (
                <section id="enquire" className="scroll-mt-24 rounded-3xl p-6 shadow-sm sm:p-8" style={{ background: theme.surface }}>
                  {head(b, "Send an enquiry")}
                  {!b.formSlug && !connectedForm && enquiryBanner}
                  {(b.formSlug || connectedForm) ? (
                    <p className="mt-3"><a className="font-semibold underline" href={`/f/${str(b.formSlug) || connectedForm}`}>Open the enquiry form →</a></p>
                  ) : (
                    <form action={submitEnquiry.bind(null, org.id, String(page.id), back)} className="mt-5 grid gap-3 sm:grid-cols-2">
                      <input name="website" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden />
                      <input name="name" required placeholder="Your name" className="rounded-xl border border-black/10 bg-white px-4 py-3 text-slate-900" />
                      <input name="phone" placeholder="Phone / WhatsApp" className="rounded-xl border border-black/10 bg-white px-4 py-3 text-slate-900" />
                      <input name="email" type="email" placeholder="Email" className="rounded-xl border border-black/10 bg-white px-4 py-3 text-slate-900" />
                      <input name="message" placeholder="What do you need?" className="rounded-xl border border-black/10 bg-white px-4 py-3 text-slate-900" />
                      <button className="px-6 py-3 font-semibold sm:col-span-2" style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>
                        Send enquiry</button>
                    </form>)}
                </section>);
              case "contact": {
                const channels = ([
                  ["📞", "Call us", str(b.phone)], ["✉️", "Email", str(b.email)], ["📍", "Visit us", str(b.address)],
                ] as const).filter(([, , value]) => value);
                if (!channels.length) return null;
                return (
                  <section>{head(b, "Contact")}
                    {str(b.variant) === "cards" ? (
                      <div className="mt-6 grid gap-4 sm:grid-cols-3">
                        {channels.map(([icon, label, value]) => (
                          <div key={label} className="rounded-3xl p-5 shadow-sm" style={{ background: theme.surface }}>
                            <p aria-hidden className="text-2xl">{icon}</p>
                            <p className="mt-2 text-sm font-semibold">{label}</p>
                            <p className="mt-0.5 break-words" style={{ color: theme.muted }}>{value}</p>
                          </div>))}
                      </div>
                    ) : (
                      <div className="mt-3 space-y-1" style={{ color: theme.muted }}>
                        {channels.map(([icon, , value]) => <p key={value}>{icon} {value}</p>)}
                      </div>
                    )}
                  </section>);
              }
              case "cta": return (
                <section className="rounded-3xl p-8 text-center shadow sm:p-12" style={{ background: theme.primary, color: theme.accent }}>
                  <h2 className="text-2xl font-bold sm:text-3xl" style={{ fontFamily: theme.headingFont }}>
                    {str(b.heading) || "Ready to start?"}
                  </h2>
                  {str(b.sub) && <p className="mt-2 opacity-90">{str(b.sub)}</p>}
                  <a href={str(b.ctaHref) || ctaHref} className="mt-6 inline-block bg-white px-6 py-3 font-semibold text-emerald-950"
                    style={{ borderRadius: theme.radius }}>{str(b.cta) || "Enquire"}</a>
                  {extraButtons(b)}
                </section>);
              case "whatsapp": return b.phone ? (
                <a key={b.id} href={`https://wa.me/${str(b.phone).replace(/\D/g, "")}`} target="_blank" rel="noreferrer"
                  className="fixed bottom-5 right-5 z-40 rounded-full bg-[#25D366] px-5 py-3 font-semibold text-white shadow-xl">
                  💬 WhatsApp</a>) : null;
              case "footer": {
                const credits = [...new Set(blocks.flatMap((x) => [
                  ...(typeof x.imageCredit === "string" ? [x.imageCredit] : []),
                  ...(Array.isArray(x.credits) ? x.credits.filter((c): c is string => typeof c === "string") : []),
                ]))];
                return (
                <footer className="border-t border-black/10 pt-6 text-center text-sm" style={{ color: theme.muted }}>
                  {str(b.text) || `© ${org.name}`} · Powered by YourBizz
                  {credits.length > 0 && (
                    <span className="mt-1 block text-xs opacity-80">{credits.join(" · ")}</span>)}
                </footer>); }
              default: return null;
            }
            })();
            return inner ? (
              <div key={b.id} id={sectionId(b.type)} className={wrapCls} style={wrapStyle}>{inner}</div>
            ) : null;
          })}
        </div>
      </div>
    </main>
  );
}
