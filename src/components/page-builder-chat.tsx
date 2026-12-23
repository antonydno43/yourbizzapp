"use client";

/**
 * Urbis chat panel for the Pages canvas editor (left of the canvas).
 * Presentational: PageBuilder owns the conversation state, persistence
 * (builder_messages via editor-actions, localStorage fallback) and the
 * apply/undo logic. A pending free-text transform renders its confirm
 * card inline under the Urbis turn that proposed it.
 */
import { useEffect, useRef, useState } from "react";
import type { PageChatTurn } from "@/app/dashboard/pages/editor-actions";
import type { EditChoice, EditSuggestion } from "@/lib/urbis/page-ai";

export type { PageChatTurn };

export function PageBuilderChat({
  turns, syncNote, targetLabel, suggestions, pendingSummary,
  choices, suggestionChips,
  onSend, onSuggestion, onConfirmPending, onCancelPending,
  onChoice, onSuggestionChip,
}: {
  turns: PageChatTurn[];
  /** Where history is stored right now, shown under the header. */
  syncNote: string;
  targetLabel: string;
  suggestions: { label: string; run: () => void }[];
  /** Diff summary of the unconfirmed transform, if any. */
  pendingSummary: string[] | null;
  /** Did-you-mean picks for an ambiguous/unmatched section name. */
  choices?: EditChoice[];
  /** Style/next-step suggestion chips from the last Urbis reply. */
  suggestionChips?: EditSuggestion[];
  onSend: (text: string) => void;
  onSuggestion: (run: () => void) => void;
  onConfirmPending: () => void;
  onCancelPending: () => void;
  onChoice?: (choice: EditChoice) => void;
  onSuggestionChip?: (chip: EditSuggestion) => void;
}) {
  const [draft, setDraft] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns.length, pendingSummary, choices, suggestionChips]);

  const send = () => {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    onSend(text);
  };
  const chip = "rounded-full border border-[#e7dfd0] bg-white px-3 py-1.5 text-xs font-medium hover:border-emerald-700";

  return (
    <div>
      <p className="text-sm font-bold text-slate-900">✦ Urbis AI</p>
      <p className="mt-0.5 text-xs text-slate-500">{targetLabel}</p>
      <p className="mt-0.5 text-[11px] text-slate-400">{syncNote}</p>

      <div ref={scrollRef} aria-label="Urbis conversation history"
        className="mt-2 max-h-80 space-y-2 overflow-y-auto rounded-2xl bg-white/70 p-2 ring-1 ring-[#e7dfd0]">
        {!turns.length && (
          <p className="px-1 py-2 text-xs text-slate-500">
            Ask for a change — “improve copy”, “add FAQ”, “centre this”,
            “change heading to …”. Our conversation is saved with this page.
          </p>
        )}
        {turns.map((t) => (
          <div key={t.clientId || `${t.createdAt}-${t.content.slice(0, 24)}`}
            className={`flex ${t.role === "user" ? "justify-end" : "justify-start"}`}>
            <div className={`max-w-[92%] rounded-2xl px-3 py-2 text-xs leading-relaxed ${
              t.role === "user"
                ? "rounded-br-md bg-emerald-900 text-yellow-50"
                : "rounded-bl-md bg-[#faf6ec] text-slate-800 ring-1 ring-[#e7dfd0]"}`}>
              <p className="whitespace-pre-wrap">{t.content}</p>
              {t.summary && t.summary.length > 0 && (
                <ul className="mt-1 list-disc space-y-0.5 pl-4 opacity-90">
                  {t.summary.map((s) => <li key={s}>{s}</li>)}
                </ul>
              )}
            </div>
          </div>
        ))}
        {pendingSummary && (
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50/80 p-3">
            <p className="text-xs font-bold text-emerald-950">Apply this change?</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-slate-700">
              {pendingSummary.map((s) => <li key={s}>{s}</li>)}
            </ul>
            <div className="mt-2 flex gap-1">
              <button onClick={onConfirmPending}
                className="rounded-lg bg-emerald-900 px-3 py-1.5 text-xs font-semibold text-yellow-200">
                Apply</button>
              <button onClick={onCancelPending}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium">
                Cancel</button>
            </div>
          </div>
        )}
        {!!choices?.length && (
          <div aria-label="Did you mean" className="flex flex-wrap gap-1 px-1">
            {choices.map((c) => (
              <button key={`${c.sectionId ?? ""}-${c.label}`}
                className="rounded-full border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-950 hover:border-amber-600"
                onClick={() => onChoice?.(c)}>
                {c.label}{c.hint ? <span className="opacity-60"> · {c.hint}</span> : null}
              </button>
            ))}
          </div>
        )}
        {!!suggestionChips?.length && (
          <div aria-label="Suggestions" className="flex flex-wrap gap-1 px-1">
            {suggestionChips.map((s) => (
              <button key={s.label} className={chip}
                onClick={() => onSuggestionChip?.(s)}>
                ✦ {s.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="mt-2 flex gap-1">
        <input aria-label="Ask Urbis for a change"
          className="w-full flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
          placeholder="Ask for a change, a new section…"
          value={draft} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") send(); }} />
        <button onClick={send}
          className="rounded-lg bg-emerald-900 px-3 text-sm font-semibold text-yellow-200">Ask</button>
      </div>
      <div className="mt-2 flex flex-wrap gap-1">
        {suggestions.map((s) => (
          <button key={s.label} className={chip} onClick={() => onSuggestion(s.run)}>{s.label}</button>
        ))}
      </div>
    </div>
  );
}
