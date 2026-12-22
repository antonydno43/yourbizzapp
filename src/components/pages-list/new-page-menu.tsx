"use client";

/**
 * "+ New page" menu — replaces the old confusing bare "New page title"
 * box. Clear ways to start: Add page to website (About/Menu/Contact
 * sibling page with its own address, auto-added to the site menu),
 * Blank page, From template, Ask Urbis. A name that already exists
 * prompts (numbered / dated / exact) instead of silently duplicating.
 */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  addSitePage, type AddSitePageResult, type DuplicateNameMode,
  type SitePageType,
} from "@/app/dashboard/pages/actions";

export function NewPageMenu({ blankAction }: {
  blankAction: (formData: FormData) => Promise<void>;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [blank, setBlank] = useState(false);
  const [pageType, setPageType] = useState<SitePageType>("standard");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<AddSitePageResult | null>(null);
  const [error, setError] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) { setOpen(false); setBlank(false); }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); setBlank(false); }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => { if (blank) titleRef.current?.focus(); }, [blank]);

  async function create(extra?: {
    duplicateNameMode?: DuplicateNameMode; slugOverride?: string;
  }) {
    const typed = title.trim();
    // Untitled blank page keeps the original one-click form action.
    if (!typed && pageType === "blank" && !extra) {
      const fd = new FormData();
      setBusy(true);
      try { await blankAction(fd); } finally { setBusy(false); }
      return;
    }
    if (!typed) { setError("Give the page a name first — e.g. About us."); return; }
    if (busy) return;
    setBusy(true); setError("");
    try {
      const r = await addSitePage({
        title: typed, pageType, slug: extra?.slugOverride,
        duplicateNameMode: extra?.duplicateNameMode,
      });
      if (r.ok && r.id) {
        setOpen(false); setBlank(false); setPending(null); setTitle("");
        router.push(`/dashboard/pages/${r.id}?created=1`);
      } else if (r.needsDuplicateDecision || r.slugTaken) setPending(r);
      else { setPending(null); setError(r.message); }
    } catch (e) {
      setError(`Could not create the page: ${e instanceof Error ? e.message : "network error"}`);
    } finally { setBusy(false); }
  }

  const go = (id: string, focus = false) => {
    setOpen(false); setBlank(false);
    const el = document.getElementById(id);
    el?.scrollIntoView({ behavior: "smooth", block: focus ? "center" : "start" });
    if (focus) window.setTimeout(() => (el as HTMLInputElement | null)?.focus(), 350);
  };

  const item = "flex w-full items-start gap-3 rounded-2xl px-3.5 py-3 text-left transition hover:bg-emerald-50";
  return (
    <div ref={rootRef} className="relative">
      <button type="button" aria-haspopup="menu" aria-expanded={open}
        onClick={() => { setOpen(!open); setBlank(false); }}
        className="rounded-xl bg-emerald-900 px-5 py-2.5 text-sm font-semibold text-yellow-200 shadow-sm">
        + New page <span aria-hidden>{open ? "▴" : "▾"}</span>
      </button>
      {open && (
        <div role="menu" aria-label="New page"
          className="absolute right-0 z-40 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] p-2 shadow-2xl">
          {!blank ? (
            <>
              <button type="button" role="menuitem" className={item}
                onClick={() => { setPageType("standard"); setBlank(true); }}>
                <span aria-hidden className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-900 text-yellow-200">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.6 3.9 5.7 3.9 9S14.5 18.4 12 21c-2.5-2.6-3.9-5.7-3.9-9S9.5 5.6 12 3z" /></svg>
                </span>
                <span>
                  <span className="block text-sm font-semibold text-slate-900">Add page to website</span>
                  <span className="block text-xs text-slate-500">About, Menu, Contact… — its own address, added to your site menu automatically.</span>
                </span>
              </button>
              <button type="button" role="menuitem" className={item}
                onClick={() => { setPageType("blank"); setBlank(true); }}>
                <span aria-hidden className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white text-emerald-900 ring-1 ring-[#e7dfd0]">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M12 8v8M8 12h8" /></svg>
                </span>
                <span>
                  <span className="block text-sm font-semibold text-slate-900">Blank page</span>
                  <span className="block text-xs text-slate-500">Start empty in the canvas and add sections yourself.</span>
                </span>
              </button>
              <button type="button" role="menuitem" className={item} onClick={() => go("page-templates")}>
                <span aria-hidden className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white text-emerald-900 ring-1 ring-[#e7dfd0]">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="8" height="8" rx="1.5" /><rect x="13" y="3" width="8" height="8" rx="1.5" /><rect x="3" y="13" width="8" height="8" rx="1.5" /><rect x="13" y="13" width="8" height="8" rx="1.5" /></svg>
                </span>
                <span>
                  <span className="block text-sm font-semibold text-slate-900">From template</span>
                  <span className="block text-xs text-slate-500">Salon, clinic, shop and more — ready-made sections.</span>
                </span>
              </button>
              <button type="button" role="menuitem" className={item} onClick={() => go("urbis-prompt-input", true)}>
                <span aria-hidden className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-900 text-yellow-200">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l1.8 6.2L20 10l-6.2 1.8L12 18l-1.8-6.2L4 10l6.2-1.8L12 2zM19 15l.9 3.1L23 19l-3.1.9L19 23l-.9-3.1L15 19l3.1-.9L19 15z" /></svg>
                </span>
                <span>
                  <span className="block text-sm font-semibold text-slate-900">Ask Urbis</span>
                  <span className="block text-xs text-slate-500">Describe your business — Urbis builds the page for you.</span>
                </span>
              </button>
            </>
          ) : (
            <div className="p-2">
              <p className="text-sm font-semibold text-slate-900">
                {pageType === "blank" ? "Blank page" : "Add page to website"}</p>
              <p className="mt-0.5 text-xs text-slate-500">
                {pageType === "blank"
                  ? "Give it a title, or leave blank and name it later in the canvas."
                  : "Name it (About us, Our menu, Contact…). It gets its own web address and joins the site menu on your other pages."}
              </p>
              <input ref={titleRef} name="title" value={title}
                onChange={(e) => { setTitle(e.target.value); setPending(null); setError(""); }}
                onKeyDown={(e) => { if (e.key === "Enter") void create(); }}
                placeholder={pageType === "blank"
                  ? "Page title — e.g. Sri Salon (optional)"
                  : "Page name — e.g. About us"}
                className="mt-3 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm focus:border-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-800/20" />
              {pageType !== "blank" && (
                <select value={pageType} aria-label="Page type"
                  onChange={(e) => setPageType(e.target.value as SitePageType)}
                  className="mt-2 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm">
                  <option value="standard">Standard page — hero, about, contact</option>
                  <option value="about">About page</option>
                  <option value="services">Services / menu page</option>
                  <option value="contact">Contact page</option>
                </select>)}
              {title.trim() && (
                <p className="mt-2 text-xs text-slate-500">
                  Address: <span className="font-mono">…/{title.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "page"}</span>
                  {" "}— every page needs its own address; if that one is taken we will say so and suggest a free one.
                </p>)}
              {error && <p role="alert" className="mt-2 text-sm text-red-800">{error}</p>}
              {pending?.needsDuplicateDecision && pending.warning && (
                <div role="alert" className="mt-3 rounded-2xl bg-amber-50 px-3.5 py-3 ring-1 ring-amber-300">
                  <p className="text-sm font-semibold text-amber-900">
                    “{pending.warning.name}” already exists</p>
                  <p className="mt-1 text-sm text-amber-900">{pending.warning.message}</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" disabled={busy}
                      onClick={() => void create({ duplicateNameMode: "numbered" })}
                      className="rounded-xl bg-emerald-900 px-3 py-2 text-sm font-semibold text-yellow-200 disabled:opacity-50">
                      Create as “{pending.warning.suggestions.numbered}”</button>
                    <button type="button" disabled={busy}
                      onClick={() => void create({ duplicateNameMode: "dated" })}
                      className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-medium disabled:opacity-50">
                      Create as “{pending.warning.suggestions.dated}”</button>
                    <button type="button" disabled={busy}
                      onClick={() => void create({ duplicateNameMode: "exact" })}
                      className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-medium disabled:opacity-50">
                      Keep exact same name</button>
                    <button type="button" disabled={busy} onClick={() => setPending(null)}
                      className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-medium disabled:opacity-50">
                      Cancel</button>
                  </div>
                </div>)}
              {pending?.slugTaken && (
                <div role="alert" className="mt-3 rounded-2xl bg-amber-50 px-3.5 py-3 ring-1 ring-amber-300">
                  <p className="text-sm text-amber-900">{pending.message}</p>
                  {pending.suggestedSlug && (
                    <button type="button" disabled={busy}
                      onClick={() => void create({ slugOverride: pending.suggestedSlug })}
                      className="mt-3 rounded-xl bg-emerald-900 px-3 py-2 text-sm font-semibold text-yellow-200 disabled:opacity-50">
                      Use /{pending.suggestedSlug}</button>)}
                </div>)}
              <div className="mt-3 flex items-center gap-2">
                <button type="button" disabled={busy} onClick={() => void create()}
                  className="rounded-xl bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-yellow-200 disabled:opacity-50">
                  {busy ? "Creating…"
                    : pageType === "blank" ? "Create blank page" : "Add page"}</button>
                <button type="button" onClick={() => { setBlank(false); setPending(null); setError(""); }}
                  className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium">← Back</button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
