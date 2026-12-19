"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { previewUrbis, executeUrbis, undoUrbis, urbisChips, type UrbisPreview, type UrbisResult } from "@/app/dashboard/urbis-actions";
import type { UrbisChip } from "@/lib/urbis/suggestions";
import { guidedQuestions, type GuidedAnswers } from "@/lib/urbis/generate";
import { AutoGrowTextarea } from "@/components/auto-grow-textarea";

export function UrbisOrb({ size = 40 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden className="shrink-0 drop-shadow">
      <defs>
        <radialGradient id="urbis-g" cx="32%" cy="28%" r="80%">
          <stop offset="0%" stopColor="#FFE9A3" /><stop offset="45%" stopColor="#FFD964" />
          <stop offset="78%" stopColor="#2E7D4F" /><stop offset="100%" stopColor="#14532D" />
        </radialGradient>
      </defs>
      <circle cx="24" cy="24" r="21" fill="url(#urbis-g)" />
      <path d="M24 13l2.2 6.8L33 22l-6.8 2.2L24 31l-2.2-6.8L15 22l6.8-2.2z" fill="#FFFDF7" />
      <circle cx="34" cy="14" r="2" fill="#FFFDF7" opacity=".9" />
    </svg>
  );
}

type Phase = "idle" | "thinking" | "card" | "done";

