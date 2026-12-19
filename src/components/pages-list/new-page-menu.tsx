"use client";

/**
 * "+ New page" menu — replaces the old confusing bare "New page title"
 * box. Three clear ways to start: Blank page (empty canvas, optional
 * title), From template (scrolls to the gallery), Ask Urbis (focuses
 * the prompt input above).
 */
import { useEffect, useRef, useState } from "react";

export function NewPageMenu({ blankAction }: {
  blankAction: (formData: FormData) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [blank, setBlank] = useState(false);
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
              <button type="button" role="menuitem" className={item} onClick={() => setBlank(true)}>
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
            <form action={blankAction} className="p-2">
              <p className="text-sm font-semibold text-slate-900">Blank page</p>
              <p className="mt-0.5 text-xs text-slate-500">Give it a title, or leave blank and name it later in the canvas.</p>
              <input ref={titleRef} name="title" placeholder="Page title — e.g. Sri Salon (optional)"
                className="mt-3 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm focus:border-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-800/20" />
              <div className="mt-3 flex items-center gap-2">
                <button className="rounded-xl bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-yellow-200">
                  Create blank page</button>
                <button type="button" onClick={() => setBlank(false)}
                  className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium">← Back</button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
