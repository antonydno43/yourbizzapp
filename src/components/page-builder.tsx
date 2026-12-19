"use client";

/**
 * Pages canvas editor (Youform-style): AI composer + sections on the left,
 * rendered page canvas in the centre (click a section to select it, click
 * text to edit it inline), editing panel on the right — never empty: with
 * no selection it shows the page quick panel. Design/Settings/Analytics
 * tabs alongside. Edits autosave to the DRAFT; Publish copies draft -> live.
 *
 * Blocks may carry layout (hero: center|left|split|banner|minimal|grid),
 * image (hero/about), images (gallery / hero grid) and variant (services,
 * pricing, testimonials, faq, gallery). All optional — older blocks without
 * them render exactly as before. Unknown values fall back to defaults.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { savePageDraft, publishPageDraft } from "@/app/dashboard/pages/actions";
import {
  BLOCK_TYPES, PAGE_THEMES, FONT_CHOICES, blockId, resolveDesign,
  type PageBlock, type PageDesign,
} from "@/lib/urbis/generate";
import {
  improveCopy, improveLayout, addSection, suggestSections, applyPagePrompt,
  SECTION_LABELS, type TransformResult,
} from "@/lib/urbis/page-ai";

export interface PageEditorData {
  id: string; title: string; slug: string; theme: string;
  blocks: PageBlock[]; draft_blocks?: PageBlock[] | null;
  design?: PageDesign | null; draft_design?: PageDesign | null;
  seo_title: string | null; seo_description: string | null;
  social_image_url?: string | null; noindex?: boolean | null;
  connected_form_slug?: string | null;
  is_published: boolean; views?: number | null;
}
const LABELS = SECTION_LABELS;
const str = (v: unknown) => (typeof v === "string" ? v : "");
const strArr = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : []);
const HERO_LAYOUTS = ["center", "left", "split", "banner", "minimal", "grid"] as const;
const VARIANTS: Record<string, string[]> = {
  services: ["cards", "list", "grid"],
  pricing: ["grid", "cards", "list"],
  testimonials: ["quotes", "grid", "list"],
  faq: ["accordion", "open", "grid"],
  gallery: ["grid", "masonry", "list"],
};
type Device = "desktop" | "tablet" | "mobile";
// Outer width includes the 10px device frame, so the canvas itself is 768/390.
const DEVICE_WIDTH: Record<Device, string> = { desktop: "100%", tablet: "788px", mobile: "410px" };
const DEVICE_LABEL: Record<Device, string> = { desktop: "Desktop · full width", tablet: "Tablet · 768px", mobile: "Mobile · 390px" };

function blankBlock(type: string): PageBlock {
  const base: PageBlock = { id: blockId(), type, heading: LABELS[type] ?? type };
  if (type === "services") { base.items = [{ name: "Service", price: 999, desc: "", features: [] }]; base.variant = "cards"; }
  if (type === "pricing") { base.items = [{ name: "Plan", price: 999, desc: "", features: [] }]; base.variant = "grid"; }
  if (type === "faq") { base.items = [{ q: "Question?", a: "Answer." }]; base.variant = "accordion"; }
  if (type === "testimonials") { base.items = []; base.variant = "quotes"; }
  if (type === "gallery") { base.images = []; base.variant = "grid"; }
  if (type === "form") base.formSlug = "";
  if (type === "whatsapp" || type === "contact") { base.phone = ""; base.email = ""; base.address = ""; }
  if (type === "hero") { base.sub = ""; base.cta = "Book your slot"; base.layout = "center"; base.image = ""; }
  if (type === "cta") { base.sub = ""; base.cta = "Book your slot"; }
  if (type === "about") { base.text = ""; base.image = ""; }
  if (type === "footer") base.text = "";
  return base;
}
const inr = (n: number) => `₹${Number(n).toLocaleString("en-IN")}`;

/**
 * Inline text editing on the canvas. Uncontrolled on purpose: React only
 * writes the text node when `value` changes, and value changes only on
 * commit (blur / Enter), so the caret never jumps while typing. Keyed by
 * block id + field at the call site so switching sections remounts clean.
 */
function InlineEdit({ value, onCommit, placeholder, multiline = false, className = "", style, label }: {
  value: string;
  onCommit: (next: string) => void;
  placeholder: string;
  multiline?: boolean;
  className?: string;
  style?: CSSProperties;
  label: string;
}) {
  const cancelled = useRef(false);
  return (
    <span
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-label={label}
      aria-multiline={multiline || undefined}
      data-placeholder={placeholder}
      title="Click to edit"
      className={`-mx-1 cursor-text rounded px-1 outline-none transition hover:bg-black/5 focus:bg-white/80 focus:text-slate-900 focus:ring-2 focus:ring-emerald-700/50 empty:before:content-[attr(data-placeholder)] empty:before:opacity-50 ${className}`}
      style={style}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !multiline) { e.preventDefault(); e.currentTarget.blur(); }
        if (e.key === "Escape") {
          cancelled.current = true;
          e.currentTarget.textContent = value;
          e.currentTarget.blur();
        }
      }}
      onPaste={(e) => {
        e.preventDefault();
        const text = e.clipboardData.getData("text/plain");
        document.execCommand("insertText", false, multiline ? text : text.replace(/\s+/g, " "));
      }}
      onBlur={(e) => {
        if (cancelled.current) { cancelled.current = false; return; }
        const next = (e.currentTarget.innerText ?? "").trim();
        if (next !== value) onCommit(next);
        else e.currentTarget.textContent = value;
      }}
    >{value}</span>
  );
}

/** Image with a gradient fallback: broken/empty src never shows a broken icon. */
function SafeImg({ src, alt, className, from, to, label }: {
  src: string; alt: string; className: string; from: string; to: string; label: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [src]);
  if (!src || failed) {
    return (
      <div aria-hidden className={`flex items-center justify-center ${className}`}
        style={{ background: `linear-gradient(135deg, ${from}, ${to})` }}>
        <span className="text-5xl font-bold text-white/70">{(label.trim()[0] ?? "✦").toUpperCase()}</span>
      </div>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} className={className} />
  );
}

