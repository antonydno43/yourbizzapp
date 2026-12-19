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
    if (el.getBoundingClientRect().top < window.innerHeight * 0.92) return;
    setState("hidden");
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setState("shown");
          io.disconnect();
        }
      },
      { threshold: 0.08, rootMargin: "0px 0px -8% 0px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div ref={ref} id={id} className={className}
      style={{
        ...style,
        ...(state === "hidden"
          ? { opacity: 0, transform: "translateY(24px)" }
          : state === "shown"
            ? {
                opacity: 1, transform: "none",
                transition: "opacity .7s ease, transform .7s ease",
              }
            : {}),
      }}>
      {children}
    </div>
  );
}
