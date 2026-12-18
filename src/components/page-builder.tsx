"use client";

import { useState } from "react";
import { savePage } from "@/app/dashboard/pages/actions";
import { BLOCK_TYPES, PAGE_THEMES, blockId, type PageBlock } from "@/lib/urbis/generate";

const LABELS: Record<string, string> = {
  hero: "Hero", about: "About / text", services: "Services", pricing: "Pricing",
  gallery: "Gallery", testimonials: "Testimonials (approved)", faq: "FAQ",
  contact: "Contact", form: "Enquiry form (Forms)", products: "Products (Inventory)",
  cta: "Call to action", whatsapp: "WhatsApp button", footer: "Footer",
};
function blankBlock(type: string): PageBlock {
  const base: PageBlock = { id: blockId(), type, heading: LABELS[type] ?? type };
  if (type === "services" || type === "pricing") base.items = [{ name: "Service", price: 999, desc: "", features: [] }];
  if (type === "faq") base.items = [{ q: "Question?", a: "Answer." }];
  if (type === "gallery") base.images = [];
  if (type === "form") base.formSlug = "";
  if (type === "whatsapp" || type === "contact") { base.phone = ""; base.email = ""; base.address = ""; }
  if (type === "hero" || type === "cta") { base.sub = ""; base.cta = "Enquire now"; }
  if (type === "about" || type === "footer") base.text = "";
  return base;
}

