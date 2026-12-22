"use client";

/**
 * Custom-module list block: items[] ({name, desc?, price?, image?,
 * href?, cta?, sample?}) as cards / list / grid / carousel, honouring
 * the section's align/bg/cardStyle. The block references its custom
 * module (moduleName/moduleSlug) for the editor; the items on the
 * block are what renders, so the public page never depends on a
 * module read that may not exist yet. Empty list renders nothing
 * publicly, or `emptyLabel` in preview/editor.
 */
import {
  blockVariant, sectionStyleFor, type PageBlock, type SectionThemeTokens,
} from "@/lib/urbis/generate";
import { CarouselBlock } from "./Carousel";
import { PageImg } from "./PageImg";

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const safeHref = (href: string) =>
  /^(#|\/(?!\/)|https:\/\/|tel:|mailto:)/.test(href) ? href : "";
const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export function CustomListBlock({ block, theme, brand = "", emptyLabel,
  interactive = true }: {
  block: PageBlock;
  theme: SectionThemeTokens & { headingFont?: string; radius?: number };
  brand?: string; emptyLabel?: string; interactive?: boolean;
}) {
  const items = (Array.isArray(block.items) ? block.items : [])
    .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
    .filter((it) => str(it.name) || str(it.title));
  const variant = blockVariant(block, "cards");
  const style = sectionStyleFor(block, theme);
  const heading = str(block.heading);
  const sub = str(block.sub);

  if (variant === "carousel" && items.length)
    return <CarouselBlock block={block} theme={theme} brand={brand}
      emptyLabel={emptyLabel} interactive={interactive} />;

  if (!items.length) {
    if (!emptyLabel) return null;
    return (
      <section className={style.className} style={style.style}>
        {heading && <h2 className={`text-2xl font-bold sm:text-3xl ${style.headingClassName}`}
          style={{ fontFamily: theme.headingFont }}>{heading}</h2>}
        <p className="mt-4 rounded-3xl border border-dashed border-black/20 p-6 text-sm"
          style={{ color: style.onDark ? undefined : theme.muted }}>{emptyLabel}</p>
      </section>
    );
  }

  const card = (it: Record<string, unknown>, i: number) => {
    const href = safeHref(str(it.href) || str(it.url));
    const price = Number(it.price);
    const inner = (
      <>
        {str(it.image) && (
          <PageImg src={str(it.image)} alt={str(it.name)}
            primary={theme.primary} accent={theme.accent}
            className="mb-4 aspect-[4/3] w-full rounded-2xl" />
        )}
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="font-semibold">{str(it.name) || str(it.title)}</h3>
          {Number.isFinite(price) && price > 0 && (
            <span className="shrink-0 font-bold"
              style={{ color: style.card === "bold" ? undefined : theme.primary }}>
              {inr(price)}</span>
          )}
        </div>
        {(str(it.desc) || str(it.description)) && (
          <p className="mt-1 text-sm leading-relaxed"
            style={{ color: style.card === "bold" || style.onDark ? undefined : theme.muted }}>
            {str(it.desc) || str(it.description)}</p>
        )}
        {it.sample === true && (
          <span className="mt-2 inline-block rounded-full border border-current px-2 py-0.5 text-[11px] font-semibold tracking-wide uppercase opacity-70">
            Sample item</span>
        )}
        {href && (
          <span className="mt-3 block text-sm font-semibold underline underline-offset-4"
            style={{ color: style.card === "bold" ? undefined : theme.primary }}>
            {str(it.cta) || "View"} →</span>
        )}
      </>
    );
    const cls = `${style.cardClassName} block h-full`;
    return href ? (
      <a key={i} href={href} className={cls} style={style.cardStyle}
        {...(href.startsWith("https://") ? { target: "_blank", rel: "noreferrer" } : {})}>
        {inner}</a>
    ) : (
      <div key={i} className={cls} style={style.cardStyle}>{inner}</div>
    );
  };

  return (
    <section className={style.className} style={style.style}>
      {heading && <h2 className={`text-2xl font-bold sm:text-3xl ${style.headingClassName}`}
        style={{ fontFamily: theme.headingFont }}>{heading}</h2>}
      {sub && <p className="mt-2 max-w-2xl"
        style={{ color: style.onDark ? undefined : theme.muted }}>{sub}</p>}
      {variant === "list" ? (
        <div className="mt-6 space-y-3">{items.map(card)}</div>
      ) : variant === "grid" ? (
        <div className="mt-6 grid grid-cols-1 gap-4 [&>*]:min-w-0 sm:grid-cols-3">
          {items.map(card)}</div>
      ) : (
        <div className="mt-6 grid grid-cols-1 gap-4 [&>*]:min-w-0 sm:grid-cols-2">
          {items.map(card)}</div>
      )}
    </section>
  );
}
