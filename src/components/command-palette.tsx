"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

interface Result { label: string; kind: string; href: string }

const ACTIONS: Result[] = [
  { label: "New lead", kind: "Action", href: "/dashboard/leads/new" },
  { label: "Go-live setup", kind: "Action", href: "/dashboard/setup" },
  { label: "Approvals", kind: "Action", href: "/dashboard/approvals" },
  { label: "Calendar", kind: "Action", href: "/dashboard/calendar" },
  { label: "Templates gallery", kind: "Action", href: "/dashboard/templates" },
  { label: "Import / Export", kind: "Action", href: "/dashboard/import" },
  { label: "Billing", kind: "Action", href: "/dashboard/billing" },
  { label: "Settings", kind: "Action", href: "/dashboard/settings" },
];

/** Ctrl/Cmd+K command palette: jump to any record or action. */
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Result[]>(ACTIONS);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      }
      if (e.key === "Escape") setOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (open) {
      setQuery("");
      try {
        const recents = JSON.parse(localStorage.getItem("yourbizz_recents") ?? "[]") as Result[];
        setResults([...recents.slice(0, 5), ...ACTIONS]);
      } catch {
        setResults(ACTIONS);
      }
      setActive(0);
      setTimeout(() => inputRef.current?.focus(), 30);
    }
  }, [open ]);

  const search = useCallback(async (q: string) => {
    setQuery(q);
    setActive(0);
    if (q.trim().length < 2) {
      setResults(ACTIONS.filter((a) => a.label.toLowerCase().includes(q.toLowerCase())));
      return;
    }
    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
      const json = (await res.json()) as { results?: Result[] };
      const actions = ACTIONS.filter((a) => a.label.toLowerCase().includes(q.toLowerCase()));
      setResults([{ label: `✦ Ask Urbis AI: “${q}”`, kind: "Urbis", href: `urbis:${q}` }, ...(json.results ?? []), ...actions]);
    } catch {
      setResults(ACTIONS);
    }
  }, []);

  function go(result: Result | undefined) {
    if (!result) return;
    try {
      const recents = JSON.parse(localStorage.getItem("yourbizz_recents") ?? "[]") as Result[];
      const next = [result, ...recents.filter((r) => r.href !== result.href)].slice(0, 8);
      localStorage.setItem("yourbizz_recents", JSON.stringify(next));
    } catch { /* recents are best-effort */ }
    setOpen(false);
    if (result.href.startsWith("urbis:")) {
      window.dispatchEvent(new CustomEvent("urbis:open"));
      router.push(`/dashboard/ai?q=${encodeURIComponent(result.href.slice(6))}`);
      return;
    }
    router.push(result.href);
  }

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/50 px-4 pt-[12vh]"
      onClick={() => setOpen(false)}
      role="dialog"
      aria-label="Command palette"
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-2xl bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, results.length - 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
            if (e.key === "Enter") go(results[active]);
          }}
          placeholder="Search leads, contacts, deals, invoices… or type an action"
          className="w-full border-b border-slate-100 px-5 py-4 text-sm outline-none"
        />
        <ul className="max-h-80 overflow-y-auto py-2">
          {results.length === 0 && (
            <li className="px-5 py-3 text-sm text-slate-400">No matches.</li>
          )}
          {results.map((r, i) => (
            <li key={`${r.href}-${i}`}>
              <button
                type="button"
                onMouseEnter={() => setActive(i)}
                onClick={() => go(r)}
                className={`flex w-full items-center justify-between gap-3 px-5 py-2.5 text-left text-sm ${i === active ? "bg-indigo-50" : ""}`}
              >
                <span className="truncate font-medium text-slate-800">{r.label}</span>
                <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-500">{r.kind}</span>
              </button>
            </li>
          ))}
        </ul>
        <p className="border-t border-slate-100 px-5 py-2.5 text-[11px] text-slate-400">
          ↑↓ navigate · Enter open · Esc close · Ctrl+K anywhere
        </p>
      </div>
    </div>
  );
}
