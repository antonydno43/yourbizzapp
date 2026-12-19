/**
 * Draft-preview block renderer.
 *
 * DUPLICATION RISK (known): the public renderer in
 * src/app/p/[orgSlug]/[pageSlug]/page.tsx keeps all block rendering
 * inline in that file (not exported), and this task may not edit it,
 * so preview re-renders blocks here — simply but faithfully: same
 * resolveDesign theme/design, same block types, headings, items,
 * prices, images and CTAs. Differences from live, on purpose: the
 * enquiry form is disabled (preview must never create leads), CTA /
 * WhatsApp links are inert, and layout variants collapse to their
 * closest simple form. If the public renderer is ever extracted into
 * a shared component, delete this file and use that instead.
 */
import { resolveDesign, type PageBlock, type PageDesign } from "@/lib/urbis/generate";

const str = (v: unknown) => (typeof v === "string" ? v : "");
const strArr = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : [];
const inr = (n: number) => `₹${Number(n).toLocaleString("en-IN")}`;
type Theme = ReturnType<typeof resolveDesign>;

function Img({ src, theme, label, className }: {
  src: string; theme: Theme; label: string; className: string;
}) {
  return (
    <div className={`relative overflow-hidden ${className}`}
      style={{ background: `linear-gradient(135deg, ${theme.primary}, ${theme.accent})` }}>
      <span aria-hidden className="absolute inset-0 flex items-center justify-center text-5xl font-bold text-white/70">
        {(label.trim()[0] ?? "✦").toUpperCase()}
      </span>
      {src && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
      )}
    </div>
  );
}

