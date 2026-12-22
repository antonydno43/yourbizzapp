"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Fade/slide a section in the first time it scrolls into view.
 * SSR and no-JS render fully visible (no content hidden behind JS);
 * the hidden state is only applied after mount, only to sections
 * still below the fold, and never when the visitor prefers
 * reduced motion.
 */
export function Reveal({
  id, className, style, children,
}: {
  id?: string;
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"visible" | "hidden" | "shown">("visible");

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (typeof IntersectionObserver === "undefined") return;
    // Already on screen: leave it alone, no flash of hidden content.
    const rect = el.getBoundingClientRect();
    if (rect.top < window.innerHeight * 0.92) return;
    // Tall sections (single-column forms/menu/order on mobile can be
    // several viewports high) must never be hidden behind a reveal:
    // an intersection-ratio threshold they cannot reach would leave
    // the form permanently invisible. They render visible, always.
    if (rect.height > window.innerHeight * 0.9) return;
    setState("hidden");
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setState("shown");
          io.disconnect();
        }
      },
      // Any pixel entering reveals it — a ratio threshold can be
      // unreachable for tall sections (see above).
      { threshold: 0, rootMargin: "0px 0px -4% 0px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div ref={ref} id={id} className={className}
      style={{
        ...style,
        // Opacity only, no transform: a transformed ancestor becomes
        // the containing block for fixed descendants (floating
        // WhatsApp button) and disturbs sticky ones (cart bar).
        ...(state === "hidden"
          ? { opacity: 0 }
          : state === "shown"
            ? { opacity: 1, transition: "opacity .7s ease" }
            : {}),
      }}>
      {children}
    </div>
  );
}
