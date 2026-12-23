/**
 * Draft-preview block renderer.
 *
 * DUPLICATION RISK (known): the public renderer in
 * src/app/p/[orgSlug]/[pageSlug]/page.tsx keeps all block rendering
 * inline in that file (not exported), and this task may not edit it,
 * so preview re-renders blocks here — simply but faithfully: same
 * resolveDesign theme/design, same block types, headings, items,
 * prices, images and CTAs. Differences from live, on purpose: the
 * enquiry form is disabled (preview must never create leads), layout
 * variants collapse to their
 * closest simple form. If the public renderer is ever extracted into
 * a shared component, delete this file and use that instead.
 */
import {
  resolveDesign, sectionStyleFor, type PageBlock, type PageDesign,
} from "@/lib/urbis/generate";
import { PageImg } from "@/components/public-page/PageImg";
import { CarouselBlock } from "@/components/public-page/Carousel";
import { CustomListBlock } from "@/components/public-page/CustomListBlock";
import {
  autoSectionNav, mergeNavLinks, resolveNavLinks, resolvePageLink,
  resolveStoredLink, type LinkContext,
} from "@/lib/page-links";
import {
  FLOW_PREVIEW_LABELS, FlowPreviewFields,
} from "@/components/page-flows/PreviewFields";

const str = (v: unknown) => (typeof v === "string" ? v : "");
const strArr = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : [];
const inr = (n: number) => `₹${Number(n).toLocaleString("en-IN")}`;
type Theme = ReturnType<typeof resolveDesign>;

/** Preview image: shared PageImg — a broken/blocked URL hides itself
 *  (onError) and the themed placeholder shows, never a letter tile.
 *  `label` kept for call sites; no longer rendered. */
function Img({ src, theme, className }: {
  src: string; theme: Theme; label?: string; className: string;
}) {
  return <PageImg src={src} alt="" className={className}
    primary={theme.primary} accent={theme.accent} />;
}

