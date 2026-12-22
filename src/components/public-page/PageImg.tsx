"use client";

import { useEffect, useState } from "react";

/**
 * Page image with an elegant no-photo placeholder.
 *
 * The placeholder is a themed gradient with a soft pattern and a
 * generic image icon — NEVER an initial letter. (The old renderers
 * drew the brand's first letter, so a broken/hotlink-blocked URL
 * showed a blue tile with "S"; that reads as a bug, not a design.)
 *
 * A URL that fails to load (error, or complete with naturalWidth 0)
 * hides itself and the placeholder shows; a missing/empty src shows
 * the placeholder directly. Generation also verifies URLs before
 * storing them (src/lib/urbis/images.ts) — this is the render-time
 * safety net for already-stored or later-rotted URLs.
 *
 * Adopt in: public page renderer (PageImg), editor canvas (SafeImg),
 * draft preview (Img), Pages-list thumbnails.
 */
export function ImagePlaceholder({ primary, accent, className = "" }: {
  primary: string; accent: string; className?: string;
}) {
  return (
    <div aria-hidden className={`absolute inset-0 ${className}`}
      style={{
        background:
          `radial-gradient(circle at 25% 20%, ${accent}55, transparent 55%),` +
          `radial-gradient(circle at 80% 85%, ${primary}66, transparent 50%),` +
          `linear-gradient(135deg, ${primary}, ${accent})`,
      }}>
      {/* Soft dot pattern, drawn in CSS — no asset, no letter. */}
      <div className="absolute inset-0 opacity-25"
        style={{
          backgroundImage:
            "radial-gradient(rgba(255,255,255,0.55) 1px, transparent 1.5px)",
          backgroundSize: "22px 22px",
        }} />
      <span className="absolute inset-0 flex items-center justify-center text-white/70">
        <svg width="44" height="44" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
          strokeLinejoin="round" role="presentation">
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <circle cx="8.5" cy="10" r="1.6" />
          <path d="m21 15-4.5-4.5L9 18" />
        </svg>
      </span>
    </div>
  );
}

export function PageImg({ src, alt = "", className = "", primary, accent,
  eager = false, style }: {
  src?: string | null; alt?: string; className?: string;
  primary: string; accent: string; eager?: boolean;
  style?: React.CSSProperties;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [src]);
  const showImg = Boolean(src) && !failed;
  return (
    <div className={`relative overflow-hidden ${className}`} style={style}>
      <ImagePlaceholder primary={primary} accent={accent} />
      {showImg && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src as string} alt={alt} loading={eager ? "eager" : "lazy"}
          className="absolute inset-0 h-full w-full object-cover"
          onError={() => setFailed(true)}
          ref={(el) => {
            // Already-complete broken image (cached 404 / blocked
            // hotlink) may never fire onError after hydration.
            if (el && el.complete && el.naturalWidth === 0 && el.src)
              setFailed(true);
          }} />
      )}
    </div>
  );
}
