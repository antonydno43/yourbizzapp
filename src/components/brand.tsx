import Link from "next/link";

/** YourBizz logo — bold Y mark in the app theme: deep green tile,
 *  cream fork, sunshine-yellow stem (matches app/icon.svg). Explicit
 *  hexes so the mark never depends on the palette remap. */
export function Logo({ dark = false }: { dark?: boolean }) {
  return (
    <Link href="/" className="flex shrink-0 items-center gap-2.5" aria-label="YourBizz home">
      <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#176b3a] to-[#0b3820] shadow-lg shadow-[#0b3820]/25 ring-1 ring-[#ffd964]/40">
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5 4 L12 12.5 L19 4" stroke="#faf6ec" strokeWidth="2.6" />
          <path d="M12 12.5 V20" stroke="#ffd964" strokeWidth="2.6" />
        </svg>
      </span>
      <span className={`text-xl font-extrabold tracking-tight ${dark ? "text-[#faf6ec]" : "text-[#1b1c19]"}`}>
        Your<span className={dark ? "text-[#ffd964]" : "text-[#176b3a]"}>Bizz</span>
      </span>
    </Link>
  );
}

/** Hero illustration — an animated CRM dashboard mockup, pure SVG. */
export function HeroIllustration() {
  return (
    <div className="relative">
      <div className="absolute -inset-6 rounded-[2rem] bg-gradient-to-br from-[#176b3a]/20 via-[#ffd964]/25 to-[#2f8a4c]/20 blur-2xl" />
      <svg viewBox="0 0 640 420" className="relative w-full rounded-3xl border border-slate-200 bg-white shadow-2xl shadow-[#0b3820]/10">
        {/* window chrome */}
        <rect x="0" y="0" width="640" height="44" rx="16" fill="#f8fafc" />
        <circle cx="28" cy="22" r="6" fill="#f87171" />
        <circle cx="48" cy="22" r="6" fill="#fbbf24" />
        <circle cx="68" cy="22" r="6" fill="#34d399" />
        <rect x="100" y="13" width="280" height="18" rx="9" fill="#e2e8f0" />
        {/* sidebar */}
        <rect x="0" y="44" width="150" height="376" fill="#0b3820" />
        <rect x="18" y="66" width="80" height="10" rx="5" fill="#453f33" />
        {[86, 116, 146, 176, 206].map((y, i) => (
          <g key={y}>
            <rect x="18" y={y} width="114" height="22" rx="7" fill={i === 1 ? "#ffd964" : "#123f27"} />
            <circle cx="30" cy={y + 11} r="4" fill={i === 1 ? "#0b3820" : "#7fae8c"} />
            <rect x="42" y={y + 7} width={i === 1 ? 52 : 64} height="8" rx="4" fill={i === 1 ? "#0b3820" : "#7fae8c"} />
          </g>
        ))}
        {/* KPI cards */}
        {[
          { x: 170, label: "Revenue", value: "₹48.2L", c: "#176b3a" },
          { x: 310, label: "Deals open", value: "132", c: "#c48f14" },
          { x: 450, label: "Win rate", value: "34%", c: "#10b981" },
        ].map((k) => (
          <g key={k.label}>
            <rect x={k.x} y="64" width="120" height="74" rx="14" fill="#fff" stroke="#e2e8f0" />
            <rect x={k.x + 14} y="78" width="52" height="8" rx="4" fill="#94a3b8" />
            <text x={k.x + 14} y="112" fontSize="22" fontWeight="800" fill="#0b3820">{k.value}</text>
            <circle cx={k.x + 102} cy="84" r="10" fill={k.c} opacity="0.15" />
            <circle cx={k.x + 102} cy="84" r="4" fill={k.c} />
          </g>
        ))}
        {/* chart */}
        <rect x="170" y="158" width="260" height="150" rx="14" fill="#fff" stroke="#e2e8f0" />
        <text x="186" y="182" fontSize="12" fontWeight="700" fill="#0b3820">Pipeline this quarter</text>
        {[90, 70, 110, 60, 130, 95].map((h, i) => (
          <rect key={i} x={190 + i * 38} y={290 - h} width="22" height={h} rx="6" fill={i === 4 ? "#176b3a" : "#b9dfc2"} className="chart-bar" style={{ animationDelay: `${i * 0.1}s` }} />
        ))}
        {/* AI panel */}
        <rect x="450" y="158" width="170" height="150" rx="14" fill="#faf6ec" stroke="#e7dfd0" />
        <text x="466" y="182" fontSize="12" fontWeight="700" fill="#12572f">✦ YourBizz Intelligence</text>
        <rect x="466" y="196" width="138" height="10" rx="5" fill="#e7dfd0" />
        <rect x="466" y="212" width="110" height="10" rx="5" fill="#e7dfd0" />
        <rect x="466" y="232" width="138" height="34" rx="9" fill="#176b3a" />
        <text x="478" y="254" fontSize="11" fontWeight="700" fill="#fff">Score: 92 · Hot lead</text>
        <rect x="466" y="274" width="138" height="22" rx="9" fill="#fff" />
        <text x="478" y="289" fontSize="10" fill="#12572f">Next: Call within 2h →</text>
        {/* activity feed */}
        <rect x="170" y="326" width="450" height="74" rx="14" fill="#fff" stroke="#e2e8f0" />
        <circle cx="196" cy="352" r="12" fill="#2f8a4c" />
        <text x="190" y="357" fontSize="11" fontWeight="800" fill="#fff">AR</text>
        <rect x="216" y="342" width="150" height="9" rx="4.5" fill="#453f33" />
        <rect x="216" y="358" width="220" height="8" rx="4" fill="#cbd5e1" />
        <rect x="480" y="340" width="110" height="26" rx="13" fill="#ecfdf5" />
        <text x="494" y="357" fontSize="11" fontWeight="700" fill="#059669">Deal won</text>
      </svg>
      {/* floating chips */}
      <div className="anim-floaty absolute -left-4 top-16 hidden rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-xl sm:block">
        <p className="text-xs font-semibold text-slate-900">WhatsApp sent ✓</p>
        <p className="text-[11px] text-slate-500">Lead replied in 4 min</p>
      </div>
      <div className="anim-floaty absolute -right-3 bottom-20 hidden rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-xl sm:block" style={{ animationDelay: "1.2s" }}>
        <p className="text-xs font-semibold text-slate-900">Forecast ↑ 18%</p>
        <p className="text-[11px] text-slate-500">Weighted pipeline this month</p>
      </div>
    </div>
  );
}
