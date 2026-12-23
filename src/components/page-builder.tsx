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
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent as ReactDragEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { savePageDraft, publishPageDraft, syncSiteNavToSiblings } from "@/app/dashboard/pages/actions";
import {
  BLOCK_VARIANTS, PAGE_THEMES, FONT_CHOICES, SECTION_ALIGNS, SECTION_BGS,
  SECTION_BG_LABELS, SECTION_CARD_LABELS, SECTION_CARD_STYLES, blockId,
  pageThemeDesign, resolveDesign, sectionStyleFor,
  type PageBlock, type PageDesign,
} from "@/lib/urbis/generate";
import { BlockPalette } from "@/components/block-palette";
import { Icon } from "@/components/icons";
import { SitePagesPanel } from "@/components/site-pages-panel";
import { CarouselBlock } from "@/components/public-page/Carousel";
import { CustomListBlock } from "@/components/public-page/CustomListBlock";
import { PageImg } from "@/components/public-page/PageImg";
import {
  improveCopy, improveLayout, addSection, suggestSections,
  reorderBlocks, SECTION_LABELS, type EditChoice, type EditSuggestion,
  type TransformResult,
} from "@/lib/urbis/page-ai";
import {
  applyContinuationEdit, draftFingerprint,
} from "@/lib/studio/continuation";
import { applySectionAction } from "@/lib/urbis/edit-intents";
import { PageBuilderChat, type PageChatTurn } from "@/components/page-builder-chat";
import {
  PAGE_ACTIONS, autoSectionNav, buildStoredNav, decodeLinkTarget,
  encodeLinkTarget,
  otherPages, storedNavPageRows, withSelfNavRow, type NavPageRow,
} from "@/lib/page-links";
import { loadPageChat, appendPageChat, loadPageAnalytics, rollbackPageVersion } from "@/app/dashboard/pages/editor-actions";
import {
  quickEditEmbeddedForm, convertInlineFormToForms,
  type EmbeddedFormSummary,
} from "@/app/dashboard/pages/embed-actions";
import {
  embedSourceForBlock, formBuilderHref, formResponsesHref,
} from "@/lib/cross-app-embeds";

/** A Forms record this page can embed — summary of the ONE record. */
export interface EmbeddedFormOption extends EmbeddedFormSummary {
  status?: string | null;
}
import {
  FLOW_PREVIEW_LABELS, FLOW_PREVIEW_TYPES, FlowPreviewFields,
} from "@/components/page-flows/PreviewFields";

export interface PageEditorData {
  id: string; title: string; slug: string; theme: string;
  blocks: PageBlock[]; draft_blocks?: PageBlock[] | null;
  design?: PageDesign | null; draft_design?: PageDesign | null;
  seo_title: string | null; seo_description: string | null;
  social_image_url?: string | null; noindex?: boolean | null;
  connected_form_slug?: string | null;
  is_published: boolean; views?: number | null;
  /** Phase 6 optimistic-concurrency counter (null pre-migration). */
  draft_version?: number | null;
}
const LABELS: Record<string, string> = {
  ...SECTION_LABELS,
  carousel: "Carousel", quote: "Quote request",
  appointment: "Appointment", "custom-list": "Custom list",
  "app-screen": "App screens",
  "live-menu": "Live menu", order: "Order online",
  reservation: "Reservation", enquiry: "Enquiry",
  catering: "Catering", support: "Support",
  "reviews-submit": "Leave a review", newsletter: "Newsletter",
  "whatsapp-cta": "WhatsApp button", location: "Location & hours",
  reviews: "Reviews",
};
const str = (v: unknown) => (typeof v === "string" ? v : "");
const strArr = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : []);
const HERO_LAYOUTS = ["center", "left", "split", "banner", "minimal", "grid"] as const;
// One variant catalogue (generate.ts) for builder + both renderers —
// local copies are how "carousel" existed in data but not in the UI.
const VARIANTS: Record<string, string[]> = BLOCK_VARIANTS;
/** Types whose Style picker variant a renderer actually honours
 *  (hero uses its layout picker; form/quote/appointment card|split
 *  is not rendered yet, so offering it would be a dead control). */
const VARIANT_TYPES = new Set([
  "about", "services", "pricing", "products", "gallery",
  "testimonials", "reviews", "faq", "carousel", "custom-list",
  "live-menu",
]);
type Device = "desktop" | "tablet" | "mobile";
// Logical device widths. The canvas lays out at the logical width
// (768/390) and is zoom-scaled to a VISUAL width that is always
// visibly narrower than the next device up. The old code scaled the
// 768px tablet frame to fill the available canvas column, so on a
// typical editor column (~460-700px between the two side panels)
// Desktop (100% of the column) and Tablet (768 scaled to fit) came
// out exactly the same visual width — ram's "Desktop/Tablet look
// same" screenshot. Capping tablet at 82% and mobile at 62% of the
// column keeps the three frames distinct at every column width,
// while still reaching true 768/390 when the column is wide enough.
const DEVICE_LOGICAL: Record<Device, number> = { desktop: 0, tablet: 768, mobile: 390 };
const DEVICE_WIDTH: Record<Device, string> = { desktop: "100%", tablet: "768px", mobile: "390px" };
const DEVICE_LABEL: Record<Device, string> = { desktop: "Desktop · full width", tablet: "Tablet · 768px", mobile: "Mobile · 390px" };
/** Visual (on-screen) frame width for a canvas column of `avail` px. */
function deviceVisualWidth(device: Device, avail: number): number {
  if (device === "desktop" || avail <= 0) return avail;
  if (device === "tablet") return Math.min(768, Math.round(avail * 0.82));
  return Math.min(390, Math.max(Math.min(300, avail), Math.round(avail * 0.62)));
}
/** Preview-overlay iframe width: same distinctness rule in CSS. */
const PREVIEW_WIDTH: Record<Device, string> = {
  desktop: "100%",
  tablet: "min(768px, 84%)",
  mobile: "min(390px, max(300px, 68%))",
};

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
  const ref = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && document.activeElement !== el && el.textContent !== value) {
      el.textContent = value;
    }
  }, [value]);
  return (
    <span
      ref={ref}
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
        const next = (e.currentTarget.innerText ?? "").replace(/\u00a0/g, " ").trim();
        if (next !== value) onCommit(next);
        else e.currentTarget.textContent = value;
      }}
    >{value}</span>
  );
}

/** Canvas image: shared PageImg — broken/empty/blocked src shows the
 *  themed gradient placeholder, never an initial-letter tile. The
 *  old `label` prop (whose first letter was drawn) is kept in the
 *  signature for call sites but no longer rendered. */
function SafeImg({ src, alt, className, from, to }: {
  src: string; alt: string; className: string; from: string; to: string; label?: string;
}) {
  return <PageImg src={src} alt={alt} className={className}
    primary={from} accent={to} />;
}

const PICKER_INPUT = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";
type LinkKindChoice = "none" | "page" | "form" | "action" | "url" | "whatsapp" | "phone" | "email";

/**
 * Button target picker. Choosing a KIND never writes a target: the
 * old picker silently linked to siblings[0] / forms[0] / the enquiry
 * section, so a button could point somewhere the user never picked.
 * Now the kind is held locally until a real target is chosen from a
 * "Choose…" list. Targets exclude the page being edited (passed in
 * already filtered), and a legacy self-link is flagged, not kept.
 */
function LinkPicker({ label, stored, onChange, pages, forms, blockTypes }: {
  label: string; stored: string; onChange: (next: string) => void;
  pages: { id: string; slug: string; title: string; is_published?: boolean }[];
  forms: { name: string; slug: string }[];
  blockTypes: string[];
}) {
  const decoded = decodeLinkTarget(stored);
  const storedKind: LinkKindChoice = decoded.kind === "anchor" ? "action" : decoded.kind;
  const [pendingKind, setPendingKind] = useState<LinkKindChoice | null>(null);
  const kind = pendingKind ?? storedKind;
  const chooseKind = (nextKind: LinkKindChoice) => {
    if (nextKind === "none") { setPendingKind(null); onChange(""); return; }
    // Same kind as stored: keep the existing target. New kind: wait
    // for an explicit target choice below — write nothing yet.
    setPendingKind(nextKind === storedKind ? null : nextKind);
  };
  const chooseTarget = (targetKind: "page" | "form" | "action", value: string) => {
    if (!value) return; // the "Choose…" placeholder is not a target
    setPendingKind(null);
    onChange(encodeLinkTarget(targetKind, value));
  };
  const targetSelect = (targetKind: "page" | "form" | "action", ariaLabel: string,
    placeholder: string, options: { value: string; label: string }[]) => {
    const current = pendingKind === targetKind ? ""
      : options.some((o) => o.value === decoded.value) ? decoded.value : "";
    return (
      <>
        <select aria-label={ariaLabel} className={PICKER_INPUT} value={current}
          onChange={(e) => chooseTarget(targetKind, e.target.value)}>
          <option value="">{placeholder}</option>
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        {pendingKind === targetKind && (
          <p className="text-[11px] font-medium text-amber-700">
            Choose a target — nothing is linked until you pick one.</p>)}
        {pendingKind !== targetKind && storedKind === targetKind && !current && (
          <p className="text-[11px] font-medium text-amber-700">
            The saved target is no longer available here (it may be this
            page itself) — choose another.</p>)}
      </>
    );
  };
  return (
    <div className="space-y-1.5 rounded-2xl bg-white/60 p-3 ring-1 ring-slate-100">
      <label className="block text-xs font-semibold text-slate-600">{label} links to
        <select className={PICKER_INPUT} value={kind}
          onChange={(e) => chooseKind(e.target.value as LinkKindChoice)}>
          <option value="none">Automatic (enquiry / order section)</option>
          <option value="page" disabled={!pages.length}>Another page of this site</option>
          <option value="form" disabled={!forms.length}>A form</option>
          <option value="action">A section on this page (order, reserve, support…)</option>
          <option value="url">Web address (URL)</option>
          <option value="whatsapp">WhatsApp number</option>
          <option value="phone">Phone number</option>
          <option value="email">Email address</option>
        </select></label>
      {kind === "page" && targetSelect("page", "Target page", "Choose a page…",
        pages.map((x) => ({ value: x.slug,
          label: `${x.title}${x.is_published ? "" : " (draft — publish to go live)"}` })))}
      {kind === "form" && targetSelect("form", "Target form", "Choose a form…",
        forms.map((f) => ({ value: f.slug, label: f.name })))}
      {kind === "action" && targetSelect("action", "Target section", "Choose a section…",
        Object.entries(PAGE_ACTIONS)
          .filter(([key]) => !["reservation", "enquire"].includes(key))
          .map(([key, a]) => {
            const present = blockTypes.includes(a.blockType) ||
              (key === "enquiry" && blockTypes.includes("form"));
            return { value: key,
              label: `${a.label}${present ? "" : " (add that section first)"}` };
          }))}
      {(kind === "url" || kind === "whatsapp" || kind === "phone" || kind === "email") && (
        <input aria-label={label} className={PICKER_INPUT}
          placeholder={kind === "url" ? "https://example.com"
            : kind === "email" ? "hello@example.com" : "+91 98765 43210"}
          value={pendingKind === kind ? "" : decoded.value}
          onChange={(e) => { setPendingKind(null);
            onChange(encodeLinkTarget(kind, e.target.value)); }} />)}
      {kind === "page" && (
        <p className="text-[11px] text-slate-500">
          Works in Preview right away; live once both pages are published.</p>)}
    </div>
  );
}

/**
 * Inline quick-edit of the Forms record embedded in this section.
 * Writes the SAME web_forms record the Forms builder edits (and
 * re-publishes a published form), so Pages and Forms never drift.
 * Keyed by form id + field signature at the call site so switching
 * sections/forms remounts with fresh values.
 */
