/**
 * Urbis orb — the one visual identity for Urbis AI (hero, thread avatars,
 * thinking state). Hand-built SVG, brand palette only: sunshine yellow
 * core melting into deep green, cream sparkle, optional halo + orbit ring.
 * `idSuffix` keeps gradient ids unique when several orbs share a page.
 */
export function UrbisOrb({
  size = 40,
  idSuffix = "a",
  halo = false,
  spinning = false,
  className = "",
}: {
  size?: number;
  idSuffix?: string;
  halo?: boolean;
  /** Orbit ring rotates — the "thinking" state. */
  spinning?: boolean;
  className?: string;
}) {
  const g = `urbis-orb-${idSuffix}`;
  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center ${className}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {halo && (
        <>
          <span className="absolute inset-[-38%] rounded-full bg-[radial-gradient(circle,rgba(255,217,100,0.55)_0%,rgba(255,217,100,0.18)_45%,transparent_70%)]" />
          <span className="absolute inset-[-12%] rounded-full border border-dashed border-[#176b3a]/25" />
        </>
      )}
      <svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        className="relative drop-shadow-[0_10px_24px_rgba(11,56,32,0.35)]"
      >
        <defs>
          <radialGradient id={g} cx="32%" cy="26%" r="82%">
            <stop offset="0%" stopColor="#FFF3C4" />
            <stop offset="38%" stopColor="#FFD964" />
            <stop offset="72%" stopColor="#3E9B5F" />
            <stop offset="100%" stopColor="#0B3820" />
          </radialGradient>
          <linearGradient id={`${g}-sheen`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#FFFDF7" stopOpacity="0.85" />
            <stop offset="55%" stopColor="#FFFDF7" stopOpacity="0" />
          </linearGradient>
        </defs>
        <circle cx="24" cy="24" r="21" fill={`url(#${g})`} />
        <ellipse cx="17" cy="14" rx="10" ry="6" fill={`url(#${g}-sheen)`} transform="rotate(-24 17 14)" />
        <g
          className={spinning ? "animate-[spin_5s_linear_infinite] [transform-box:fill-box] [transform-origin:center]" : undefined}
        >
          <circle cx="24" cy="24" r="21" fill="none" stroke="#FFFDF7" strokeOpacity="0.35" strokeWidth="1" strokeDasharray="3 5" />
          <circle cx="45" cy="24" r="1.8" fill="#FFD964" stroke="#0B3820" strokeWidth="0.6" />
        </g>
        <path
          d="M24 13.5l2.1 6.4 6.4 2.1-6.4 2.1L24 30.5l-2.1-6.4-6.4-2.1 6.4-2.1z"
          fill="#FFFDF7"
        />
        <circle cx="34.5" cy="13.5" r="1.9" fill="#FFFDF7" opacity="0.95" />
        <circle cx="14" cy="34" r="1.3" fill="#FFFDF7" opacity="0.7" />
      </svg>
    </span>
  );
}