export function UrbisPanel({ compact = false, initial = "", autoAsk = false, examples }: {
  compact?: boolean;
  initial?: string;
  /** Ask the initial prompt immediately (hand-off from another surface,
   * e.g. a form/ticket prompt typed into the Pages creator). */
  autoAsk?: boolean;
  /**
   * Suggestion chips generated from this workspace's data. When omitted
   * (e.g. the floating panel), the panel fetches them itself via the
   * urbisChips() server action. Plain strings are treated as both the
   * chip label and its prompt.
   */
  examples?: (UrbisChip | string)[];
}) {
  const [prompt, setPrompt] = useState(initial);
  const [fetchedChips, setFetchedChips] = useState<UrbisChip[] | null>(null);
  const chips: UrbisChip[] = examples
    ? examples.map((e) => (typeof e === "string" ? { label: e, prompt: e } : e))
    : fetchedChips ?? [];
  const showChips = true;

  useEffect(() => {
    if (examples !== undefined) return;
    let cancelled = false;
    urbisChips()
      .then((c) => { if (!cancelled) setFetchedChips(c); })
      .catch(() => { if (!cancelled) setFetchedChips([]); });
    return () => { cancelled = true; };
  }, [examples]);
  const [phase, setPhase] = useState<Phase>("idle");
  const [preview, setPreview] = useState<UrbisPreview | null>(null);
  const [edited, setEdited] = useState<Record<string, string>>({});
  const [targetId, setTargetId] = useState<string | undefined>();
  const [result, setResult] = useState<UrbisResult | null>(null);
  const [listening, setListening] = useState(false);
  const [guided, setGuided] = useState<GuidedAnswers>({});
  // The ORIGINAL prompt as typed — Confirm must execute this, never a
  // truncated/parsed echo of it (long briefs lost their tail).
  const [askedPrompt, setAskedPrompt] = useState("");
  const router = useRouter();
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const autoAsked = useRef(false);
  useEffect(() => {
    if (autoAsk && initial.trim() && !autoAsked.current) {
      autoAsked.current = true;
      void ask(initial);
    }
  }, [autoAsk, initial]);

  async function ask(p: string) {
    if (!p.trim()) return;
    setPhase("thinking"); setResult(null); setPreview(null); setTargetId(undefined); setGuided({});
    setAskedPrompt(p);
    const pv = await previewUrbis(p);
    setPreview(pv);
    const ed: Record<string, string> = {};
    for (const [k, v] of Object.entries(pv.parsed.fields)) if (v != null) ed[k] = String(v);
    setEdited(ed);
    if (pv.matches?.length === 1) setTargetId(pv.matches[0].id);
    setPhase(pv.answer ? "done" : "card");
  }
  async function confirm() {
    if (!preview) return;
    // Phase 6 tool flow: after picking a record, first fetch the exact
    // approval-bound preview; Confirm then executes that proposal id.
    if (preview.toolPending && !preview.toolRunId) {
      if (!targetId) return;
      setPhase("thinking");
      const pv = await previewUrbis(askedPrompt || preview.parsed.prompt, targetId);
      setPreview(pv);
      setPhase(pv.answer ? "done" : "card");
      return;
    }
    setPhase("thinking");
    const r = await executeUrbis(
      askedPrompt || preview.parsed.prompt, edited, targetId, guided, preview.toolRunId);
    setResult(r); setPhase("done");
    if (!r.ok) return;
    // Create -> canvas: a freshly generated page/form opens straight in
    // its builder instead of leaving the user to hunt for the link.
    const generated = preview.parsed.kind === "generate" &&
      (preview.parsed.entity === "page" || preview.parsed.entity === "form");
    let dest = generated
      ? r.href ?? r.links?.find((l) => /^\/dashboard\/(pages|forms)\//.test(l.href))?.href
      : undefined;
    if (dest) {
      // Land in the canvas with a "Draft created" banner, and keep
      // Undo reachable there (the panel unmounts on navigation).
      const sep = dest.includes("?") ? "&" : "?";
      dest = `${dest}${sep}created=1${r.actionId ? `&undo=${encodeURIComponent(r.actionId)}` : ""}`;
      router.push(dest);
    }
    else router.refresh();
  }
  function voice() {
    const w = window as unknown as { webkitSpeechRecognition?: new () => {
      lang: string; onresult: (e: { results: { [i: number]: { [j: number]: { transcript: string } } } }) => void;
      onend: () => void; start: () => void;
    }; SpeechRecognition?: never };
    const SR = w.webkitSpeechRecognition;
    if (!SR) { alert("Voice input is not supported in this browser — please type."); return; }
    const rec = new SR(); rec.lang = "en-IN"; setListening(true);
    rec.onresult = (e) => { const t = e.results[0][0].transcript; setPrompt(t); void ask(t); };
    rec.onend = () => setListening(false);
    rec.start();
  }
  const p = preview?.parsed;
  const isDelete = p?.kind === "delete";
  return (
    <div className={compact ? "" : "rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] p-4 shadow-sm sm:p-5"}>
      <div className="flex items-center gap-3">
        <UrbisOrb size={compact ? 34 : 44} />
        <div className="min-w-0 flex-1">
          {!compact && <p className="font-semibold text-slate-900">Quick ask</p>}
          <p className="text-xs text-slate-500">{compact ? "Your own AI — it confirms before changing anything." : "Ask Urbis AI — one-off questions and actions, confirmed by you first. For a saved build with history & versions, start a build project below."}</p>
        </div>
      </div>
      <div className="mt-3 flex items-start gap-2">
        <AutoGrowTextarea ref={inputRef} value={prompt} ariaLabel="Quick ask — Ask Urbis AI"
          onChange={setPrompt}
          onEnter={() => void ask(prompt)}
          placeholder="Ask Urbis — e.g. show overdue invoices, or paste a long brief… (Enter to ask, Shift+Enter for a new line)"
          className="rounded-2xl border border-[#e7dfd0] bg-white px-4 py-3 text-sm outline-none focus:border-emerald-700 focus:ring-2 focus:ring-yellow-300" />
        <button onClick={voice} title="Voice input" aria-label="Voice input"
          className={`rounded-2xl border px-3 text-lg ${listening ? "animate-pulse border-red-300 bg-red-50" : "border-[#e7dfd0] bg-white"}`}>🎙</button>
        <button onClick={() => void ask(prompt)} disabled={phase === "thinking"}
          className="rounded-2xl bg-emerald-900 px-4 py-3 text-sm font-semibold text-yellow-200 disabled:opacity-50">
          {phase === "thinking" ? "Thinking…" : "Ask"}
        </button>
      </div>
      {showChips && phase === "idle" && chips.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {chips.map((chip) => (
            <button key={chip.prompt} onClick={() => { setPrompt(chip.prompt); void ask(chip.prompt); }}
              className="rounded-full border border-[#e7dfd0] bg-[#faf6ec] px-3 py-1.5 text-xs text-slate-700 hover:border-emerald-700">{chip.label}</button>
          ))}
        </div>
      )}
      {showChips && phase === "idle" && examples === undefined && fetchedChips === null && (
        <p className="mt-3 text-xs text-slate-400">Loading suggestions from your workspace…</p>
      )}
      {phase === "thinking" && (
        <div role="status" aria-live="polite" className="mt-4 flex items-center gap-2 text-sm text-slate-500">
          <span className="flex gap-1">{[0,1,2].map(i=>(
            <span key={i} className="h-2 w-2 animate-bounce rounded-full bg-emerald-800" style={{animationDelay:`${i*0.15}s`}}/>))}
          </span> Urbis is understanding…
        </div>
      )}
      {preview && phase !== "thinking" && (
        <div aria-live="polite" className={`mt-4 rounded-2xl border p-4 ${isDelete ? "border-red-300 bg-red-50" : "border-emerald-200 bg-emerald-50/60"}`}>
          {preview.answer ? (
            <>
              <p className="text-sm font-medium text-slate-900">{preview.answer}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {(preview.answerLinks ?? []).map((l) => (
                  <Link key={l.label + l.href} href={l.href} className="rounded-full bg-white px-3 py-1 text-xs font-medium text-emerald-900 ring-1 ring-emerald-200">{l.label} →</Link>
                ))}
              </div>
            </>
          ) : p?.kind === "clarify" ? (
            <>
              <p className="text-sm font-medium text-slate-900">{p.clarify?.question}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {(p.clarify?.options ?? []).map((o) => (
                  <button key={o} onClick={() => { setPrompt(o); void ask(o); }}
                    className="rounded-full bg-white px-3 py-1.5 text-xs font-medium ring-1 ring-emerald-200">{o}</button>
                ))}
              </div>
            </>
          ) : (
            <>
              <p className="text-sm font-semibold text-slate-900">
                {isDelete ? "⚠ " : "✦ "}{p?.summary}
              </p>
              {preview.plan && <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-700">
                {preview.plan.map((s) => <li key={s}>{s}</li>)}</ul>}
              {preview.answerLinks && preview.answerLinks.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {preview.answerLinks.map((l) => (
                    <Link key={l.label + l.href} href={l.href} className="rounded-full bg-white px-3 py-1 text-xs font-medium text-emerald-900 ring-1 ring-emerald-200">{l.label} →</Link>
                  ))}
                </div>
              )}
              {p?.kind === "generate" && p?.entity === "page" && !result && guidedQuestions(p.prompt).length > 0 && (
                <div className="mt-3 space-y-3 rounded-2xl bg-white/70 p-3 ring-1 ring-emerald-100">
                  <p className="text-xs font-bold text-slate-700">A little direction first — optional, or just Confirm to skip</p>
                  {guidedQuestions(p.prompt).map((q) => (
                    <div key={q.id}>
                      <p className="text-xs font-semibold text-slate-600">{q.question}</p>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {q.options.map((o) => (
                          <button key={o.value} aria-pressed={guided[q.id as keyof GuidedAnswers] === o.value}
                            onClick={() => setGuided({ ...guided, [q.id]: o.value })}
                            className={`rounded-full px-2.5 py-1 text-xs font-medium ${guided[q.id as keyof GuidedAnswers] === o.value ? "bg-emerald-900 text-yellow-200" : "border border-slate-300 bg-white"}`}>
                            {o.label}{o.recommended ? " ★" : ""}</button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {preview.error && <p role="alert" className="mt-2 text-sm text-red-700">{preview.error}</p>}
              {preview.warning && <p className="mt-2 rounded-xl bg-amber-100 px-3 py-2 text-sm font-medium text-amber-900">⚠ {preview.warning}</p>}
              {preview.matches && preview.matches.length > 0 && (
                <div className="mt-3 space-y-1">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{preview.matches.length > 1 ? `Which ${p?.entity ?? "record"} exactly?` : "Matching record"}</p>
                  {preview.matches.map((m) => (
                    <label key={m.id} className="flex cursor-pointer items-center gap-2 rounded-xl bg-white px-3 py-2 text-sm ring-1 ring-slate-200">
                      <input type="radio" name="urbis-target" checked={targetId === m.id} onChange={() => setTargetId(m.id)} />
                      <span className="min-w-0"><span className="font-medium">{m.label}</span>
                        {m.detail && <span className="block truncate text-xs text-slate-500">{m.detail}</span>}</span>
                    </label>
                  ))}
                </div>
              )}
              {p && Object.keys(edited).length > 0 && (
                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {Object.entries(edited).map(([k, v]) => (
                    <label key={k} className="text-xs font-medium capitalize text-slate-600">{k}
                      <input value={v} onChange={(e) => setEdited({ ...edited, [k]: e.target.value })}
                        className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm normal-case" />
                    </label>
                  ))}
                </div>
              )}
              {!result && (
                <div className="mt-4 flex flex-wrap gap-2">
                  <button onClick={() => void confirm()} disabled={!!preview.error || ((p?.kind === "update" || isDelete || preview.toolPending) && !targetId && !preview.toolRunId)}
                    className={`rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-40 ${isDelete ? "bg-red-700 text-white" : "bg-emerald-900 text-yellow-200"}`}>
                    {isDelete ? "Yes, delete" : preview.toolPending && !preview.toolRunId ? "Preview exact action" : "Confirm"}
                  </button>
                  <button onClick={() => { setPreview(null); setPhase("idle"); inputRef.current?.focus(); }}
                    className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium">Cancel</button>
                  <span className="self-center text-xs text-slate-500">{preview.toolRunId
                    ? "This exact preview is what will run — cancel and re-ask to change it."
                    : "Edit any field above before confirming — Urbis learns your corrections."}</span>
                </div>
              )}
            </>
          )}
          {result && (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              <span role="status" className={result.ok ? "font-medium text-emerald-900" : "font-medium text-red-700"}>
                {result.ok ? "✓ " : "✕ "}{result.message}</span>
              {result.ok && (result.links?.length
                ? result.links.map((l) => (
                    <Link key={l.label + l.href} href={l.href} className="font-semibold text-emerald-800 underline">{l.label} →</Link>
                  ))
                : result.href && <Link href={result.href} className="font-semibold text-emerald-800 underline">Open →</Link>)}
              {result.actionId && result.ok && (
                <button onClick={async () => { const u = await undoUrbis(result.actionId!); setResult(u); router.refresh(); }}
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-medium">Undo</button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function UrbisFloating() {
  const [open, setOpen] = useState(false);
  const [handoff, setHandoff] = useState("");
  useEffect(() => {
    // Any surface can hand a prompt to the universal panel:
    // window.dispatchEvent(new CustomEvent("urbis:open", { detail: { prompt } }))
    const onAsk = (e: Event) => {
      const prompt = (e as CustomEvent<{ prompt?: string }>).detail?.prompt ?? "";
      setHandoff(prompt);
      setOpen(true);
    };
    window.addEventListener("urbis:open", onAsk);
    return () => window.removeEventListener("urbis:open", onAsk);
  }, []);
  return (
    <>
      <button onClick={() => setOpen((v) => !v)} aria-label="Ask Urbis AI" aria-expanded={open}
        className="fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-full bg-emerald-900 py-2 pl-2 pr-4 text-sm font-semibold text-yellow-200 shadow-xl transition hover:scale-105">
        <UrbisOrb size={30} /> Ask Urbis
      </button>
      {open && (
        <div className="fixed inset-x-3 bottom-20 z-50 mx-auto max-w-xl sm:inset-x-auto sm:right-5 sm:w-[34rem]">
          <div className="max-h-[75dvh] overflow-y-auto rounded-3xl shadow-2xl">
            <UrbisPanel key={handoff} initial={handoff} autoAsk={!!handoff} />
          </div>
        </div>
      )}
    </>
  );
}