export function PageBuilder({ page, publicUrl, forms = [], analytics }: {
  page: PageEditorData;
  publicUrl: string;
  forms?: { name: string; slug: string }[];
  analytics?: { views: number; enquiries: number };
}) {
  const initialBlocks = page.draft_blocks ?? page.blocks ?? [];
  const [tab, setTab] = useState<"build" | "design" | "settings" | "analytics">("build");
  const [title, setTitle] = useState(page.title);
  const [slug, setSlug] = useState(page.slug);
  const [theme, setTheme] = useState(page.theme);
  const [seoTitle, setSeoTitle] = useState(page.seo_title ?? "");
  const [seoDesc, setSeoDesc] = useState(page.seo_description ?? "");
  const [socialImage, setSocialImage] = useState(page.social_image_url ?? "");
  const [noindex, setNoindex] = useState(!!page.noindex);
  const [connectedForm, setConnectedForm] = useState(page.connected_form_slug ?? "");
  const [design, setDesign] = useState<PageDesign>(page.draft_design ?? page.design ?? {});
  const [blocks, setBlocksState] = useState<PageBlock[]>(initialBlocks);
  // First section selected on load so the right panel is useful immediately.
  const [selectedId, setSelectedId] = useState<string | null>(initialBlocks[0]?.id ?? null);
  const [device, setDevice] = useState<Device>("desktop");
  const [msg, setMsg] = useState("");
  const [dirty, setDirty] = useState(false);
  const [published, setPublished] = useState(page.is_published);
  const [aiPrompt, setAiPrompt] = useState("");
  const [pendingAi, setPendingAi] = useState<TransformResult | null>(null);
  const undoStack = useRef<PageBlock[][]>([]);
  const redoStack = useRef<PageBlock[][]>([]);
  const panelRef = useRef<HTMLElement | null>(null);
  const [, force] = useState(0);
  const d = useMemo(() => resolveDesign(theme, design), [theme, design]);
  const selected = blocks.find((b) => b.id === selectedId) ?? null;
  const selectedIdx = blocks.findIndex((b) => b.id === selectedId);

  const setBlocks = useCallback((next: PageBlock[], record = true) => {
    setBlocksState((prev) => {
      if (record) { undoStack.current.push(prev); if (undoStack.current.length > 50) undoStack.current.shift(); redoStack.current = []; }
      return next;
    });
    setDirty(true); force((n) => n + 1);
  }, []);
  const undo = () => {
    const prev = undoStack.current.pop(); if (!prev) return;
    redoStack.current.push(blocks); setBlocksState(prev); setDirty(true); force((n) => n + 1);
  };
  const redo = () => {
    const next = redoStack.current.pop(); if (!next) return;
    undoStack.current.push(blocks); setBlocksState(next); setDirty(true); force((n) => n + 1);
  };
  const patch = (id: string, p: Record<string, unknown>) =>
    setBlocks(blocks.map((b) => (b.id === id ? { ...b, ...p } : b)), false);
  const patchRecord = (id: string, p: Record<string, unknown>) =>
    setBlocks(blocks.map((b) => (b.id === id ? { ...b, ...p } : b)));
  const move = (i: number, dir: number) => {
    const next = [...blocks]; const j = i + dir;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]]; setBlocks(next);
  };

  /** Select a section; on smaller screens bring the editor panel into view. */
  const selectSection = useCallback((id: string, opts?: { fromCanvas?: boolean }) => {
    setSelectedId(id);
    if (typeof window === "undefined") return;
    if (window.innerWidth < 1280) {
      requestAnimationFrame(() => panelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    } else if (!opts?.fromCanvas) {
      requestAnimationFrame(() =>
        document.getElementById(`canvas-block-${id}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
    }
  }, []);

  const payload = useCallback(() => ({
    title, slug, theme, blocks, seo_title: seoTitle, seo_description: seoDesc,
    design: design as Record<string, unknown>,
    social_image_url: socialImage, noindex, connected_form_slug: connectedForm,
  }), [title, slug, theme, blocks, seoTitle, seoDesc, design, socialImage, noindex, connectedForm]);

  // Autosave draft (debounced) — live page untouched until Publish.
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return; }
    setDirty(true);
    const t = setTimeout(async () => {
      const r = await savePageDraft(page.id, payload());
      setMsg(r.ok ? "Draft autosaved ✓" : r.message);
      if (r.ok) setDirty(false);
    }, 1500);
    return () => clearTimeout(t);
  }, [payload, page.id]);

  async function publish() {
    setMsg("Publishing…");
    const saved = await savePageDraft(page.id, payload());
    if (!saved.ok) { setMsg(saved.message); return; }
    const r = await publishPageDraft(page.id);
    setMsg(r.message);
    if (r.ok) { setPublished(true); setDirty(false); }
  }
  function runAi(result: TransformResult | null) {
    if (!result) { setMsg("Urbis couldn't tell what to change — try “improve copy”, “add FAQ”, “centre this”, or “change heading to …”."); return; }
    setPendingAi(result);
  }
  const input = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";
  const chip = "rounded-full border border-[#e7dfd0] bg-white px-3 py-1.5 text-xs font-medium hover:border-emerald-700";
  const views = analytics?.views ?? Number(page.views ?? 0);
  const enquiries = analytics?.enquiries ?? 0;
  const conversion = views > 0 ? ((enquiries / views) * 100).toFixed(1) : "0.0";
  const missing = suggestSections(blocks);

  // ---- device-driven canvas responsiveness (container, not viewport) ----
  const cols2 = device === "mobile" ? "grid-cols-1" : "grid-cols-2";
  const cols3 = device === "mobile" ? "grid-cols-1" : device === "tablet" ? "grid-cols-2" : "grid-cols-3";
  const galleryCols = device === "mobile" ? "grid-cols-2" : "grid-cols-3";
  const heroTitleCls = device === "mobile" ? "text-4xl" : device === "tablet" ? "text-5xl" : "text-6xl";
  const canvasPad = device === "mobile" ? "px-4" : "px-8";

  const themeSwatches = (cols = "grid-cols-2") => (
    <div className={`grid gap-2 ${cols}`}>
      {Object.entries(PAGE_THEMES as Record<string, Record<string, unknown>>).map(([key, t]) => (
        <button key={key} onClick={() => setTheme(key)} aria-pressed={theme === key}
          className={`rounded-2xl border-2 p-2 text-left transition ${theme === key ? "border-emerald-800" : "border-slate-200 hover:border-emerald-600"}`}>
          <span className="block h-8 rounded-lg"
            style={{ background: `linear-gradient(120deg, ${str(t.bg) || "#fff"} 0 45%, ${str(t.primary) || "#14532D"} 45% 75%, ${str(t.accent) || "#FFD964"} 75%)` }} />
          <span className="mt-1.5 block truncate text-xs font-semibold text-slate-700">{str(t.label) || key}</span>
        </button>
      ))}
    </div>
  );

  const checklist: { label: string; done: boolean; go: () => void }[] = [
    { label: "Hero section with a clear heading", done: blocks.some((b) => b.type === "hero" && str(b.heading).trim()),
      go: () => { const h = blocks.find((b) => b.type === "hero"); if (h) selectSection(h.id); } },
    { label: "Enquiry form or WhatsApp number", done: blocks.some((b) => b.type === "form" || (b.type === "whatsapp" && str(b.phone).trim())),
      go: () => { const f = blocks.find((b) => b.type === "form" || b.type === "whatsapp"); if (f) selectSection(f.id); } },
    { label: "Contact details filled in", done: blocks.some((b) => b.type === "contact" && (str(b.phone).trim() || str(b.email).trim() || str(b.address).trim())),
      go: () => { const c = blocks.find((b) => b.type === "contact"); if (c) selectSection(c.id); } },
    { label: "SEO description for Google", done: !!seoDesc.trim(), go: () => setTab("settings") },
    { label: published ? "Published — live on the web" : "Published (not live yet)", done: published, go: () => setMsg("Ready? Use the Publish button — your draft is autosaved.") },
  ];

  /** Right panel with no selection: page quick panel (never empty). */
  const quickPanel = (
    <div className="space-y-4">
      <div>
        <p className="text-sm font-bold text-slate-900">Page</p>
        <p className="mt-0.5 text-xs text-slate-500">Click any section on the canvas — or its text — to edit it.</p>
      </div>
      <label className="block text-xs font-semibold text-slate-600">Page title
        <input className={input} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <div>
        <p className="mb-1.5 text-xs font-semibold text-slate-600">Theme</p>
        {themeSwatches()}
      </div>
      <div>
        <p className="mb-1.5 text-xs font-semibold text-slate-600">Publish checklist</p>
        <ul className="space-y-1">
          {checklist.map((c) => (
            <li key={c.label}>
              <button onClick={c.go} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-[#faf6ec]">
                <span aria-hidden className={c.done ? "text-emerald-700" : "text-slate-300"}>{c.done ? "✓" : "○"}</span>
                <span className={c.done ? "text-slate-500 line-through" : "font-medium text-slate-700"}>{c.label}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-wrap gap-1">
        <button className={chip} onClick={() => setTab("design")}>🎨 Fonts & colours</button>
        <button className={chip} onClick={() => setTab("settings")}>⚙ SEO & web address</button>
        <button className={chip} onClick={() => setTab("analytics")}>📈 Analytics</button>
      </div>
      <button onClick={() => void publish()}
        className="w-full rounded-xl bg-emerald-900 px-5 py-2.5 text-sm font-semibold text-yellow-200">
        {published ? "Publish changes" : "🌐 Publish page"}</button>
    </div>
  );

  const canvasBlock = (b: PageBlock) => {
    const items = (Array.isArray(b.items) ? b.items : []) as Record<string, unknown>[];
    const align = b.type === "hero" ? "" :
      b.align === "center" ? "text-center" : b.align === "right" ? "text-right" : "";
    const bg = b.bg === "surface" ? d.surface : b.bg === "accent" ? d.accent : undefined;
    const head = (fallback: string) => (
      <h2 className="text-2xl font-bold" style={{ fontFamily: d.headingFont }}>
        <InlineEdit key={`${b.id}-heading`} label={`${LABELS[b.type] ?? b.type} heading`}
          value={str(b.heading)} placeholder={fallback}
          onCommit={(v) => patchRecord(b.id, { heading: v })} />
      </h2>);
    const btn = (label: string) => (
      <span className="mt-5 inline-block px-6 py-3 font-semibold shadow"
        style={{ background: d.button, color: d.buttonText, borderRadius: d.radius }}>{label}</span>);
    const variant = (fallback: string) => {
      const v = str(b.variant);
      return (VARIANTS[b.type] ?? []).includes(v) ? v : fallback;
    };

    const heroInner = () => {
      const image = str(b.image);
      const images = strArr(b.images);
      const raw = str(b.layout);
      const layout = (HERO_LAYOUTS as readonly string[]).includes(raw)
        ? raw : image || images.length ? "split" : "center";
      const heading = (
        <h1 className={`${heroTitleCls} font-bold tracking-tight`} style={{ fontFamily: d.headingFont }}>
          <InlineEdit key={`${b.id}-heading`} label="Hero heading"
            value={str(b.heading)} placeholder={title || "Your headline"}
            onCommit={(v) => patchRecord(b.id, { heading: v })} />
        </h1>);
      const sub = (cls: string, style?: CSSProperties) => (
        <p className={cls} style={style}>
          <InlineEdit key={`${b.id}-sub`} label="Hero sub-heading"
            value={str(b.sub)} placeholder="Add a sub-heading…"
            onCommit={(v) => patchRecord(b.id, { sub: v })} />
        </p>);
      const cta = btn(str(b.cta) || "Book your slot");
      switch (layout) {
        case "left": return (
          <div className="py-6">
            <div className="max-w-2xl">{heading}{sub("mt-3 text-lg", { color: d.muted })}{cta}</div>
            {image && <SafeImg src={image} alt="" label={title} from={d.primary} to={d.accent}
              className="mt-7 aspect-video w-full rounded-3xl object-cover" />}
          </div>);
        case "split": return (
          <div className={`grid items-center gap-8 py-6 ${cols2}`}>
            <div>{heading}{sub("mt-3 text-lg", { color: d.muted })}{cta}</div>
            <SafeImg src={image} alt="" label={title} from={d.primary} to={d.accent}
              className="aspect-[4/3] w-full rounded-3xl object-cover shadow-lg" />
          </div>);
        case "banner": return (
          <div className="relative overflow-hidden rounded-[2rem] shadow-lg">
            <SafeImg src={image} alt="" label={title} from={d.primary} to={d.accent}
              className="absolute inset-0 h-full w-full object-cover" />
            <div aria-hidden className="absolute inset-0"
              style={{ background: "linear-gradient(to top, rgba(0,0,0,.72), rgba(0,0,0,.25) 55%, transparent)" }} />
            <div className={`relative flex min-h-[360px] flex-col justify-end text-white ${device === "mobile" ? "p-5" : "p-9"}`}>
              {heading}{sub("mt-2 max-w-xl text-white/90")}<div>{cta}</div>
            </div>
          </div>);
        case "minimal": return (
          <div className="py-10">
            <p className="text-xs font-bold uppercase tracking-[0.2em]" style={{ color: d.primary }}>
              {d.brandName || title}</p>
            <div className="mt-3 max-w-2xl">
              <h1 className={`${device === "mobile" ? "text-3xl" : "text-4xl"} font-bold tracking-tight`}
                style={{ fontFamily: d.headingFont }}>
                <InlineEdit key={`${b.id}-heading`} label="Hero heading"
                  value={str(b.heading)} placeholder={title || "Your headline"}
                  onCommit={(v) => patchRecord(b.id, { heading: v })} />
              </h1>
              {sub("mt-3", { color: d.muted })}
              <span className="mt-5 inline-block font-semibold underline underline-offset-4" style={{ color: d.primary }}>
                {str(b.cta) || "Book your slot"} →</span>
            </div>
            {image && <SafeImg src={image} alt="" label={title} from={d.primary} to={d.accent}
              className="mt-8 h-44 w-full rounded-3xl object-cover" />}
          </div>);
        case "grid": {
          const tiles = (images.length ? images : image ? [image] : []).slice(0, 4);
          return (
            <div className="py-6 text-center">
              {heading}{sub("mx-auto mt-3 max-w-xl text-lg", { color: d.muted })}{cta}
              <div className={`mt-8 grid gap-3 ${device === "mobile" ? "grid-cols-2" : "grid-cols-4"}`}>
                {tiles.map((src, i) => (
                  <SafeImg key={`${src}-${i}`} src={src} alt="" label={title} from={d.primary} to={d.accent}
                    className="aspect-square w-full rounded-2xl object-cover" />
                ))}
                {Array.from({ length: Math.max(0, 4 - tiles.length) }).map((_, i) => (
                  <SafeImg key={`tile-${i}`} src="" alt="" label={i % 2 ? "✦" : title}
                    from={i % 2 ? d.accent : d.primary} to={i % 2 ? d.primary : d.accent}
                    className="aspect-square w-full rounded-2xl object-cover" />
                ))}
              </div>
            </div>);
        }
        default: return ( // center
          <div className="py-6 text-center">
            {heading}{sub("mx-auto mt-3 max-w-xl text-lg", { color: d.muted })}{cta}
            {image && <SafeImg src={image} alt="" label={title} from={d.primary} to={d.accent}
              className="mt-8 aspect-video w-full rounded-3xl object-cover shadow-lg" />}
          </div>);
      }
    };

    const pricedItems = (kind: "services" | "pricing") => {
      const v = variant(kind === "pricing" ? "grid" : "cards");
      const desc = (it: Record<string, unknown>) => str(it.desc) || str(it.description);
      if (v === "list") return (
        <div className="mt-4 divide-y divide-black/10">
          {items.map((it, i) => (
            <div key={i} className="flex items-baseline justify-between gap-4 py-3.5">
              <span><span className="font-medium">{str(it.name)}</span>
                {desc(it) && <span className="block text-sm" style={{ color: d.muted }}>{desc(it)}</span>}</span>
              {Number(it.price) > 0 && <span className="shrink-0 font-bold" style={{ color: d.primary }}>{inr(Number(it.price))}</span>}
            </div>))}
        </div>);
      if (v === "grid") return (
        <div className={`mt-5 grid gap-4 ${cols3}`}>
          {items.map((it, i) => (
            <div key={i} className="rounded-3xl p-6 text-center shadow-sm" style={{ background: d.surface }}>
              <p className="font-semibold">{str(it.name)}</p>
              {Number(it.price) > 0 && <p className="mt-2 text-3xl font-bold">{inr(Number(it.price))}</p>}
              {desc(it) && <p className="mt-1 text-sm" style={{ color: d.muted }}>{desc(it)}</p>}
              {strArr(it.features).length > 0 && (
                <ul className="mt-3 space-y-1 text-sm" style={{ color: d.muted }}>
                  {strArr(it.features).map((f) => <li key={f}>✓ {f}</li>)}
                </ul>)}
              {kind === "pricing" && (
                <span className="mt-4 inline-block px-5 py-2 text-sm font-semibold"
                  style={{ background: d.button, color: d.buttonText, borderRadius: d.radius }}>Choose</span>)}
            </div>))}
        </div>);
      return ( // cards
        <div className={`mt-5 grid gap-4 ${cols2}`}>
          {items.map((it, i) => (
            <div key={i} className="rounded-3xl p-5 shadow-sm" style={{ background: d.surface }}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-semibold">{str(it.name)}</span>
                {Number(it.price) > 0 && <span className="shrink-0 font-bold" style={{ color: d.primary }}>{inr(Number(it.price))}</span>}
              </div>
              {desc(it) && <p className="mt-1 text-sm" style={{ color: d.muted }}>{desc(it)}</p>}
              {strArr(it.features).length > 0 && (
                <ul className="mt-2 space-y-1 text-sm" style={{ color: d.muted }}>
                  {strArr(it.features).map((f) => <li key={f}>✓ {f}</li>)}
                </ul>)}
            </div>))}
        </div>);
    };

    let inner: ReactNode = null;
    switch (b.type) {
      case "hero": inner = heroInner(); break;
      case "about": {
        const image = str(b.image);
        const text = (
          <div>{head("About")}
            <p className="mt-2 leading-relaxed whitespace-pre-line" style={{ color: d.muted }}>
              <InlineEdit key={`${b.id}-text`} label="About text" multiline
                value={str(b.text)} placeholder="Tell customers about your business…"
                onCommit={(v) => patchRecord(b.id, { text: v })} />
            </p></div>);
        inner = image ? (
          <div className={`grid items-center gap-8 ${cols2}`}>
            {str(b.variant) === "image-left" && (
              <SafeImg src={image} alt="" label={title} from={d.primary} to={d.accent}
                className="aspect-[4/3] w-full rounded-3xl object-cover shadow" />)}
            {text}
            {str(b.variant) !== "image-left" && (
              <SafeImg src={image} alt="" label={title} from={d.primary} to={d.accent}
                className="aspect-[4/3] w-full rounded-3xl object-cover shadow" />)}
          </div>
        ) : text;
        break;
      }
      case "services": inner = <>{head("Services")}{pricedItems("services")}</>; break;
      case "pricing": inner = <>{head("Pricing")}{pricedItems("pricing")}</>; break;
      case "gallery": {
        const images = strArr(b.images);
        const v = variant("grid");
        inner = (<>{head("Gallery")}
          {!images.length && (
            <div className={`mt-4 grid gap-3 ${galleryCols}`}>
              {[0, 1, 2].map((i) => (
                <SafeImg key={i} src="" alt="" label="✦" from={d.primary} to={d.accent}
                  className="aspect-square w-full rounded-2xl object-cover opacity-60" />))}
              <p className="col-span-full text-sm" style={{ color: d.muted }}>Add image URLs in the panel →</p>
            </div>)}
          {images.length > 0 && v === "masonry" && (
            <div className={`mt-4 gap-3 ${device === "mobile" ? "columns-2" : "columns-3"}`}>
              {images.map((src, i) => (
                <SafeImg key={`${src}-${i}`} src={src} alt="" label={title} from={d.primary} to={d.accent}
                  className="mb-3 w-full break-inside-avoid rounded-2xl object-cover" />))}
            </div>)}
          {images.length > 0 && v === "list" && (
            <div className="mt-4 space-y-3">
              {images.map((src, i) => (
                <SafeImg key={`${src}-${i}`} src={src} alt="" label={title} from={d.primary} to={d.accent}
                  className="aspect-video w-full rounded-3xl object-cover" />))}
            </div>)}
          {images.length > 0 && v === "grid" && (
            <div className={`mt-4 grid gap-3 ${galleryCols}`}>
              {images.map((src, i) => (
                <SafeImg key={`${src}-${i}`} src={src} alt="" label={title} from={d.primary} to={d.accent}
                  className="aspect-square w-full rounded-2xl object-cover" />))}
            </div>)}
        </>);
        break;
      }
      case "testimonials": {
        const quotes = items
          .map((it) => ({ quote: str(it.quote) || str(it.text), name: str(it.name) || str(it.author) || str(it.customer_name) }))
          .filter((q) => q.quote);
        const v = variant("quotes");
        inner = (<>{head("What customers say")}
          {!quotes.length && <p className="mt-2 text-sm" style={{ color: d.muted }}>
            Approved testimonials from Settings appear here automatically — or add quotes in the panel →</p>}
          {quotes.length > 0 && v === "list" && (
            <div className="mt-4 divide-y divide-black/10">
              {quotes.map((q, i) => (
                <blockquote key={i} className="py-4">
                  <p className="text-lg">“{q.quote}”</p>
                  {q.name && <footer className="mt-1 text-sm font-semibold">— {q.name}</footer>}
                </blockquote>))}
            </div>)}
          {quotes.length > 0 && v !== "list" && (
            <div className={`mt-5 grid gap-4 ${v === "grid" ? cols3 : cols2}`}>
              {quotes.map((q, i) => (
                <blockquote key={i} className="rounded-3xl p-5 shadow-sm" style={{ background: d.surface }}>
                  <p aria-hidden className="text-2xl leading-none" style={{ color: d.primary }}>★★★★★</p>
                  <p className="mt-2">“{q.quote}”</p>
                  {q.name && <footer className="mt-2 text-sm font-semibold">— {q.name}</footer>}
                </blockquote>))}
            </div>)}
        </>);
        break;
      }
      case "products": inner = (<>{head("Products")}
        <p className="mt-2 text-sm" style={{ color: d.muted }}>Active Inventory products appear here automatically.</p></>); break;
      case "faq": {
        const v = variant("accordion");
        const qa = items.map((it, i) => (
          <details key={i} open={v === "open"} className="rounded-2xl p-4" style={{ background: d.surface }}>
            <summary className="cursor-pointer font-medium">{str(it.q)}</summary>
            <p className="mt-2 text-sm" style={{ color: d.muted }}>{str(it.a)}</p>
          </details>));
        inner = (<>{head("FAQs")}
          {v === "grid"
            ? <div className={`mt-4 grid items-start gap-3 ${cols2}`}>{qa}</div>
            : <div className="mt-4 space-y-3">{qa}</div>}
        </>);
        break;
      }
      case "form": inner = (<div className="rounded-3xl p-5 shadow-sm" style={{ background: d.surface }}>{head("Send an enquiry")}
        <div className={`mt-4 grid gap-2 ${cols2}`}>
          {["Your name", "Phone / WhatsApp", "Email", "What do you need?"].map((ph) => (
            <div key={ph} className="rounded-xl border border-black/10 bg-white px-3 py-2.5 text-sm text-slate-400">{ph}</div>))}
        </div>{btn("Send enquiry")}</div>); break;
      case "contact": inner = (<>{head("Contact")}<div className="mt-2 space-y-1" style={{ color: d.muted }}>
        {b.phone ? <p>📞 {str(b.phone)}</p> : null}{b.email ? <p>✉️ {str(b.email)}</p> : null}
        {b.address ? <p>📍 {str(b.address)}</p> : null}
        {!b.phone && !b.email && !b.address && <p>Add phone/email/address in the panel →</p>}</div></>); break;
      case "cta": inner = (<div className="rounded-3xl p-7 text-center shadow" style={{ background: d.primary, color: d.accent }}>
        <h2 className="text-2xl font-bold" style={{ fontFamily: d.headingFont }}>
          <InlineEdit key={`${b.id}-heading`} label="Call-to-action heading"
            value={str(b.heading)} placeholder="Ready to start?"
            onCommit={(v) => patchRecord(b.id, { heading: v })} />
        </h2>
        <p className="mt-1 opacity-90">
          <InlineEdit key={`${b.id}-sub`} label="Call-to-action sub-heading"
            value={str(b.sub)} placeholder="Add a line…"
            onCommit={(v) => patchRecord(b.id, { sub: v })} />
        </p>{btn(str(b.cta) || "Book your slot")}</div>); break;
      case "whatsapp": inner = (<div className="text-right"><span className="inline-block rounded-full bg-[#25D366] px-4 py-2 font-semibold text-white shadow">💬 WhatsApp{b.phone ? ` · ${str(b.phone)}` : " (add number →)"}</span></div>); break;
      case "footer": inner = (<footer className="border-t border-black/10 pt-4 text-center text-sm" style={{ color: d.muted }}>
        {str(b.text) || `© ${title}`} · Powered by YourBizz</footer>); break;
      default: inner = head(b.type);
    }
    return (
      <div key={b.id} id={`canvas-block-${b.id}`}
        onClick={(e) => {
          // Inline editing / FAQ toggling selects without yanking the
          // editor panel into view mid-typing on smaller screens.
          const t = e.target as HTMLElement;
          if (t.closest('[contenteditable="true"], summary')) { setSelectedId(b.id); return; }
          selectSection(b.id, { fromCanvas: true });
        }}
        className={`group relative cursor-pointer rounded-2xl p-3 transition ${align} ${b.hidden ? "opacity-40" : ""} ${selectedId === b.id ? "outline-2 outline-emerald-800" : "hover:outline-1 hover:outline-dashed hover:outline-emerald-600"}`}
        style={bg ? { background: bg } : undefined}>
        <span className={`absolute -top-2 left-3 z-10 rounded-full px-2 py-0.5 text-[10px] font-bold ${selectedId === b.id ? "bg-emerald-900 text-yellow-200" : "bg-yellow-200 text-emerald-950 opacity-0 group-hover:opacity-100"}`}>
          {LABELS[b.type] ?? b.type}{b.hidden ? " · hidden" : ""}</span>
        {inner}
      </div>
    );
  };

  const selectedItems = selected && Array.isArray(selected.items)
    ? (selected.items as Record<string, unknown>[]) : null;
  const editPanel = selected ? (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm font-bold text-slate-900">{LABELS[selected.type] ?? selected.type} section</p>
        <button onClick={() => setSelectedId(null)} className="text-xs font-medium text-slate-500">✕ Page panel</button>
      </div>
      <p className="text-xs text-slate-500">Tip: click the heading or text on the canvas to edit it inline.</p>
      <div className="flex flex-wrap gap-1 text-xs">
        <select aria-label="Alignment" value={str(selected.align) || "left"}
          onChange={(e) => patchRecord(selected.id, { align: e.target.value })}
          className="rounded-lg border border-slate-200 bg-white px-2 py-1">
          <option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select>
        <select aria-label="Background" value={str(selected.bg) || "none"}
          onChange={(e) => patchRecord(selected.id, { bg: e.target.value })}
          className="rounded-lg border border-slate-200 bg-white px-2 py-1">
          <option value="none">No background</option><option value="surface">Card</option><option value="accent">Accent</option></select>
        <button className="rounded-lg border px-2 py-1" onClick={() => move(selectedIdx, -1)}>↑</button>
        <button className="rounded-lg border px-2 py-1" onClick={() => move(selectedIdx, 1)}>↓</button>
        <button className="rounded-lg border px-2 py-1" title="Duplicate"
          onClick={() => setBlocks([...blocks.slice(0, selectedIdx + 1), { ...selected, id: blockId() }, ...blocks.slice(selectedIdx + 1)])}>⧉</button>
        <button className="rounded-lg border px-2 py-1" title={selected.hidden ? "Show" : "Hide"}
          onClick={() => patchRecord(selected.id, { hidden: !selected.hidden })}>{selected.hidden ? "👁 Show" : "🙈 Hide"}</button>
        <button className="rounded-lg border border-red-200 px-2 py-1 text-red-700"
          onClick={() => {
            const rest = blocks.filter((b) => b.id !== selected.id);
            setBlocks(rest);
            setSelectedId(rest[Math.min(selectedIdx, rest.length - 1)]?.id ?? null);
          }}>Delete</button>
      </div>
      {selected.type === "hero" && (
        <label className="block text-xs font-semibold text-slate-600">Hero layout
          <select className={input} value={(HERO_LAYOUTS as readonly string[]).includes(str(selected.layout)) ? str(selected.layout) : str(selected.image) || strArr(selected.images).length ? "split" : "center"}
            onChange={(e) => patchRecord(selected.id, { layout: e.target.value })}>
            {HERO_LAYOUTS.map((l) => <option key={l} value={l}>{l[0].toUpperCase() + l.slice(1)}</option>)}
          </select></label>
      )}
      {VARIANTS[selected.type] && (
        <label className="block text-xs font-semibold text-slate-600">Style
          <select className={input}
            value={VARIANTS[selected.type].includes(str(selected.variant)) ? str(selected.variant) : VARIANTS[selected.type][0]}
            onChange={(e) => patchRecord(selected.id, { variant: e.target.value })}>
            {VARIANTS[selected.type].map((v) => <option key={v} value={v}>{v[0].toUpperCase() + v.slice(1)}</option>)}
          </select></label>
      )}
      {(selected.type === "hero" || selected.type === "about" || "image" in selected) && (
        <label className="block text-xs font-semibold text-slate-600">Image URL
          <input className={input} placeholder="https://…/photo.jpg" value={str(selected.image)}
            onChange={(e) => patch(selected.id, { image: e.target.value })} />
          <span className="mt-1 block font-normal text-slate-500">Leave empty for a colour panel. Broken links fall back gracefully.</span>
        </label>
      )}
      {"heading" in selected && <label className="block text-xs font-semibold text-slate-600">Heading
        <input className={input} value={str(selected.heading)} onChange={(e) => patch(selected.id, { heading: e.target.value })} /></label>}
      {"sub" in selected && <label className="block text-xs font-semibold text-slate-600">Sub-heading
        <input className={input} value={str(selected.sub)} onChange={(e) => patch(selected.id, { sub: e.target.value })} /></label>}
      {"cta" in selected && <label className="block text-xs font-semibold text-slate-600">Button text
        <input className={input} value={str(selected.cta)} onChange={(e) => patch(selected.id, { cta: e.target.value })} /></label>}
      {"text" in selected && <label className="block text-xs font-semibold text-slate-600">Text
        <textarea className={input} rows={4} value={str(selected.text)} onChange={(e) => patch(selected.id, { text: e.target.value })} /></label>}
      {"phone" in selected && <label className="block text-xs font-semibold text-slate-600">Phone / WhatsApp
        <input className={input} value={str(selected.phone)} onChange={(e) => patch(selected.id, { phone: e.target.value })} /></label>}
      {"email" in selected && <label className="block text-xs font-semibold text-slate-600">Email
        <input className={input} value={str(selected.email)} onChange={(e) => patch(selected.id, { email: e.target.value })} /></label>}
      {"address" in selected && <label className="block text-xs font-semibold text-slate-600">Address
        <input className={input} value={str(selected.address)} onChange={(e) => patch(selected.id, { address: e.target.value })} /></label>}
      {selected.type === "form" && <label className="block text-xs font-semibold text-slate-600">Connected form
        <select className={input} value={str(selected.formSlug)}
          onChange={(e) => patchRecord(selected.id, { formSlug: e.target.value })}>
          <option value="">Built-in enquiry form → CRM lead</option>
          {forms.map((f) => <option key={f.slug} value={f.slug}>{f.name}</option>)}
        </select></label>}
      {selected.type === "gallery" && <label className="block text-xs font-semibold text-slate-600">Image URLs (one per line)
        <textarea key={selected.id} className={input} rows={4} defaultValue={strArr(selected.images).join("\n")}
          onBlur={(e) => patchRecord(selected.id, { images: e.target.value.split("\n").map((s) => s.trim()).filter(Boolean) })} /></label>}
      {selected.type === "testimonials" && !selectedItems?.length &&
        <p className="text-xs text-slate-500">Approved testimonials from Settings show automatically. Add your own quotes below to override.</p>}
      {selected.type === "products" && <p className="text-xs text-slate-500">Active Inventory products show automatically.</p>}
      {(selectedItems || selected.type === "testimonials") && (
        <div className="space-y-2">
          <p className="text-xs font-semibold text-slate-600">Items</p>
          {(selectedItems ?? []).map((item, j) => {
            const setItem = (p: Record<string, unknown>) =>
              patch(selected.id, { items: (selectedItems ?? []).map((x, k) => k === j ? { ...x, ...p } : x) });
            return (
              <div key={j} className="space-y-1 rounded-xl border border-slate-100 bg-white/60 p-2">
                <div className="flex gap-1">
                  {selected.type === "faq" ? (<>
                    <input className={`${input} flex-1`} placeholder="Question" value={str(item.q)}
                      onChange={(e) => setItem({ q: e.target.value })} />
                    <input className={`${input} flex-1`} placeholder="Answer" value={str(item.a)}
                      onChange={(e) => setItem({ a: e.target.value })} />
                  </>) : selected.type === "testimonials" ? (<>
                    <input className={`${input} flex-1`} placeholder="Quote" value={str(item.quote) || str(item.text)}
                      onChange={(e) => setItem({ quote: e.target.value })} />
                    <input className={`${input} w-28`} placeholder="Name" value={str(item.name) || str(item.author)}
                      onChange={(e) => setItem({ name: e.target.value })} />
                  </>) : (<>
                    <input className={`${input} flex-1`} placeholder="Name" value={str(item.name)}
                      onChange={(e) => setItem({ name: e.target.value })} />
                    <input className="w-24 rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm" type="number" placeholder="₹"
                      value={String(item.price ?? 0)}
                      onChange={(e) => setItem({ price: Number(e.target.value) })} />
                  </>)}
                  <button aria-label="Remove item" className="rounded-lg border border-red-200 px-2 text-red-700"
                    onClick={() => patchRecord(selected.id, { items: (selectedItems ?? []).filter((_, k) => k !== j) })}>✕</button>
                </div>
                {(selected.type === "services" || selected.type === "pricing") && (
                  <input className={input} placeholder="Short description (optional)"
                    value={str(item.desc) || str(item.description)}
                    onChange={(e) => setItem({ desc: e.target.value })} />
                )}
                {selected.type === "pricing" && (
                  <input key={`${selected.id}-${j}-features`} className={input} placeholder="Features, comma separated (optional)"
                    defaultValue={strArr(item.features).join(", ")}
                    onBlur={(e) => setItem({ features: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })} />
                )}
              </div>
            );
          })}
          <button className="text-xs font-semibold text-emerald-800"
            onClick={() => patchRecord(selected.id, {
              items: [...(selectedItems ?? []),
                selected.type === "faq" ? { q: "", a: "" }
                : selected.type === "testimonials" ? { quote: "", name: "" }
                : { name: "", price: 0, desc: "", features: [] }],
            })}>
            + Add item</button>
        </div>
      )}
      <div className="rounded-2xl bg-[#faf6ec] p-3 ring-1 ring-[#e7dfd0]">
        <p className="text-xs font-bold text-slate-700">✦ Ask Urbis about this section</p>
        <div className="mt-2 flex flex-wrap gap-1">
          <button className={chip} onClick={() => runAi(improveCopy(blocks, selected.id))}>Improve copy</button>
          <button className={chip} onClick={() => runAi(improveLayout(blocks, selected.id))}>Improve layout</button>
        </div>
      </div>
    </div>
  ) : quickPanel;

  const fontOptions = (value: string | undefined) => (
    <>
      {value && !FONT_CHOICES.some((f) => f.key === value) && <option value={value}>{value}</option>}
      {FONT_CHOICES.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
    </>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {([["build", "🔨 Build"], ["design", "🎨 Design"], ["settings", "⚙ Settings"], ["analytics", "📈 Analytics"]] as const).map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`rounded-full px-4 py-2 text-sm font-semibold ${tab === k ? "bg-emerald-900 text-yellow-200" : "border border-[#e7dfd0] bg-white"}`}>{label}</button>
        ))}
        <span className="mx-1 hidden h-6 w-px bg-slate-300 sm:block" />
        {([["desktop", "🖥 Desktop"], ["tablet", "▭ Tablet"], ["mobile", "📱 Mobile"]] as const).map(([k, label]) => (
          <button key={k} onClick={() => setDevice(k)} aria-label={`${k} preview`} aria-pressed={device === k}
            className={`rounded-full px-3 py-2 text-sm ${device === k ? "bg-yellow-300 font-semibold" : "border border-[#e7dfd0] bg-white"}`}>{label}</button>
        ))}
        <button onClick={undo} disabled={!undoStack.current.length} className="rounded-full border border-[#e7dfd0] bg-white px-3 py-2 text-sm disabled:opacity-40" aria-label="Undo">↩</button>
        <button onClick={redo} disabled={!redoStack.current.length} className="rounded-full border border-[#e7dfd0] bg-white px-3 py-2 text-sm disabled:opacity-40" aria-label="Redo">↪</button>
        <span className="flex-1" />
        <span className="text-xs text-slate-500">{dirty ? "Unsaved changes…" : msg || (published ? "Live" : "Draft")}</span>
        <a href={publicUrl} target="_blank" rel="noreferrer" className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium">
          {published ? "View live ↗" : "Preview URL ↗"}</a>
        <button onClick={() => void publish()}
          className="rounded-xl bg-emerald-900 px-5 py-2.5 text-sm font-semibold text-yellow-200">
          {published ? "Publish changes" : "🌐 Publish"}</button>
      </div>
      {msg && <p className="text-sm font-medium text-emerald-800">{msg}</p>}

      {tab === "design" && (
        <div className="grid gap-4 rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] p-5 sm:grid-cols-2 lg:grid-cols-3">
          <div className="sm:col-span-2 lg:col-span-3">
            <p className="mb-1.5 text-xs font-semibold text-slate-600">Theme</p>
            {themeSwatches("grid-cols-2 sm:grid-cols-4")}
          </div>
          <label className="text-xs font-semibold text-slate-600">Heading font
            <select className={input} value={design.headingFont ?? "instrument"}
              onChange={(e) => setDesign({ ...design, headingFont: e.target.value })}>
              {fontOptions(design.headingFont)}
            </select></label>
          <label className="text-xs font-semibold text-slate-600">Body font
            <select className={input} value={design.bodyFont ?? "instrument"}
              onChange={(e) => setDesign({ ...design, bodyFont: e.target.value })}>
              {fontOptions(design.bodyFont)}
            </select></label>
          {([["bg", "Page background"], ["text", "Text colour"], ["brand", "Brand colour"],
             ["button", "Button colour"], ["buttonText", "Button text"]] as const).map(([k, label]) => (
            <label key={k} className="text-xs font-semibold text-slate-600">{label}
              <span className="mt-1 flex items-center gap-2">
                <input type="color" className="h-9 w-14 cursor-pointer rounded-lg border border-slate-200 bg-white"
                  value={String(design[k] ?? (k === "bg" ? d.bg : k === "text" ? d.text : k === "brand" ? d.primary : k === "button" ? d.button : d.buttonText))}
                  onChange={(e) => setDesign({ ...design, [k]: e.target.value })} />
                <button className="text-xs font-medium text-slate-500 underline"
                  onClick={() => setDesign({ ...design, [k]: undefined })}>theme default</button>
              </span></label>
          ))}
          <label className="text-xs font-semibold text-slate-600">Button corner radius ({design.radius ?? 999}px)
            <input type="range" min={0} max={40} className="mt-2 w-full"
              value={Math.min(40, design.radius ?? 40)}
              onChange={(e) => setDesign({ ...design, radius: Number(e.target.value) })} /></label>
          <label className="text-xs font-semibold text-slate-600">Brand name (header)
            <input className={input} placeholder={title} value={design.brandName ?? ""}
              onChange={(e) => setDesign({ ...design, brandName: e.target.value })} /></label>
          <p className="text-xs text-slate-500 sm:col-span-2 lg:col-span-3">Design changes autosave to draft and go live on Publish. Switch to Build to see them on the canvas.</p>
        </div>
      )}

      {tab === "settings" && (
        <div className="grid gap-4 rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] p-5 sm:grid-cols-2">
          <label className="text-xs font-semibold text-slate-600">Page title
            <input className={input} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <label className="text-xs font-semibold text-slate-600">Web address (slug)
            <input className={input} value={slug} onChange={(e) => setSlug(e.target.value)} />
            <span className="mt-1 block font-normal text-slate-500">yourbizzapp.vercel.app{publicUrl.replace(/\/[^/]*$/, "/")}{slug}</span></label>
          <label className="text-xs font-semibold text-slate-600">SEO title
            <input className={input} value={seoTitle} onChange={(e) => setSeoTitle(e.target.value)} /></label>
          <label className="text-xs font-semibold text-slate-600">Social image URL (WhatsApp/Facebook preview)
            <input className={input} placeholder="https://…/image.jpg" value={socialImage}
              onChange={(e) => setSocialImage(e.target.value)} /></label>
          <label className="text-xs font-semibold text-slate-600 sm:col-span-2">SEO description
            <input className={input} value={seoDesc} onChange={(e) => setSeoDesc(e.target.value)} /></label>
          <label className="text-xs font-semibold text-slate-600">Connected form (page buttons)
            <select className={input} value={connectedForm} onChange={(e) => setConnectedForm(e.target.value)}>
              <option value="">Built-in enquiry form → CRM lead</option>
              {forms.map((f) => <option key={f.slug} value={f.slug}>{f.name}</option>)}
            </select></label>
          <label className="flex items-center gap-2 self-end pb-2 text-sm font-medium text-slate-700">
            <input type="checkbox" checked={noindex} onChange={(e) => setNoindex(e.target.checked)} className="h-4 w-4" />
            Hide from Google (noindex)</label>
          <div className="rounded-2xl bg-white p-4 ring-1 ring-slate-200 sm:col-span-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Google preview</p>
            <p className="mt-1 truncate text-lg text-blue-800">{seoTitle || title}</p>
            <p className="truncate text-sm text-emerald-800">yourbizzapp.vercel.app{publicUrl}</p>
            <p className="mt-1 line-clamp-2 text-sm text-slate-600">{seoDesc || "Add an SEO description so customers find this page."}</p>
          </div>
          {(() => {
            const credits = [...new Set(blocks.flatMap((b) => [
              ...(typeof b.imageCredit === "string" ? [b.imageCredit] : []),
              ...(Array.isArray(b.credits) ? b.credits.filter((c): c is string => typeof c === "string") : []),
            ]))];
            return credits.length ? (
              <div className="rounded-2xl bg-white p-4 ring-1 ring-slate-200 sm:col-span-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Photo credits (live-searched, CC-licensed)</p>
                {credits.map((c) => <p key={c} className="mt-1 text-sm text-slate-600">{c}</p>)}
                <p className="mt-1 text-xs text-slate-400">Shown in your page footer, as the licences require.</p>
              </div>
            ) : null;
          })()}
        </div>
      )}

      {tab === "analytics" && (
        <div className="grid gap-4 sm:grid-cols-3">
          {[[`${views.toLocaleString("en-IN")}`, "Page views"],
            [`${enquiries.toLocaleString("en-IN")}`, "Enquiries → CRM leads"],
            [`${conversion}%`, "View → enquiry conversion"]].map(([v, label]) => (
            <div key={label} className="rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] p-6 text-center">
              <p className="text-3xl font-bold text-emerald-950">{v}</p>
              <p className="mt-1 text-sm text-slate-500">{label}</p>
            </div>
          ))}
          <p className="text-xs text-slate-500 sm:col-span-3">
            Views count every public visit. Enquiries are CRM leads attributed to this page
            (needs the Pages canvas migration for attribution; older enquiries still sit in Leads).
            {views > 0 && enquiries === 0 ? " Tip: add a WhatsApp button and move the enquiry form higher — ask Urbis to “improve layout”." : ""}
          </p>
        </div>
      )}

      {tab === "build" && (
        <div className="grid items-start gap-4 lg:grid-cols-[280px_minmax(0,1fr)] xl:grid-cols-[280px_minmax(0,1fr)_320px]">
          <aside className="space-y-4 rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] p-4 xl:sticky xl:top-4 xl:max-h-[calc(100dvh-2rem)] xl:overflow-y-auto">
            <div>
              <p className="text-sm font-bold text-slate-900">✦ Urbis AI</p>
              <p className="mt-0.5 text-xs text-slate-500">
                {selected ? `Editing: ${LABELS[selected.type]} section` : "Editing the whole page — click a section to target it."}
              </p>
              <div className="mt-2 flex gap-1">
                <input className={`${input} flex-1`} placeholder="Ask for a change, a new section…"
                  value={aiPrompt} onChange={(e) => setAiPrompt(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") runAi(applyPagePrompt(blocks, aiPrompt, selectedId ?? undefined)); }} />
                <button className="rounded-lg bg-emerald-900 px-3 text-sm font-semibold text-yellow-200"
                  onClick={() => runAi(applyPagePrompt(blocks, aiPrompt, selectedId ?? undefined))}>Ask</button>
              </div>
              <div className="mt-2 flex flex-wrap gap-1">
                <button className={chip} onClick={() => runAi(improveCopy(blocks, selectedId ?? undefined))}>Improve copy →</button>
                <button className={chip} onClick={() => runAi(improveLayout(blocks, selectedId ?? undefined))}>Improve layout →</button>
                {missing.slice(0, 3).map((t) => (
                  <button key={t} className={chip} onClick={() => runAi(addSection(blocks, t, selectedId ?? undefined))}>
                    Add {LABELS[t]} →</button>
                ))}
              </div>
              {pendingAi && (
                <div className="mt-3 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-3">
                  <p className="text-xs font-bold text-emerald-950">Urbis will:</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-slate-700">
                    {pendingAi.summary.map((s) => <li key={s}>{s}</li>)}
                  </ul>
                  <div className="mt-2 flex gap-1">
                    <button className="rounded-lg bg-emerald-900 px-3 py-1.5 text-xs font-semibold text-yellow-200"
                      onClick={() => { setBlocks(pendingAi.blocks); setPendingAi(null); setMsg("Applied — undo (↩) if you change your mind."); }}>
                      Apply</button>
                    <button className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium"
                      onClick={() => setPendingAi(null)}>Cancel</button>
                  </div>
                </div>
              )}
            </div>
            <div>
              <p className="text-sm font-bold text-slate-900">Sections</p>
              <div className="mt-2 space-y-1">
                {blocks.map((b, i) => (
                  <div key={b.id} onClick={() => selectSection(b.id)}
                    className={`flex cursor-pointer items-center gap-1 rounded-xl px-2 py-1.5 text-sm ${selectedId === b.id ? "bg-emerald-900 font-semibold text-yellow-200" : "hover:bg-[#faf6ec]"} ${b.hidden ? "opacity-50" : ""}`}>
                    <span className="min-w-0 flex-1 truncate">{LABELS[b.type] ?? b.type}
                      {b.heading ? <span className="opacity-70"> · {str(b.heading).slice(0, 24)}</span> : null}</span>
                    <button aria-label="Move up" className="px-1" onClick={(e) => { e.stopPropagation(); move(i, -1); }}>↑</button>
                    <button aria-label="Move down" className="px-1" onClick={(e) => { e.stopPropagation(); move(i, 1); }}>↓</button>
                    <button aria-label={b.hidden ? "Show" : "Hide"} className="px-1"
                      onClick={(e) => { e.stopPropagation(); patchRecord(b.id, { hidden: !b.hidden }); }}>{b.hidden ? "👁" : "🙈"}</button>
                  </div>
                ))}
                {!blocks.length && <p className="text-sm text-slate-500">No sections yet.</p>}
              </div>
              <div className="mt-3 flex flex-wrap gap-1">
                {BLOCK_TYPES.map((t) => (
                  <button key={t} className={chip}
                    onClick={() => {
                      const nb = blankBlock(t);
                      setBlocks([...blocks, nb]);
                      setSelectedId(nb.id);
                      requestAnimationFrame(() =>
                        document.getElementById(`canvas-block-${nb.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }));
                    }}>
                    + {LABELS[t]}</button>
                ))}
              </div>
            </div>
          </aside>

          <div className="min-w-0 overflow-x-auto rounded-3xl bg-[#efe9da] p-3 sm:p-5">
            <p className="mb-2 text-center text-xs font-medium text-slate-500">
              {DEVICE_LABEL[device]} · click a section to select it, click text to edit inline
            </p>
            <div className="mx-auto transition-[width] duration-300"
              style={{ width: DEVICE_WIDTH[device] }}>
              <div
                className={`overflow-hidden shadow-lg ring-1 ring-black/10 ${
                  device === "mobile" ? "rounded-[2.2rem] border-[10px] border-slate-800"
                  : device === "tablet" ? "rounded-[1.8rem] border-[10px] border-slate-800"
                  : "rounded-3xl"}`}
                style={{ background: d.bg, color: d.text, fontFamily: d.bodyFont }}
                onClick={(e) => { if (e.target === e.currentTarget) setSelectedId(null); }}>
                {device !== "desktop" && (
                  <div aria-hidden className="flex justify-center pt-2">
                    <span className={`rounded-full bg-slate-800 ${device === "mobile" ? "h-5 w-24" : "h-1.5 w-16"}`} />
                  </div>
                )}
                {(d.brandName || title) && (
                  <div className={`flex items-center justify-between pt-5 ${canvasPad}`}>
                    <span className="truncate font-bold" style={{ fontFamily: d.headingFont }}>{d.brandName || title}</span>
                    <span className="shrink-0 px-4 py-2 text-sm font-semibold"
                      style={{ background: d.button, color: d.buttonText, borderRadius: d.radius }}>
                      {str(blocks.find((b) => b.type === "hero")?.cta) || "Enquire"}</span>
                  </div>
                )}
                <div className={`space-y-8 py-8 ${canvasPad}`}>
                  {blocks.map(canvasBlock)}
                  {!blocks.length && <p className="py-16 text-center text-sm" style={{ color: d.muted }}>
                    Blank page — add a section on the left, or ask Urbis.</p>}
                </div>
              </div>
            </div>
          </div>

          <aside ref={panelRef}
            className="scroll-mt-4 rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] p-4 lg:col-span-2 xl:sticky xl:top-4 xl:col-span-1 xl:max-h-[calc(100dvh-2rem)] xl:overflow-y-auto">
            {editPanel}
          </aside>
        </div>
      )}
    </div>
  );
}
