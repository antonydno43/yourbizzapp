"use client";

/**
 * Working carousel/slider for public pages, draft preview and the
 * editor canvas — one implementation, same data shape everywhere
 * (see carouselSlidesFor in lib/urbis/generate: slides[] | images[] |
 * items[]). Autoplay (pauses on hover, focus, hidden tab and
 * prefers-reduced-motion), arrows, dots, swipe and arrow keys.
 * Renders nothing when there are no slides unless `emptyLabel` is
 * given (editor/preview pass one so a just-added carousel is visible
 * and explainable instead of silently absent).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  carouselAutoplayMs, carouselSlidesFor, nextCarouselIndex,
  sectionStyleFor, type PageBlock, type SectionThemeTokens,
} from "@/lib/urbis/generate";
import { PageImg } from "./PageImg";

const safeHref = (href: string) =>
  /^(#|\/(?!\/)|https:\/\/|tel:|mailto:)/.test(href) ? href : "";
const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export function CarouselBlock({ block, theme, brand = "", heading, sub,
  emptyLabel, interactive = true }: {
  block: PageBlock;
  theme: SectionThemeTokens & { headingFont?: string; radius?: number };
  brand?: string;
  /** Override block.heading/sub (e.g. gallery/testimonials variant). */
  heading?: string; sub?: string;
  emptyLabel?: string;
  /** False in the editor canvas: no autoplay, clicks select the section. */
  interactive?: boolean;
}) {
  const slides = carouselSlidesFor(block);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const touchX = useRef<number | null>(null);
  const count = slides.length;
  const loop = block.loop !== false;
  const go = useCallback((delta: number) =>
    setIndex((i) => nextCarouselIndex(i, delta, count, loop)),
  [count, loop]);
  const autoplayMs = interactive ? carouselAutoplayMs(block) : 0;

  useEffect(() => { if (index >= count) setIndex(0); }, [count, index]);
  useEffect(() => {
    if (!autoplayMs || count < 2 || paused) return;
    if (typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const id = window.setInterval(() => {
      if (!document.hidden) go(1);
    }, autoplayMs);
    return () => window.clearInterval(id);
  }, [autoplayMs, count, paused, go]);

  const style = sectionStyleFor(block, theme);
  const title = heading ?? (typeof block.heading === "string" ? block.heading : "");
  const subtitle = sub ?? (typeof block.sub === "string" ? block.sub : "");

  if (!count) {
    if (!emptyLabel) return null;
    return (
      <section className={style.className} style={style.style}>
        {title && <h2 className={`text-2xl font-bold sm:text-3xl ${style.headingClassName}`}
          style={{ fontFamily: theme.headingFont }}>{title}</h2>}
        <p className="mt-4 rounded-3xl border border-dashed border-black/20 p-6 text-sm"
          style={{ color: style.onDark ? undefined : theme.muted }}>{emptyLabel}</p>
      </section>
    );
  }

  const arrowCls = "flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-xl font-bold shadow transition hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-40";
  return (
    <section className={style.className} style={style.style}
      aria-roledescription="carousel" aria-label={title || "Carousel"}>
      {title && <h2 className={`text-2xl font-bold sm:text-3xl ${style.headingClassName}`}
        style={{ fontFamily: theme.headingFont }}>{title}</h2>}
      {subtitle && <p className="mt-2 max-w-2xl"
        style={{ color: style.onDark ? undefined : theme.muted }}>{subtitle}</p>}

      <div className="relative mt-6" tabIndex={interactive ? 0 : undefined}
        role="group" aria-label={`${title || "Carousel"} slides — use arrow keys`}
        onKeyDown={(e) => {
          if (!interactive) return;
          if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); }
          if (e.key === "ArrowRight") { e.preventDefault(); go(1); }
        }}
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        onFocus={() => setPaused(true)}
        onBlur={() => setPaused(false)}
        onTouchStart={(e) => { touchX.current = e.touches[0]?.clientX ?? null; }}
        onTouchEnd={(e) => {
          if (!interactive || touchX.current === null) return;
          const dx = (e.changedTouches[0]?.clientX ?? touchX.current) - touchX.current;
          touchX.current = null;
          if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1);
        }}>
        <div className="overflow-hidden rounded-3xl">
          <div className="flex transition-transform duration-500 ease-out"
            style={{ transform: `translateX(-${index * 100}%)` }}>
            {slides.map((s, i) => {
              const href = safeHref(s.href);
              return (
                <article key={i} aria-hidden={i !== index}
                  aria-label={`Slide ${i + 1} of ${count}`}
                  className="w-full shrink-0">
                  <div className={`${style.cardClassName} overflow-hidden !p-0`}
                    style={style.cardStyle}>
                    {s.image && (
                      <PageImg src={s.image} alt={s.title}
                        primary={theme.primary} accent={theme.accent}
                        className="aspect-[16/9] w-full sm:aspect-[21/9]" />
                    )}
                    {(s.quote || s.title || s.text || s.name) && (
                      <div className={`p-6 sm:p-8 ${style.align === "center" ? "text-center" : style.align === "right" ? "text-right" : ""}`}>
                        {s.quote ? (
                          <>
                            <p className="text-xl leading-relaxed sm:text-2xl">“{s.quote}”</p>
                            {(s.name || s.role) && (
                              <footer className="mt-3 font-semibold">
                                {s.name ? `— ${s.name}` : ""}
                                {s.role && <span className="block text-sm font-normal opacity-80">{s.role}</span>}
                              </footer>
                            )}
                          </>
                        ) : (
                          <>
                            {s.title && <h3 className="text-xl font-bold sm:text-2xl"
                              style={{ fontFamily: theme.headingFont }}>{s.title}</h3>}
                            {s.text && <p className="mt-2 leading-relaxed"
                              style={{ color: style.card === "bold" || style.onDark ? undefined : theme.muted }}>
                              {s.text}</p>}
                            {s.price !== null && s.price > 0 && (
                              <p className="mt-3 text-lg font-bold"
                                style={{ color: style.card === "bold" ? undefined : theme.primary }}>
                                {inr(s.price)}</p>
                            )}
                          </>
                        )}
                        {s.sample && (
                          <span className="mt-3 inline-block rounded-full border border-current px-2 py-0.5 text-[11px] font-semibold tracking-wide uppercase opacity-70">
                            Sample — replace in the editor</span>
                        )}
                        {href && s.cta && (
                          <p className="yb-actions mt-5 flex">
                            <a href={href} tabIndex={i === index ? undefined : -1}
                              {...(href.startsWith("https://")
                                ? { target: "_blank", rel: "noreferrer" } : {})}
                              className="inline-block px-6 py-3 font-semibold"
                              style={{ background: theme.button ?? theme.primary,
                                color: theme.buttonText ?? theme.accent,
                                borderRadius: theme.radius ?? 999 }}>
                              {s.cta}</a>
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </div>

        {count > 1 && (
          <>
            <div className="yb-actions mt-4 flex items-center gap-3">
              <button type="button" aria-label="Previous slide"
                disabled={!interactive || (!loop && index === 0)}
                onClick={() => go(-1)} className={arrowCls}
                style={{ background: theme.surface, color: theme.text }}>‹</button>
              <div className="flex flex-wrap items-center gap-2" role="tablist"
                aria-label="Choose slide">
                {slides.map((_, i) => (
                  <button key={i} type="button" role="tab"
                    aria-selected={i === index}
                    aria-label={`Go to slide ${i + 1}`}
                    disabled={!interactive}
                    onClick={() => setIndex(i)}
                    className="h-3 rounded-full transition-all focus-visible:outline-2 focus-visible:outline-offset-2"
                    style={{ width: i === index ? 28 : 12,
                      background: i === index ? theme.primary : `${theme.muted}66` }} />
                ))}
              </div>
              <button type="button" aria-label="Next slide"
                disabled={!interactive || (!loop && index === count - 1)}
                onClick={() => go(1)} className={arrowCls}
                style={{ background: theme.surface, color: theme.text }}>›</button>
              <span className="text-sm" style={{ color: style.onDark ? undefined : theme.muted }}
                aria-live="polite">{index + 1} / {count}</span>
              {autoplayMs > 0 && (
                <button type="button" className="text-sm font-medium underline underline-offset-4"
                  aria-label={paused ? "Resume auto-play" : "Pause auto-play"}
                  onClick={() => setPaused((p) => !p)}>
                  {paused ? "▶ Play" : "⏸ Pause"}</button>
              )}
            </div>
            <span className="sr-only" role="status">
              {brand ? `${brand} carousel, ` : ""}slide {index + 1} of {count}
            </span>
          </>
        )}
      </div>
    </section>
  );
}
