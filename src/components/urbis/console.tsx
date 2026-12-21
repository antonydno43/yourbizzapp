"use client";

/**
 * Urbis console — the ONE prompt surface on /dashboard/ai: hero, large
 * auto-growing composer, workspace chips, and a conversation thread of
 * confirm / answer / result cards. Same server actions and safety flow as
 * the compact UrbisPanel used elsewhere (preview → confirm card → execute,
 * duplicate picker, guided questions, undo, create→canvas redirect);
 * only the presentation is new. Nothing executes without Confirm.
 */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  previewUrbis,
  executeUrbis,
  undoUrbis,
  type UrbisPreview,
  type UrbisResult,
  type UrbisPendingClarify,
} from "@/app/dashboard/urbis-actions";
import { guidedQuestions, type GuidedAnswers } from "@/lib/urbis/generate";
import { AutoGrowTextarea } from "@/components/auto-grow-textarea";
import { Icon, type IconName } from "@/components/icons";
import { UrbisOrb } from "./orb";
import { urbisDestination, announceUrbisArrival, urbisResultLinks } from "../urbis";
import { UrbisCapabilities } from "./capabilities";

export interface UrbisConsoleChip {
  label: string;
  prompt: string;
  /** Proactive signal from this workspace's data ("Urbis noticed"). */
  noticed?: boolean;
}

type TurnStatus = "thinking" | "card" | "done" | "cancelled" | "error";

interface Turn {
  id: number;
  /** The prompt as typed in this turn (shown in the user bubble). */
  prompt: string;
  /** What Confirm executes: the merged prompt when this turn
   *  answered a clarify question, else the prompt as typed. */
  executePrompt?: string;
  status: TurnStatus;
  preview?: UrbisPreview;
  edited: Record<string, string>;
  targetId?: string;
  guided: GuidedAnswers;
  result?: UrbisResult;
  errorMessage?: string;
  /** True while Confirm is executing (button locks, card stays visible). */
  confirming?: boolean;
  /** Clarify memory carried by this turn's question, if any. */
  pending?: UrbisPendingClarify;
  /** Guided/name change is re-previewing (same seed, re-pinned). */
  refreshing?: boolean;
  /** Re-preview failed: Confirm pauses so it can never build a
   *  different design than the card shows. */
  previewStale?: boolean;
  /** Undo failed: original result stays, retry retries the UNDO —
   *  never re-asks the create (duplicate trap). */
  undoError?: string;
  undoing?: boolean;
}

const PLACEHOLDERS = [
  "Ask Urbis — “Show overdue invoices”…",
  "Create a website for my business with services and prices…",
  "How many hot leads?",
  "Create a form for enquiries…",
  "Or paste a long brief — Urbis reads the whole thing…",
];

const THINKING_LINES = [
  "Reading your words…",
  "Checking your workspace…",
  "Preparing your confirm card…",
];

const KIND_META: Record<string, { icon: IconName; label: string }> = {
  create: { icon: "plus", label: "Create" },
  update: { icon: "edit", label: "Update" },
  delete: { icon: "trash", label: "Delete" },
  generate: { icon: "sparkles", label: "Generate" },
  search: { icon: "search", label: "Search" },
  report: { icon: "reports", label: "Report" },
  clarify: { icon: "cases", label: "One question" },
  unknown: { icon: "ai", label: "Urbis" },
};

let turnSeq = 0;