export function PreviewBlocks({ blocks, title, brand, themeKey, design, testimonials, products,
  orgSlug = "", currentSlug = "", siblings = [], formSlugs = [] }: {
  blocks: PageBlock[]; title: string; brand: string;
  themeKey: string; design?: PageDesign | null;
  testimonials: { customer_name: string; quote: string }[];
  products: { name: string; price_paise: number; description: string | null }[];
  /** Multi-page preview: sibling pages (drafts included) so nav and
   *  page buttons navigate between draft previews, like the live site. */
  orgSlug?: string; currentSlug?: string;
  siblings?: { id: string; slug: string; title: string }[];
  formSlugs?: string[];
}) {
  const theme = resolveDesign(themeKey, design);
  const visible = blocks.filter((b) => !b.hidden);
  const hero = visible.find((b) => b.type === "hero");
  const head = (b: PageBlock, fallback: string) => (
    <h2 className="text-2xl font-bold sm:text-3xl" style={{ fontFamily: theme.headingFont }}>
      {str(b.heading) || fallback}
    </h2>
  );
  const linkCtx: LinkContext = {
    orgSlug, currentSlug, mode: "preview",
    pageSlugs: siblings.map((x) => x.slug),
    previewIdBySlug: Object.fromEntries(siblings.map((x) => [x.slug, x.id])),
    formSlugs,
    blockTypes: visible.map((b) => b.type),
  };
  const defaultCta = resolvePageLink(
    visible.some((b) => b.type === "enquiry") ? "action:enquiry"
    : visible.some((b) => b.type === "form") ? "#enquire"
    : visible.some((b) => b.type === "order") ? "action:order"
    : visible.some((b) => b.type === "reservation") ? "action:reserve"
    : "#top", linkCtx) ?? { href: "#top", kind: "anchor" as const, external: false };
  const blockCta = (b?: PageBlock) => {
    if (!b) return defaultCta;
    const direct = resolvePageLink(str(b.ctaHref), linkCtx);
    if (direct) return direct;
    const first = (Array.isArray(b.buttons) ? b.buttons : [])
      .find((x): x is Record<string, unknown> => !!x && typeof x === "object");
    return (first && resolveStoredLink(first, linkCtx)) || defaultCta;
  };
  const cta = (label: string, b?: PageBlock) => {
    const target = blockCta(b);
    return (
    <a href={target.href}
      {...(target.external ? { target: "_blank", rel: "noreferrer" } : {})}
      className="mt-7 inline-block max-w-full px-6 py-3.5 text-center font-semibold break-words shadow sm:px-7"
      style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>{label}</a>
    );
  };
  const extraButtons = (b: PageBlock) =>
    (Array.isArray(b.buttons) ? b.buttons : [])
      .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
      .slice(1)
      .flatMap((x) => {
        const label = str(x.label) || str(x.text);
        const resolved = resolveStoredLink(x, linkCtx);
        return label && resolved ? [{ label, ...resolved }] : [];
      })
      .map((x) => (
        <a key={x.label + x.href} href={x.href}
          {...(x.external ? { target: "_blank", rel: "noreferrer" } : {})}
          className="mt-7 ml-3 inline-block max-w-full border-2 px-6 py-3.5 text-center font-semibold break-words sm:px-7"
          style={{ borderColor: theme.primary, color: theme.primary, borderRadius: theme.radius }}>{x.label}</a>
      ));
  const footerBlock = visible.find((b) => b.type === "footer");
  const navConfig = (Array.isArray(hero?.navLinks) && hero.navLinks.length ? hero.navLinks : null) ??
    (Array.isArray(footerBlock?.navLinks) && footerBlock.navLinks.length ? footerBlock.navLinks : []);
  const siteNav = resolveNavLinks(navConfig, linkCtx);
  // Header merges stored site pages with automatic section anchors,
  // exactly like the live page; footer keeps the site menu only.
  const headerNav = mergeNavLinks(siteNav,
    autoSectionNav(visible as Record<string, unknown>[]));
  const homeSibling = siblings.find((x) => x.slug === "home");
  const brandHref = homeSibling && homeSibling.slug !== currentSlug
    ? `/dashboard/pages/${homeSibling.id}/preview` : "#top";

  const dietaryBadges = (it: Record<string, unknown>) => {
    const tags = strArr(it.dietary);
    if (!tags.length) return null;
    const label: Record<string, string> = { vegan: "Vegan", vegetarian: "Vegetarian", "gluten-free": "Gluten-free" };
    return (
      <span className="mt-1.5 flex flex-wrap gap-1">
        {tags.map((t) => (
          <span key={t} className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-900">
            {label[t] ?? t}</span>))}
      </span>);
  };
  const priced = (b: PageBlock, kind: "services" | "pricing") => {
    const cats = (Array.isArray(b.categories) ? b.categories : []) as Record<string, unknown>[];
    const items = (Array.isArray(b.items) ? b.items : []) as Record<string, unknown>[];
    const sec = sectionStyleFor(b, theme);
    if (str(b.variant) === "carousel") {
      const flat = cats.length
        ? cats.flatMap((c) => (Array.isArray(c.items) ? c.items : []) as Record<string, unknown>[])
        : items;
      return (
        <CarouselBlock theme={theme} brand={brand}
          heading={str(b.heading) || (kind === "pricing" ? "Pricing" : "Services")}
          emptyLabel="Add items in the editor — they slide here and on the live page."
          block={{ ...b, slides: flat.map((it) => ({
            title: str(it.name), text: str(it.desc) || str(it.description),
            image: str(it.image),
            price: Number(it.price) > 0 ? Number(it.price) : undefined,
            sample: it.sample === true })) }} />);
    }
    if (!items.length && !cats.length) return null;
    const card = (it: Record<string, unknown>, i: number) => (
            <div key={i} className={sec.cardClassName} style={sec.cardStyle}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-semibold">{str(it.name)}</span>
                {Number(it.price) > 0 && <span className="shrink-0 font-bold" style={{ color: theme.primary }}>{inr(Number(it.price))}</span>}
              </div>
              {(str(it.desc) || str(it.description)) && (
                <p className="mt-1 text-sm" style={{ color: theme.muted }}>{str(it.desc) || str(it.description)}</p>)}
              {dietaryBadges(it)}
              {strArr(it.features).length > 0 && (
                <ul className="mt-2 space-y-1 text-sm" style={{ color: theme.muted }}>
                  {strArr(it.features).map((f) => <li key={f}>✓ {f}</li>)}
                </ul>)}
            </div>);
    return (
      <section>{head(b, kind === "pricing" ? "Pricing" : "Services")}
        {cats.length ? cats.map((cat, ci) => (
          <div key={ci} className="mt-8">
            <h3 className="text-lg font-bold" style={{ fontFamily: theme.headingFont }}>{str(cat.name) || str(cat.title)}</h3>
            <div className="mt-3 grid grid-cols-1 gap-4 [&>*]:min-w-0 sm:grid-cols-2">
              {((Array.isArray(cat.items) ? cat.items : []) as Record<string, unknown>[]).map(card)}
            </div>
          </div>)) : (
          <div className="mt-6 grid grid-cols-1 gap-4 [&>*]:min-w-0 sm:grid-cols-2">{items.map(card)}</div>)}
      </section>
    );
  };

  const render = (b: PageBlock): React.ReactNode => {
    const items = (Array.isArray(b.items) ? b.items : []) as Record<string, unknown>[];
    const sec = sectionStyleFor(b, theme);
    switch (b.type) {
      case "hero": {
        const image = str(b.image) || strArr(b.images)[0] || "";
        const banner = str(b.layout) === "banner";
        const heading = (
          <h1 className="text-4xl font-bold tracking-tight sm:text-6xl" style={{ fontFamily: theme.headingFont }}>
            {str(b.heading) || title}
          </h1>);
        const sub = str(b.sub)
          ? <p className={`mt-4 text-lg ${banner ? "text-white/90" : ""}`} style={banner ? undefined : { color: theme.muted }}>{str(b.sub)}</p>
          : null;
        if (banner) return (
          <section className="relative overflow-hidden rounded-3xl">
            <Img src={image} theme={theme} label={brand} className="absolute inset-0 h-full w-full" />
            <div aria-hidden className="absolute inset-0"
              style={{ background: "linear-gradient(to top, rgba(0,0,0,.72), rgba(0,0,0,.25) 55%, transparent)" }} />
            <div className="relative flex min-h-[380px] flex-col justify-end p-6 text-white sm:p-10">
              {heading}{sub}<div>{cta(str(b.cta) || "Enquire now", b)}{extraButtons(b)}</div>
            </div>
          </section>);
        if (str(b.layout) === "split" || image) return (
          <section className="grid grid-cols-1 items-center gap-10 [&>*]:min-w-0 sm:grid-cols-2">
            <div>{heading}{sub}{cta(str(b.cta) || "Enquire now", b)}{extraButtons(b)}</div>
            <Img src={image} theme={theme} label={brand} className="aspect-[4/3] w-full rounded-3xl shadow-lg" />
          </section>);
        return (
          <section className="text-center">
            {heading}
            {str(b.sub) && <p className="mx-auto mt-4 max-w-2xl text-lg" style={{ color: theme.muted }}>{str(b.sub)}</p>}
            {cta(str(b.cta) || "Enquire now", b)}{extraButtons(b)}
          </section>);
      }
      case "about": {
        const text = (
          <div>{head(b, "About")}
            <p className="mt-3 whitespace-pre-line leading-relaxed" style={{ color: theme.muted }}>{str(b.text)}</p>
          </div>);
        if (!str(b.image)) return <section>{text}</section>;
        const img = <Img src={str(b.image)} theme={theme} label={brand} className="aspect-[4/3] w-full rounded-3xl shadow" />;
        return (
          <section className="grid grid-cols-1 items-center gap-10 [&>*]:min-w-0 sm:grid-cols-2">
            {str(b.variant) === "image-left" ? <>{img}{text}</> : <>{text}{img}</>}
          </section>);
      }
      case "services": return priced(b, "services");
      case "pricing": return priced(b, "pricing");
      case "gallery": {
        const images = strArr(b.images);
        if (str(b.variant) === "carousel") return (
          <CarouselBlock block={b} theme={theme} brand={brand}
            heading={str(b.heading) || "Gallery"}
            emptyLabel="Add image URLs in the editor — they slide here and on the live page." />);
        if (!images.length) return null;
        return (
          <section>{head(b, "Gallery")}
            <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3">
              {images.map((src, i) => (
                <Img key={`${src}-${i}`} src={src} theme={theme} label={brand} className="aspect-square w-full rounded-2xl" />
              ))}
            </div>
          </section>);
      }
      case "testimonials": case "reviews": {
        const own = items
          .map((it) => ({ quote: str(it.quote) || str(it.text), name: str(it.name) || str(it.author) || str(it.customer_name) }))
          .filter((q) => q.quote);
        const quotes = own.length ? own : testimonials.map((t) => ({ quote: t.quote, name: t.customer_name }));
        if (str(b.variant) === "carousel") return (
          <CarouselBlock theme={theme} brand={brand}
            heading={str(b.heading) || "What customers say"}
            emptyLabel="Approved reviews slide here automatically on the live page."
            block={{ ...b, slides: quotes }} />);
        if (!quotes.length) return (
          <section>{head(b, "What customers say")}
            <p className="mt-4 rounded-3xl border border-dashed border-black/20 p-6 text-sm"
              style={{ color: theme.muted }}>
              Approved customer reviews appear here automatically on the live page.</p>
          </section>);
        return (
          <section>{head(b, "What customers say")}
            <div className="mt-6 grid grid-cols-1 gap-4 [&>*]:min-w-0 sm:grid-cols-2">
              {quotes.map((q, i) => (
                <blockquote key={i} className={sec.cardClassName} style={sec.cardStyle}>
                  <p aria-hidden className="text-2xl leading-none" style={{ color: theme.primary }}>★★★★★</p>
                  <p className="mt-2">“{q.quote}”</p>
                  {q.name && <footer className="mt-3 text-sm font-semibold">— {q.name}</footer>}
                </blockquote>))}
            </div>
          </section>);
      }
      case "faq": {
        if (!items.length) return null;
        return (
          <section>{head(b, "FAQs")}
            <div className="mt-5 space-y-3">
              {items.map((it, i) => (
                <details key={i} className={sec.cardClassName} style={sec.cardStyle}>
                  <summary className="cursor-pointer font-medium">{str(it.q)}</summary>
                  <p className="mt-2" style={{ color: theme.muted }}>{str(it.a)}</p>
                </details>))}
            </div>
          </section>);
      }
      case "products": return str(b.variant) === "carousel" ? (
        <CarouselBlock theme={theme} brand={brand}
          heading={str(b.heading) || "Products"}
          emptyLabel="Active Inventory products slide here automatically on the live page."
          block={{ ...b, slides: products.slice(0, 12).map((p) => ({
            title: p.name, text: p.description ?? "",
            price: Math.round(p.price_paise / 100) })) }} />)
        : products.length ? (
        <section>{head(b, "Products")}
          <div className="mt-6 grid grid-cols-1 gap-4 [&>*]:min-w-0 sm:grid-cols-3">
            {products.map((p, i) => (
              <div key={i} className={sec.cardClassName} style={sec.cardStyle}>
                <p className="font-semibold">{p.name}</p>
                {p.description && <p className="mt-1 text-sm" style={{ color: theme.muted }}>{p.description}</p>}
                <p className="mt-2 font-bold">{inr(Math.round(p.price_paise / 100))}</p>
              </div>))}
          </div>
        </section>) : null;
      case "form": return (
        <section className="rounded-3xl p-5 shadow-sm sm:p-8" style={{ background: theme.surface }}>
          {head(b, str(b.purpose) === "newsletter" ? "Join our newsletter" : "Send an enquiry")}
          <p className="mt-2 text-sm" style={{ color: theme.muted }}>
            Preview only — this form is disabled here. On the live page, submissions land in your CRM as leads.</p>
          <FlowPreviewFields type="enquiry"
            block={b as unknown as Record<string, unknown>}
            muted={theme.muted} button={theme.button}
            buttonText={theme.buttonText} radius={theme.radius} />
        </section>);
      case "contact": {
        const channels = ([
          ["📞", "Call us", str(b.phone)], ["✉️", "Email", str(b.email)], ["📍", "Visit us", str(b.address)],
          ["🕐", "Opening hours", str(b.hours)],
        ] as const).filter(([, , value]) => value);
        const showForm = b.showForm === true;
        const showNewsletter = b.newsletter === true;
        if (!channels.length && !showForm && !showNewsletter) return null;
        return (
          <section>{head(b, "Contact")}
            <div className="mt-6 grid grid-cols-1 gap-4 [&>*]:min-w-0 sm:grid-cols-3">
              {channels.map(([icon, label, value]) => (
                <div key={label} className={sec.cardClassName} style={sec.cardStyle}>
                  <p aria-hidden className="text-2xl">{icon}</p>
                  <p className="mt-2 text-sm font-semibold">{label}</p>
                  <p className="mt-0.5 break-words" style={{ color: theme.muted }}>{value}</p>
                </div>))}
            </div>
            {(showForm || showNewsletter) && (
              <div className="mt-6 rounded-3xl p-5 shadow-sm sm:p-6" style={{ background: theme.surface }}>
                <p className="text-sm" style={{ color: theme.muted }}>
                  Preview only — disabled here; on the live page this form works.</p>
                <FlowPreviewFields type={showForm ? "enquiry" : "newsletter"}
                  block={{}} muted={theme.muted} button={theme.button}
                  buttonText={theme.buttonText} radius={theme.radius} />
                {showForm && showNewsletter && (
                  <FlowPreviewFields type="newsletter" block={{}}
                    muted={theme.muted} button={theme.button}
                    buttonText={theme.buttonText} radius={theme.radius} />)}
              </div>)}
          </section>);
      }
      case "cta": return (
        <section className="rounded-3xl p-8 text-center shadow sm:p-12" style={{ background: theme.primary, color: theme.accent }}>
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
      case "whatsapp": return b.phone ? (
        <p className="text-center">
          <span className="inline-block rounded-full bg-[#25D366] px-5 py-3 font-semibold text-white shadow">
            💬 WhatsApp us</span>
          <span className="mt-1 block text-xs" style={{ color: theme.muted }}>
            Floating WhatsApp button on the live page</span>
        </p>) : null;
      case "footer": return (
        <footer className="border-t border-black/10 pt-6 text-center text-sm" style={{ color: theme.muted }}>
          {siteNav.length > 0 && (
            <nav aria-label="Site pages" className="mb-4 flex flex-wrap justify-center gap-x-5 gap-y-2">
              {siteNav.map((n) => (
                <a key={n.href + n.label} href={n.href}
                  aria-current={n.current ? "page" : undefined}
                  className={n.current ? "font-bold underline underline-offset-4" : "font-medium hover:underline underline-offset-4"}>
                  {n.label}</a>
              ))}
            </nav>)}
          {str(b.text) || `© ${brand}`} · Powered by YourBizz
        </footer>);
      case "carousel": return (
        <CarouselBlock block={b} theme={theme} brand={brand}
          emptyLabel="Add slide photos in the editor — the slider auto-plays on the live page." />);
      case "custom-list": return (
        <CustomListBlock block={b} theme={theme} brand={brand}
          emptyLabel={(b.liveRecords === true || b.allowSubmit === true) && str(b.moduleSlug)
            ? `Live records from your ${str(b.moduleName) || str(b.moduleSlug)} module (list → detail${b.allowSubmit === true ? " + submit form, entries held for approval" : ""}) run on the published page.`
            : "Add list items in the editor — they show here and on the live page."} />);
      case "app-screen": {
        const screens = (Array.isArray(b.screens) ? b.screens : [])
          .filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
        if (!screens.length) return null;
        return (
          <section className="rounded-3xl p-5 shadow-sm sm:p-8"
            style={{ background: theme.surface }}>
            {head(b, "Explore")}
            <div className="mt-4 flex flex-wrap gap-2">
              {screens.map((sc, i) => (
                <span key={i} className="rounded-full border border-black/20 px-3 py-1.5 text-sm font-semibold">
                  {str(sc.label) || `Screen ${i + 1}`}</span>
              ))}
            </div>
            {str(screens[0]?.body) && (
              <p className="mt-3" style={{ color: theme.muted }}>
                {str(screens[0].body)}</p>
            )}
            <p className="mt-2 text-xs" style={{ color: theme.muted }}>
              In-page screens switch inside this section on the live page.</p>
          </section>);
      }
      case "live-menu": case "order": case "reservation": case "enquiry":
      case "catering": case "support": case "newsletter":
      case "reviews-submit": case "location": case "whatsapp-cta":
      case "quote": case "appointment": {
        // Functional blocks: show the same fields the live page
        // renders (disabled — preview never creates records), so the
        // form is visible and checkable at mobile/tablet/desktop.
        return (
          <section className="rounded-3xl p-5 shadow-sm sm:p-8" style={{ background: theme.surface }}>
            {head(b, FLOW_PREVIEW_LABELS[b.type] ?? b.type)}
            {str(b.sub) && <p className="mt-2" style={{ color: theme.muted }}>{str(b.sub)}</p>}
            <FlowPreviewFields type={b.type}
              block={b as unknown as Record<string, unknown>}
              muted={theme.muted} button={theme.button}
              buttonText={theme.buttonText} radius={theme.radius} />
            <p className="mt-3 text-xs" style={{ color: theme.muted }}>
              Preview only — this working section (real records, real
              email) runs on the published page.</p>
          </section>);
      }
      default: return null;
    }
  };

  return (
    <div id="top" style={{ background: theme.bg, color: theme.text, fontFamily: theme.bodyFont }}
      className="overflow-x-clip">
      <header className="sticky top-0 z-30 border-b border-black/5 backdrop-blur"
        style={{ background: `color-mix(in srgb, ${theme.bg} 88%, transparent)` }}>
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-5 py-3">
          <a href={brandHref} className="min-w-0 truncate text-lg font-bold" style={{ fontFamily: theme.headingFont }}>
            {theme.brandName || brand}</a>
          {headerNav.length > 0 && (
            // Inline only at true desktop width, and wrapping: at
            // the 768px tablet frame the old md:flex single row
            // clipped items like "Location & hours". Below lg the
            // wrap row under the header shows every item whole.
            <nav aria-label="Site pages" className="hidden min-w-0 flex-1 flex-wrap items-center justify-end gap-x-5 gap-y-1 text-sm font-medium lg:flex"
              style={{ color: theme.muted }}>
              {headerNav.map((n) => (
                <a key={n.href + n.label} href={n.href}
                  aria-current={n.current ? "page" : undefined}
                  className={`whitespace-nowrap ${n.current ? "font-bold underline underline-offset-4" : "hover:underline underline-offset-4"}`}>
                  {n.label}</a>
              ))}
            </nav>)}
          <a href={blockCta(hero).href}
            {...(blockCta(hero).external ? { target: "_blank", rel: "noreferrer" } : {})}
            className="max-w-[46vw] shrink-0 truncate px-3.5 py-2.5 text-sm font-semibold shadow sm:max-w-none sm:px-5"
            style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>
            {str(hero?.cta) || "Enquire"}
          </a>
        </div>
        {headerNav.length > 0 && (
          <nav aria-label="Site pages" className="flex flex-wrap gap-x-4 gap-y-1 border-t border-black/5 px-5 py-2 text-sm font-medium lg:hidden"
            style={{ color: theme.muted }}>
            {headerNav.map((n) => (
              <a key={n.href + n.label} href={n.href}
                aria-current={n.current ? "page" : undefined}
                className={`whitespace-nowrap ${n.current ? "font-bold underline underline-offset-4" : ""}`}>
                {n.label}</a>
            ))}
          </nav>)}
      </header>
      <div className="mx-auto max-w-5xl px-5 py-10 sm:py-14">
        {visible.length ? (
          <div className="space-y-16 sm:space-y-20">
            {visible.map((b, i) => {
              const inner = render(b);
              const pad = Math.min(96, Math.max(0, Number(b.paddingY) || 0));
              const firstOfType = visible.findIndex((x) => x.type === b.type) === i;
              const anchorId = !firstOfType ? undefined
                : b.type === "form" ? "enquire" : `section-${b.type}`;
              const isBanner = b.type === "hero" && str(b.layout) === "banner";
              const sec = sectionStyleFor(b, theme);
              return inner ? (
                <div key={b.id} id={anchorId}
                  className={`scroll-mt-24 ${isBanner ? "" : sec.className}`}
                  style={{ ...(isBanner ? {} : sec.style),
                    ...(pad ? { paddingTop: pad, paddingBottom: pad } : {}) }}>
                  {inner}</div>
              ) : null;
            })}
          </div>
        ) : (
          <div className="py-20 text-center">
            <p className="text-2xl font-bold" style={{ fontFamily: theme.headingFont }}>{title}</p>
            <p className="mt-2" style={{ color: theme.muted }}>
              This page is blank — add sections in the editor, then preview again.</p>
          </div>
        )}
      </div>
    </div>
  );
}