export function PreviewBlocks({ blocks, title, brand, themeKey, design, testimonials, products }: {
  blocks: PageBlock[]; title: string; brand: string;
  themeKey: string; design?: PageDesign | null;
  testimonials: { customer_name: string; quote: string }[];
  products: { name: string; price_paise: number; description: string | null }[];
}) {
  const theme = resolveDesign(themeKey, design);
  const visible = blocks.filter((b) => !b.hidden);
  const hero = visible.find((b) => b.type === "hero");
  const head = (b: PageBlock, fallback: string) => (
    <h2 className="text-2xl font-bold sm:text-3xl" style={{ fontFamily: theme.headingFont }}>
      {str(b.heading) || fallback}
    </h2>
  );
  const cta = (label: string) => (
    <span className="mt-7 inline-block cursor-default px-7 py-3.5 font-semibold shadow"
      style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>{label}</span>
  );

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
    if (!items.length && !cats.length) return null;
    const card = (it: Record<string, unknown>, i: number) => (
            <div key={i} className="rounded-3xl p-5 shadow-sm" style={{ background: theme.surface }}>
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
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              {((Array.isArray(cat.items) ? cat.items : []) as Record<string, unknown>[]).map(card)}
            </div>
          </div>)) : (
          <div className="mt-6 grid gap-4 sm:grid-cols-2">{items.map(card)}</div>)}
      </section>
    );
  };

  const render = (b: PageBlock): React.ReactNode => {
    const items = (Array.isArray(b.items) ? b.items : []) as Record<string, unknown>[];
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
              {heading}{sub}<div>{cta(str(b.cta) || "Enquire now")}</div>
            </div>
          </section>);
        if (str(b.layout) === "split" || image) return (
          <section className="grid items-center gap-10 sm:grid-cols-2">
            <div>{heading}{sub}{cta(str(b.cta) || "Enquire now")}</div>
            <Img src={image} theme={theme} label={brand} className="aspect-[4/3] w-full rounded-3xl shadow-lg" />
          </section>);
        return (
          <section className="text-center">
            {heading}
            {str(b.sub) && <p className="mx-auto mt-4 max-w-2xl text-lg" style={{ color: theme.muted }}>{str(b.sub)}</p>}
            {cta(str(b.cta) || "Enquire now")}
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
          <section className="grid items-center gap-10 sm:grid-cols-2">
            {str(b.variant) === "image-left" ? <>{img}{text}</> : <>{text}{img}</>}
          </section>);
      }
      case "services": return priced(b, "services");
      case "pricing": return priced(b, "pricing");
      case "gallery": {
        const images = strArr(b.images);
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
      case "testimonials": {
        const own = items
          .map((it) => ({ quote: str(it.quote) || str(it.text), name: str(it.name) || str(it.author) || str(it.customer_name) }))
          .filter((q) => q.quote);
        const quotes = own.length ? own : testimonials.map((t) => ({ quote: t.quote, name: t.customer_name }));
        if (!quotes.length) return null;
        return (
          <section>{head(b, "What customers say")}
            <div className="mt-6 grid gap-4 sm:grid-cols-2">
              {quotes.map((q, i) => (
                <blockquote key={i} className="rounded-3xl p-6 shadow-sm" style={{ background: theme.surface }}>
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
                <details key={i} className="rounded-2xl p-4" style={{ background: theme.surface }}>
                  <summary className="cursor-pointer font-medium">{str(it.q)}</summary>
                  <p className="mt-2" style={{ color: theme.muted }}>{str(it.a)}</p>
                </details>))}
            </div>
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
          </div>
        </section>) : null;
      case "form": return (
        <section className="rounded-3xl p-6 shadow-sm sm:p-8" style={{ background: theme.surface }}>
          {head(b, "Send an enquiry")}
          <p className="mt-2 text-sm" style={{ color: theme.muted }}>
            Preview only — this form is disabled here. On the live page, submissions land in your CRM as leads.</p>
          <div className="mt-5 grid gap-3 sm:grid-cols-2" aria-hidden>
            {["Your name", "Phone / WhatsApp", "Email", "What do you need?"].map((ph) => (
              <input key={ph} disabled placeholder={ph}
                className="rounded-xl border border-black/10 bg-white px-4 py-3 text-slate-900 opacity-70" />
            ))}
            <span className="px-6 py-3 text-center font-semibold opacity-80 sm:col-span-2"
              style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>
              Send enquiry</span>
          </div>
        </section>);
      case "contact": {
        const channels = ([
          ["📞", "Call us", str(b.phone)], ["✉️", "Email", str(b.email)], ["📍", "Visit us", str(b.address)],
          ["🕐", "Opening hours", str(b.hours)],
        ] as const).filter(([, , value]) => value);
        if (!channels.length) return null;
        return (
          <section>{head(b, "Contact")}
            <div className="mt-6 grid gap-4 sm:grid-cols-3">
              {channels.map(([icon, label, value]) => (
                <div key={label} className="rounded-3xl p-5 shadow-sm" style={{ background: theme.surface }}>
                  <p aria-hidden className="text-2xl">{icon}</p>
                  <p className="mt-2 text-sm font-semibold">{label}</p>
                  <p className="mt-0.5 break-words" style={{ color: theme.muted }}>{value}</p>
                </div>))}
            </div>
          </section>);
      }
      case "cta": return (
        <section className="rounded-3xl p-8 text-center shadow sm:p-12" style={{ background: theme.primary, color: theme.accent }}>
          <h2 className="text-2xl font-bold sm:text-3xl" style={{ fontFamily: theme.headingFont }}>
            {str(b.heading) || "Ready to start?"}
          </h2>
          {str(b.sub) && <p className="mt-2 opacity-90">{str(b.sub)}</p>}
          <span className="mt-6 inline-block cursor-default bg-white px-6 py-3 font-semibold text-emerald-950"
            style={{ borderRadius: theme.radius }}>{str(b.cta) || "Enquire"}</span>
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
          {str(b.text) || `© ${brand}`} · Powered by YourBizz
        </footer>);
      default: return null;
    }
  };

  return (
    <div style={{ background: theme.bg, color: theme.text, fontFamily: theme.bodyFont }}
      className="overflow-x-clip">
      <header className="border-b border-black/5">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-5 py-3">
          <span className="truncate text-lg font-bold" style={{ fontFamily: theme.headingFont }}>
            {theme.brandName || brand}</span>
          <span className="shrink-0 cursor-default px-5 py-2.5 text-sm font-semibold shadow"
            style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>
            {str(hero?.cta) || "Enquire"}
          </span>
        </div>
      </header>
      <div className="mx-auto max-w-5xl px-5 py-10 sm:py-14">
        {visible.length ? (
          <div className="space-y-16 sm:space-y-20">
            {visible.map((b) => {
              const inner = render(b);
              const pad = Math.min(96, Math.max(0, Number(b.paddingY) || 0));
              return inner ? (
                <div key={b.id} style={pad ? { paddingTop: pad, paddingBottom: pad } : undefined}>{inner}</div>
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