function FormQuickEditPanel({ form, canEdit, onSaved }: {
  form: EmbeddedFormOption;
  canEdit: boolean;
  onSaved: (f: EmbeddedFormSummary, message: string) => void;
}) {
  const input = "w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm";
  const [name, setName] = useState(form.name);
  const [submitLabel, setSubmitLabel] = useState(form.submitLabel ?? "");
  const [fields, setFields] = useState(form.fields);
  const [newLabel, setNewLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState(false);

  async function save() {
    setBusy(true); setNote("");
    const original = new Map(form.fields.map((f) => [f.id, f]));
    const kept = new Set(fields.map((f) => f.id));
    const result = await quickEditEmbeddedForm({
      formId: form.id, name, submitLabel,
      edit: {
        fieldEdits: fields.filter((f) => original.has(f.id)).map((f) => ({
          id: f.id, label: f.label, required: f.required,
        })),
        addFields: fields.filter((f) => !original.has(f.id)).map((f) => ({
          label: f.label, type: f.type, required: f.required,
        })),
        removeFieldIds: form.fields.filter((f) => !kept.has(f.id)).map((f) => f.id),
      },
    }).catch((e: unknown) => ({ ok: false as const,
      error: e instanceof Error ? e.message : "Save failed — try again." }));
    setBusy(false);
    if (!result.ok) { setNote(result.error); setNoteError(true); return; }
    setFields(result.data.fields);
    setNote(result.message); setNoteError(false);
    onSaved(result.data, result.message);
  }

  return (
    <div className="space-y-2 rounded-2xl bg-[#eef6ee] p-3 ring-1 ring-[#b9dfc2]">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs font-bold text-[#0b3820]">
          Same form as in Forms — edit either place
        </p>
        <span className="flex-1" />
        <a href={formBuilderHref(form.id)}
          className="text-xs font-semibold text-emerald-800 underline">
          Edit in Forms →
        </a>
        <a href={formResponsesHref(form.id)}
          className="text-xs font-semibold text-emerald-800 underline">
          Responses
        </a>
      </div>
      <label className="block text-xs font-semibold text-slate-600">Form name
        <input className={input} value={name} disabled={!canEdit}
          onChange={(e) => setName(e.target.value)} /></label>
      <label className="block text-xs font-semibold text-slate-600">Submit button text
        <input className={input} value={submitLabel} disabled={!canEdit}
          placeholder="Send enquiry"
          onChange={(e) => setSubmitLabel(e.target.value)} /></label>
      <div className="space-y-1.5">
        <p className="text-xs font-semibold text-slate-600">Fields</p>
        {fields.map((f, i) => (
          <div key={f.id} className="flex items-center gap-1.5">
            <input aria-label={`Field ${i + 1} label`} className={`${input} flex-1`}
              value={f.label} disabled={!canEdit}
              onChange={(e) => setFields(fields.map((x, k) =>
                k === i ? { ...x, label: e.target.value } : x))} />
            <label className="flex shrink-0 items-center gap-1 text-[11px] text-slate-600"
              title="Required">
              <input type="checkbox" checked={f.required} disabled={!canEdit}
                onChange={(e) => setFields(fields.map((x, k) =>
                  k === i ? { ...x, required: e.target.checked } : x))} />
              req.
            </label>
            <button aria-label={`Remove field ${f.label}`} disabled={!canEdit}
              className="shrink-0 rounded-lg border border-red-200 px-2 py-1 text-red-700 disabled:opacity-40"
              onClick={() => setFields(fields.filter((_, k) => k !== i))}>✕</button>
          </div>
        ))}
        <div className="flex gap-1.5">
          <input aria-label="New field label" className={`${input} flex-1`}
            placeholder="New field label…" value={newLabel} disabled={!canEdit}
            onChange={(e) => setNewLabel(e.target.value)} />
          <button disabled={!canEdit || !newLabel.trim()}
            className="shrink-0 rounded-lg border border-emerald-800 px-2.5 text-xs font-semibold text-emerald-900 disabled:opacity-40"
            onClick={() => {
              setFields([...fields, {
                id: `new-${Date.now()}`, label: newLabel.trim(),
                type: "text", required: false,
              }]);
              setNewLabel("");
            }}>+ Add</button>
        </div>
      </div>
      <button disabled={!canEdit || busy} onClick={() => void save()}
        className="w-full rounded-xl bg-emerald-900 px-4 py-2 text-sm font-semibold text-yellow-200 disabled:opacity-50">
        {busy ? "Saving to Forms…" : "Save form (updates Forms + live page)"}
      </button>
      <p className="text-[11px] text-slate-500">
        Field types, options, logic and endings live in the Forms builder —
        use “Edit in Forms” for those. Nothing is copied into this page.
      </p>
      {note && (
        <p role={noteError ? "alert" : "status"}
          className={`text-xs font-medium ${noteError ? "text-red-700" : "text-emerald-800"}`}>
          {note}</p>
      )}
    </div>
  );
}

export function PageBuilder({ page, publicUrl, forms = [], siblings = [], analytics, canEdit = true, customModules = [] }: {
  page: PageEditorData;
  publicUrl: string;
  /** Non-managers (rep/viewer): view-only, no autosave/publish. */
  canEdit?: boolean;
  forms?: EmbeddedFormOption[];
  /** All published custom modules — palette live-record picker. */
  customModules?: { name: string; slug: string }[];
  /** Other pages of this workspace — link targets + site navigation. */
  siblings?: { id: string; slug: string; title: string; is_published?: boolean }[];
  analytics?: { views: number; enquiries: number; orders?: number };
}) {
  const router = useRouter();
  const orgSlug = publicUrl.split("/")[2] ?? "";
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
  // Live summaries of the workspace's Forms records; quick-edit and
  // convert update this list so canvas/panel reflect the same record.
  const [formList, setFormList] = useState<EmbeddedFormOption[]>(forms);
  const upsertForm = useCallback((f: EmbeddedFormSummary) =>
    setFormList((prev) => prev.some((x) => x.slug === f.slug)
      ? prev.map((x) => x.slug === f.slug ? { ...x, ...f } : x)
      : [f, ...prev]), []);
  const [design, setDesign] = useState<PageDesign>(page.draft_design ?? page.design ?? {});
  const [blocks, setBlocksState] = useState<PageBlock[]>(initialBlocks);
  // First section selected on load so the right panel is useful immediately.
  const [selectedId, setSelectedId] = useState<string | null>(initialBlocks[0]?.id ?? null);
  const [device, setDeviceState] = useState<Device>("desktop");
  // Canvas site-nav hamburger (tablet/mobile frames).
  const [navOpen, setNavOpen] = useState(false);
  const setDevice = useCallback((next: Device) => {
    setDeviceState(next); setNavOpen(false);
  }, []);
  // Fresh analytics, re-read from the server each time the tab opens
  // (the prop is a page-load snapshot and went stale/zero-looking).
  const [liveAnalytics, setLiveAnalytics] = useState<{
    views: number; enquiries: number; orders: number;
    published: boolean; viewsAvailable: boolean; ordersAvailable: boolean;
  } | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const refreshAnalytics = useCallback(async () => {
    setAnalyticsLoading(true);
    try {
      const r = await loadPageAnalytics(page.id);
      if (r.ok) setLiveAnalytics(r);
    } catch { /* keep the snapshot numbers */ }
    finally { setAnalyticsLoading(false); }
  }, [page.id]);
  useEffect(() => {
    if (tab === "analytics") void refreshAnalytics();
  }, [tab, refreshAnalytics]);
  const [msg, setMsgState] = useState("");
  const [msgError, setMsgError] = useState(false);
  const setMsg = useCallback((text: string, isError = false) => {
    setMsgState(text); setMsgError(isError);
  }, []);
  const [dirty, setDirtyState] = useState(false);
  const dirtyRef = useRef(false);
  const setDirty = useCallback((v: boolean) => {
    dirtyRef.current = v; setDirtyState(v);
  }, []);
  const [published, setPublished] = useState(page.is_published);
  const [pendingAi, setPendingAi] = useState<TransformResult | null>(null);
  // Phase 6: draft identity this editor based its edits on (concurrency
  // guard) + retained requirements from the shared continuation context.
  const baseDraftVersion = useRef<number | null>(page.draft_version ?? null);
  const baseFingerprint = useRef(draftFingerprint(
    page.draft_blocks ?? page.blocks ?? [], page.title, page.theme));
  const requirementsRef = useRef<string[]>([]);
  const noteSaved = useCallback((r: { draftVersion?: number | null;
      fingerprint?: string }) => {
    if (typeof r.draftVersion === "number") baseDraftVersion.current = r.draftVersion;
    if (r.fingerprint) baseFingerprint.current = r.fingerprint;
  }, []);
  // Did-you-mean picks + suggestion chips from the last Urbis reply.
  const [chatChoices, setChatChoices] = useState<EditChoice[]>([]);
  const [chatChips, setChatChips] = useState<EditSuggestion[]>([]);
  const [chatTurns, setChatTurns] = useState<PageChatTurn[]>([]);
  const [chatSync, setChatSync] = useState<"loading" | "server" | "device">("loading");
  const [toast, setToast] = useState<{ title: string; lines: string[] } | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewDevice, setPreviewDevice] = useState<Device>("desktop");
  const [previewKey, setPreviewKey] = useState(0);
  const [publishing, setPublishing] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [syncingNav, setSyncingNav] = useState(false);
  const [navSyncMsg, setNavSyncMsg] = useState("");
  const busyRef = useRef(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; pos: "before" | "after" } | null>(null);
  const gestureRecorded = useRef(false);
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const [canvasAvail, setCanvasAvail] = useState(0);
  useEffect(() => {
    const el = canvasWrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setCanvasAvail(el.clientWidth));
    ro.observe(el); setCanvasAvail(el.clientWidth);
    return () => ro.disconnect();
  }, [tab]);
  const framePx = DEVICE_LOGICAL[device];
  // Inner column width (wrapper padding is p-3 = 12px each side).
  const canvasInner = Math.max(0, canvasAvail - 24);
  const visualPx = deviceVisualWidth(device, canvasInner);
  const fitScale = framePx && visualPx > 0 ? Math.min(1, visualPx / framePx) : 1;
  type Snapshot = { blocks: PageBlock[]; theme: string; design: PageDesign };
  const undoStack = useRef<Snapshot[]>([]);
  const redoStack = useRef<Snapshot[]>([]);
  const themeRef = useRef(theme); themeRef.current = theme;
  const designRef = useRef(design); designRef.current = design;
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const [, force] = useState(0);
  const d = useMemo(() => resolveDesign(theme, design), [theme, design]);
  const selected = blocks.find((b) => b.id === selectedId) ?? null;
  const selectedIdx = blocks.findIndex((b) => b.id === selectedId);

  const snapshot = useCallback((b: PageBlock[]): Snapshot =>
    ({ blocks: b, theme: themeRef.current, design: designRef.current }), []);
  const setBlocks = useCallback((next: PageBlock[], record = true) => {
    setBlocksState((prev) => {
      if (record) { undoStack.current.push(snapshot(prev)); if (undoStack.current.length > 50) undoStack.current.shift(); redoStack.current = []; }
      return next;
    });
    setDirty(true); force((n) => n + 1);
  }, [snapshot]);
  const restore = (snap: Snapshot) => {
    setBlocksState(snap.blocks); setTheme(snap.theme); setDesign(snap.design);
    setDirty(true); force((n) => n + 1);
  };
  const undo = () => {
    const prev = undoStack.current.pop(); if (!prev) return;
    redoStack.current.push(snapshot(blocks)); restore(prev);
  };
  const redo = () => {
    const next = redoStack.current.pop(); if (!next) return;
    undoStack.current.push(snapshot(blocks)); restore(next);
  };
  /** Theme picker: strip the old theme's colour tokens so the new
   *  theme actually shows (generated designs carry old tokens, and
   *  resolveDesign prefers design.themeKey/tokens — setTheme alone
   *  was dead). Fonts/radius/brandName survive; undoable. */
  const applyTheme = (key: string) => {
    if (key === themeRef.current) return;
    undoStack.current.push(snapshot(blocks));
    if (undoStack.current.length > 50) undoStack.current.shift();
    redoStack.current = [];
    setTheme(key);
    setDesign((prev) => pageThemeDesign(key, prev as Record<string, unknown>) as PageDesign);
    setDirty(true); force((n) => n + 1);
  };
  /** Panel typing: record one undo snapshot per typing burst (not per
   *  keystroke); slider/resize gestures record via beginGesture. */
  const patch = (id: string, p: Record<string, unknown>) => {
    if (!gestureRecorded.current && !typingTimer.current) {
      undoStack.current.push(snapshot(blocks));
      if (undoStack.current.length > 50) undoStack.current.shift();
      redoStack.current = [];
    }
    if (typingTimer.current) clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => { typingTimer.current = null; }, 900);
    setBlocks(blocks.map((b) => (b.id === id ? { ...b, ...p } : b)), false);
  };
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
    baseDraftVersion: baseDraftVersion.current,
    baseFingerprint: baseFingerprint.current,
  }), [title, slug, theme, blocks, seoTitle, seoDesc, design, socialImage, noindex, connectedForm]);

  // Autosave draft (debounced) — live page untouched until Publish.
  // Preview/publish/sync FLUSH first: they cancel the pending debounce
  // and await the save, so they never read a stale draft. A generation
  // counter spots edits made while a save is in flight and re-saves.
  const firstRender = useRef(true);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editGen = useRef(0);
  const payloadRef = useRef(payload); payloadRef.current = payload;
  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return; }
    setDirty(true);
    editGen.current++;
    if (!canEdit) {
      setMsg("View-only access — your changes here are not saved. Ask an owner, admin or manager to edit this page.", true);
      return;
    }
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      const gen = editGen.current;
      void savePageDraft(page.id, payloadRef.current()).then((r) => {
        if (r.ok) noteSaved(r);
        setMsg(r.ok ? r.message.replace(/^Draft saved\.?$/, "Draft autosaved ✓") : r.message, !r.ok);
        if (r.ok && editGen.current === gen) setDirty(false);
      }).catch((e: unknown) => {
        // Never silent: a thrown autosave keeps the dirty flag and
        // tells the user, instead of pretending the draft is safe.
        setMsg(`Draft could not be saved: ${e instanceof Error ? e.message : "network error"} — keep this tab open and edit again to retry.`, true);
      });
    }, 1500);
    return () => { if (saveTimer.current) clearTimeout(saveTimer.current); };
  }, [payload, page.id, canEdit, setDirty, setMsg, noteSaved]);

  // Flush a pending autosave on unmount (in-app navigation) and warn
  // before a tab close/reload with unsaved changes.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current) { e.preventDefault(); }
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      if (canEdit && dirtyRef.current && editGen.current > 0) {
        if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
        void savePageDraft(page.id, payloadRef.current()).catch(() => undefined);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.id, canEdit]);

  /** Save the draft NOW (cancelling the debounce). */
  const flushSave = useCallback(async (): Promise<{ ok: boolean; message: string; transient?: boolean }> => {
    if (!canEdit) {
      const message = "View-only access — ask an owner, admin or manager to edit this page.";
      setMsg(message, true);
      return { ok: false, message };
    }
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    // A thrown server action ("Failed to fetch") is usually transient:
    // a network blip, or this tab predating the latest deploy (stale
    // action id). Retry twice with backoff before giving up, and mark
    // it transient so Preview can still open the last saved draft
    // instead of dead-ending the user.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const gen = editGen.current;
        const r = await savePageDraft(page.id, payloadRef.current());
        if (!r.ok) { setMsg(r.message, true); return { ok: false, message: r.message }; }
        noteSaved(r);
        if (editGen.current === gen) { setDirty(false); return { ok: true, message: "" }; }
        // Edited while saving: loop and save the newer draft too.
      } catch (e) {
        if (attempt < 2) {
          await new Promise((res) => setTimeout(res, 600 * (attempt + 1)));
          continue;
        }
        const message = `Draft could not be saved: ${e instanceof Error ? e.message : "network error"}`;
        return { ok: false, message, transient: true };
      }
    }
    setDirty(false);
    return { ok: true, message: "" };
  }, [page.id, canEdit, setDirty, setMsg, noteSaved]);

  async function publish() {
    if (busyRef.current) return; // no double-publish
    if (!canEdit) {
      setMsg("View-only access — ask an owner, admin or manager to publish this page.", true);
      return;
    }
    if (!blocks.some((b) => !b.hidden)) {
      setMsg("Add at least one section before publishing — a blank page can't go live.", true);
      return;
    }
    busyRef.current = true; setPublishing(true);
    try {
      setMsg("Publishing…");
      if (!(await flushSave()).ok) return;
      const r = await publishPageDraft(page.id);
      setMsg(r.message, !r.ok);
      if (r.ok) { setPublished(true); setDirty(false); }
    } catch (e) {
      setMsg(`Publish failed: ${e instanceof Error ? e.message : "network error"} — your draft is still saved, try again.`, true);
    } finally { busyRef.current = false; setPublishing(false); }
  }

  /** Preview only ever opens on a flushed draft — never stale. */
  async function openPreview(fullPage = false) {
    if (busyRef.current) return;
    busyRef.current = true; setPreviewing(true);
    try {
      if (canEdit) {
        setMsg("Saving draft for preview…");
        const flushed = await flushSave();
        if (!flushed.ok && !flushed.transient) {
          setMsg(`Preview not opened — draft save failed: ${flushed.message}`, true);
          return;
        }
        setMsg(flushed.ok
          ? "Draft saved ✓"
          : "Couldn't save the latest edits (connection hiccup) — preview shows the last saved draft. Refresh the page if saving keeps failing.",
          !flushed.ok);
      }
      if (fullPage) {
        window.open(`/dashboard/pages/${page.id}/preview`, "_blank", "noreferrer");
      } else {
        setPreviewDevice(device); setPreviewKey((k) => k + 1); setPreviewOpen(true);
      }
    } catch (e) {
      setMsg(`Preview could not be opened: ${e instanceof Error ? e.message : "network error"}`, true);
    } finally { busyRef.current = false; setPreviewing(false); }
  }
  // ---- Urbis chat: builder_messages on the server (project linked by
  // page_id), localStorage mirror keyed by page id as instant restore /
  // pre-migration fallback. Merged by clientId, oldest first.
  const chatKey = `yourbizz:page-chat:${page.id}`;
  const persistLocal = useCallback((turns: PageChatTurn[]) => {
    try { localStorage.setItem(chatKey, JSON.stringify(turns.slice(-100))); } catch { /* full/blocked */ }
  }, [chatKey]);
  useEffect(() => {
    let local: PageChatTurn[] = [];
    try {
      const raw = localStorage.getItem(chatKey);
      if (raw) local = (JSON.parse(raw) as PageChatTurn[]).filter((t) => t?.content);
    } catch { /* ignore */ }
    if (local.length) setChatTurns(local);
    let alive = true;
    void loadPageChat(page.id).then((r) => {
      if (!alive) return;
      if (r.requirements?.length) requirementsRef.current = r.requirements;
      setChatSync(r.ok ? "server" : "device");
      if (!r.ok || !r.turns.length) return;
      setChatTurns((prev) => {
        const seen = new Set(r.turns.map((t) => t.clientId).filter(Boolean));
        const merged = [...r.turns, ...prev.filter((t) => !seen.has(t.clientId))]
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-100);
        persistLocal(merged);
        return merged;
      });
    }).catch(() => { if (alive) setChatSync("device"); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.id]);
  const appendTurns = useCallback((turns: PageChatTurn[]) => {
    setChatTurns((prev) => {
      const next = [...prev, ...turns].slice(-100);
      persistLocal(next);
      return next;
    });
    void appendPageChat(page.id, turns)
      .then((r) => setChatSync(r.ok ? "server" : "device"))
      .catch(() => setChatSync("device"));
  }, [page.id, persistLocal]);
  const turn = (role: "user" | "assistant", content: string, summary?: string[]): PageChatTurn => ({
    clientId: `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    role, content, summary, createdAt: new Date().toISOString(),
  });

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 8000);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (!previewOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setPreviewOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previewOpen]);

  /** Apply a transform NOW (explicit button/chip = confirmation),
   *  show the diff in a toast + chat turn, keep Undo one tap away. */
  function applyTransform(result: TransformResult, label: string, userText?: string) {
    setBlocks(result.blocks);
    // Rename intents ("change the name from srii to sri") carry the new
    // page title — apply it so the autosave payload persists it with
    // the blocks (title is part of payload()).
    if (result.pageTitle && result.pageTitle !== title)
      setTitle(result.pageTitle);
    if (result.theme) {
      // AI "change theme": strip old tokens first, then the AI's new
      // tokens win — merging over the old design left the old look.
      const nextTheme = result.theme;
      setTheme(nextTheme);
      setDesign((prev) => ({
        ...pageThemeDesign(nextTheme, prev as Record<string, unknown>),
        ...(result.design ?? {}), themeKey: nextTheme,
      }) as PageDesign);
    } else if (result.design) {
      setDesign((prev) => ({ ...prev, ...result.design }));
    }
    setPendingAi(null);
    setChatChoices([]);
    // Next-step chips ride along with the applied edit.
    setChatChips(result.suggestions ?? []);
    if (result.intent === "select-section" && result.changedSectionIds?.[0])
      setSelectedId(result.changedSectionIds[0]);
    setToast({ title: label, lines: result.summary });
    appendTurns([
      ...(userText ? [turn("user", userText)] : []),
      turn("assistant", `${label} ✓`, result.summary),
    ]);
    const focusId = selectedId && result.blocks.some((b) => b.id === selectedId)
      ? selectedId : result.blocks[result.blocks.length - 1]?.id;
    if (focusId) requestAnimationFrame(() =>
      document.getElementById(`canvas-block-${focusId}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
  }
  /** Unified edit options — same set Studio chat passes (rename
   *  pageTitle, real phone/email from blocks, modules, slugs, form). */
  const editOptions = () => ({
    pageTitle: title, businessName: title,
    customModules, pageSlugs: siblings.map((x) => x.slug),
    formSlug: connectedForm || formList[0]?.slug || undefined,
  });
  const toTransform = (r: ReturnType<typeof applyContinuationEdit>):
  TransformResult => ({
    blocks: r.blocks, summary: r.proposal?.lines ?? r.summary,
    theme: r.theme, design: r.design, pageTitle: r.pageTitle,
    choices: r.choices, suggestions: r.suggestions,
    changedSectionIds: r.changedSectionIds, intent: r.intent,
  });
  /** Free-text prompt: propose in chat with a structured before/after
   *  summary, apply only on confirm. Ambiguous names answer with
   *  did-you-mean chips; unrecognised prompts fail honestly. */
  function runAiPrompt(text: string) {
    const result = applyContinuationEdit(blocks, text, {
      selectedId: selectedId ?? undefined, options: editOptions(),
      requirements: [...requirementsRef.current, text],
      baseDraftVersion: baseDraftVersion.current, theme,
    });
    requirementsRef.current = result.requirements;
    setChatChoices(result.choices ?? []);
    setChatChips(result.suggestions ?? []);
    if (!result.applied) {
      if (!result.clarification && !result.suggestions?.length)
        setChatChips([
          { label: "Improve copy", prompt: "improve copy" },
          { label: "Improve layout", prompt: "improve layout" },
          { label: "Change the font", prompt: "change the font" },
        ]);
      appendTurns([turn("user", text),
        turn("assistant", result.reason ?? "Nothing was changed.")]);
      return;
    }
    appendTurns([turn("user", text), turn("assistant", "Here's what I'd change — apply it?")]);
    setPendingAi(toTransform(result));
  }
  /** Did-you-mean chip: run the pending action on the chosen section
   *  through the same confirm card as a typed prompt. */
  function runChatChoice(choice: EditChoice) {
    if (choice.sectionId && choice.action) {
      const r = applySectionAction(blocks, choice.action, choice.sectionId,
        editOptions(), { value: choice.value, anchorId: choice.anchorId });
      const clarification = "needsClarification" in r
        ? r.needsClarification : undefined;
      setChatChoices(r.choices ?? []);
      setChatChips(r.suggestions ?? []);
      if (clarification) {
        appendTurns([turn("user", choice.label), turn("assistant", clarification)]);
        return;
      }
      appendTurns([turn("user", choice.label),
        turn("assistant", "Here's what I'd change — apply it?")]);
      setPendingAi({ blocks: r.blocks, summary: r.summary, theme: r.theme,
        design: r.design, pageTitle: r.pageTitle, choices: r.choices,
        suggestions: r.suggestions, changedSectionIds: r.changedSectionIds,
        intent: r.intent });
      return;
    }
    if (!choice.prompt) return;
    const result = applyContinuationEdit(blocks, choice.prompt, {
      selectedId: selectedId ?? undefined, options: editOptions(),
      requirements: requirementsRef.current, theme,
      baseDraftVersion: baseDraftVersion.current,
    });
    setChatChoices(result.choices ?? []);
    setChatChips(result.suggestions ?? []);
    if (!result.applied) {
      appendTurns([turn("user", choice.label),
        turn("assistant", result.reason ?? "Nothing was changed.")]);
      return;
    }
    appendTurns([turn("user", choice.label),
      turn("assistant", "Here's what I'd change — apply it?")]);
    setPendingAi(toTransform(result));
  }
  /** Suggestion chip: an explicit tap is confirmation — apply now. */
  function runChatChip(chip: EditSuggestion) {
    const result = applyContinuationEdit(blocks, chip.prompt, {
      selectedId: selectedId ?? undefined, options: editOptions(),
      requirements: requirementsRef.current, theme,
      baseDraftVersion: baseDraftVersion.current,
    });
    if (!result.applied) {
      setChatChoices(result.choices ?? []);
      setChatChips(result.suggestions ?? []);
      appendTurns([turn("user", chip.label),
        turn("assistant", result.reason ?? "Nothing was changed.")]);
      return;
    }
    applyTransform(toTransform(result), chip.label, chip.label);
  }
  /** Durable undo: roll the draft back to the previous saved version
   *  (canvas + chat edits are versioned on every save). */
  async function restorePreviousVersion() {
    if (!canEdit) { setMsg("View-only access — ask an owner, admin or manager to restore a version.", true); return; }
    setMsg("Restoring previous saved version…");
    try {
      const r = await rollbackPageVersion(page.id);
      setMsg(r.message, !r.ok);
      if (r.ok) window.location.reload();
    } catch (e) {
      setMsg(`Rollback failed: ${e instanceof Error ? e.message : "network error"} — draft unchanged.`, true);
    }
  }
  /** Record one undo snapshot at the start of a slider/resize gesture. */
  const beginGesture = () => {
    if (gestureRecorded.current) return;
    gestureRecorded.current = true;
    undoStack.current.push(snapshot(blocks));
    if (undoStack.current.length > 50) undoStack.current.shift();
    redoStack.current = [];
    force((n) => n + 1);
  };
  const endGesture = () => { gestureRecorded.current = false; };
  const dropOn = (targetId: string) => {
    if (dragId && dropTarget?.id === targetId) {
      const next = reorderBlocks(blocks, dragId, targetId, dropTarget.pos);
      if (next !== blocks) { setBlocks(next); setSelectedId(dragId); setMsg("Section moved — draft autosaves."); }
    }
    setDragId(null); setDropTarget(null);
  };
  const dragOverProps = (id: string) => ({
    onDragOver: (e: ReactDragEvent) => {
      if (!dragId || dragId === id) return;
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      setDropTarget({ id, pos: e.clientY < r.top + r.height / 2 ? "before" : "after" });
    },
    onDrop: (e: ReactDragEvent) => { e.preventDefault(); dropOn(id); },
  });
  const dropShadow = (id: string): CSSProperties | undefined =>
    dropTarget?.id === id && dragId && dragId !== id
      ? { boxShadow: dropTarget.pos === "before" ? "inset 0 3px 0 #14532d" : "inset 0 -3px 0 #14532d" }
      : undefined;
  const input = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";
  const chip = "rounded-full border border-[#e7dfd0] bg-white px-3 py-1.5 text-xs font-medium hover:border-emerald-700";
  const views = liveAnalytics?.views ?? analytics?.views ?? Number(page.views ?? 0);
  const enquiries = liveAnalytics?.enquiries ?? analytics?.enquiries ?? 0;
  const orders = liveAnalytics?.orders ?? analytics?.orders ?? 0;
  const conversion = views > 0 ? ((enquiries / views) * 100).toFixed(1) : "0.0";
  const missing = suggestSections(blocks);

  /** Palette add: insert before the footer (append when none), select
   *  the new section and bring it into view — never a silent add. */
  const addPaletteBlock = (block: PageBlock, entry: { label: string }) => {
    const footerIdx = blocks.findIndex((b) => b.type === "footer");
    const next = footerIdx >= 0
      ? [...blocks.slice(0, footerIdx), block, ...blocks.slice(footerIdx)]
      : [...blocks, block];
    setBlocks(next);
    setSelectedId(block.id);
    setMsg(`${entry.label} added — edit it in the panel; draft autosaves.`);
    requestAnimationFrame(() =>
      document.getElementById(`canvas-block-${block.id}`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" }));
  };
  const palettePhone = str(blocks.find((b) =>
    ["contact", "location", "whatsapp", "whatsapp-cta"].includes(b.type)
    && str(b.phone))?.phone);
  const paletteEmail = str(blocks.find((b) =>
    ["contact", "location"].includes(b.type) && str(b.email))?.email);
  // Any published custom module can be picked (server-loaded), plus
  // modules already named by blocks on this page (e.g. since archived).
  const paletteModules = [...new Map([
    ...customModules.map((m) => [m.slug, m] as const),
    ...blocks
      .filter((b) => b.type === "custom-list" && str(b.moduleSlug))
      .map((b) => [str(b.moduleSlug),
        { name: str(b.moduleName) || str(b.moduleSlug), slug: str(b.moduleSlug) }] as const),
  ]).values()];
  const blockPalette = (heading?: string) => (
    <BlockPalette heading={heading} onAdd={addPaletteBlock}
      businessName={title} phone={palettePhone || undefined}
      email={paletteEmail || undefined}
      forms={formList.map((f) => ({ name: f.name, slug: f.slug,
        status: f.status ?? undefined }))}
      modules={paletteModules}
      existingTypes={blocks.map((b) => b.type)}
      disabled={!canEdit} />
  );

  // ---- device-driven canvas responsiveness (container, not viewport) ----
  const cols2 = device === "mobile" ? "grid-cols-1" : "grid-cols-2";
  const cols3 = device === "mobile" ? "grid-cols-1" : device === "tablet" ? "grid-cols-2" : "grid-cols-3";
  const galleryCols = device === "mobile" ? "grid-cols-2" : "grid-cols-3";
  const heroTitleCls = device === "mobile" ? "text-4xl" : device === "tablet" ? "text-5xl" : "text-6xl";
  const canvasPad = device === "mobile" ? "px-4" : "px-8";

  const themeSwatches = (cols = "grid-cols-2") => (
    <div className={`grid gap-2 ${cols}`}>
      {Object.entries(PAGE_THEMES as Record<string, Record<string, unknown>>).map(([key, t]) => (
        <button key={key} onClick={() => applyTheme(key)} aria-pressed={theme === key}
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

  /* ---- page-to-page linking: button target picker + site nav ---- */
  // The page being edited is never its own link target or nav tick-box.
  const linkablePages = otherPages(siblings, { id: page.id, slug: page.slug });
  const linkPicker = (label: string, stored: string,
    onChange: (next: string) => void) => (
    <LinkPicker key={`${label}-${selected?.id ?? "page"}`} label={label} stored={stored} onChange={onChange}
      pages={linkablePages} forms={formList} blockTypes={blocks.map((b) => b.type)} />
  );

  /** Raw stored navLinks (hero wins, else footer), anchors included. */
  const rawNavLinks = (): unknown => {
    const hero = blocks.find((b) => b.type === "hero");
    const footer = blocks.find((b) => b.type === "footer");
    return Array.isArray(hero?.navLinks) && hero.navLinks.length ? hero.navLinks
      : Array.isArray(footer?.navLinks) ? footer.navLinks : [];
  };
  /** Stored site-nav page rows (may include this page's own row). */
  const navRows = (): NavPageRow[] => storedNavPageRows(rawNavLinks());
  const setNavRows = (rows: NavPageRow[]) => {
    // Carry this page's own row automatically once a sibling is
    // ticked; preserve stored section-anchor entries; the public
    // header additionally merges automatic section anchors, so
    // ticking a sibling can never remove About/Menu/Contact.
    const withSelf = withSelfNavRow(rows, { label: title, slug: page.slug });
    const navLinks = buildStoredNav(rawNavLinks(), withSelf);
    let touched = false;
    const next = blocks.map((b) => {
      if (b.type === "hero" || b.type === "footer") { touched = true; return { ...b, navLinks }; }
      return b;
    });
    if (!touched) { setMsg("Add a Hero or Footer section first — site navigation lives there."); return; }
    setNavSyncMsg("");
    setBlocks(next);
  };
  /** Menu replication: same menu on every other page of the site. */
  async function syncNavToSiblings() {
    if (syncingNav) return;
    const rows = withSelfNavRow(navRows(), { label: title, slug: page.slug });
    if (!rows.length) { setNavSyncMsg("Tick at least one page for the menu first."); return; }
    setSyncingNav(true); setNavSyncMsg("Applying this menu to your other pages…");
    try {
      const flushed = await flushSave();
      if (!flushed.ok) {
        setNavSyncMsg(`Menu not applied — draft save failed: ${flushed.message}`);
        return;
      }
      const r = await syncSiteNavToSiblings(page.id,
        rows.map((row) => ({ label: row.label, href: `/${row.slug}`, slug: row.slug })));
      setNavSyncMsg(r.message);
      setMsg(r.message, !r.ok);
    } catch (e) {
      const message = `Menu could not be applied: ${e instanceof Error ? e.message : "network error"}`;
      setNavSyncMsg(message); setMsg(message, true);
    } finally { setSyncingNav(false); }
  }
  const siteNavEditor = (
    <div className="space-y-2 rounded-2xl bg-white/60 p-3 ring-1 ring-slate-100">
      <p className="text-xs font-bold text-slate-700">🔗 Site navigation — link your pages</p>
      <p className="text-[11px] text-slate-500">
        Tick pages to show them in this page&apos;s header &amp; footer menu.
        This page joins the menu automatically, and your section links
        (About, Menu, Contact…) stay in the header either way.</p>
      {linkablePages.length === 0 && (
        <p className="text-xs text-slate-500">No other pages yet — create one from Pages, then link it here.</p>)}
      {linkablePages.map((x) => {
        const rows = navRows();
        const row = rows.find((r) => r.slug === x.slug);
        return (
          <div key={x.id} className="flex items-center gap-2">
            <label className="flex min-w-0 flex-1 items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" className="h-4 w-4 shrink-0" checked={!!row}
                onChange={(e) => setNavRows(e.target.checked
                  ? [...rows, { label: x.title, slug: x.slug }]
                  : rows.filter((r) => r.slug !== x.slug))} />
              <span className="truncate">{x.title}
                {!x.is_published && <span className="text-slate-400"> (draft)</span>}</span>
            </label>
            {row && (
              <input key={`${x.slug}-${row.label}`} aria-label={`Menu label for ${x.title}`}
                className="w-28 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs"
                defaultValue={row.label}
                onBlur={(e) => { if (e.target.value.trim() && e.target.value !== row.label)
                  setNavRows(rows.map((r) =>
                    r.slug === x.slug ? { ...r, label: e.target.value.trim() } : r)); }} />)}
          </div>
        );
      })}
      {linkablePages.length > 0 && (
        <div className="border-t border-slate-100 pt-2">
          <button onClick={() => void syncNavToSiblings()}
            disabled={syncingNav || !navRows().some((r) => r.slug !== page.slug)}
            className="w-full rounded-xl border border-emerald-800 px-3 py-2 text-xs font-semibold text-emerald-900 disabled:opacity-40">
            {syncingNav ? "Applying menu…" : `Apply this menu to all ${linkablePages.length} other page${linkablePages.length === 1 ? "" : "s"}`}</button>
          <p className="mt-1 text-[11px] text-slate-500">
            Same menu on every page, so visitors can move between them.
            Published pages show it straight away.</p>
          {navSyncMsg && <p role="status" className="mt-1 text-[11px] font-medium text-emerald-800">{navSyncMsg}</p>}
        </div>)}
    </div>
  );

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
      {siteNavEditor}
      <div className="flex flex-wrap gap-1">
        <button className={`${chip} inline-flex items-center gap-1.5`} onClick={() => setTab("design")}><Icon name="design" className="h-3.5 w-3.5" />Fonts & colours</button>
        <button className={`${chip} inline-flex items-center gap-1.5`} onClick={() => setTab("settings")}><Icon name="settings" className="h-3.5 w-3.5" />SEO & web address</button>
        <button className={`${chip} inline-flex items-center gap-1.5`} onClick={() => setTab("settings")}><Icon name="pages" className="h-3.5 w-3.5" />Website pages</button>
        <button className={`${chip} inline-flex items-center gap-1.5`} onClick={() => setTab("analytics")}><Icon name="analytics" className="h-3.5 w-3.5" />Analytics</button>
      </div>
      <button onClick={() => void publish()} disabled={publishing || previewing}
        className="w-full rounded-xl bg-emerald-900 px-5 py-2.5 text-sm font-semibold text-yellow-200 disabled:opacity-50">
        {publishing ? "Publishing…" : published ? "Publish changes" : <span className="inline-flex items-center gap-1.5"><Icon name="globe" className="h-4 w-4" />Publish page</span>}</button>
    </div>
  );

  const canvasBlock = (b: PageBlock) => {
    const items = (Array.isArray(b.items) ? b.items : []) as Record<string, unknown>[];
    // Shared align/bg/cardStyle semantics (same as public + preview).
    const sec = sectionStyleFor(b, d);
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

    const imageWidth = Math.min(100, Math.max(40,
      typeof b.imageWidth === "number" ? b.imageWidth : 100));
    /** Image at imageWidth% with a drag-to-resize corner when selected. */
    const sizedImage = (src: string, cls: string, center = true) => (
      <div className={`group/img relative ${center ? "mx-auto" : ""}`}
        style={{ width: `${imageWidth}%` }}>
        <SafeImg src={src} alt="" label={title} from={d.primary} to={d.accent} className={cls} />
        {selectedId === b.id && (
          <span role="slider" aria-label="Image width" aria-valuenow={imageWidth}
            aria-valuemin={40} aria-valuemax={100} tabIndex={0}
            title={`Image width ${imageWidth}% — drag to resize`}
            className="absolute -right-2 -bottom-2 z-20 flex h-6 w-6 cursor-nwse-resize touch-none items-center justify-center rounded-full bg-emerald-900 text-[10px] text-yellow-200 shadow"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              e.preventDefault();
              patchRecord(b.id, { imageWidth: Math.min(100, Math.max(40,
                imageWidth + (e.key === "ArrowRight" ? 5 : -5))) });
            }}
            onPointerDown={(e) => {
              e.preventDefault(); e.stopPropagation();
              beginGesture();
              const wrap = (e.currentTarget as HTMLElement).parentElement!;
              const parentW = wrap.parentElement?.clientWidth || wrap.clientWidth;
              const startX = e.clientX; const startW = imageWidth;
              const onMove = (ev: PointerEvent) => {
                const next = Math.min(100, Math.max(40,
                  Math.round(startW + ((ev.clientX - startX) / parentW) * 100)));
                patch(b.id, { imageWidth: next });
              };
              const onUp = () => {
                endGesture();
                window.removeEventListener("pointermove", onMove);
                window.removeEventListener("pointerup", onUp);
              };
              window.addEventListener("pointermove", onMove);
              window.addEventListener("pointerup", onUp);
            }}>⤡</span>
        )}
      </div>
    );
    const heroInner = () => {
      const image = str(b.image);
      const images = strArr(b.images);
      const raw = str(b.layout);
      const picked = (HERO_LAYOUTS as readonly string[]).includes(raw)
        ? raw : image || images.length ? "split" : "center";
      // No verified photo: design-led text hero, never an empty
      // gradient placeholder panel beside the heading.
      const layout = !image && !images.length &&
        ["split", "banner", "grid"].includes(picked) ? "center" : picked;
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
            {image && <div className="mt-7">{sizedImage(image, "aspect-video w-full rounded-3xl object-cover", false)}</div>}
          </div>);
        case "split": return (
          <div className={`grid items-center gap-8 py-6 ${cols2}`}>
            <div>{heading}{sub("mt-3 text-lg", { color: d.muted })}{cta}</div>
            {sizedImage(image, "aspect-[4/3] w-full rounded-3xl object-cover shadow-lg")}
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
            {image && <div className="mt-8">{sizedImage(image, "h-44 w-full rounded-3xl object-cover", false)}</div>}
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

              </div>
            </div>);
        }
        default: return ( // center
          <div className="py-6 text-center">
            {heading}{sub("mx-auto mt-3 max-w-xl text-lg", { color: d.muted })}{cta}
            {image && <div className="mt-8">{sizedImage(image, "aspect-video w-full rounded-3xl object-cover shadow-lg")}</div>}
          </div>);
      }
    };

    const pricedItems = (kind: "services" | "pricing") => {
      const v = variant(kind === "pricing" ? "grid" : "cards");
      if (v === "carousel") return (
        <div className="mt-4">
          <CarouselBlock block={b} theme={d} brand={title} heading="" sub=""
            interactive={false}
            emptyLabel="Add items in the panel — they slide here and on the live page." />
        </div>);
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
            <div key={i} className={`${sec.cardClassName} text-center`} style={sec.cardStyle}>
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
            <div key={i} className={sec.cardClassName} style={sec.cardStyle}>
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
              sizedImage(image, "aspect-[4/3] w-full rounded-3xl object-cover shadow"))}
            {text}
            {str(b.variant) !== "image-left" && (
              sizedImage(image, "aspect-[4/3] w-full rounded-3xl object-cover shadow"))}
          </div>
        ) : text;
        break;
      }
      case "services": inner = <>{head("Services")}{pricedItems("services")}</>; break;
      case "pricing": inner = <>{head("Pricing")}{pricedItems("pricing")}</>; break;
      case "gallery": {
        const images = strArr(b.images);
        const v = variant("grid");
        if (v === "carousel") {
          inner = (<>{head("Gallery")}
            <CarouselBlock block={b} theme={d} brand={title} heading="" sub=""
              interactive={false}
              emptyLabel="Add image URLs in the panel — they slide here and on the live page." /></>);
          break;
        }
        inner = (<div className="mx-auto" style={{ width: `${imageWidth}%` }}>{head("Gallery")}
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
                  className="mb-3 aspect-[4/3] w-full break-inside-avoid rounded-2xl object-cover" />))}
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
        </div>);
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
          {quotes.length > 0 && v === "carousel" && (
            <CarouselBlock block={{ ...b, slides: quotes }} theme={d}
              brand={title} heading="" sub="" interactive={false} />)}
          {quotes.length > 0 && v !== "list" && v !== "carousel" && (
            <div className={`mt-5 grid gap-4 ${v === "grid" ? cols3 : cols2}`}>
              {quotes.map((q, i) => (
                <blockquote key={i} className={sec.cardClassName} style={sec.cardStyle}>
                  <p aria-hidden className="text-2xl leading-none" style={{ color: d.primary }}>★★★★★</p>
                  <p className="mt-2">“{q.quote}”</p>
                  {q.name && <footer className="mt-2 text-sm font-semibold">— {q.name}</footer>}
                </blockquote>))}
            </div>)}
        </>);
        break;
      }
      case "products": inner = variant("grid") === "carousel" ? (<>{head("Products")}
        <CarouselBlock block={b} theme={d} brand={title} heading="" sub=""
          interactive={false}
          emptyLabel="Active Inventory products slide here automatically on the live page." /></>)
        : (<>{head("Products")}
        <p className="mt-2 text-sm" style={{ color: d.muted }}>Active Inventory products appear here automatically.</p></>); break;
      case "carousel": inner = (
        <CarouselBlock block={b} theme={d} brand={title} interactive={false}
          emptyLabel="Add slide photos in the panel — the slider auto-plays on the live page." />); break;
      case "custom-list": inner = (
        <CustomListBlock block={b} theme={d} brand={title} interactive={false}
          emptyLabel={(b.liveRecords === true || b.allowSubmit === true) && str(b.moduleSlug)
            ? `Live records from your ${str(b.moduleName) || str(b.moduleSlug)} module show here on the published page${b.allowSubmit === true ? ", with a submit form (entries held for approval)" : ""}.`
            : "Add list items in the panel — they show here and on the live page."} />); break;
      case "app-screen": {
        const screens = (Array.isArray(b.screens) ? b.screens : [])
          .filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
        inner = (
          <div className="rounded-3xl p-5 shadow-sm" style={{ background: d.surface }}>
            {head("Explore")}
            <div className="mt-3 flex flex-wrap gap-2">
              {screens.map((sc, i) => (
                <span key={i} className="rounded-full border border-black/20 px-3 py-1.5 text-sm font-semibold">
                  {str(sc.label) || `Screen ${i + 1}`}</span>
              ))}
            </div>
            <p className="mt-3 text-sm" style={{ color: d.muted }}>
              In-page screens: visitors switch tabs here and jump to
              sections on this page — no page change.</p>
          </div>);
        break;
      }
      case "reviews": {
        const quotes = items
          .map((it) => ({ quote: str(it.quote) || str(it.text), name: str(it.name) || str(it.author) || str(it.customer_name), sample: it.sample === true }))
          .filter((q) => q.quote);
        inner = variant("quotes") === "carousel" && quotes.length ? (<>{head("Reviews")}
          <CarouselBlock block={{ ...b, slides: quotes }} theme={d}
            brand={title} heading="" sub="" interactive={false} /></>)
          : (<div className="rounded-3xl p-5 shadow-sm" style={{ background: d.surface }}>
            {head("Reviews")}
            <p className="mt-2 text-sm" style={{ color: d.muted }}>
              Approved customer reviews appear here automatically on the live page.</p>
          </div>);
        break;
      }
      case "faq": {
        const v = variant("accordion");
        const qa = items.map((it, i) => (
          <details key={i} open={v === "open"} className={sec.cardClassName} style={sec.cardStyle}>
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
      case "form": {
        // Connected sections preview the REAL Forms record's fields;
        // only unconnected sections show their inline/built-in fields.
        const embedded = formList.find((f) => f.slug === str(b.formSlug)) ??
          (!str(b.formSlug)
            ? formList.find((f) => f.slug === connectedForm) : undefined);
        const fields = (embedded?.fields.length
          ? embedded.fields as unknown as Record<string, unknown>[]
          : Array.isArray(b.fields) && b.fields.length
          ? b.fields as Record<string, unknown>[]
          : [{ label: "Your name", type: "name", required: true },
             { label: "Phone / WhatsApp", type: "phone", required: true },
             { label: "Email", type: "email" },
             { label: "What do you need?", type: "textarea" }]);
        inner = (<div className="rounded-3xl p-5 shadow-sm" style={{ background: d.surface }}>{head("Send an enquiry")}
          <div className={`mt-4 grid gap-3 ${cols2}`}>
            {fields.map((f, i) => (
              <label key={i} className={`block text-left text-sm font-medium ${f.type === "textarea" ? "col-span-full" : ""}`}>
                {str(f.label) || "Field"}{f.required ? <span aria-hidden className="text-red-600"> *</span> : null}
                {f.type === "textarea"
                  ? <textarea disabled rows={3} placeholder={str(f.placeholder) || "Type here…"}
                      className="mt-1 w-full rounded-xl border border-black/15 bg-white px-3 py-2.5 text-sm" />
                  : <input disabled placeholder={str(f.placeholder) || str(f.label)}
                      className="mt-1 w-full rounded-xl border border-black/15 bg-white px-3 py-2.5 text-sm" />}
              </label>))}
          </div>
          <p className="mt-2 text-xs" style={{ color: d.muted }}>
            {embedded
              ? `Live form “${embedded.name}” from Forms — edit it in the panel or in Forms; both edit the same record.`
              : "Submissions become CRM leads with page attribution."}
          </p>
          {btn(embedded?.submitLabel || "Send enquiry")}</div>);
        break;
      }
      case "contact": inner = (<>{head("Contact")}<div className="mt-2 space-y-1 break-words" style={{ color: d.muted }}>
        {b.phone ? <p>📞 {str(b.phone)}</p> : null}{b.email ? <p className="break-all">✉️ {str(b.email)}</p> : null}
        {b.address ? <p>📍 {str(b.address)}</p> : null}
        {!b.phone && !b.email && !b.address && <p>Add phone/email/address in the panel →</p>}</div>
        {(b.showForm === true || b.newsletter === true) && (
          <div className="mt-4 rounded-3xl p-5 shadow-sm" style={{ background: d.surface }}>
            <FlowPreviewFields type={b.showForm === true ? "enquiry" : "newsletter"}
              block={{}} gridCls={cols2}
              spanCls={device === "mobile" ? "col-span-1" : "col-span-2"}
              muted={d.muted} button={d.button} buttonText={d.buttonText}
              radius={d.radius} />
          </div>)}</>); break;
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
      case "whatsapp": inner = (<div className="text-right">
        <span className="inline-block rounded-full bg-[#25D366] px-4 py-2 font-semibold text-white shadow">💬 WhatsApp{b.phone ? ` · ${str(b.phone)}` : " (add number →)"}</span>
        <p className="mt-1 text-xs" style={{ color: d.muted }}>Floats bottom-right on the live page.</p></div>); break;
      case "footer": inner = (<footer className="border-t border-black/10 pt-4 text-center text-sm" style={{ color: d.muted }}>
        {str(b.text) || `© ${title}`} · Powered by YourBizz</footer>); break;
      // Quote/appointment (and the other flow types): disabled preview
      // of the exact fields the live page submits into CRM.
      case "quote": case "appointment":
      default: inner = (FLOW_PREVIEW_TYPES as readonly string[]).includes(b.type) ? (
        <div className="rounded-3xl p-5 shadow-sm" style={{ background: d.surface }}>
          {head(FLOW_PREVIEW_LABELS[b.type] ?? b.type)}
          {str(b.sub) && <p className="mt-2" style={{ color: d.muted }}>{str(b.sub)}</p>}
          <FlowPreviewFields type={b.type}
            block={b as unknown as Record<string, unknown>}
            gridCls={cols2}
            spanCls={device === "mobile" ? "col-span-1" : "col-span-2"}
            muted={d.muted} button={d.button} buttonText={d.buttonText}
            radius={d.radius} />
          <p className="mt-3 text-xs" style={{ color: d.muted }}>
            Working section on the live page — fields shown disabled in the editor.</p>
        </div>
      ) : head(b.type);
    }
    const paddingY = Math.min(96, Math.max(0,
      typeof b.paddingY === "number" ? b.paddingY : 12));
    return (
      <div key={b.id} id={`canvas-block-${b.id}`}
        {...dragOverProps(b.id)}
        onClick={(e) => {
          // Inline editing / FAQ toggling selects without yanking the
          // editor panel into view mid-typing on smaller screens.
          const t = e.target as HTMLElement;
          if (t.closest('[contenteditable="true"], summary')) { setSelectedId(b.id); return; }
          selectSection(b.id, { fromCanvas: true });
        }}
        className={`group relative cursor-pointer rounded-2xl px-3 transition ${b.type === "hero" ? "" : sec.className} ${b.hidden ? "opacity-40" : ""} ${dragId === b.id ? "opacity-50" : ""} ${selectedId === b.id ? "outline-2 outline-emerald-800" : "hover:outline-1 hover:outline-dashed hover:outline-emerald-600"}`}
        style={{ ...sec.style, paddingTop: paddingY, paddingBottom: paddingY, ...dropShadow(b.id) }}>
        <span className={`absolute -top-2 left-3 z-10 rounded-full px-2 py-0.5 text-[10px] font-bold ${selectedId === b.id ? "bg-emerald-900 text-yellow-200" : "bg-yellow-200 text-emerald-950 opacity-0 group-hover:opacity-100"}`}>
          {LABELS[b.type] ?? b.type}{b.hidden ? " · hidden" : ""}</span>
        <span draggable title="Drag to reorder this section" aria-label={`Drag ${LABELS[b.type] ?? b.type} section to reorder`}
          className={`absolute -top-2 right-3 z-10 cursor-grab rounded-full bg-emerald-900 px-2 py-0.5 text-[10px] font-bold text-yellow-200 active:cursor-grabbing ${selectedId === b.id ? "" : "opacity-0 group-hover:opacity-100"}`}
          onClick={(e) => e.stopPropagation()}
          onDragStart={(e) => { setDragId(b.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", b.id); }}
          onDragEnd={() => { setDragId(null); setDropTarget(null); }}>⠿ drag</span>
        {inner}
      </div>
    );
  };

  /** Move a legacy inline/built-in section form into Forms: creates
   *  the single Forms record, points the section at it and drops the
   *  inline field snapshot so the two can never drift. */
  const [converting, setConverting] = useState(false);
  async function convertSelectedForm() {
    if (!selected || selected.type !== "form" || converting) return;
    setConverting(true);
    const result = await convertInlineFormToForms({
      name: str(selected.heading) || `${title} enquiry`,
      inlineFields: Array.isArray(selected.fields) ? selected.fields : [],
    }).catch((e: unknown) => ({ ok: false as const,
      error: e instanceof Error ? e.message : "Could not move this form." }));
    setConverting(false);
    if (!result.ok) { setMsg(result.error, true); return; }
    upsertForm(result.data);
    patchRecord(selected.id, { formSlug: result.data.slug, fields: [] });
    setMsg(result.message);
  }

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
          {SECTION_ALIGNS.map((a) => (
            <option key={a} value={a}>{a[0].toUpperCase() + a.slice(1)}</option>))}</select>
        <select aria-label="Background" value={str(selected.bg) || "none"}
          onChange={(e) => patchRecord(selected.id, { bg: e.target.value })}
          className="rounded-lg border border-slate-200 bg-white px-2 py-1">
          {SECTION_BGS.map((bg) => (
            <option key={bg} value={bg}>{SECTION_BG_LABELS[bg]}</option>))}</select>
        <select aria-label="Card style" value={str(selected.cardStyle) || "elevated"}
          onChange={(e) => patchRecord(selected.id, { cardStyle: e.target.value })}
          className="rounded-lg border border-slate-200 bg-white px-2 py-1">
          {SECTION_CARD_STYLES.map((c) => (
            <option key={c} value={c}>{SECTION_CARD_LABELS[c]}</option>))}</select>
        <button className="rounded-lg border px-2 py-1" onClick={() => move(selectedIdx, -1)}>↑</button>
        <button className="rounded-lg border px-2 py-1" onClick={() => move(selectedIdx, 1)}>↓</button>
        <button className="rounded-lg border px-2 py-1" title="Duplicate"
          onClick={() => setBlocks([...blocks.slice(0, selectedIdx + 1), { ...selected, id: blockId() }, ...blocks.slice(selectedIdx + 1)])}>⧉</button>
        <button className="rounded-lg border px-2 py-1" title={selected.hidden ? "Show" : "Hide"}
          onClick={() => patchRecord(selected.id, { hidden: !selected.hidden })}>{selected.hidden ? <span className="inline-flex items-center gap-1"><Icon name="eye" className="h-3.5 w-3.5" />Show</span> : <span className="inline-flex items-center gap-1"><Icon name="eyeOff" className="h-3.5 w-3.5" />Hide</span>}</button>
        <button className="rounded-lg border border-red-200 px-2 py-1 text-red-700"
          onClick={() => {
            const rest = blocks.filter((b) => b.id !== selected.id);
            setBlocks(rest);
            setSelectedId(rest[Math.min(selectedIdx, rest.length - 1)]?.id ?? null);
          }}>Delete</button>
      </div>
      <div className="space-y-2 rounded-2xl bg-white/60 p-3 ring-1 ring-slate-100">
        <label className="block text-xs font-semibold text-slate-600">
          Section spacing (top & bottom): {typeof selected.paddingY === "number" ? selected.paddingY : 12}px
          <input type="range" min={0} max={96} step={4} className="mt-1 w-full"
            aria-label="Section padding"
            value={typeof selected.paddingY === "number" ? selected.paddingY : 12}
            onPointerDown={beginGesture} onFocus={beginGesture}
            onPointerUp={endGesture} onBlur={endGesture}
            onChange={(e) => patch(selected.id, { paddingY: Number(e.target.value) })} />
        </label>
        {(selected.type === "hero" || selected.type === "about" || selected.type === "gallery") && (
          <label className="block text-xs font-semibold text-slate-600">
            Image width: {typeof selected.imageWidth === "number" ? selected.imageWidth : 100}%
            <input type="range" min={40} max={100} step={5} className="mt-1 w-full"
              aria-label="Image width"
              value={typeof selected.imageWidth === "number" ? selected.imageWidth : 100}
              onPointerDown={beginGesture} onFocus={beginGesture}
              onPointerUp={endGesture} onBlur={endGesture}
              onChange={(e) => patch(selected.id, { imageWidth: Number(e.target.value) })} />
            <span className="mt-0.5 block font-normal text-slate-500">Or drag the ⤡ corner on the image itself.</span>
          </label>
        )}
      </div>
      {selected.type === "hero" && (
        <label className="block text-xs font-semibold text-slate-600">Hero layout
          <select className={input} value={(HERO_LAYOUTS as readonly string[]).includes(str(selected.layout)) ? str(selected.layout) : str(selected.image) || strArr(selected.images).length ? "split" : "center"}
            onChange={(e) => patchRecord(selected.id, { layout: e.target.value })}>
            {HERO_LAYOUTS.map((l) => <option key={l} value={l}>{l[0].toUpperCase() + l.slice(1)}</option>)}
          </select></label>
      )}
      {VARIANT_TYPES.has(selected.type) && VARIANTS[selected.type] && (
        <label className="block text-xs font-semibold text-slate-600">Style
          <select className={input}
            value={VARIANTS[selected.type].includes(str(selected.variant)) ? str(selected.variant) : VARIANTS[selected.type][0]}
            onChange={(e) => patchRecord(selected.id, { variant: e.target.value })}>
            {VARIANTS[selected.type].map((v) => (
              <option key={v} value={v}>
                {(v[0].toUpperCase() + v.slice(1)).replace(/-/g, " ")}</option>))}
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
      {"cta" in selected && linkPicker("Button", str(selected.ctaHref), (next) => {
        const buttons = (Array.isArray(selected.buttons) ? selected.buttons : []) as Record<string, unknown>[];
        patchRecord(selected.id, {
          ctaHref: next,
          ...(buttons.length
            ? { buttons: buttons.map((b, i) => i === 0 ? { ...b, href: next || "#enquire" } : b) }
            : {}),
        });
      })}
      {"cta" in selected && (() => {
        const buttons = (Array.isArray(selected.buttons) ? selected.buttons : []) as Record<string, unknown>[];
        const second = buttons[1];
        const label = second ? str(second.label) : str(selected.secondaryCta);
        const href = second ? str(second.href) : str(selected.secondaryHref);
        const write = (nextLabel: string, nextHref: string) => {
          const primary = buttons[0] ?? { id: blockId(), label: str(selected.cta) || "Enquire",
            href: str(selected.ctaHref) || "#enquire", kind: "primary" };
          patchRecord(selected.id, nextLabel.trim()
            ? { buttons: [primary, { id: str(second?.id) || blockId(), label: nextLabel, href: nextHref, kind: "secondary" }],
                secondaryCta: nextLabel, secondaryHref: nextHref }
            : { buttons: buttons.length ? [primary] : [], secondaryCta: "", secondaryHref: "" });
        };
        return (
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-600">Second button (optional)
              <input className={input} placeholder="e.g. See menu" value={label}
                onChange={(e) => write(e.target.value, href)} /></label>
            {!!label.trim() && linkPicker("Second button", href, (next) => write(label, next))}
          </div>
        );
      })()}
      {(selected.type === "hero" || selected.type === "footer") && siteNavEditor}
      {"text" in selected && <label className="block text-xs font-semibold text-slate-600">Text
        <textarea className={input} rows={4} value={str(selected.text)} onChange={(e) => patch(selected.id, { text: e.target.value })} /></label>}
      {"phone" in selected && <label className="block text-xs font-semibold text-slate-600">Phone / WhatsApp
        <input className={input} value={str(selected.phone)} onChange={(e) => patch(selected.id, { phone: e.target.value })} /></label>}
      {"email" in selected && <label className="block text-xs font-semibold text-slate-600">Email
        <input className={input} value={str(selected.email)} onChange={(e) => patch(selected.id, { email: e.target.value })} /></label>}
      {"address" in selected && <label className="block text-xs font-semibold text-slate-600">Address
        <input className={input} value={str(selected.address)} onChange={(e) => patch(selected.id, { address: e.target.value })} /></label>}
      {selected.type === "form" && (() => {
        const embedded = formList.find((f) => f.slug === str(selected.formSlug));
        const inlineCount = Array.isArray(selected.fields) ? selected.fields.length : 0;
        return (
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-600">Connected form
              <select className={input} value={str(selected.formSlug)}
                onChange={(e) => patchRecord(selected.id, {
                  formSlug: e.target.value,
                  // Connecting drops any inline field snapshot: the
                  // section now references the one Forms record.
                  ...(e.target.value ? { fields: [] } : {}),
                })}>
                <option value="">Built-in enquiry form → CRM lead</option>
                {formList.map((f) => <option key={f.slug} value={f.slug}>{f.name}{f.status === "draft" ? " (draft — publish in Forms)" : ""}</option>)}
              </select></label>
            {embedded ? (
              <FormQuickEditPanel
                key={`${selected.id}-${embedded.id}-${embedded.fields.map((f) => f.id).join(",")}`}
                form={embedded} canEdit={canEdit}
                onSaved={(f, message) => { upsertForm(f); setMsg(message); }} />
            ) : str(selected.formSlug) ? (
              <p className="rounded-2xl bg-amber-50 p-3 text-xs text-amber-900 ring-1 ring-amber-200">
                This section points at a form that is archived or missing —
                the live page falls back to the built-in enquiry form.
                Pick a form above or check <a className="font-semibold underline" href="/dashboard/forms">Forms</a>.
              </p>
            ) : (
              <div className="space-y-2 rounded-2xl bg-[#faf6ec] p-3 ring-1 ring-[#e7dfd0]">
                <p className="text-xs text-slate-600">
                  {inlineCount
                    ? `This section carries its own ${inlineCount} fields, copied into the page — they are not in Forms and cannot be edited there.`
                    : "Built-in enquiry form: submissions become CRM leads, but its fields cannot be edited in Forms."}
                </p>
                <button disabled={!canEdit || converting}
                  onClick={() => void convertSelectedForm()}
                  className="w-full rounded-xl bg-emerald-900 px-4 py-2 text-sm font-semibold text-yellow-200 disabled:opacity-50">
                  {converting ? "Moving to Forms…" : "Move to Forms (one record, edit either place)"}
                </button>
                <p className="text-[11px] text-slate-500">
                  Or connect an existing form above.{" "}
                  <a className="font-semibold text-emerald-800 underline" href="/dashboard/forms">
                    Open Forms →</a>
                </p>
              </div>
            )}
          </div>
        );
      })()}
      {(() => {
        const source = embedSourceForBlock(selected.type);
        if (!source || selected.type === "form") return null;
        return (
          <div className="space-y-1.5 rounded-2xl bg-[#eef6ee] p-3 ring-1 ring-[#b9dfc2]">
            <p className="text-xs font-bold text-[#0b3820]">
              Live from {source.app} — same records, no copy
            </p>
            <p className="text-xs text-slate-600">{source.note}</p>
            <a href={source.href}
              className="inline-block text-xs font-semibold text-emerald-800 underline">
              {source.linkLabel} →
            </a>
            {selected.type === "testimonials" && (
              <p className="text-xs text-slate-600">
                Approved testimonials are managed in{" "}
                <a href="/dashboard/settings" className="font-semibold text-emerald-800 underline">
                  Settings</a>.
              </p>
            )}
          </div>
        );
      })()}
      {selected.type === "carousel" && !(Array.isArray(selected.slides) && selected.slides.length) && (
        <label className="block text-xs font-semibold text-slate-600">Slide photo URLs (one per line)
          <textarea key={selected.id} className={input} rows={4} defaultValue={strArr(selected.images).join("\n")}
            onBlur={(e) => patchRecord(selected.id, { images: e.target.value.split("\n").map((x) => x.trim()).filter(Boolean) })} /></label>)}
      {selected.type === "custom-list" && (
        <div className="space-y-2 rounded-2xl bg-slate-50 p-3">
          <label className="block text-xs font-semibold text-slate-600">
            Custom module (live records)
            <select className={input} value={str(selected.moduleSlug)}
              onChange={(e) => {
                const mod = paletteModules.find((m) => m.slug === e.target.value);
                patchRecord(selected.id, mod
                  ? { moduleSlug: mod.slug, moduleName: mod.name,
                      liveRecords: true, allowSubmit: true, items: [] }
                  : { moduleSlug: "", moduleName: "",
                      liveRecords: false, allowSubmit: false });
              }}>
              <option value="">None — editable list items below</option>
              {paletteModules.map((m) => (
                <option key={m.slug} value={m.slug}>{m.name}</option>
              ))}
            </select></label>
          {str(selected.moduleSlug) && (
            <>
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                <input type="checkbox" checked={selected.liveRecords === true}
                  onChange={(e) => patchRecord(selected.id,
                    { liveRecords: e.target.checked })} />
                Show live published records (private fields never show)
              </label>
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                <input type="checkbox" checked={selected.allowSubmit === true}
                  onChange={(e) => patchRecord(selected.id,
                    { allowSubmit: e.target.checked })} />
                Let visitors submit a new record (held for your approval)
              </label>
            </>
          )}
          {!paletteModules.length && (
            <p className="text-xs text-slate-500">
              No custom modules yet — create one in Custom modules, then
              bind it here for live records.</p>
          )}
        </div>
      )}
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
                  </>) : selected.type === "testimonials" || selected.type === "reviews" ? (<>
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
                {(selected.type === "services" || selected.type === "pricing" || selected.type === "custom-list") && (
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
                : selected.type === "testimonials" || selected.type === "reviews" ? { quote: "", name: "" }
                : { name: "", price: 0, desc: "", features: [] }],
            })}>
            + Add item</button>
        </div>
      )}
      <div className="rounded-2xl bg-[#faf6ec] p-3 ring-1 ring-[#e7dfd0]">
        <p className="text-xs font-bold text-slate-700">✦ Ask Urbis about this section</p>
        <div className="mt-2 flex flex-wrap gap-1">
          <button className={chip} onClick={() => applyTransform(improveCopy(blocks, selected.id), `Improved ${LABELS[selected.type] ?? selected.type} copy`, "Improve copy")}>Improve copy</button>
          <button className={chip} onClick={() => applyTransform(improveLayout(blocks, selected.id), `Improved ${LABELS[selected.type] ?? selected.type} layout`, "Improve layout")}>Improve layout</button>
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
        {([["build", "Build"], ["design", "Design"], ["settings", "Settings"], ["analytics", "Analytics"]] as const).map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)} aria-pressed={tab === k}
            className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold ${tab === k ? "bg-emerald-900 text-yellow-200" : "border border-[#e7dfd0] bg-white"}`}>
            <Icon name={k === "settings" ? "settings" : k} className="h-4 w-4" />{label}</button>
        ))}
        <span className="mx-1 hidden h-6 w-px bg-slate-300 sm:block" />
        {([["desktop", "Desktop"], ["tablet", "Tablet"], ["mobile", "Mobile"]] as const).map(([k, label]) => (
          <button key={k} onClick={() => setDevice(k)} aria-label={`${k} preview`} aria-pressed={device === k}
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-sm ${device === k ? "bg-yellow-300 font-semibold" : "border border-[#e7dfd0] bg-white"}`}>
            <Icon name={k} className="h-4 w-4" />{label}</button>
        ))}
        <button onClick={undo} disabled={!undoStack.current.length} className="rounded-full border border-[#e7dfd0] bg-white px-3 py-2 text-sm disabled:opacity-40" aria-label="Undo"><Icon name="undo" className="h-4 w-4" /></button>
        <button onClick={redo} disabled={!redoStack.current.length} className="rounded-full border border-[#e7dfd0] bg-white px-3 py-2 text-sm disabled:opacity-40" aria-label="Redo"><Icon name="redo" className="h-4 w-4" /></button>
        <button onClick={() => void restorePreviousVersion()} disabled={!canEdit}
          title="Restore the previous saved version of this draft (every canvas/chat edit is versioned)"
          className="rounded-full border border-[#e7dfd0] bg-white px-3 py-2 text-sm disabled:opacity-40">
          Previous version</button>
        <span className="ml-auto flex flex-wrap items-center gap-2">
        <span className="text-xs whitespace-nowrap text-slate-500">{dirty ? "Unsaved changes…" : published ? "Live" : "Draft"}</span>
        <button onClick={() => void openPreview()} disabled={previewing || publishing}
          className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold disabled:opacity-50">
          {previewing ? "Saving…" : <span className="inline-flex items-center gap-1.5"><Icon name="eye" className="h-4 w-4" />Preview</span>}</button>
        {published
          ? <a href={publicUrl} target="_blank" rel="noreferrer" className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium">View live ↗</a>
          : <button onClick={() => void openPreview(true)} disabled={previewing || publishing}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium disabled:opacity-50">
              {previewing ? "Saving…" : "Preview URL ↗"}</button>}
        <button onClick={() => void publish()} disabled={!canEdit || publishing || previewing}
          title={canEdit ? undefined : "View-only access — ask an owner, admin or manager to publish"}
          className="rounded-xl bg-emerald-900 px-5 py-2.5 text-sm font-semibold text-yellow-200 disabled:opacity-50">
          {publishing ? "Publishing…" : published ? "Publish changes" : <span className="inline-flex items-center gap-1.5"><Icon name="globe" className="h-4 w-4" />Publish</span>}</button>
        </span>
      </div>
      {!canEdit && (
        <p className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
          View-only access — you can look around and preview, but changes here are not saved.
          Ask an owner, admin or manager to edit this page.</p>
      )}
      {msg && <p role={msgError ? "alert" : "status"} className={`text-sm font-medium ${msgError ? "text-red-700" : "text-emerald-800"}`}>{msg}</p>}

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
        <div className="space-y-4">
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
          <div>
            <label className="text-xs font-semibold text-slate-600">Connected form (page buttons)
              <select className={input} value={connectedForm} onChange={(e) => setConnectedForm(e.target.value)}>
                <option value="">Built-in enquiry form → CRM lead</option>
                {formList.map((f) => <option key={f.slug} value={f.slug}>{f.name}{f.status === "draft" ? " (draft — publish in Forms)" : ""}</option>)}
              </select></label>
            {(() => {
              const f = formList.find((x) => x.slug === connectedForm);
              return f ? (
                <p className="mt-1 text-xs text-slate-500">
                  Same record as in Forms —{" "}
                  <a href={formBuilderHref(f.id)} className="font-semibold text-emerald-800 underline">
                    Edit “{f.name}” in Forms →</a>{" "}
                  and every page embedding it updates.
                </p>
              ) : null;
            })()}
          </div>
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
        <SitePagesPanel pageId={page.id} orgSlug={orgSlug || undefined}
          currentSlug={slug} currentTitle={title} canEdit={canEdit}
          siblings={siblings.map((x) => ({ ...x, is_published: !!x.is_published }))}
          onPageCreated={(created) =>
            router.push(`/dashboard/pages/${created.id}`)} />
        </div>
      )}

      {tab === "analytics" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-slate-600">
              {analyticsLoading ? "Refreshing counts…"
                : liveAnalytics ? "Counts refreshed just now."
                : "Showing counts from when this editor opened."}
            </p>
            <button onClick={() => void refreshAnalytics()} disabled={analyticsLoading}
              className="rounded-full border border-[#e7dfd0] bg-white px-3 py-1.5 text-sm font-medium disabled:opacity-50">
              ↻ Refresh</button>
          </div>
          {!published && (
            <p className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              This page is <b>not published yet</b>, so Page views stay at 0 — views only
              count visits to the public link after you Publish. Draft preview and this
              editor never count as views.</p>
          )}
          {published && views === 0 && (
            <p className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              Published, but no public visits counted yet. Share the public link
              (<span className="font-semibold break-all">yourbizzapp.vercel.app{publicUrl}</span>)
              — opening it counts one view; draft preview does not.</p>
          )}
          {liveAnalytics && !liveAnalytics.viewsAvailable && (
            <p className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              View counting is not set up in the database yet — apply migration
              20261218190000_pages_pro.sql in Supabase, then refresh.</p>
          )}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {[[`${views.toLocaleString("en-IN")}`, "Page views (public visits)"],
              [`${enquiries.toLocaleString("en-IN")}`, "Enquiries → CRM leads"],
              [`${orders.toLocaleString("en-IN")}`, "Orders from this page"],
              [`${conversion}%`, "View → enquiry conversion"]].map(([v, label]) => (
              <div key={label} className="rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] p-6 text-center">
                <p className="text-3xl font-bold text-emerald-950">{v}</p>
                <p className="mt-1 text-sm text-slate-500">{label}</p>
              </div>
            ))}
          </div>
          <p className="text-xs text-slate-500">
            Views count public visits to the published page only — editor, draft preview,
            owner QA checks, bots and link prefetches are excluded. Enquiries are CRM leads
            attributed to this page; orders are completed order submissions from this page
            {liveAnalytics && !liveAnalytics.ordersAvailable
              ? " (order counting needs migration 20261219200000_page_flows.sql)" : ""}.
            {views > 0 && enquiries === 0 ? " Tip: add a WhatsApp button and move the enquiry form higher — ask Urbis to “improve layout”." : ""}
          </p>
        </div>
      )}

      {tab === "build" && (
        <div className="grid items-start gap-3 lg:grid-cols-[288px_minmax(0,1fr)] xl:grid-cols-[288px_minmax(0,1fr)_288px]">
          <aside className="space-y-4 rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] p-4 xl:sticky xl:top-4 xl:max-h-[calc(100dvh-2rem)] xl:overflow-y-auto">
            <PageBuilderChat
              turns={chatTurns}
              syncNote={chatSync === "server"
                ? "History saved with this page — it survives reload."
                : chatSync === "loading" ? "Loading conversation…"
                : "History saved on this device (server sync unavailable)."}
              targetLabel={selected
                ? `Editing: ${LABELS[selected.type]} section — click empty canvas for the whole page.`
                : "Editing the whole page — click a section to target it."}
              suggestions={[
                { label: "Improve copy", run: () => applyTransform(
                    improveCopy(blocks, selectedId ?? undefined),
                    selected ? `Improved ${LABELS[selected.type]} copy` : "Improved page copy",
                    "Improve copy") },
                { label: "Improve layout", run: () => applyTransform(
                    improveLayout(blocks, selectedId ?? undefined),
                    selected ? `Improved ${LABELS[selected.type]} layout` : "Improved page layout",
                    "Improve layout") },
                ...missing.slice(0, 3).map((t) => ({
                  label: `Add ${LABELS[t]}`,
                  run: () => applyTransform(addSection(blocks, t, selectedId ?? undefined),
                    `Added ${LABELS[t]} section`, `Add ${LABELS[t]}`),
                })),
              ]}
              pendingSummary={pendingAi?.summary ?? null}
              choices={chatChoices}
              suggestionChips={chatChips}
              onChoice={runChatChoice}
              onSuggestionChip={runChatChip}
              onSend={runAiPrompt}
              onSuggestion={(run) => run()}
              onConfirmPending={() => { if (pendingAi) applyTransform(pendingAi, "Applied Urbis change"); }}
              onCancelPending={() => {
                setPendingAi(null);
                setChatChips([]);
                appendTurns([turn("assistant", "Cancelled — nothing changed.")]);
              }}
            />
            <div>
              <p className="text-sm font-bold text-slate-900">Sections</p>
              <div className="mt-2 space-y-1">
                {blocks.map((b, i) => (
                  <div key={b.id} onClick={() => selectSection(b.id)}
                    draggable
                    onDragStart={(e) => { setDragId(b.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", b.id); }}
                    onDragEnd={() => { setDragId(null); setDropTarget(null); }}
                    {...dragOverProps(b.id)}
                    style={dropShadow(b.id)}
                    title="Drag to reorder"
                    className={`flex cursor-grab items-center gap-1 rounded-xl px-2 py-1.5 text-sm active:cursor-grabbing ${selectedId === b.id ? "bg-emerald-900 font-semibold text-yellow-200" : "hover:bg-[#faf6ec]"} ${b.hidden ? "opacity-50" : ""} ${dragId === b.id ? "opacity-50" : ""}`}>
                    <span aria-hidden className="shrink-0 opacity-60">⠿</span>
                    <span className="min-w-0 flex-1 truncate">{LABELS[b.type] ?? b.type}
                      {b.heading ? <span className="opacity-70"> · {str(b.heading).slice(0, 24)}</span> : null}</span>
                    <button aria-label="Move up" className="px-1" onClick={(e) => { e.stopPropagation(); move(i, -1); }}>↑</button>
                    <button aria-label="Move down" className="px-1" onClick={(e) => { e.stopPropagation(); move(i, 1); }}>↓</button>
                    <button aria-label={b.hidden ? "Show" : "Hide"} className="px-1"
                      onClick={(e) => { e.stopPropagation(); patchRecord(b.id, { hidden: !b.hidden }); }}><Icon name={b.hidden ? "eye" : "eyeOff"} className="h-4 w-4" /></button>
                  </div>
                ))}
                {!blocks.length && <p className="text-sm text-slate-500">No sections yet.</p>}
              </div>
              <div className="mt-4 border-t border-[#e7dfd0] pt-4">
                {blockPalette()}
              </div>
            </div>
          </aside>

          <div ref={canvasWrapRef} className="min-w-0 overflow-x-auto rounded-3xl bg-[#efe9da] p-3">
            <p className="mb-2 text-center text-xs font-medium text-slate-500">
              {DEVICE_LABEL[device]}{fitScale < 1 ? ` · scaled ${Math.round(fitScale * 100)}% to fit` : ""}
              {" "}· click a section to select it, click text to edit inline, drag ⠿ to reorder
            </p>
            <div data-canvas-device={device} className="mx-auto transition-[width] duration-300"
              style={{ width: DEVICE_WIDTH[device], zoom: fitScale }}>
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
                {(d.brandName || title) && (() => {
                  // One deduped menu (site pages + section anchors):
                  // duplicates wasted header width and pushed items
                  // like "Location & hours" off the clipped edge.
                  const seen = new Set<string>();
                  const items = [
                    ...navRows().map((r) => ({ label: r.label, current: r.slug === page.slug })),
                    ...autoSectionNav(blocks).map((n) => ({ label: n.label, current: false })),
                  ].filter((n) => {
                    const key = n.label.trim().toLowerCase();
                    if (!key || seen.has(key)) return false;
                    seen.add(key); return true;
                  });
                  const itemCls = (current: boolean) =>
                    `whitespace-nowrap ${current ? "font-bold underline underline-offset-4" : ""}`;
                  return (
                  <div className={`flex flex-wrap items-center gap-x-3 gap-y-2 pt-5 ${canvasPad}`}>
                    {/* Brand never truncates/clips (ram: "srii" -> "s..."):
                        shrink-0 + wrap; nav wraps/scrolls, menu button on
                        tablet/mobile, before the brand loses a letter. */}
                    <span className="max-w-full shrink-0 font-bold leading-tight break-words [overflow-wrap:anywhere]" style={{ fontFamily: d.headingFont }}>{d.brandName || title}</span>
                    {device === "desktop" && items.length > 0 && (
                      // Wraps to a second row instead of clipping:
                      // nav is shrinkable (min-w-0, flex-1) and every
                      // item wraps whole (whitespace-nowrap per item).
                      <nav aria-label="Site pages"
                        className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-x-4 gap-y-1 text-sm font-medium"
                        style={{ color: d.muted }}>
                        {items.map((n) => (
                          <span key={n.label} className={itemCls(n.current)}>{n.label}</span>
                        ))}
                      </nav>)}
                    {device !== "desktop" && items.length > 0 && (
                      <button type="button" aria-expanded={navOpen} aria-label="Site menu"
                        onClick={(e) => { e.stopPropagation(); setNavOpen((v) => !v); }}
                        className="ml-auto shrink-0 rounded-full border border-black/10 px-3 py-1.5 text-sm font-semibold">
                        <span className="inline-flex items-center gap-1.5"><Icon name={navOpen ? "x" : "menu"} className="h-4 w-4" />{navOpen ? "Close" : "Menu"}</span></button>)}
                    <span className="max-w-full shrink-0 px-4 py-2 text-center text-sm font-semibold leading-tight break-words"
                      style={{ background: d.button, color: d.buttonText, borderRadius: d.radius }}>
                      {str(blocks.find((b) => b.type === "hero")?.cta) || "Enquire"}</span>
                    {device !== "desktop" && navOpen && items.length > 0 && (
                      <nav aria-label="Site pages"
                        className="flex w-full flex-wrap gap-x-4 gap-y-2 border-t border-black/10 pt-3 text-sm font-medium"
                        style={{ color: d.muted }}>
                        {items.map((n) => (
                          <span key={n.label} className={itemCls(n.current)}>{n.label}</span>
                        ))}
                      </nav>)}
                  </div>
                  );
                })()}
                <div className={`space-y-8 py-8 ${canvasPad}`}>
                  {blocks.map(canvasBlock)}
                  {!blocks.length && (
                    <div className="rounded-3xl bg-white/95 p-5 text-left shadow-sm ring-1 ring-black/5">
                      <p className="text-sm font-semibold" style={{ color: d.muted }}>
                        Blank page — add your first section below, or ask Urbis on the left.</p>
                      <div className="mt-4">{blockPalette("Start your blank page")}</div>
                    </div>)}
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

      {toast && (
        <div role="status" className="fixed right-4 bottom-4 z-50 w-[min(92vw,380px)] rounded-2xl bg-emerald-950 p-4 text-yellow-50 shadow-2xl">
          <p className="text-sm font-bold">{toast.title} ✓</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs opacity-90">
            {toast.lines.map((l) => <li key={l}>{l}</li>)}
          </ul>
          <div className="mt-3 flex gap-2">
            <button onClick={() => { undo(); setToast(null); setMsg("Undone — draft autosaves."); }}
              className="inline-flex items-center gap-1 rounded-lg bg-yellow-300 px-3 py-1.5 text-xs font-bold text-emerald-950"><Icon name="undo" className="h-3.5 w-3.5" />Undo</button>
            <button onClick={() => setToast(null)}
              className="rounded-lg border border-yellow-50/40 px-3 py-1.5 text-xs font-medium">Keep</button>
          </div>
        </div>
      )}

      {previewOpen && (
        <div role="dialog" aria-label="Page preview"
          className="fixed inset-0 z-50 flex flex-col bg-black/75 p-3 sm:p-5"
          onClick={(e) => { if (e.target === e.currentTarget) setPreviewOpen(false); }}>
          <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-2 pb-3">
            <p className="inline-flex items-center gap-1.5 text-sm font-bold text-white"><Icon name="eye" className="h-4 w-4" />Draft preview — {title}</p>
            <span className="flex-1" />
            {([["desktop", "Desktop"], ["tablet", "Tablet 768"], ["mobile", "Mobile 390"]] as const).map(([k, label]) => (
              <button key={k} onClick={() => setPreviewDevice(k)} aria-pressed={previewDevice === k}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm ${previewDevice === k ? "bg-yellow-300 font-semibold text-emerald-950" : "bg-white/15 text-white"}`}>
                <Icon name={k} className="h-4 w-4" />{label}</button>
            ))}
            <a href={`/dashboard/pages/${page.id}/preview`} target="_blank" rel="noreferrer"
              className="rounded-full bg-white/15 px-3 py-1.5 text-sm text-white">Open full ↗</a>
            <button onClick={() => setPreviewOpen(false)} aria-label="Close preview"
              className="inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-sm font-semibold"><Icon name="x" className="h-4 w-4" />Close</button>
          </div>
          <div className="mx-auto w-full flex-1 overflow-auto">
            <iframe key={previewKey} title="Draft page preview" data-preview-device={previewDevice}
              src={`/dashboard/pages/${page.id}/preview`}
              className="mx-auto block h-full rounded-2xl bg-white shadow-2xl transition-[width] duration-300"
              style={{ width: PREVIEW_WIDTH[previewDevice], maxWidth: "100%", minHeight: "70dvh" }} />
          </div>
          <p className="pt-2 text-center text-xs text-white/70">
            {DEVICE_LABEL[previewDevice]} · private draft — publish to make it public. Esc closes.
          </p>
        </div>
      )}
    </div>
  );
}