export function UrbisConsole({
  title,
  orgName,
  initial = "",
  chips,
}: {
  title: string;
  orgName: string;
  initial?: string;
  chips: UrbisConsoleChip[];
}) {
  const [prompt, setPrompt] = useState(initial);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [listening, setListening] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [placeholderIdx, setPlaceholderIdx] = useState(0);
  /** The clarify question Urbis is waiting on, if any: the next
   *  typed message is its answer, not a cold new prompt. */
  const [pendingClarify, setPendingClarify] =
    useState<UrbisPendingClarify | null>(null);
  /** One Confirm at a time across ALL cards (parallel confirms of
   *  two cards would create duplicates). */
  const confirmLock = useRef(false);
  const refreshSeq = useRef<Map<number, number>>(new Map());
  const [thinkingIdx, setThinkingIdx] = useState(0);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const threadEndRef = useRef<HTMLDivElement>(null);
  const router = useRouter();

  const busy = turns.some((t) => t.status === "thinking" || t.confirming);

  // Rotating placeholder examples while the box is empty.
  useEffect(() => {
    if (prompt) return;
    const t = setInterval(
      () => setPlaceholderIdx((i) => (i + 1) % PLACEHOLDERS.length),
      4200,
    );
    return () => clearInterval(t);
  }, [prompt]);

  // Cycling thinking line while Urbis works.
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(
      () => setThinkingIdx((i) => (i + 1) % THINKING_LINES.length),
      1600,
    );
    return () => clearInterval(t);
  }, [busy]);

  // Keep the newest turn in view (not on first load).
  const turnCount = turns.length;
  useEffect(() => {
    if (turnCount === 0) return;
    threadEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [turnCount, busy]);

  function patchTurn(id: number, patch: Partial<Turn>) {
    setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }

  async function ask(
    raw: string,
    opts?: { pending?: UrbisPendingClarify | null },
  ) {
    const p = raw.trim();
    if (!p || busy) return;
    const id = ++turnSeq;
    setNotice(null);
    setTurns((ts) => [
      ...ts,
      { id, prompt: raw, status: "thinking", edited: {}, guided: {} },
    ]);
    setPrompt("");
    try {
      // Carry the pending clarify question (typed reply) or the
      // specific turn's question (option button). Chips pass
      // pending: null — they are fresh asks, never answers.
      const pv = await previewUrbis(raw, undefined, {
        pending: opts && "pending" in opts ? opts.pending : pendingClarify,
      });
      const edited: Record<string, string> = {};
      for (const [k, v] of Object.entries(pv.parsed.fields)) {
        if (v != null) edited[k] = String(v);
      }
      setPendingClarify(pv.pending ?? null);
      patchTurn(id, {
        preview: pv,
        edited,
        executePrompt: pv.effectivePrompt ?? raw,
        pending: pv.pending,
        targetId: pv.matches?.length === 1 ? pv.matches[0].id : undefined,
        status: pv.answer ? "done" : "card",
      });
    } catch {
      patchTurn(id, {
        status: "error",
        errorMessage:
          "Urbis could not reach the workspace just now. Nothing was changed — try again.",
      });
    }
  }

  async function confirm(turn: Turn) {
    const preview = turn.preview;
    if (!preview || turn.confirming || turn.refreshing ||
        turn.previewStale || confirmLock.current) return;
    confirmLock.current = true;
    patchTurn(turn.id, { confirming: true });
    try {
      // Tool flow: after picking a record, first fetch the exact
      // approval-bound preview; Confirm then executes that proposal id.
      if (preview.toolPending && !preview.toolRunId) {
        if (!turn.targetId) return;
        const pv = await previewUrbis(
          turn.executePrompt ?? turn.prompt, turn.targetId);
        patchTurn(turn.id, {
          preview: pv,
          executePrompt: pv.effectivePrompt ?? turn.executePrompt,
          status: pv.answer ? "done" : "card",
        });
        return;
      }
      const r = await executeUrbis(
        turn.executePrompt ?? turn.prompt,
        turn.edited,
        turn.targetId,
        turn.guided,
        preview.toolRunId,
        // Exactly the previewed draft (seed + guided baked in).
        preview.pinned,
      );
      patchTurn(turn.id, { result: r, status: "done" });
      if (!r.ok) return;
      // Directly to the destination app page for every create /
      // update / generate (ticket → Desk record, page → its canvas,
      // task → Tasks highlighted…), carrying ?created/?updated and
      // ?undo= so Undo stays reachable there. Deletes, answers and
      // reports stay in the thread with their banner/links.
      const dest = urbisDestination(r, preview.parsed.kind);
      if (dest) {
        announceUrbisArrival(dest);
        router.push(dest);
      } else {
        router.refresh();
        inputRef.current?.focus();
      }
    } catch {
      patchTurn(turn.id, {
        status: "error",
        errorMessage:
          "That did not go through. Check Recent Urbis actions below before retrying, so nothing is created twice.",
      });
    } finally {
      confirmLock.current = false;
      patchTurn(turn.id, { confirming: false });
    }
  }

  /**
   * Guided answers / name edits re-preview with the SAME seed, so
   * the plan and pinned draft on the card always include them —
   * Confirm then builds exactly what the card shows.
   */
  async function refreshPreview(turn: Turn, guided: GuidedAnswers) {
    const preview = turn.preview;
    if (!preview || turn.result) return;
    const seq = (refreshSeq.current.get(turn.id) ?? 0) + 1;
    refreshSeq.current.set(turn.id, seq);
    patchTurn(turn.id, { guided, refreshing: true });
    try {
      const pv = await previewUrbis(
        turn.executePrompt ?? turn.prompt, undefined, {
          guided,
          seed: preview.pinned?.seed,
          nameOverride: turn.edited.name?.trim() || undefined,
        });
      if (refreshSeq.current.get(turn.id) !== seq) return;
      patchTurn(turn.id, {
        preview: pv, refreshing: false, previewStale: false,
        executePrompt: pv.effectivePrompt ?? turn.executePrompt,
      });
    } catch {
      if (refreshSeq.current.get(turn.id) !== seq) return;
      patchTurn(turn.id, { refreshing: false, previewStale: true });
    }
  }

  function voice() {
    const w = window as unknown as {
      webkitSpeechRecognition?: new () => {
        lang: string;
        onresult: (e: {
          results: { [i: number]: { [j: number]: { transcript: string } } };
        }) => void;
        onend: () => void;
        onerror: () => void;
        start: () => void;
      };
    };
    const SR = w.webkitSpeechRecognition;
    if (!SR) {
      setNotice("Voice input is not supported in this browser — please type instead.");
      return;
    }
    const rec = new SR();
    rec.lang = "en-IN";
    setListening(true);
    setNotice(null);
    rec.onresult = (e) => {
      const t = e.results[0][0].transcript;
      setPrompt(t);
      void ask(t);
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => {
      setListening(false);
      setNotice("Could not hear that — check the mic permission and try again.");
    };
    rec.start();
  }

  function fillBox(p: string) {
    setPrompt(p);
    setNotice(null);
    inputRef.current?.focus();
    inputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  return (
    <div className="space-y-8 sm:space-y-10">
      {/* ---------- Hero + composer ---------- */}
      <section
        aria-label="Ask Urbis AI"
        className="anim-rise relative overflow-hidden rounded-[2rem] border border-[#e7dfd0] bg-gradient-to-b from-[#fffdf7] via-[#faf6ec] to-[#f3ecdc] px-4 pb-6 pt-10 shadow-[0_24px_60px_-32px_rgba(11,56,32,0.45)] sm:px-8 sm:pb-8 sm:pt-14"
      >
        {/* soft brand glows */}
        <div aria-hidden className="pointer-events-none absolute -left-24 -top-24 h-72 w-72 rounded-full bg-[#ffd964]/35 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -right-20 top-10 h-64 w-64 rounded-full bg-[#57a86e]/25 blur-3xl" />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-[0.35] [background-image:radial-gradient(rgba(18,87,47,0.13)_1px,transparent_1px)] [background-size:22px_22px] [mask-image:radial-gradient(ellipse_70%_55%_at_50%_0%,black,transparent)]"
        />

        <div className="relative mx-auto max-w-3xl text-center">
          <div className="anim-floaty inline-block">
            <UrbisOrb size={84} idSuffix="hero" halo />
          </div>
          <p className="mt-5 inline-flex items-center gap-1.5 rounded-full border border-[#e7dfd0] bg-white/70 px-3 py-1 text-xs font-semibold uppercase tracking-[0.14em] text-[#12572f]">
            {title}
          </p>
          <h1 className="mt-4 text-3xl font-extrabold leading-[1.08] tracking-tight text-[#1b1c19] sm:text-5xl">
            What shall we do,{" "}
            <span className="relative inline-block max-w-full break-words text-[#0b3820]">
              {orgName}
              <svg aria-hidden viewBox="0 0 120 10" preserveAspectRatio="none" className="absolute -bottom-1 left-0 h-2 w-full text-[#ffd964]">
                <path d="M2 8 Q 60 -2 118 6" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" />
              </svg>
            </span>
            ?
          </h1>
          <p className="mx-auto mt-4 max-w-xl text-sm leading-relaxed text-[#5d5546] sm:text-base">
            Your own AI across every app — create, update, ask and build in plain
            words. Zero external AI calls, and nothing changes until you confirm.
          </p>

          {/* Composer */}
          <div className="mt-7 text-left">
            <div
              className={`flex items-end gap-2 rounded-[1.6rem] border bg-white p-2 shadow-[0_18px_44px_-20px_rgba(11,56,32,0.45)] transition ${
                listening
                  ? "border-red-300 ring-4 ring-red-100"
                  : "border-[#e7dfd0] focus-within:border-[#176b3a] focus-within:ring-4 focus-within:ring-[#ffd964]/50"
              }`}
            >
              <AutoGrowTextarea
                ref={inputRef}
                value={prompt}
                ariaLabel="Ask Urbis AI"
                onChange={setPrompt}
                onEnter={() => void ask(prompt)}
                placeholder={listening ? "Listening… speak now" : pendingClarify ? "Type your answer — Urbis remembers the question…" : PLACEHOLDERS[placeholderIdx]}
                className="max-h-48 px-3 py-2.5 text-[15px] leading-relaxed text-[#1b1c19] outline-none placeholder:text-[#a89a7d] sm:text-base"
              />
              <button
                type="button"
                onClick={voice}
                title="Voice input"
                aria-label="Voice input"
                aria-pressed={listening}
                className={`mb-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition active:scale-95 ${
                  listening
                    ? "animate-pulse bg-red-600 text-white"
                    : "bg-[#faf6ec] text-[#5d5546] ring-1 ring-[#e7dfd0] hover:bg-[#eef6ee] hover:text-[#0b3820]"
                }`}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5" aria-hidden>
                  <rect x="9" y="2.5" width="6" height="11" rx="3" />
                  <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3.5" />
                </svg>
              </button>
              <button
                type="button"
                onClick={() => void ask(prompt)}
                disabled={!prompt.trim() || busy}
                aria-label="Ask Urbis"
                className="mb-0.5 flex h-11 shrink-0 items-center gap-2 rounded-full bg-[#0b3820] px-4 text-sm font-bold text-[#ffd964] shadow-[0_10px_24px_-10px_rgba(11,56,32,0.8)] transition hover:bg-[#12572f] active:scale-95 disabled:cursor-not-allowed disabled:opacity-35 disabled:shadow-none sm:px-5"
              >
                {busy ? (
                  <>
                    <span className="h-4 w-4 animate-spin rounded-full border-2 border-[#ffd964]/40 border-t-[#ffd964]" aria-hidden />
                    <span className="hidden sm:inline">Thinking</span>
                  </>
                ) : (
                  <>
                    <span className="hidden sm:inline">Ask</span>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="h-[18px] w-[18px]" aria-hidden>
                      <path d="M12 19V5M5 12l7-7 7 7" />
                    </svg>
                  </>
                )}
              </button>
            </div>
            {pendingClarify && (
              <p role="status" className="anim-pop mx-auto mt-3 flex max-w-xl items-center justify-between gap-3 rounded-2xl bg-[#eef6ee] px-4 py-2.5 text-left text-sm font-medium text-[#0b3820] ring-1 ring-[#b9dfc2]">
                <span className="min-w-0">
                  Urbis is waiting on your answer: {pendingClarify.question}
                </span>
                <button
                  type="button"
                  onClick={() => setPendingClarify(null)}
                  className="shrink-0 rounded-full border border-[#b9dfc2] bg-white px-3 py-1 text-xs font-semibold text-[#12572f] transition hover:bg-[#dcefe0] active:scale-[0.98]"
                >
                  Cancel question
                </button>
              </p>
            )}
            <div className="mt-2.5 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-[#a89a7d]">
              <span className="inline-flex items-center gap-1">
                <Icon name="shield" className="h-3.5 w-3.5 text-[#176b3a]" />
                Confirm card before any change · undo after
              </span>
              <span className="hidden sm:inline">Enter to ask · Shift+Enter for a new line</span>
              <a href="#projects" className="font-semibold text-[#12572f] underline decoration-[#ffd964] decoration-2 underline-offset-2 hover:text-[#0b3820]">
                Building something bigger? Start a build project
              </a>
            </div>
            {notice && (
              <p role="alert" className="anim-pop mx-auto mt-3 flex max-w-xl items-center justify-between gap-3 rounded-2xl bg-amber-50 px-4 py-2.5 text-left text-sm font-medium text-amber-900 ring-1 ring-amber-200">
                {notice}
                <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className="shrink-0 rounded-full p-1 hover:bg-amber-100">
                  <Icon name="x" className="h-4 w-4" />
                </button>
              </p>
            )}
          </div>

          {/* Workspace chips */}
          {chips.length > 0 && (
            <div className="mt-6">
              <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#a89a7d]">
                From your workspace — tap to ask
              </p>
              <div className="mt-2.5 flex flex-wrap justify-center gap-2">
                {chips.map((chip) => (
                  <button
                    key={chip.prompt}
                    type="button"
                    disabled={busy}
                    onClick={() => void ask(chip.prompt, { pending: null })}
                    className={`inline-flex max-w-full items-center gap-1.5 rounded-full px-3.5 py-2 text-[13px] font-medium shadow-sm transition active:scale-[0.98] disabled:opacity-50 ${
                      chip.noticed
                        ? "bg-[#0b3820] text-[#fff3c4] hover:bg-[#12572f]"
                        : "border border-[#e7dfd0] bg-white/85 text-[#2e2a22] hover:border-[#176b3a] hover:bg-[#eef6ee] hover:text-[#0b3820]"
                    }`}
                  >
                    <Icon name="sparkles" className={`h-3.5 w-3.5 shrink-0 ${chip.noticed ? "text-[#ffd964]" : "text-[#176b3a]"}`} />
                    <span className="truncate">{chip.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* ---------- Conversation thread ---------- */}
      {turns.length > 0 && (
        <section aria-label="Conversation with Urbis" className="mx-auto w-full max-w-3xl space-y-6">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-sm font-bold uppercase tracking-[0.14em] text-[#7d7260]">
              Conversation
            </h2>
            <button
              type="button"
              onClick={() => {
                setTurns([]);
                setPendingClarify(null);
                inputRef.current?.focus();
              }}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#e7dfd0] bg-[#fffdf7] px-3 py-1.5 text-xs font-semibold text-[#5d5546] transition hover:border-[#176b3a] hover:text-[#0b3820] active:scale-[0.98]"
            >
              <Icon name="plus" className="h-3.5 w-3.5" /> New conversation
            </button>
          </div>
          {turns.map((turn) => (
            <TurnView
              key={turn.id}
              turn={turn}
              thinkingLine={THINKING_LINES[thinkingIdx]}
              confirmBlocked={turns.some((t) => t.confirming && t.id !== turn.id)}
              onAsk={(p, pending) => void ask(p, { pending })}
              onConfirm={() => void confirm(turn)}
              onCancel={() => {
                patchTurn(turn.id, { status: "cancelled" });
                if (turn.pending &&
                    pendingClarify?.prompt === turn.pending.prompt)
                  setPendingClarify(null);
              }}
              onPatch={(patch) => patchTurn(turn.id, patch)}
              onGuided={(guided) => void refreshPreview(turn, guided)}
              onUndo={async (actionId) => {
                if (turn.undoing) return;
                patchTurn(turn.id, { undoing: true, undoError: undefined });
                try {
                  const u = await undoUrbis(actionId);
                  if (u.ok) {
                    patchTurn(turn.id, { result: u, undoing: false });
                    router.refresh();
                  } else {
                    // Keep the created result + actionId: retry
                    // retries the undo, never the create.
                    patchTurn(turn.id, { undoing: false, undoError: u.message });
                  }
                } catch {
                  patchTurn(turn.id, { undoing: false,
                    undoError: "Undo did not go through — check the record, then retry the undo." });
                }
              }}
            />
          ))}
          <div ref={threadEndRef} />
        </section>
      )}

      <UrbisCapabilities onPick={fillBox} />
    </div>
  );
}

/* ============================ one turn ============================ */

function TurnView({
  turn,
  thinkingLine,
  confirmBlocked,
  onAsk,
  onConfirm,
  onCancel,
  onPatch,
  onGuided,
  onUndo,
}: {
  turn: Turn;
  thinkingLine: string;
  /** Another card is confirming — parallel confirms are blocked. */
  confirmBlocked: boolean;
  onAsk: (prompt: string, pending?: UrbisPendingClarify | null) => void;
  onConfirm: () => void;
  onCancel: () => void;
  onPatch: (patch: Partial<Turn>) => void;
  onGuided: (guided: GuidedAnswers) => void;
  onUndo: (actionId: string) => void;
}) {
  const preview = turn.preview;
  const p = preview?.parsed;
  const isDelete = p?.kind === "delete";
  const meta = KIND_META[p?.kind ?? "unknown"] ?? KIND_META.unknown;
  const needsTarget =
    !!preview &&
    (p?.kind === "update" || isDelete || preview.toolPending) &&
    !turn.targetId &&
    !preview.toolRunId;
  const confirmDisabled =
    !!preview?.error || needsTarget || turn.confirming || confirmBlocked ||
    turn.refreshing || turn.previewStale || turn.status !== "card";

  return (
    <div className="space-y-3">
      {/* user bubble */}
      <div className="anim-rise flex justify-end">
        <p className="max-w-[88%] whitespace-pre-wrap break-words rounded-3xl rounded-br-lg bg-[#0b3820] px-4 py-3 text-[15px] leading-relaxed text-[#fffdf7] shadow-[0_12px_28px_-14px_rgba(11,56,32,0.7)] sm:max-w-[75%]">
          {turn.prompt}
        </p>
      </div>

      {/* assistant row */}
      <div className="anim-rise flex items-start gap-2.5 sm:gap-3">
        <UrbisOrb
          size={34}
          idSuffix={`t${turn.id}`}
          spinning={turn.status === "thinking" || turn.confirming}
          className="mt-1"
        />
        <div className="min-w-0 flex-1" aria-live="polite">
          {turn.status === "thinking" && (
            <div role="status" className="rounded-3xl rounded-tl-lg border border-[#e7dfd0] bg-[#fffdf7] px-4 py-3.5 shadow-sm sm:px-5">
              <p className="flex items-center gap-2.5 text-sm font-medium text-[#5d5546]">
                <span className="flex gap-1" aria-hidden>
                  {[0, 1, 2].map((i) => (
                    <span
                      key={i}
                      className="h-2 w-2 animate-bounce rounded-full bg-[#176b3a]"
                      style={{ animationDelay: `${i * 0.15}s` }}
                    />
                  ))}
                </span>
                {thinkingLine}
              </p>
              <div aria-hidden className="mt-3 space-y-2">
                <div className="h-2.5 w-3/4 animate-pulse rounded-full bg-[#f3ecdc]" />
                <div className="h-2.5 w-1/2 animate-pulse rounded-full bg-[#f3ecdc]" />
              </div>
            </div>
          )}

          {turn.status === "error" && (
            <div role="alert" className="rounded-3xl rounded-tl-lg border border-red-200 bg-red-50 px-4 py-4 sm:px-5">
              <p className="flex items-start gap-2 text-sm font-medium text-red-800">
                <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
                {turn.errorMessage}
              </p>
              <button
                type="button"
                onClick={() => onAsk(turn.executePrompt ?? turn.prompt, null)}
                className="mt-3 rounded-full bg-red-700 px-4 py-2 text-sm font-semibold text-white transition hover:bg-red-800 active:scale-[0.98]"
              >
                Try again
              </button>
            </div>
          )}

          {turn.status === "cancelled" && (
            <div className="flex flex-wrap items-center gap-3 rounded-3xl rounded-tl-lg border border-dashed border-[#d8cdb6] bg-[#faf6ec] px-4 py-3.5 sm:px-5">
              <p className="text-sm text-[#7d7260]">
                Cancelled — nothing was changed.
              </p>
              <button
                type="button"
                onClick={() => onAsk(turn.executePrompt ?? turn.prompt, null)}
                className="text-sm font-semibold text-[#12572f] underline decoration-[#ffd964] decoration-2 underline-offset-2 hover:text-[#0b3820]"
              >
                Ask again
              </button>
            </div>
          )}

          {preview && (turn.status === "card" || turn.status === "done") && (
            <div
              className={`overflow-hidden rounded-3xl rounded-tl-lg border bg-[#fffdf7] shadow-[0_16px_40px_-24px_rgba(11,56,32,0.5)] ${
                isDelete ? "border-red-300" : "border-[#e7dfd0]"
              }`}
            >
              {preview.answer ? (
                <div className="px-4 py-4 sm:px-5">
                  <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-[#1b1c19]">
                    {preview.answer}
                  </p>
                  <AnswerLinks links={preview.answerLinks} />
                </div>
              ) : p?.kind === "clarify" ? (
                <div className="px-4 py-4 sm:px-5">
                  <p className="flex items-start gap-2 text-[15px] font-semibold text-[#1b1c19]">
                    <Icon name="sparkles" className="mt-1 h-4 w-4 shrink-0 text-[#176b3a]" />
                    {p.clarify?.question}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {(p.clarify?.options ?? []).map((o) => (
                      <button
                        key={o}
                        type="button"
                        onClick={() => onAsk(o, turn.pending ?? null)}
                        className="rounded-full border border-[#b9dfc2] bg-[#eef6ee] px-3.5 py-2 text-sm font-medium text-[#0b3820] transition hover:bg-[#dcefe0] active:scale-[0.98]"
                      >
                        {o}
                      </button>
                    ))}
                  </div>
                  <p className="mt-3 flex flex-wrap items-center gap-3 text-xs text-[#a89a7d]">
                    <span>Or type your answer in the prompt box above — Urbis remembers this question.</span>
                    <button
                      type="button"
                      onClick={onCancel}
                      className="font-semibold text-[#5d5546] underline decoration-[#d8cdb6] decoration-2 underline-offset-2 hover:text-[#0b3820]"
                    >
                      Cancel question
                    </button>
                  </p>
                </div>
              ) : (
                <>
                  {/* confirm-card header */}
                  <div
                    className={`flex items-start gap-3 px-4 py-4 sm:px-5 ${
                      isDelete ? "bg-red-50" : "bg-gradient-to-r from-[#eef6ee] to-[#fffdf7]"
                    }`}
                  >
                    <span
                      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${
                        isDelete ? "bg-red-700 text-white" : "bg-[#0b3820] text-[#ffd964]"
                      }`}
                    >
                      <Icon name={meta.icon} className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-2">
                        <span
                          className={`text-[11px] font-bold uppercase tracking-[0.14em] ${
                            isDelete ? "text-red-700" : "text-[#176b3a]"
                          }`}
                        >
                          {meta.label}
                          {p?.entity ? ` · ${p.entity}` : ""}
                        </span>
                        {turn.status === "card" && (
                          <span className="rounded-full bg-[#ffd964]/70 px-2 py-0.5 text-[11px] font-bold text-[#0b3820]">
                            Waiting for your confirm
                          </span>
                        )}
                      </p>
                      <p className="mt-1 text-[15px] font-semibold leading-snug text-[#1b1c19]">
                        {p?.summary}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-4 px-4 py-4 sm:px-5">
                    {preview.plan && preview.plan.length > 0 && (
                      <ol className="space-y-2">
                        {preview.plan.map((s, i) => (
                          <li key={s} className="flex items-start gap-2.5 text-sm text-[#453f33]">
                            <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#eef6ee] text-[11px] font-bold text-[#12572f] ring-1 ring-[#b9dfc2]">
                              {i + 1}
                            </span>
                            {s}
                          </li>
                        ))}
                      </ol>
                    )}
                    <AnswerLinks links={preview.answerLinks} />

                    {p?.kind === "generate" &&
                      p?.entity === "page" &&
                      !turn.result &&
                      guidedQuestions(p.prompt).length > 0 && (
                        <div className="space-y-3.5 rounded-2xl bg-[#faf6ec] p-3.5 ring-1 ring-[#e7dfd0] sm:p-4">
                          <p className="text-xs font-bold uppercase tracking-wide text-[#7d7260]">
                            A little direction first — optional, or just Confirm
                            {turn.refreshing ? " · updating preview…" : ""}
                          </p>
                          {guidedQuestions(p.prompt).map((q) => (
                            <div key={q.id}>
                              <p className="text-sm font-semibold text-[#2e2a22]">{q.question}</p>
                              <div className="mt-1.5 flex flex-wrap gap-1.5">
                                {q.options.map((o) => {
                                  const selected =
                                    turn.guided[q.id as keyof GuidedAnswers] === o.value;
                                  return (
                                    <button
                                      key={o.value}
                                      type="button"
                                      aria-pressed={selected}
                                      disabled={turn.refreshing}
                                      onClick={() =>
                                        onGuided({ ...turn.guided, [q.id]: o.value })
                                      }
                                      className={`rounded-full px-3 py-1.5 text-[13px] font-medium transition active:scale-[0.98] ${
                                        selected
                                          ? "bg-[#0b3820] text-[#ffd964]"
                                          : "border border-[#d8cdb6] bg-white text-[#453f33] hover:border-[#176b3a]"
                                      }`}
                                    >
                                      {o.label}
                                      {o.recommended ? " ★" : ""}
                                    </button>
                                  );
                                })}
                              </div>
                              {q.freeText && (
                                <input
                                  type="text"
                                  aria-label={q.question}
                                  placeholder="…or type your own answer"
                                  value={(() => {
                                    const v = String(turn.guided[q.id as keyof GuidedAnswers] ?? "");
                                    return q.options.some((o) => o.value === v) ? "" : v;
                                  })()}
                                  onChange={(e) =>
                                    onPatch({
                                      guided: { ...turn.guided, [q.id]: e.target.value },
                                    })
                                  }
                                  onBlur={() => onGuided(turn.guided)}
                                  className="mt-2 w-full rounded-xl border border-[#e7dfd0] bg-white px-3 py-2 text-sm outline-none transition focus:border-[#176b3a] focus:ring-2 focus:ring-[#ffd964]/60 sm:max-w-sm"
                                />
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                    {preview.error && (
                      <p role="alert" className="flex items-start gap-2 rounded-2xl bg-red-50 px-3.5 py-3 text-sm font-medium text-red-800 ring-1 ring-red-200">
                        <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
                        {preview.error}
                      </p>
                    )}
                    {preview.warning && (
                      <p className="flex items-start gap-2 rounded-2xl bg-amber-50 px-3.5 py-3 text-sm font-medium text-amber-900 ring-1 ring-amber-200">
                        <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
                        {preview.warning}
                      </p>
                    )}
                    {turn.previewStale && (
                      <p role="alert" className="flex items-start gap-2 rounded-2xl bg-amber-50 px-3.5 py-3 text-sm font-medium text-amber-900 ring-1 ring-amber-200">
                        <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
                        The preview could not refresh, so Confirm is paused — it must
                        never build a different design than this card shows. Change an
                        answer above to retry.
                      </p>
                    )}

                    {preview.matches && preview.matches.length > 0 && (
                      <fieldset>
                        <legend className="text-xs font-bold uppercase tracking-wide text-[#7d7260]">
                          {preview.matches.length > 1
                            ? `Which ${p?.entity ?? "record"} exactly?`
                            : "Matching record"}
                        </legend>
                        <div className="mt-2 space-y-1.5">
                          {preview.matches.map((m) => {
                            const selected = turn.targetId === m.id;
                            return (
                              <label
                                key={m.id}
                                className={`flex cursor-pointer items-center gap-3 rounded-2xl px-3.5 py-2.5 text-sm ring-1 transition ${
                                  selected
                                    ? "bg-[#eef6ee] ring-2 ring-[#176b3a]"
                                    : "bg-white ring-[#e7dfd0] hover:ring-[#b9dfc2]"
                                }`}
                              >
                                <input
                                  type="radio"
                                  name={`urbis-target-${turn.id}`}
                                  checked={selected}
                                  onChange={() => onPatch({ targetId: m.id })}
                                  className="h-4 w-4 shrink-0 accent-[#0b3820]"
                                />
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate font-semibold text-[#1b1c19]">
                                    {m.label}
                                  </span>
                                  {m.detail && (
                                    <span className="block truncate text-xs text-[#7d7260]">
                                      {m.detail}
                                    </span>
                                  )}
                                </span>
                                {selected && (
                                  <Icon name="check" className="h-4 w-4 shrink-0 text-[#176b3a]" />
                                )}
                              </label>
                            );
                          })}
                        </div>
                      </fieldset>
                    )}

                    {p && Object.keys(turn.edited).length > 0 && !turn.result && (
                      <div>
                        <p className="text-xs font-bold uppercase tracking-wide text-[#7d7260]">
                          Details — edit anything before confirming
                        </p>
                        <div className="mt-2 grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-2 sm:grid-cols-3">
                          {Object.entries(turn.edited).map(([k, v]) => (
                            <label
                              key={k}
                              className="text-xs font-semibold capitalize text-[#5d5546]"
                            >
                              {k.replace(/_/g, " ")}
                              <input
                                value={v}
                                onChange={(e) =>
                                  onPatch({ edited: { ...turn.edited, [k]: e.target.value } })
                                }
                                onBlur={() => {
                                  // Page/form name edits re-preview (same
                                  // seed) so the pinned draft carries the
                                  // edited name before Confirm.
                                  if (k === "name" && p.kind === "generate" &&
                                      (p.entity === "page" || p.entity === "form") &&
                                      v.trim() &&
                                      v.trim() !== String(p.fields.name ?? ""))
                                    onGuided(turn.guided);
                                }}
                                className="mt-1 w-full rounded-xl border border-[#e7dfd0] bg-white px-3 py-2 text-sm font-normal normal-case text-[#1b1c19] outline-none transition focus:border-[#176b3a] focus:ring-2 focus:ring-[#ffd964]/60"
                              />
                            </label>
                          ))}
                        </div>
                      </div>
                    )}

                    {!turn.result && turn.status === "card" && (
                      <div className="flex flex-wrap items-center gap-2.5 border-t border-dashed border-[#e7dfd0] pt-4">
                        <button
                          type="button"
                          onClick={onConfirm}
                          disabled={confirmDisabled}
                          className={`inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-bold shadow-sm transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 ${
                            isDelete
                              ? "bg-red-700 text-white hover:bg-red-800"
                              : "bg-[#0b3820] text-[#ffd964] hover:bg-[#12572f]"
                          }`}
                        >
                          {turn.confirming ? (
                            <>
                              <span className="h-4 w-4 animate-spin rounded-full border-2 border-current/30 border-t-current" aria-hidden />
                              Working…
                            </>
                          ) : (
                            <>
                              <Icon name={isDelete ? "trash" : "check"} className="h-4 w-4" />
                              {isDelete
                                ? "Yes, delete"
                                : preview.toolPending && !preview.toolRunId
                                  ? "Preview exact action"
                                  : "Confirm"}
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={onCancel}
                          disabled={turn.confirming}
                          className="rounded-full border border-[#d8cdb6] bg-white px-5 py-2.5 text-sm font-semibold text-[#453f33] transition hover:bg-[#faf6ec] active:scale-[0.98] disabled:opacity-40"
                        >
                          Cancel
                        </button>
                        <span className="w-full text-xs leading-relaxed text-[#a89a7d] sm:w-auto sm:flex-1">
                          {confirmBlocked
                            ? "Another card is confirming — one at a time, so nothing is created twice."
                            : turn.refreshing
                              ? "Updating the preview with your direction…"
                              : needsTarget
                            ? "Pick the exact record above to continue — Urbis never guesses between duplicates."
                            : preview.toolRunId
                              ? "This exact preview is what will run — cancel and re-ask to change it."
                              : "Edit any field above before confirming — Urbis learns your corrections."}
                        </span>
                      </div>
                    )}
                  </div>
                </>
              )}

              {turn.result && (
                <div
                  role="status"
                  className={`flex flex-wrap items-center gap-2.5 border-t px-4 py-3.5 sm:px-5 ${
                    turn.result.ok
                      ? "border-[#b9dfc2] bg-[#eef6ee]"
                      : "border-red-200 bg-red-50"
                  }`}
                >
                  <span
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
                      turn.result.ok ? "bg-[#176b3a] text-white" : "bg-red-700 text-white"
                    }`}
                  >
                    <Icon name={turn.result.ok ? "check" : "x"} className="h-4 w-4" />
                  </span>
                  <span
                    className={`min-w-0 flex-1 text-sm font-semibold ${
                      turn.result.ok ? "text-[#0b3820]" : "text-red-800"
                    }`}
                  >
                    {turn.result.message}
                  </span>
                  {turn.result.ok &&
                    urbisResultLinks(turn.result).map((l) => (
                      <Link
                        key={l.label + l.href}
                        href={l.href}
                        className="inline-flex items-center gap-1 rounded-full bg-[#0b3820] px-3.5 py-1.5 text-[13px] font-bold text-[#ffd964] transition hover:bg-[#12572f] active:scale-[0.98]"
                      >
                        {l.label} <Icon name="arrow" className="h-3.5 w-3.5" />
                      </Link>
                    ))}
                  {turn.result.actionId && turn.result.ok && (
                    <button
                      type="button"
                      disabled={turn.undoing}
                      onClick={() => onUndo(turn.result!.actionId!)}
                      className="rounded-full border border-[#b9dfc2] bg-white px-3.5 py-1.5 text-[13px] font-semibold text-[#12572f] transition hover:bg-[#dcefe0] active:scale-[0.98] disabled:opacity-50"
                    >
                      {turn.undoing ? "Undoing…" : turn.undoError ? "Retry undo" : "Undo"}
                    </button>
                  )}
                  {turn.undoError && (
                    <span role="alert" className="w-full text-[13px] font-medium text-red-800">
                      {turn.undoError} The record above still exists — retrying
                      retries the undo only, it will not create anything again.
                    </span>
                  )}
                  {!turn.result.ok && (
                    <button
                      type="button"
                      onClick={() => onAsk(turn.executePrompt ?? turn.prompt, null)}
                      className="rounded-full bg-red-700 px-3.5 py-1.5 text-[13px] font-bold text-white transition hover:bg-red-800 active:scale-[0.98]"
                    >
                      Review again
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function AnswerLinks({ links }: { links?: { label: string; href: string }[] }) {
  if (!links || links.length === 0) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {links.map((l) => (
        <Link
          key={l.label + l.href}
          href={l.href}
          className="inline-flex items-center gap-1.5 rounded-full bg-[#eef6ee] px-3.5 py-1.5 text-[13px] font-semibold text-[#0b3820] ring-1 ring-[#b9dfc2] transition hover:bg-[#dcefe0] active:scale-[0.98]"
        >
          {l.label} <Icon name="arrow" className="h-3.5 w-3.5" />
        </Link>
      ))}
    </div>
  );
}
