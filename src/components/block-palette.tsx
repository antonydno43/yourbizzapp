"use client";

/**
 * Embed-apps block palette for the Pages builder.
 *
 * Self-contained: the coordinator mounts it (blank-page canvas, left
 * rail "Add section", or both) and inserts the block it hands back.
 * Every entry creates a real wired block via createPaletteBlock —
 * app embeds (Forms, CRM, Desk, Campaigns, Inventory, Reviews,
 * WhatsApp, custom modules) sit beside content/media sections, so a
 * blank page can embed other apps without asking Urbis first.
 *
 * Mounting:
 *   <BlockPalette
 *     businessName={title} phone={workspacePhone}
 *     forms={formList} modules={customModules}
 *     existingTypes={blocks.map((b) => b.type)}
 *     onAdd={(block, entry) => {
 *       setBlocks((prev) => insertBeforeFooter(prev, block));
 *       setSelectedId(block.id);
 *     }} />
 *
 * `forms` lets the Form entry connect a real Forms record on add;
 * `modules` lets Custom module list reference a module. Both are
 * optional — without them the blocks still work (built-in enquiry
 * form / editable list items) and can be connected later in the
 * section panel.
 */
import { useMemo, useState } from "react";
import {
  BLOCK_PALETTE, SECTION_ALIGNS, SECTION_BGS, SECTION_BG_LABELS,
  SECTION_CARD_LABELS, SECTION_CARD_STYLES, createPaletteBlock,
  type PageBlock, type PaletteEntry, type PaletteGroup,
  type SectionAlign, type SectionBg, type SectionCardStyle,
} from "@/lib/urbis/generate";
import {
  APP_PALETTE_ENTRIES, bindCustomModuleBlock, createAppBlock,
} from "@/lib/page-flows/app-blocks";
import { Icon, type IconName } from "@/components/icons";

export interface PaletteFormOption {
  name: string; slug: string; status?: string;
}
export interface PaletteModuleOption {
  name: string; slug: string;
}

const GROUPS: PaletteGroup[] =
  ["Embed an app", "Sell & book", "Content", "Media & style"];
const GROUP_HINT: Record<PaletteGroup, string> = {
  "Embed an app": "Working sections from your other YourBizz apps",
  "Sell & book": "Live inventory, orders and bookings",
  "Content": "Words, prices and trust",
  "Media & style": "Photos and motion",
};
/** Hand-built SVG icon per palette entry (shared icon set, no emoji).
 *  Unknown/future entries fall back to their group icon. */
const ENTRY_ICON: Record<string, IconName> = {
  form: "form", enquiry: "inbox", quote: "quotes", appointment: "calendar",
  support: "lifebuoy", newsletter: "email", reviews: "star",
  "reviews-submit": "edit", whatsapp: "whatsapp", "custom-list": "layers",
  "live-menu": "book", order: "cart", products: "package",
  reservation: "calendar", catering: "book", pricing: "tag",
  services: "wrench", hero: "layout", about: "info", faq: "help",
  testimonials: "quote", location: "pin", contact: "phone", cta: "megaphone",
  footer: "footer", carousel: "carousel", gallery: "image",
};
const GROUP_ICON: Record<PaletteGroup, IconName> = {
  "Embed an app": "grid", "Sell & book": "cart",
  "Content": "layout", "Media & style": "image",
};
const selectCls =
  "rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-700";

