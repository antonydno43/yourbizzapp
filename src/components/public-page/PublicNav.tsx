"use client";

import { useEffect, useState } from "react";

export interface PublicNavLink {
  label: string;
  href: string;
  current?: boolean;
}

/**
 * Sticky public-page header: brand, section/site links and a CTA.
 * On mobile the links collapse behind a hamburger that opens a panel
 * under the header; in-page (#section-…) links smooth-scroll unless
 * the visitor prefers reduced motion.
 */
export function PublicNav({
  brand, brandHref = "#top", links, ctaLabel, ctaHref, ctaExternal = false,
  bg, text, muted, button, buttonText, radius, headingFont,
}: {
  brand: string;
  /** Site home page href on sibling pages; "#top" on the home page. */
  brandHref?: string;
  links: PublicNavLink[];
  ctaLabel: string;
  ctaHref: string;
  ctaExternal?: boolean;
  bg: string;
  text: string;
  muted: string;
  button: string;
  buttonText: string;
  radius: string | number;
  headingFont: string;
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const go = (e: React.MouseEvent<HTMLAnchorElement>, href: string) => {
    setOpen(false);
    if (!href.startsWith("#")) return; // site links navigate normally
    const target = document.querySelector(href);
    if (!target) return;
    e.preventDefault();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    history.replaceState(null, "", href);
  };

  const linkCls = (current?: boolean) =>
    current ? "font-bold underline underline-offset-4" : "hover:underline underline-offset-4";

  return (
    <header className="sticky top-0 z-30 border-b border-black/5 backdrop-blur"
      style={{ background: `color-mix(in srgb, ${bg} 88%, transparent)`, color: text }}>
      <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3">
        {/* Brand is never truncated or clipped (ram: "srii" showed as
            "s..."): shrink-0 + wrap, capped at a sensible width; the
            nav scrolls / collapses to the hamburger before the brand
            gives up a single letter. */}
        <a href={brandHref} onClick={(e) => go(e, brandHref)} title={brand}
          className="max-w-full shrink-0 text-lg font-bold leading-tight break-words [overflow-wrap:anywhere] sm:max-w-[22rem]"
          style={{ fontFamily: headingFont }}>
          {brand}
        </a>
        {links.length > 0 && (
          <nav aria-label="Page sections" className="hidden min-w-0 flex-1 items-center justify-end gap-5 overflow-x-auto text-sm font-medium [scrollbar-width:none] lg:flex [&::-webkit-scrollbar]:hidden"
            style={{ color: muted }}>
            {links.map((l) => (
              <a key={l.href + l.label} href={l.href} onClick={(e) => go(e, l.href)}
                aria-current={l.current ? "page" : undefined} className={`shrink-0 whitespace-nowrap ${linkCls(l.current)}`}>
                {l.label}
              </a>
            ))}
          </nav>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <a href={ctaHref} onClick={(e) => go(e, ctaHref)}
            {...(ctaExternal ? { target: "_blank", rel: "noreferrer" } : {})}
            className="max-w-[52vw] px-3.5 py-2.5 text-center text-sm font-semibold leading-tight break-words shadow sm:max-w-[16rem] sm:px-5"
            style={{ background: button, color: buttonText, borderRadius: radius }}>
            {ctaLabel}
          </a>
          {links.length > 0 && (
            <button type="button" onClick={() => setOpen((v) => !v)}
              aria-expanded={open} aria-controls="public-nav-menu"
              aria-label={open ? "Close menu" : "Open menu"}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-black/10 lg:hidden"
              style={{ color: text }}>
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden>
                {open ? (
                  <path d="M4 4l12 12M16 4L4 16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                ) : (
                  <path d="M3 5h14M3 10h14M3 15h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                )}
              </svg>
            </button>
          )}
        </div>
      </div>
      {open && links.length > 0 && (
        <nav id="public-nav-menu" aria-label="Page sections"
          className="border-t border-black/5 px-5 py-2 lg:hidden" style={{ color: muted }}>
          {links.map((l) => (
            <a key={l.href + l.label} href={l.href} onClick={(e) => go(e, l.href)}
              aria-current={l.current ? "page" : undefined}
              className={`block py-2.5 text-base font-medium ${linkCls(l.current)}`}>
              {l.label}
            </a>
          ))}
        </nav>
      )}
    </header>
  );
}
