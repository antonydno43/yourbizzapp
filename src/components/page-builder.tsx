"use client";

/**
 * Pages canvas editor (Youform-style): AI composer + sections on the left,
 * rendered page canvas in the centre (click a section to select it),
 * editing panel for the selection, Design/Settings/Analytics tabs.
 * Edits autosave to the DRAFT; Publish copies draft -> live page.
 * Selection + side-panel editing (not inline contenteditable).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
function blankBlock(type: string): PageBlock {
  const base: PageBlock = { id: blockId(), type, heading: LABELS[type] ?? type };
  if (type === "services" || type === "pricing") base.items = [{ name: "Service", price: 999, desc: "", features: [] }];
  if (type === "faq") base.items = [{ q: "Question?", a: "Answer." }];
  if (type === "gallery") base.images = [];
  if (type === "form") base.formSlug = "";
  if (type === "whatsapp" || type === "contact") { base.phone = ""; base.email = ""; base.address = ""; }
  if (type === "hero" || type === "cta") { base.sub = ""; base.cta = "Book your slot"; }
  if (type === "about" || type === "footer") base.text = "";
  return base;
}
const inr = (n: number) => `₹${Number(n).toLocaleString("en-IN")}`;

export function PageBuilder({ page, publicUrl, forms = [], analytics }: {
  page: PageEditorData;
  publicUrl: string;
  forms?: { name: string; slug: string }[];
  analytics?: { views: number; enquiries: number };
}) {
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
  const [blocks, setBlocksState] = useState<PageBlock[]>(page.draft_blocks ?? page.blocks ?? []);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [device, setDevice] = useState<"desktop" | "tablet" | "mobile">("desktop");
  const [msg, setMsg] = useState("");
  const [dirty, setDirty] = useState(false);
  const [published, setPublished] = useState(page.is_published);
  const [aiPrompt, setAiPrompt] = useState("");
  const [pendingAi, setPendingAi] = useState<TransformResult | null>(null);
  const undoStack = useRef<PageBlock[][]>([]);
  const redoStack = useRef<PageBlock[][]>([]);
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

  const canvasBlock = (b: PageBlock) => {
    const items = (b.items as Record<string, unknown>[]) ?? [];
    const align = b.align === "center" ? "text-center" : b.align === "right" ? "text-right" : "";
    const bg = b.bg === "surface" ? d.surface : b.bg === "accent" ? d.accent : undefined;
    const head = (fallback: string) => (
      <h2 className="text-2xl font-bold" style={{ fontFamily: d.headingFont }}>{String(b.heading ?? fallback)}</h2>);
    const btn = (label: string) => (
      <span className="mt-5 inline-block px-6 py-3 font-semibold shadow"
        style={{ background: d.button, color: d.buttonText, borderRadius: d.radius }}>{label}</span>);
    let inner: React.ReactNode = null;
    switch (b.type) {
      case "hero": inner = (<div className="py-6 text-center">
        <h1 className="text-4xl font-bold tracking-tight sm:text-5xl" style={{ fontFamily: d.headingFont }}>{String(b.heading ?? title)}</h1>
        {b.sub ? <p className="mx-auto mt-3 max-w-xl" style={{ color: d.muted }}>{String(b.sub)}</p> : null}
        {btn(String(b.cta ?? "Book your slot"))}</div>); break;
      case "about": inner = (<>{head("About")}<p className="mt-2 leading-relaxed" style={{ color: d.muted }}>{String(b.text ?? "")}</p></>); break;
      case "services": case "pricing": inner = (<>{head(b.type === "pricing" ? "Pricing" : "Services")}
        <div className={`mt-4 grid gap-3 ${device === "mobile" ? "" : "sm:grid-cols-2"}`}>
          {items.map((it, i) => (
            <div key={i} className="flex items-center justify-between rounded-2xl p-4" style={{ background: d.surface }}>
              <span className="font-medium">{String(it.name)}</span>
              {Number(it.price) > 0 && <span className="font-bold" style={{ color: d.primary }}>{inr(Number(it.price))}</span>}
            </div>))}
        </div></>); break;
      case "gallery": inner = (<>{head("Gallery")}
        <div className="mt-4 grid grid-cols-3 gap-2">
          {((b.images as string[]) ?? []).slice(0, 6).map((src, i) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={i} src={src} alt="" className="aspect-square w-full rounded-xl object-cover" />))}
          {!((b.images as string[]) ?? []).length && <p className="col-span-3 text-sm" style={{ color: d.muted }}>Add image URLs in the panel →</p>}
        </div></>); break;
      case "testimonials": inner = (<>{head("What customers say")}
        <p className="mt-2 text-sm" style={{ color: d.muted }}>Approved testimonials from Settings appear here automatically.</p></>); break;
      case "products": inner = (<>{head("Products")}
        <p className="mt-2 text-sm" style={{ color: d.muted }}>Active Inventory products appear here automatically.</p></>); break;
      case "faq": inner = (<>{head("FAQs")}<div className="mt-3 space-y-2">
        {items.map((it, i) => (<div key={i} className="rounded-2xl p-4" style={{ background: d.surface }}>
          <p className="font-medium">{String(it.q)}</p><p className="mt-1 text-sm" style={{ color: d.muted }}>{String(it.a)}</p></div>))}
      </div></>); break;
      case "form": inner = (<div className="rounded-3xl p-5" style={{ background: d.surface }}>{head("Send an enquiry")}
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          {["Your name", "Phone / WhatsApp", "Email", "What do you need?"].map((ph) => (
            <div key={ph} className="rounded-xl border border-black/10 bg-white px-3 py-2.5 text-sm text-slate-400">{ph}</div>))}
        </div>{btn("Send enquiry")}</div>); break;
      case "contact": inner = (<>{head("Contact")}<div className="mt-2 space-y-1" style={{ color: d.muted }}>
        {b.phone ? <p>📞 {String(b.phone)}</p> : null}{b.email ? <p>✉️ {String(b.email)}</p> : null}
        {b.address ? <p>📍 {String(b.address)}</p> : null}
        {!b.phone && !b.email && !b.address && <p>Add phone/email/address in the panel →</p>}</div></>); break;
      case "cta": inner = (<div className="rounded-3xl p-7 text-center" style={{ background: d.primary, color: d.accent }}>
        <h2 className="text-2xl font-bold" style={{ fontFamily: d.headingFont }}>{String(b.heading ?? "Ready to start?")}</h2>
        {b.sub ? <p className="mt-1 opacity-90">{String(b.sub)}</p> : null}{btn(String(b.cta ?? "Book your slot"))}</div>); break;
      case "whatsapp": inner = (<div className="text-right"><span className="inline-block rounded-full bg-[#25D366] px-4 py-2 font-semibold text-white shadow">💬 WhatsApp{b.phone ? ` · ${String(b.phone)}` : " (add number →)"}</span></div>); break;
      case "footer": inner = (<footer className="border-t border-black/10 pt-4 text-center text-sm" style={{ color: d.muted }}>
        {String(b.text ?? `© ${title}`)} · Powered by YourBizz</footer>); break;
      default: inner = head(b.type);
    }
    return (
      <div key={b.id} onClick={() => setSelectedId(b.id)}
        className={`group relative cursor-pointer rounded-2xl p-3 transition ${align} ${b.hidden ? "opacity-40" : ""} ${selectedId === b.id ? "outline-2 outline-emerald-800" : "hover:outline-1 hover:outline-dashed hover:outline-emerald-600"}`}
        style={bg ? { background: bg } : undefined}>
        <span className={`absolute -top-2 left-3 z-10 rounded-full px-2 py-0.5 text-[10px] font-bold ${selectedId === b.id ? "bg-emerald-900 text-yellow-200" : "bg-yellow-200 text-emerald-950 opacity-0 group-hover:opacity-100"}`}>
          {LABELS[b.type] ?? b.type}{b.hidden ? " · hidden" : ""}</span>
        {inner}
      </div>
    );
  };

  const editPanel = selected && (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm font-bold text-slate-900">{LABELS[selected.type] ?? selected.type} section</p>
        <button onClick={() => setSelectedId(null)} className="text-xs font-medium text-slate-500">✕ Close</button>
      </div>
      <div className="flex flex-wrap gap-1 text-xs">
        <select aria-label="Alignment" value={String(selected.align ?? "left")}
          onChange={(e) => patchRecord(selected.id, { align: e.target.value })}
          className="rounded-lg border border-slate-200 bg-white px-2 py-1">
          <option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select>
        <select aria-label="Background" value={String(selected.bg ?? "none")}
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
          onClick={() => { setBlocks(blocks.filter((b) => b.id !== selected.id)); setSelectedId(null); }}>Delete</button>
      </div>
      {"heading" in selected && <label className="block text-xs font-semibold text-slate-600">Heading
        <input className={input} value={String(selected.heading ?? "")} onChange={(e) => patch(selected.id, { heading: e.target.value })} /></label>}
      {"sub" in selected && <label className="block text-xs font-semibold text-slate-600">Sub-heading
        <input className={input} value={String(selected.sub ?? "")} onChange={(e) => patch(selected.id, { sub: e.target.value })} /></label>}
      {"cta" in selected && <label className="block text-xs font-semibold text-slate-600">Button text
        <input className={input} value={String(selected.cta ?? "")} onChange={(e) => patch(selected.id, { cta: e.target.value })} /></label>}
      {"text" in selected && <label className="block text-xs font-semibold text-slate-600">Text
        <textarea className={input} rows={4} value={String(selected.text ?? "")} onChange={(e) => patch(selected.id, { text: e.target.value })} /></label>}
      {"phone" in selected && <label className="block text-xs font-semibold text-slate-600">Phone / WhatsApp
        <input className={input} value={String(selected.phone ?? "")} onChange={(e) => patch(selected.id, { phone: e.target.value })} /></label>}
      {"email" in selected && <label className="block text-xs font-semibold text-slate-600">Email
        <input className={input} value={String(selected.email ?? "")} onChange={(e) => patch(selected.id, { email: e.target.value })} /></label>}
      {"address" in selected && <label className="block text-xs font-semibold text-slate-600">Address
        <input className={input} value={String(selected.address ?? "")} onChange={(e) => patch(selected.id, { address: e.target.value })} /></label>}
      {selected.type === "form" && <label className="block text-xs font-semibold text-slate-600">Connected form
        <select className={input} value={String(selected.formSlug ?? "")}
          onChange={(e) => patchRecord(selected.id, { formSlug: e.target.value })}>
          <option value="">Built-in enquiry form → CRM lead</option>
          {forms.map((f) => <option key={f.slug} value={f.slug}>{f.name}</option>)}
        </select></label>}
      {selected.type === "gallery" && <label className="block text-xs font-semibold text-slate-600">Image URLs (one per line)
        <textarea className={input} rows={4} value={((selected.images as string[]) ?? []).join("\n")}
          onChange={(e) => patch(selected.id, { images: e.target.value.split("\n").map((s) => s.trim()).filter(Boolean) })} /></label>}
      {selected.type === "testimonials" && <p className="text-xs text-slate-500">Approved testimonials from Settings show automatically.</p>}
      {selected.type === "products" && <p className="text-xs text-slate-500">Active Inventory products show automatically.</p>}
      {Array.isArray(selected.items) && (
        <div className="space-y-2">
          <p className="text-xs font-semibold text-slate-600">Items</p>
          {(selected.items as Record<string, unknown>[]).map((item, j) => (
            <div key={j} className="flex gap-1">
              {"q" in item ? (<>
                <input className={`${input} flex-1`} placeholder="Question" value={String(item.q ?? "")}
                  onChange={(e) => patch(selected.id, { items: (selected.items as object[]).map((x, k) => k === j ? { ...x, q: e.target.value } : x) })} />
                <input className={`${input} flex-1`} placeholder="Answer" value={String(item.a ?? "")}
                  onChange={(e) => patch(selected.id, { items: (selected.items as object[]).map((x, k) => k === j ? { ...x, a: e.target.value } : x) })} />
              </>) : (<>
                <input className={`${input} flex-1`} placeholder="Name" value={String(item.name ?? "")}
                  onChange={(e) => patch(selected.id, { items: (selected.items as object[]).map((x, k) => k === j ? { ...x, name: e.target.value } : x) })} />
                <input className="w-24 rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm" type="number" placeholder="₹"
                  value={String(item.price ?? 0)}
                  onChange={(e) => patch(selected.id, { items: (selected.items as object[]).map((x, k) => k === j ? { ...x, price: Number(e.target.value) } : x) })} />
              </>)}
              <button aria-label="Remove item" className="rounded-lg border border-red-200 px-2 text-red-700"
                onClick={() => patchRecord(selected.id, { items: (selected.items as object[]).filter((_, k) => k !== j) })}>✕</button>
            </div>
          ))}
          <button className="text-xs font-semibold text-emerald-800"
            onClick={() => patchRecord(selected.id, { items: [...(selected.items as object[]), selected.type === "faq" ? { q: "", a: "" } : { name: "", price: 0 }] })}>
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
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {([["build", "🔨 Build"], ["design", "🎨 Design"], ["settings", "⚙ Settings"], ["analytics", "📈 Analytics"]] as const).map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`rounded-full px-4 py-2 text-sm font-semibold ${tab === k ? "bg-emerald-900 text-yellow-200" : "border border-[#e7dfd0] bg-white"}`}>{label}</button>
        ))}
        <span className="mx-1 hidden h-6 w-px bg-slate-300 sm:block" />
        {([["desktop", "🖥"], ["tablet", "▭"], ["mobile", "📱"]] as const).map(([k, label]) => (
          <button key={k} onClick={() => setDevice(k)} aria-label={`${k} preview`}
            className={`rounded-full px-3 py-2 text-sm ${device === k ? "bg-yellow-300" : "border border-[#e7dfd0] bg-white"}`}>{label}</button>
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
          <label className="text-xs font-semibold text-slate-600">Theme
            <select className={input} value={theme} onChange={(e) => setTheme(e.target.value)}>
              {Object.entries(PAGE_THEMES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select></label>
          <label className="text-xs font-semibold text-slate-600">Heading font
            <select className={input} value={design.headingFont ?? "instrument"}
              onChange={(e) => setDesign({ ...design, headingFont: e.target.value })}>
              {FONT_CHOICES.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
            </select></label>
          <label className="text-xs font-semibold text-slate-600">Body font
            <select className={input} value={design.bodyFont ?? "instrument"}
              onChange={(e) => setDesign({ ...design, bodyFont: e.target.value })}>
              {FONT_CHOICES.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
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
        <div className="grid items-start gap-4 lg:grid-cols-[300px_minmax(0,1fr)] xl:grid-cols-[300px_minmax(0,1fr)_320px]">
          <aside className="space-y-4 rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] p-4">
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
                  <div key={b.id} onClick={() => setSelectedId(b.id)}
                    className={`flex cursor-pointer items-center gap-1 rounded-xl px-2 py-1.5 text-sm ${selectedId === b.id ? "bg-emerald-900 font-semibold text-yellow-200" : "hover:bg-[#faf6ec]"} ${b.hidden ? "opacity-50" : ""}`}>
                    <span className="min-w-0 flex-1 truncate">{LABELS[b.type] ?? b.type}
                      {b.heading ? <span className="opacity-70"> · {String(b.heading).slice(0, 24)}</span> : null}</span>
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
                    onClick={() => { const nb = blankBlock(t); setBlocks([...blocks, nb]); setSelectedId(nb.id); }}>
                    + {LABELS[t]}</button>
                ))}
              </div>
            </div>
            {selected && <div className="border-t border-[#e7dfd0] pt-3 xl:hidden">{editPanel}</div>}
          </aside>

          <div className="overflow-x-auto rounded-3xl bg-[#efe9da] p-3 sm:p-5">
            <p className="mb-2 text-center text-xs font-medium text-slate-500">Click an element to edit it</p>
            <div className={`mx-auto overflow-hidden rounded-3xl shadow-lg ring-1 ring-black/10 transition-all ${device === "mobile" ? "max-w-[390px]" : device === "tablet" ? "max-w-[768px]" : "max-w-full"}`}
              style={{ background: d.bg, color: d.text, fontFamily: d.bodyFont }}
              onClick={(e) => { if (e.target === e.currentTarget) setSelectedId(null); }}>
              {(d.brandName || title) && (
                <div className="flex items-center justify-between px-6 pt-5">
                  <span className="font-bold" style={{ fontFamily: d.headingFont }}>{d.brandName || title}</span>
                  <span className="px-4 py-2 text-sm font-semibold"
                    style={{ background: d.button, color: d.buttonText, borderRadius: d.radius }}>
                    {String(blocks.find((b) => b.type === "hero")?.cta ?? "Enquire")}</span>
                </div>
              )}
              <div className="space-y-8 px-5 py-8 sm:px-8">
                {blocks.map(canvasBlock)}
                {!blocks.length && <p className="py-16 text-center text-sm" style={{ color: d.muted }}>
                  Blank page — add a section on the left, or ask Urbis.</p>}
              </div>
            </div>
          </div>

          {selected && (
            <aside className="hidden rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] p-4 xl:block">{editPanel}</aside>
          )}
        </div>
      )}
    </div>
  );
}