export function BlockPalette({ onAdd, businessName, phone, email,
  forms = [], modules = [], existingTypes = [], disabled = false,
  heading = "Add a section" }: {
  onAdd: (block: PageBlock, entry: PaletteEntry) => void;
  businessName?: string; phone?: string; email?: string;
  forms?: PaletteFormOption[];
  modules?: PaletteModuleOption[];
  /** Block types already on the page (shown as "On page", still addable). */
  existingTypes?: string[];
  disabled?: boolean;
  heading?: string;
}) {
  const [query, setQuery] = useState("");
  const [align, setAlign] = useState<SectionAlign>("left");
  const [bg, setBg] = useState<SectionBg>("none");
  const [cardStyle, setCardStyle] = useState<SectionCardStyle>("elevated");
  const [formSlug, setFormSlug] = useState("");
  const [moduleSlug, setModuleSlug] = useState("");
  const [addedKey, setAddedKey] = useState<string | null>(null);

  const allEntries = useMemo(
    () => [...APP_PALETTE_ENTRIES, ...BLOCK_PALETTE] as PaletteEntry[], []);
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allEntries;
    return allEntries.filter((e) =>
      `${e.label} ${e.app} ${e.description} ${e.group}`.toLowerCase().includes(q));
  }, [query, allEntries]);

  const add = (entry: PaletteEntry) => {
    if (disabled) return;
    const mod = modules.find((m) => m.slug === moduleSlug);
    // App-builder entries (live custom module / app screens) are
    // defined in page-flows/app-blocks.ts; the live entry needs a
    // picked module — without one, fall back to the editable list.
    const appBlock = entry.key === "app-screen"
      ? createAppBlock("app-screen", { businessName, align, bg, cardStyle })
      : entry.key === "custom-module" && mod
        ? createAppBlock("custom-module", {
            businessName, align, bg, cardStyle,
            moduleName: mod.name, moduleSlug: mod.slug })
        : null;
    const created = appBlock ?? createPaletteBlock(
      entry.key === "custom-module" ? "custom-list" : entry.key, {
        businessName, phone, email, align, bg, cardStyle,
        ...(entry.key === "form" && formSlug ? { formSlug } : {}),
        ...((entry.key === "custom-list" || entry.key === "custom-module") && mod
          ? { moduleName: mod.name, moduleSlug: mod.slug } : {}),
      });
    // Picking a module in the palette is the owner's explicit opt-in
    // to live records + visitor submissions for that module.
    const block = created && mod &&
        (entry.key === "custom-list" || entry.key === "custom-module") &&
        !appBlock
      ? bindCustomModuleBlock(created as never, mod) as typeof created
      : created;
    if (!block) return;
    onAdd(block, entry);
    setAddedKey(entry.key);
    window.setTimeout(() => setAddedKey((k) => (k === entry.key ? null : k)), 1800);
  };

  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm font-bold text-slate-900">{heading}</p>
        <p className="mt-0.5 text-xs text-slate-500">
          Embed a working section from another app, or add content.
          It lands on the page ready to edit — nothing is a dummy.
        </p>
        <input type="search" value={query} disabled={disabled}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search sections — form, menu, carousel, quote…"
          aria-label="Search sections"
          className="mt-2 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm" />
        <div className="mt-2 flex flex-wrap items-center gap-1.5"
          aria-label="Style for the next section">
          <span className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
            Style</span>
          <select aria-label="Alignment" className={selectCls} value={align}
            disabled={disabled}
            onChange={(e) => setAlign(e.target.value as SectionAlign)}>
            {SECTION_ALIGNS.map((a) => (
              <option key={a} value={a}>{a[0].toUpperCase() + a.slice(1)}</option>
            ))}
          </select>
          <select aria-label="Background" className={selectCls} value={bg}
            disabled={disabled}
            onChange={(e) => setBg(e.target.value as SectionBg)}>
            {SECTION_BGS.map((b) => (
              <option key={b} value={b}>{SECTION_BG_LABELS[b]}</option>
            ))}
          </select>
          <select aria-label="Card style" className={selectCls} value={cardStyle}
            disabled={disabled}
            onChange={(e) => setCardStyle(e.target.value as SectionCardStyle)}>
            {SECTION_CARD_STYLES.map((c) => (
              <option key={c} value={c}>{SECTION_CARD_LABELS[c]}</option>
            ))}
          </select>
        </div>
      </div>

      {GROUPS.map((group) => {
        const entries = visible.filter((e) => e.group === group);
        if (!entries.length) return null;
        return (
          <div key={group}>
            <p className="flex items-center gap-1.5 text-xs font-bold tracking-wide text-slate-700 uppercase">
              <Icon name={GROUP_ICON[group]} className="h-4 w-4 text-emerald-800" />{group}</p>
            <p className="text-[11px] text-slate-500">{GROUP_HINT[group]}</p>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {entries.map((entry) => {
                const onPage = existingTypes.includes(entry.blockType);
                return (
                  <div key={entry.key}
                    className="flex min-w-0 flex-col rounded-2xl border border-slate-200 bg-white p-3">
                    <div className="flex items-start justify-between gap-2">
                      <p className="flex min-w-0 items-center gap-2 text-sm font-semibold text-slate-900">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#faf6ec] text-emerald-900 ring-1 ring-[#e7dfd0]">
                          <Icon name={ENTRY_ICON[entry.key] ?? GROUP_ICON[entry.group]} className="h-4.5 w-4.5" />
                        </span>
                        <span className="min-w-0">{entry.label}</span></p>
                      <span className="shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold tracking-wide text-emerald-800 uppercase">
                        {entry.app}</span>
                    </div>
                    <p className="mt-1 flex-1 text-xs leading-relaxed text-slate-500">
                      {entry.description}</p>
                    {entry.needsSetup && (
                      <p className="mt-1 text-[11px] font-medium text-amber-700">
                        {entry.needsSetup}</p>
                    )}
                    {entry.key === "form" && forms.length > 0 && (
                      <select aria-label="Connect a form" className={`${selectCls} mt-2 w-full`}
                        value={formSlug} disabled={disabled}
                        onChange={(e) => setFormSlug(e.target.value)}>
                        <option value="">Built-in enquiry form → CRM lead</option>
                        {forms.map((f) => (
                          <option key={f.slug} value={f.slug}>
                            {f.name}{f.status === "draft" ? " (draft)" : ""}</option>
                        ))}
                      </select>
                    )}
                    {(entry.key === "custom-list" || entry.key === "custom-module") && modules.length > 0 && (
                      <select aria-label="Custom module" className={`${selectCls} mt-2 w-full`}
                        value={moduleSlug} disabled={disabled}
                        onChange={(e) => setModuleSlug(e.target.value)}>
                        <option value="">{entry.key === "custom-module"
                          ? "Choose a module…" : "No module — editable list"}</option>
                        {modules.map((m) => (
                          <option key={m.slug} value={m.slug}>{m.name}</option>
                        ))}
                      </select>
                    )}
                    {(entry.key === "custom-list" || entry.key === "custom-module") &&
                      modules.length === 0 && (
                      <p className="mt-2 text-[11px] font-medium text-amber-700">
                        No custom modules yet — create one in Custom modules,
                        then it can be picked here for live records.
                        {entry.key === "custom-list"
                          ? " Until then this is an editable list." : ""}
                      </p>
                    )}
                    <button type="button" disabled={disabled ||
                        (entry.key === "custom-module" && !moduleSlug)}
                      onClick={() => add(entry)}
                      className="mt-2.5 w-full rounded-xl bg-emerald-900 px-3 py-2 text-sm font-semibold text-yellow-200 transition hover:bg-emerald-800 disabled:opacity-50">
                      <span className="inline-flex items-center justify-center gap-1.5">
                        <Icon name={addedKey === entry.key ? "check" : "plus"} className="h-4 w-4" />
                        {addedKey === entry.key ? "Added — edit it on the canvas"
                          : onPage ? `Add another ${entry.label.split(" (")[0]}`
                          : `Add ${entry.label.split(" (")[0]}`}
                      </span>
                    </button>
                    {onPage && (
                      <p className="mt-1 text-center text-[11px] text-slate-400">
                        Already on this page</p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
      {!visible.length && (
        <p className="rounded-2xl bg-slate-50 p-4 text-sm text-slate-500">
          No section matches “{query}” — try “form”, “menu”, “carousel” or “quote”.</p>
      )}
    </div>
  );
}