export function PageBuilder({ page, publicUrl }: {
  page: { id: string; title: string; slug: string; theme: string; blocks: PageBlock[]; seo_title: string | null; seo_description: string | null; is_published: boolean };
  publicUrl: string;
}) {
  const [title, setTitle] = useState(page.title);
  const [slug, setSlug] = useState(page.slug);
  const [theme, setTheme] = useState(page.theme);
  const [seoTitle, setSeoTitle] = useState(page.seo_title ?? "");
  const [seoDesc, setSeoDesc] = useState(page.seo_description ?? "");
  const [blocks, setBlocks] = useState<PageBlock[]>(page.blocks ?? []);
  const [msg, setMsg] = useState("");
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<"off" | "desktop" | "mobile">("off");
  const themeObj = PAGE_THEMES[(theme in PAGE_THEMES ? theme : "cream") as keyof typeof PAGE_THEMES];
  const badImages = blocks.flatMap((b) => b.type === "gallery"
    ? ((b.images as string[]) ?? []).filter((u) => !/^https:\/\/[^\s]+\.(png|jpe?g|webp|gif|svg)(\?[^\s]*)?$/i.test(u)) : []);
  const checklist = [
    { ok: title.trim().length >= 3, label: "Page title set" },
    { ok: /^[a-z0-9][a-z0-9-]{1,79}$/.test(slug), label: "Clean URL slug" },
    { ok: blocks.length >= 3, label: "At least 3 blocks" },
    { ok: blocks.some((b) => b.type === "form" || b.type === "whatsapp" || b.type === "contact"), label: "Enquiry / contact block" },
    { ok: seoDesc.trim().length >= 40, label: "SEO description (40+ chars)" },
    { ok: badImages.length === 0, label: "Gallery image URLs valid" },
  ];
  const ready = checklist.every((c) => c.ok);

  const patch = (i: number, p: Record<string, unknown>) =>
    setBlocks(blocks.map((b, j) => (j === i ? { ...b, ...p } : b)));
  const move = (i: number, dir: number) => {
    const next = [...blocks]; const j = i + dir;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]]; setBlocks(next);
  };
  async function save() {
    setSaving(true);
    const r = await savePage(page.id, { title, slug, theme, blocks, seo_title: seoTitle, seo_description: seoDesc });
    setMsg(r.message); setSaving(false);
  }
  const input = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";
  return (
    <div className="space-y-5">
      <div className="grid gap-3 rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] p-4 sm:grid-cols-2">
        <label className="text-xs font-semibold text-slate-600">Page title
          <input className={input} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="text-xs font-semibold text-slate-600">URL slug
          <input className={input} value={slug} onChange={(e) => setSlug(e.target.value)} /></label>
        <label className="text-xs font-semibold text-slate-600">Theme
          <select className={input} value={theme} onChange={(e) => setTheme(e.target.value)}>
            {Object.entries(PAGE_THEMES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select></label>
        <label className="text-xs font-semibold text-slate-600">SEO title
          <input className={input} value={seoTitle} onChange={(e) => setSeoTitle(e.target.value)} /></label>
        <label className="text-xs font-semibold text-slate-600 sm:col-span-2">SEO description
          <input className={input} value={seoDesc} onChange={(e) => setSeoDesc(e.target.value)} /></label>
        <div className="rounded-2xl bg-white p-4 ring-1 ring-slate-200 sm:col-span-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Google preview</p>
          <p className="mt-1 truncate text-lg text-blue-800">{seoTitle || title || "Page title"}</p>
          <p className="truncate text-sm text-emerald-800">yourbizzapp.vercel.app{publicUrl}</p>
          <p className="mt-1 line-clamp-2 text-sm text-slate-600">{seoDesc || "Add an SEO description so customers find this page on Google."}</p>
        </div>
        <div className="rounded-2xl bg-[#faf6ec] p-4 ring-1 ring-[#e7dfd0] sm:col-span-2">
          <p className="text-sm font-semibold text-slate-900">Publish checklist {ready ? "— ready ✓" : ""}</p>
          <ul className="mt-2 grid gap-1 text-sm sm:grid-cols-2">
            {checklist.map((c) => <li key={c.label} className={c.ok ? "text-emerald-800" : "text-slate-500"}>{c.ok ? "✓" : "○"} {c.label}</li>)}
          </ul>
          {badImages.length > 0 && <p className="mt-2 text-xs text-red-700">Invalid image URL(s): {badImages.join(", ")} — use direct https://… .jpg/.png/.webp links.</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
          {(["off", "desktop", "mobile"] as const).map((m) => (
            <button key={m} onClick={() => setPreview(m)}
              className={`rounded-full px-3 py-1.5 text-xs font-semibold ${preview === m ? "bg-emerald-900 text-yellow-200" : "border border-slate-300 bg-white"}`}>
              {m === "off" ? "Hide preview" : m === "desktop" ? "🖥 Desktop preview" : "📱 Mobile preview"}</button>
          ))}
        </div>
        {preview !== "off" && (
          <div className="sm:col-span-2">
            <div className={`mx-auto overflow-hidden rounded-3xl ring-1 ring-slate-300 ${preview === "mobile" ? "max-w-[390px]" : "max-w-full"}`}
              style={{ background: themeObj.bg, color: themeObj.text }}>
              <div className="space-y-6 px-5 py-8">
                {blocks.map((b) => (
                  <section key={b.id} className={b.align === "center" ? "text-center" : b.align === "right" ? "text-right" : ""}>
                    {"heading" in b && <h3 className="text-xl font-bold">{String(b.heading ?? "")}</h3>}
                    {"sub" in b && b.sub ? <p className="mt-1 text-sm" style={{ color: themeObj.muted }}>{String(b.sub)}</p> : null}
                    {"text" in b && b.text ? <p className="mt-1 text-sm" style={{ color: themeObj.muted }}>{String(b.text)}</p> : null}
                    {Array.isArray(b.items) && (
                      <div className={`mt-3 grid gap-2 ${preview === "mobile" ? "" : "sm:grid-cols-2"}`}>
                        {(b.items as Record<string, unknown>[]).slice(0, 6).map((it, j) => (
                          <div key={j} className="rounded-xl p-3 text-sm" style={{ background: themeObj.surface }}>
                            {String(it.name ?? it.q ?? "")}
                            {Number(it.price) > 0 && <span className="float-right font-bold">₹{Number(it.price).toLocaleString("en-IN")}</span>}
                          </div>))}
                      </div>)}
                  </section>
                ))}
                {!blocks.length && <p className="text-center text-sm">No blocks yet.</p>}
              </div>
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
          <button onClick={() => void save()} disabled={saving}
            className="rounded-xl bg-emerald-900 px-5 py-2.5 text-sm font-semibold text-yellow-200 disabled:opacity-50">
            {saving ? "Saving…" : "Save page"}</button>
          <a href={publicUrl} target="_blank" rel="noreferrer" className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium">
            {page.is_published ? "View live page ↗" : "Preview URL (publish to go live) ↗"}</a>
          {msg && <span className="text-sm font-medium text-emerald-800">{msg}</span>}
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {BLOCK_TYPES.map((t) => (
          <button key={t} onClick={() => setBlocks([...blocks, blankBlock(t)])}
            className="rounded-full border border-[#e7dfd0] bg-white px-3 py-1.5 text-xs font-medium hover:border-emerald-700">
            + {LABELS[t]}</button>
        ))}
      </div>

      <div className="space-y-3">
        {blocks.map((b, i) => (
          <div key={b.id} className="rounded-2xl border border-[#e7dfd0] bg-[#fffdf7] p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <span className="rounded-full bg-yellow-200 px-3 py-1 text-xs font-bold text-emerald-950">{LABELS[b.type] ?? b.type}</span>
              <div className="flex flex-wrap items-center gap-1 text-sm">
                <select aria-label="Block alignment" value={String(b.align ?? "left")}
                  onChange={(e) => patch(i, { align: e.target.value })}
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs">
                  <option value="left">Left</option><option value="center">Center</option><option value="right">Right</option>
                </select>
                <select aria-label="Block background" value={String(b.bg ?? "none")}
                  onChange={(e) => patch(i, { bg: e.target.value })}
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs">
                  <option value="none">No background</option><option value="surface">Card</option><option value="accent">Accent</option>
                </select>
                <button aria-label="Duplicate block" onClick={() => setBlocks([...blocks.slice(0, i + 1), { ...b, id: blockId() }, ...blocks.slice(i + 1)])}
                  className="rounded-lg border px-2 py-1" title="Duplicate block">⧉</button>
                <button aria-label="Move up" onClick={() => move(i, -1)} className="rounded-lg border px-2 py-1">↑</button>
                <button aria-label="Move down" onClick={() => move(i, 1)} className="rounded-lg border px-2 py-1">↓</button>
                <button aria-label="Remove block" onClick={() => setBlocks(blocks.filter((_, j) => j !== i))}
                  className="rounded-lg border border-red-200 px-2 py-1 text-red-700">✕</button>
              </div>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {"heading" in b && <input className={input} placeholder="Heading" value={String(b.heading ?? "")} onChange={(e) => patch(i, { heading: e.target.value })} />}
              {"sub" in b && <input className={input} placeholder="Sub-heading" value={String(b.sub ?? "")} onChange={(e) => patch(i, { sub: e.target.value })} />}
              {"cta" in b && <input className={input} placeholder="Button text" value={String(b.cta ?? "")} onChange={(e) => patch(i, { cta: e.target.value })} />}
              {"text" in b && <textarea className={`${input} sm:col-span-2`} placeholder="Text" value={String(b.text ?? "")} onChange={(e) => patch(i, { text: e.target.value })} />}
              {"phone" in b && <input className={input} placeholder="Phone / WhatsApp number" value={String(b.phone ?? "")} onChange={(e) => patch(i, { phone: e.target.value })} />}
              {"email" in b && <input className={input} placeholder="Email" value={String(b.email ?? "")} onChange={(e) => patch(i, { email: e.target.value })} />}
              {"address" in b && <input className={`${input} sm:col-span-2`} placeholder="Address" value={String(b.address ?? "")} onChange={(e) => patch(i, { address: e.target.value })} />}
              {b.type === "form" && <input className={`${input} sm:col-span-2`} placeholder="Existing form slug (blank = built-in enquiry form → CRM lead)"
                value={String(b.formSlug ?? "")} onChange={(e) => patch(i, { formSlug: e.target.value })} />}
              {b.type === "gallery" && <textarea className={`${input} sm:col-span-2`} placeholder="Image URLs, one per line"
                value={((b.images as string[]) ?? []).join("\n")}
                onChange={(e) => patch(i, { images: e.target.value.split("\n").map((s) => s.trim()).filter(Boolean) })} />}
              {b.type === "testimonials" && <p className="text-xs text-slate-500 sm:col-span-2">Shows approved testimonials from Settings automatically.</p>}
              {b.type === "products" && <p className="text-xs text-slate-500 sm:col-span-2">Shows active products from Inventory automatically.</p>}
            </div>
            {Array.isArray(b.items) && (
              <div className="mt-2 space-y-2">
                {(b.items as Record<string, unknown>[]).map((item, j) => (
                  <div key={j} className="flex flex-wrap gap-2">
                    {"q" in item ? (<>
                      <input className={`${input} flex-1`} placeholder="Question" value={String(item.q ?? "")}
                        onChange={(e) => patch(i, { items: (b.items as object[]).map((x, k) => k === j ? { ...x, q: e.target.value } : x) })} />
                      <input className={`${input} flex-1`} placeholder="Answer" value={String(item.a ?? "")}
                        onChange={(e) => patch(i, { items: (b.items as object[]).map((x, k) => k === j ? { ...x, a: e.target.value } : x) })} />
                    </>) : (<>
                      <input className={`${input} flex-1`} placeholder="Name" value={String(item.name ?? "")}
                        onChange={(e) => patch(i, { items: (b.items as object[]).map((x, k) => k === j ? { ...x, name: e.target.value } : x) })} />
                      <input className="w-28 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm" type="number" placeholder="₹ price"
                        value={String(item.price ?? 0)}
                        onChange={(e) => patch(i, { items: (b.items as object[]).map((x, k) => k === j ? { ...x, price: Number(e.target.value) } : x) })} />
                    </>)}
                    <button aria-label="Remove item" className="rounded-lg border border-red-200 px-2 text-red-700"
                      onClick={() => patch(i, { items: (b.items as object[]).filter((_, k) => k !== j) })}>✕</button>
                  </div>
                ))}
                <button className="text-xs font-semibold text-emerald-800"
                  onClick={() => patch(i, { items: [...(b.items as object[]), b.type === "faq" ? { q: "", a: "" } : { name: "", price: 0 }] })}>
                  + Add item</button>
              </div>
            )}
          </div>
        ))}
        {!blocks.length && <p className="rounded-2xl border border-dashed p-6 text-center text-sm text-slate-500">No blocks yet — add one above, or ask Urbis: “Create a page for my salon”.</p>}
      </div>
    </div>
  );
}
