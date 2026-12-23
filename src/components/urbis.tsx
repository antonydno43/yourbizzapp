"use client";

/**
 * Compact Urbis panel — the same ONE Urbis as the /dashboard/ai console
 * (src/components/urbis/console.tsx), in miniature for the dashboard,
 * Forms, Desk, guided-page and floating surfaces. Same server actions,
 * same safety flow (preview → confirm card → execute, duplicate picker,
 * guided questions, undo), same cream / deep-green / sunshine design
 * language and orb. Nothing executes without Confirm.
 *
 * Ram's routing rule: after Confirm succeeds on a create / update /
 * generate, the user is taken DIRECTLY to the record in its own app
 * (server returns the exact href — see ENTITY_DESTINATIONS in
 * src/lib/urbis/route.ts), carrying ?created=1|?updated=1 and
 * ?undo=<actionId> so the arrival banner (UrbisArrival, mounted by
 * UrbisFloating in the dashboard layout) keeps Undo reachable on the
 * destination and scrolls the ?highlight=<id> record into view.
 * Deletes stay put — the result card here is the banner, with Undo.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  previewUrbis,
  executeUrbis,
  undoUrbis,
  urbisChips,
  type UrbisPreview,
  type UrbisResult,
  type UrbisPendingClarify,
} from "@/app/dashboard/urbis-actions";
import type { UrbisChip } from "@/lib/urbis/suggestions";
import { guidedQuestions, type GuidedAnswers } from "@/lib/urbis/generate";
import { questionsForRequest, type GuidedSlot } from "@/lib/urbis/questions";
import { coreFieldsFor, AMOUNT_REQUIRED } from "@/lib/urbis/parser";
import { AutoGrowTextarea } from "@/components/auto-grow-textarea";
import { Icon } from "@/components/icons";
import { UrbisOrb } from "./urbis/orb";

export { UrbisOrb };

/* ================= auto-navigate to the destination ================= */

/**
 * Where Confirm lands the user, or null to stay (delete, search,
 * report, clarify, failure, or no destination returned). The server
 * href is the exact record in its app (detail route, or list +
 * ?highlight=<id> for list-only apps); we only add the arrival flags
 * and the undo action id so Undo survives the navigation.
 */
export function urbisDestination(
  result: UrbisResult,
  kind: string | undefined,
): string | null {
  if (!result.ok) return null;
  if (kind !== "create" && kind !== "update" && kind !== "generate") return null;
  const dest = result.href ?? result.links?.[0]?.href;
  if (!dest || !dest.startsWith("/dashboard/")) return null;
  const [path, query = ""] = dest.split("?");
  const params = new URLSearchParams(query);
  if (!params.has("created") && !params.has("updated")) {
    params.set(kind === "update" ? "updated" : "created", "1");
  }
  if (result.actionId && !params.has("undo")) params.set("undo", result.actionId);
  return `${path}?${params.toString()}`;
}

/**
 * Tell the arrival banner (in the layout's UrbisFloating) before
 * navigating, so it shows even when the destination is the page the
 * user is already on (same pathname, only the query changes).
 */
/**
 * Result-card links: BOTH the destination record and the build
 * project when both exist. The server now returns both in links;
 * this also rescues older results whose links held only the build
 * project while href held the destination (which the card used to
 * suppress entirely).
 */
export function urbisResultLinks(
  result: UrbisResult,
): { label: string; href: string }[] {
  const links = result.links ?? [];
  if (result.href && !links.some((l) => l.href === result.href))
    return [{ label: "Open destination", href: result.href }, ...links];
  if (links.length) return links;
  return result.href ? [{ label: "Open", href: result.href }] : [];
}

/**
 * Confirm-card fields: the entity's CORE fields always render —
 * empty ones included — so a missing amount/date is filled on the
 * card instead of silently defaulting to ₹0 / tomorrow. Parsed
 * fields overlay the empty core slots.
 */
export function urbisEditedFields(
  preview: UrbisPreview
): Record<string, string> {
  const p = preview.parsed;
  const ed: Record<string, string> = {};
  if (["create", "generate", "clarify"].includes(p.kind))
    for (const k of coreFieldsFor(p.entity, p.kind)) ed[k] = "";
  for (const [k, v] of Object.entries(p.fields))
    if (v != null) ed[k] = String(v);
  return ed;
}

/** Why Confirm is blocked, or null. Required amount/date/name and
 *  an unpicked record (duplicate/leave picker) block; a clarify
 *  that is not amount/date is answered in chat, not confirmed. */
export function urbisConfirmBlocked(
  preview: UrbisPreview,
  edited: Record<string, string>,
  targetId?: string
): string | null {
  const p = preview.parsed;
  if (preview.error) return preview.error;
  if (p.kind === "clarify" &&
      p.awaiting !== "amount" && p.awaiting !== "date")
    return "Answer the question above first.";
  if ((preview.matches?.length ?? 0) > 0 && !targetId &&
      !preview.toolRunId)
    return "Pick the exact record first.";
  if ((p.kind === "update" || p.kind === "delete" || preview.toolPending) &&
      !targetId && !preview.toolRunId)
    return "Pick the exact record first.";
  if ((p.kind === "create" || p.kind === "clarify") && p.entity &&
      AMOUNT_REQUIRED.includes(p.entity) &&
      !(Number(edited.amount) > 0))
    return "Enter the amount first — Urbis will not create it at ₹0.";
  if ((p.kind === "create" || p.kind === "clarify") &&
      (p.entity === "appointment" || p.entity === "leave") &&
      !edited.date?.trim())
    return "Enter the date first — Urbis will not guess one.";
  return null;
}

/* ================= sequential guided questioning =================
 * Phase 1 customised questioning: ONE shared flow for the console,
 * the compact panel and the guided-page wizard — never a second
 * questioning UI. Slots come from the engine
 * (questionsForRequest in src/lib/urbis/questions.ts); for pages the
 * legacy guidedQuestions (variant/goal/style + bracket name/city)
 * merge in, deduped by id and by alias (engine "city" replaces the
 * legacy "location", engine "businessName" replaces the bracket
 * name question). Answers are a plain Record<string,string> merged
 * over the existing GuidedAnswers fields, so executeUrbis /
 * previewUrbis keep receiving one guided object, backward compatible.
 */

/** Guided answers as the UI carries them: existing GuidedAnswers
 *  string fields plus any engine slot id. */
export type GuidedAnswerMap = Record<string, string>;

/** Requests that get tailored questioning before/within Confirm. */
const QUESTIONED: Record<string, string[]> = {
  generate: ["page", "form", "module", "workflow"],
  // ticket (priority/assignee) and task (dueDate) slots already
  // exist in the engine and execute consumes the answers — they
  // were simply never asked because this gate excluded them.
  create: ["campaign", "sequence", "invoice", "ticket", "task"],
};

/** Legacy page-question labels/placeholders for the slot shape. */
const LEGACY_SLOT_META: Record<string, { label: string; placeholder: string }> = {
  variant: { label: "Type", placeholder: "e.g. ladies-only bridal studio" },
  goal: { label: "Main goal", placeholder: "e.g. get WhatsApp orders" },
  style: { label: "Look", placeholder: "e.g. soft pastel, lots of white space" },
  businessName: { label: "Business name", placeholder: "e.g. Sri Salon" },
  location: { label: "City", placeholder: "e.g. Chennai" },
};

/** Slot ids that mean the same thing — only one is ever asked. */
const SLOT_ALIASES: string[][] = [["location", "city"]];

function slotAliasTaken(id: string, taken: Set<string>): boolean {
  if (taken.has(id)) return true;
  const group = SLOT_ALIASES.find((g) => g.includes(id));
  return !!group && group.some((g) => taken.has(g));
}

/**
 * The questions for one parsed request, or [] (straight to Confirm).
 * Callers freeze the result when the preview first arrives — answers
 * re-preview with merged fields, and the flow must not shrink or
 * reorder under the user's finger.
 */
export function urbisQuestionSlots(request: {
  entity: string | null;
  kind: string;
  prompt: string;
  fields: Record<string, string | number | null>;
}): GuidedSlot[] {
  const { entity, kind, prompt, fields } = request;
  if (!entity || !QUESTIONED[kind]?.includes(entity)) return [];
  let slots: GuidedSlot[] = [];
  try {
    slots = questionsForRequest({ entity, kind, prompt, fields }) ?? [];
  } catch {
    slots = []; // engine hiccup must never block the confirm card
  }
  const seen = new Set<string>();
  slots = slots.filter((s) => {
    if (!s?.id || slotAliasTaken(s.id, seen)) return false;
    seen.add(s.id);
    return true;
  });
  if (entity === "page") {
    for (const q of guidedQuestions(prompt)) {
      if (slotAliasTaken(q.id, seen)) continue;
      seen.add(q.id);
      const meta = LEGACY_SLOT_META[q.id];
      slots.push({
        id: q.id,
        label: meta?.label ?? q.id,
        question: q.question,
        kind: q.freeText || q.inputType === "text" ? "text" : "choice",
        options: q.options,
        placeholder: meta?.placeholder,
      });
    }
  }
  return slots;
}

/**
 * Set/clear one answer, keeping the city/location alias in sync so
 * both the engine (city) and page generation (location) see it.
 * An empty value is a skip: the key is removed, never sent blank.
 */
export function withGuidedAnswer(
  answers: GuidedAnswerMap,
  id: string,
  value: string,
): GuidedAnswerMap {
  const next = { ...answers };
  const ids = SLOT_ALIASES.find((g) => g.includes(id)) ?? [id];
  for (const key of ids) {
    if (value.trim()) next[key] = value;
    else delete next[key];
  }
  return next;
}

/** Human label for an answer value (option label when it matches). */
function guidedAnswerLabel(slot: GuidedSlot, value: string): string {
  return slot.options?.find((o) => o.value === value)?.label ?? value;
}

/**
 * Sequential questioning: one question at a time, "2 of 4" progress,
 * option cards (recommended marked), typed text for text slots,
 * Next/Back, Skip question, a secondary "Just build" escape, and an
 * editable answers summary chip row. Commits each answer through
 * onAnswers as the user advances (the parent re-previews with the
 * same seed / stores it for the build); onComplete fires when the
 * last question is answered or skipped, onJustBuild when the escape
 * is used — both receive the full answer map. Without those
 * callbacks the flow simply collapses to the summary above Confirm.
 */
export function GuidedQuestionFlow({
  slots,
  answers,
  onAnswers,
  onComplete,
  onJustBuild,
  disabled = false,
  refreshing = false,
  allowOwnWords = false,
  autoFocusText = false,
  completeLabel = "Done",
  justBuildLabel = "Just build",
  heading = "A few quick questions first — tailored to this request",
}: {
  slots: GuidedSlot[];
  answers: GuidedAnswerMap;
  onAnswers: (next: GuidedAnswerMap) => void;
  onComplete?: (next: GuidedAnswerMap) => void;
  onJustBuild?: (next: GuidedAnswerMap) => void;
  disabled?: boolean;
  refreshing?: boolean;
  /** Choice slots also accept typed own words (guided-page wizard). */
  allowOwnWords?: boolean;
  /** Focus the typed-answer field (modal wizard only — never steal
   *  focus on a confirm card). */
  autoFocusText?: boolean;
  completeLabel?: string;
  justBuildLabel?: string;
  heading?: string;
}) {
  const [step, setStep] = useState(0);
  const [done, setDone] = useState(false);
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const slot = slots[Math.min(step, slots.length - 1)];
  const isLast = step >= slots.length - 1;

  // Draft for the current question: the committed answer, else the
  // recommended option preselected so Next always works.
  const [selected, setSelected] = useState<string | null>(null);
  const [text, setText] = useState("");
  const slotId = slot?.id;
  useEffect(() => {
    if (!slot) return;
    const current = answers[slot.id] ?? "";
    const matchesOption = slot.options?.some((o) => o.value === current);
    if (current && !matchesOption) {
      setText(current);
      setSelected(null);
    } else {
      setText("");
      // ?? (not ||): a recommended "" option ("add later") is a
      // real preselection, not a missing one.
      setSelected(
        current || (slot.options?.find((o) => o.recommended)?.value ?? null),
      );
    }
    // Re-seed only when the question changes — committed answers
    // arriving from the parent must not fight the user's typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slotId, done]);

  if (!slot) return null;

  const draftValue = text.trim() ? text.trim() : selected ?? "";
  // Summary chips: every answered slot except the one on screen
  // (its chip would jump to itself); all of them once done.
  const answeredSlots = slots.filter(
    (s) => (answers[s.id] ?? "").trim() && (done || s.id !== slot.id),
  );

  function commit(value: string): GuidedAnswerMap {
    const next = withGuidedAnswer(answers, slot.id, value);
    setSkipped((prev) => {
      const copy = new Set(prev);
      if (value.trim()) copy.delete(slot.id);
      else copy.add(slot.id);
      return copy;
    });
    onAnswers(next);
    return next;
  }

  function advance(next: GuidedAnswerMap) {
    if (isLast) {
      setDone(true);
      onComplete?.(next);
    } else {
      setStep(step + 1);
    }
  }

  const summary = (answeredSlots.length > 0 || done) && (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="Your answers so far">
      {answeredSlots.map((s) => (
        <button
          key={s.id}
          type="button"
          disabled={disabled}
          onClick={() => {
            setDone(false);
            setStep(slots.indexOf(s));
          }}
          title={`Change ${s.label}`}
          aria-label={`Change ${s.label}: ${guidedAnswerLabel(s, answers[s.id])}`}
          className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-[#eef6ee] py-1 pl-2.5 pr-2 text-xs font-medium text-[#0b3820] ring-1 ring-[#b9dfc2] transition hover:bg-[#dcefe0] active:scale-[0.98] disabled:opacity-50"
        >
          <span className="shrink-0 font-bold">{s.label}:</span>
          <span className="truncate">{guidedAnswerLabel(s, answers[s.id])}</span>
          <Icon name="edit" className="h-3 w-3 shrink-0 text-[#176b3a]" />
        </button>
      ))}
      {done && answeredSlots.length === 0 && (
        <span className="text-xs text-[#7d7260]">
          No direction added — Urbis will use its best judgement.
        </span>
      )}
      {done && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            setDone(false);
            setStep(0);
          }}
          className="rounded-full border border-[#d8cdb6] bg-white px-3 py-1 text-xs font-semibold text-[#12572f] transition hover:border-[#176b3a] active:scale-[0.98] disabled:opacity-50"
        >
          {answeredSlots.length ? "Review questions" : "Answer questions"}
        </button>
      )}
    </div>
  );

  if (done) {
    return (
      <div className="space-y-2 rounded-2xl bg-[#faf6ec] p-3.5 ring-1 ring-[#e7dfd0] sm:p-4">
        <p className="text-xs font-bold uppercase tracking-wide text-[#7d7260]">
          Your direction{refreshing ? " · updating preview…" : ""}
        </p>
        {summary}
      </div>
    );
  }

  const showTextInput = slot.kind === "text" || allowOwnWords;
  return (
    <div className="space-y-3 rounded-2xl bg-[#faf6ec] p-3.5 ring-1 ring-[#e7dfd0] sm:p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <p className="text-xs font-bold uppercase tracking-wide text-[#7d7260]">
          {heading}
          {refreshing ? " · updating preview…" : ""}
        </p>
        <span className="ml-auto shrink-0 text-xs font-bold text-[#12572f]" aria-live="polite">
          {step + 1} of {slots.length}
        </span>
      </div>
      <div
        className="h-1.5 overflow-hidden rounded-full bg-[#e7dfd0]"
        role="progressbar"
        aria-valuemin={1}
        aria-valuemax={slots.length}
        aria-valuenow={step + 1}
        aria-label={`Question ${step + 1} of ${slots.length}`}
      >
        <div
          className="h-full rounded-full bg-[#176b3a] transition-all"
          style={{ width: `${((step + 1) / slots.length) * 100}%` }}
        />
      </div>
      {summary}

      <div aria-live="polite">
        <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#176b3a]">
          {slot.label}
        </p>
        <p className="mt-0.5 text-[15px] font-semibold leading-snug text-[#1b1c19]">
          {slot.question}
        </p>
      </div>

      {slot.options && slot.options.length > 0 && (
        <div
          role="radiogroup"
          aria-label={slot.question}
          className={`grid grid-cols-1 gap-2 ${slot.options.length > 1 && slot.options.every((o) => o.label.length <= 30) ? "min-[520px]:grid-cols-2" : ""}`}
        >
          {slot.options.map((o) => {
            const active = !text.trim() && selected === o.value;
            return (
              <button
                key={o.value || "later"}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={disabled}
                onClick={() => {
                  setSelected(o.value);
                  setText("");
                }}
                className={`flex min-h-11 w-full flex-wrap items-center gap-x-2 gap-y-1.5 rounded-2xl px-3.5 py-2.5 text-left text-sm font-medium transition active:scale-[0.99] disabled:opacity-50 ${
                  active
                    ? "bg-[#eef6ee] text-[#0b3820] ring-2 ring-[#176b3a]"
                    : "bg-white text-[#453f33] ring-1 ring-[#d8cdb6] hover:ring-[#176b3a]"
                }`}
              >
                <span className="flex min-w-0 flex-1 basis-40 items-center gap-2">
                  <span
                    aria-hidden
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 text-[11px] ${
                      active
                        ? "border-[#176b3a] bg-[#176b3a] text-[#ffd964]"
                        : "border-[#d8cdb6] text-transparent"
                    }`}
                  >
                    ✓
                  </span>
                  <span className="min-w-0 break-words leading-snug">{o.label}</span>
                </span>
                {o.recommended && (
                  <span className="ml-auto shrink-0 whitespace-nowrap rounded-full bg-[#ffd964]/70 px-2 py-0.5 text-[11px] font-bold text-[#0b3820]">
                    ★ Recommended
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {showTextInput && (
        <label className="block">
          <span className="text-xs font-semibold text-[#5d5546]">
            {slot.kind === "text"
              ? slot.options?.length
                ? "…or type your own answer"
                : "Type your answer"
              : "…or describe it in your own words"}
          </span>
          <input
            type="text"
            autoFocus={autoFocusText && slot.kind === "text"}
            value={text}
            disabled={disabled}
            aria-label={slot.question}
            placeholder={slot.placeholder ?? "Type here…"}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (!disabled) advance(commit(draftValue));
              }
            }}
            className="mt-1 w-full rounded-xl border border-[#e7dfd0] bg-white px-3 py-2.5 text-sm text-[#1b1c19] outline-none transition focus:border-[#176b3a] focus:ring-2 focus:ring-[#ffd964]/60 disabled:opacity-50"
          />
          {text.trim() && (
            <span className="mt-1 block text-xs font-medium text-[#176b3a]">
              We&rsquo;ll use “{text.trim()}”.
            </span>
          )}
        </label>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-dashed border-[#e7dfd0] pt-3">
        {step > 0 && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => setStep(step - 1)}
            className="shrink-0 whitespace-nowrap rounded-full border border-[#d8cdb6] bg-white px-4 py-2.5 text-sm font-semibold text-[#453f33] transition hover:bg-[#fffdf7] active:scale-[0.98] disabled:opacity-50"
          >
            ← Back
          </button>
        )}
        <button
          type="button"
          disabled={disabled}
          onClick={() => advance(commit(draftValue))}
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[#0b3820] px-5 py-2.5 text-sm font-bold text-[#ffd964] shadow-sm transition hover:bg-[#12572f] active:scale-[0.98] disabled:opacity-50"
        >
          {isLast ? completeLabel : "Next →"}
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => advance(commit(""))}
          className="shrink-0 whitespace-nowrap rounded-full px-3 py-2.5 text-sm font-semibold text-[#5d5546] underline decoration-[#d8cdb6] decoration-2 underline-offset-2 transition hover:text-[#0b3820] disabled:opacity-50"
        >
          Skip question
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            const next = commit(draftValue);
            setDone(true);
            if (onJustBuild) onJustBuild(next);
            else onComplete?.(next);
          }}
          className="shrink-0 whitespace-nowrap rounded-full border border-[#d8cdb6] bg-white px-4 py-2.5 text-sm font-semibold text-[#12572f] transition hover:border-[#176b3a] hover:bg-[#eef6ee] active:scale-[0.98] disabled:opacity-50 sm:ml-auto"
        >
          {justBuildLabel}
        </button>
      </div>
      {skipped.size > 0 && (
        <p className="text-xs text-[#a89a7d]">
          Skipped questions use Urbis&rsquo;s best judgement — tap an answer
          above anytime to change it.
        </p>
      )}
    </div>
  );
}

export function announceUrbisArrival(href: string) {
  window.dispatchEvent(new CustomEvent("urbis:arrival", { detail: { href } }));
}

/** "Just created" pill rendered beside a ?highlight= record on list pages. */
export function JustCreatedBadge({ updated = false }: { updated?: boolean }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#0b3820] px-2 py-0.5 text-[11px] font-bold text-[#ffd964]">
      <Icon name="sparkles" className="h-3 w-3" />
      {updated ? "Just updated" : "Just created"}
    </span>
  );
}

/* ================= arrival banner + highlight ================= */

interface Arrival {
  created: boolean;
  updated: boolean;
  undo?: string;
  highlight?: string;
  /** Full query string, so a dismissed arrival is not shown again. */
  key: string;
}

function arrivalFrom(search: string, pathname: string): Arrival | null {
  const params = new URLSearchParams(search);
  const created = params.get("created") === "1";
  const updated = params.get("updated") === "1";
  const undo = params.get("undo") ?? undefined;
  const highlight = params.get("highlight") ?? undefined;
  if (!created && !updated && !undo) return null;
  // The page/form builders already show their own CreatedBanner with
  // Undo for ?created=1 — never stack a second banner there.
  if (
    created &&
    (/^\/dashboard\/pages\/[^/]+$/.test(pathname) ||
      /^\/dashboard\/forms\/[^/]+\/builder$/.test(pathname))
  ) {
    return null;
  }
  return { created, updated, undo, highlight, key: `${pathname}?${search}` };
}

/**
 * Mounted once by UrbisFloating in the dashboard layout, so it covers
 * every destination app without each detail page opting in: shows
 * "Just created/updated by Urbis" with Undo, and scrolls the
 * ?highlight=<id> record (marked data-urbis-highlight on list pages)
 * into view with a green ring.
 */
function UrbisArrival() {
  const pathname = usePathname();
  const router = useRouter();
  const [arrival, setArrival] = useState<Arrival | null>(null);
  const [state, setState] = useState<"idle" | "undoing" | "undone" | "error">("idle");
  const [message, setMessage] = useState("");
  const dismissed = useRef<Set<string>>(new Set());

  const check = useCallback((search: string, path: string) => {
    const next = arrivalFrom(search, path);
    if (!next || dismissed.current.has(next.key)) return;
    setArrival((prev) => (prev?.key === next.key ? prev : next));
    setState("idle");
    setMessage("");
  }, []);

  // Fresh load / navigation to another app page.
  useEffect(() => {
    check(window.location.search, pathname);
  }, [pathname, check]);

  // Same-page destination (announced before router.push) + back/forward.
  useEffect(() => {
    const onArrival = (e: Event) => {
      const href = (e as CustomEvent<{ href?: string }>).detail?.href ?? "";
      const [path, query = ""] = href.split("?");
      if (path) check(`?${query}`, path);
    };
    const onPop = () => check(window.location.search, window.location.pathname);
    window.addEventListener("urbis:arrival", onArrival);
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("urbis:arrival", onArrival);
      window.removeEventListener("popstate", onPop);
    };
  }, [check]);

  // Scroll the highlighted record into view (retry while the
  // destination page is still rendering after navigation).
  const highlight = arrival?.highlight;
  useEffect(() => {
    if (!highlight) return;
    let tries = 0;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const attempt = () => {
      const el = document.querySelector(
        `[data-urbis-highlight="${CSS.escape(highlight)}"]`,
      );
      if (el) {
        el.classList.add("ring-2", "ring-inset", "ring-[#176b3a]", "bg-[#eef6ee]");
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      } else if (++tries < 4) {
        timers.push(setTimeout(attempt, 350 * tries));
      }
    };
    timers.push(setTimeout(attempt, 120));
    return () => timers.forEach(clearTimeout);
  }, [highlight, pathname]);

  if (!arrival) return null;

  const stripParams = () => {
    const url = new URL(window.location.href);
    for (const k of ["created", "updated", "undo"]) url.searchParams.delete(k);
    window.history.replaceState(null, "", url.toString());
  };
  const dismiss = () => {
    dismissed.current.add(arrival.key);
    stripParams();
    setArrival(null);
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className="anim-pop fixed bottom-5 left-3 right-3 z-50 sm:right-auto sm:max-w-sm"
    >
      <div className="flex items-start gap-3 rounded-3xl border border-[#b9dfc2] bg-[#fffdf7] px-4 py-3.5 shadow-[0_24px_50px_-20px_rgba(11,56,32,0.55)]">
        <UrbisOrb size={34} idSuffix="arrival" className="mt-0.5" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold leading-snug text-[#0b3820]">
            {state === "undone"
              ? message || "Undone."
              : arrival.updated
                ? "Updated by Urbis — here is the record."
                : "Just created by Urbis — here it is."}
          </p>
          {state !== "undone" && arrival.highlight && (
            <p className="mt-0.5 text-xs text-[#5d5546]">
              Highlighted for you on this page.
            </p>
          )}
          {state === "error" && (
            <p role="alert" className="mt-1 text-xs font-medium text-red-700">
              {message}
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {arrival.undo && state !== "undone" && (
              <button
                type="button"
                disabled={state === "undoing"}
                onClick={async () => {
                  setState("undoing");
                  try {
                    const r = await undoUrbis(arrival.undo!);
                    if (r.ok) {
                      setState("undone");
                      setMessage(r.message);
                      stripParams();
                      router.refresh();
                    } else {
                      setState("error");
                      setMessage(r.message);
                    }
                  } catch {
                    setState("error");
                    setMessage("Undo did not go through — check the record before retrying.");
                  }
                }}
                className="rounded-full border border-[#b9dfc2] bg-white px-3.5 py-1.5 text-[13px] font-semibold text-[#12572f] transition hover:bg-[#eef6ee] active:scale-[0.98] disabled:opacity-50"
              >
                {state === "undoing" ? "Undoing…" : "Undo"}
              </button>
            )}
            <button
              type="button"
              onClick={dismiss}
              className="rounded-full bg-[#0b3820] px-3.5 py-1.5 text-[13px] font-bold text-[#ffd964] transition hover:bg-[#12572f] active:scale-[0.98]"
            >
              {state === "undone" ? "Close" : "Got it"}
            </button>
          </div>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss"
          className="shrink-0 rounded-full p-1 text-[#7d7260] transition hover:bg-[#faf6ec] hover:text-[#0b3820]"
        >
          <Icon name="x" className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

/* ================= compact panel ================= */

type Phase = "idle" | "thinking" | "card" | "done";

export function UrbisPanel({
  compact = false,
  initial = "",
  autoAsk = false,
  examples,
  onNavigate,
}: {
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
  /** Called right before auto-navigating to the destination (the
   * floating panel closes itself so it does not cover the record). */
  onNavigate?: () => void;
}) {
  const [prompt, setPrompt] = useState(initial);
  const [fetchedChips, setFetchedChips] = useState<UrbisChip[] | null>(null);
  const chips: UrbisChip[] = examples
    ? examples.map((e) => (typeof e === "string" ? { label: e, prompt: e } : e))
    : fetchedChips ?? [];

  useEffect(() => {
    if (examples !== undefined) return;
    let cancelled = false;
    urbisChips()
      .then((c) => {
        if (!cancelled) setFetchedChips(c);
      })
      .catch(() => {
        if (!cancelled) setFetchedChips([]);
      });
    return () => {
      cancelled = true;
    };
  }, [examples]);

  const [phase, setPhase] = useState<Phase>("idle");
  const [preview, setPreview] = useState<UrbisPreview | null>(null);
  const [edited, setEdited] = useState<Record<string, string>>({});
  const [targetId, setTargetId] = useState<string | undefined>();
  const [result, setResult] = useState<UrbisResult | null>(null);
  const [listening, setListening] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [guided, setGuided] = useState<GuidedAnswerMap>({});
  /** Question slots frozen at first preview (answers re-preview
   *  with merged fields; the flow must not shrink mid-answer). */
  const [questionSlots, setQuestionSlots] = useState<GuidedSlot[]>([]);
  /** Clarify memory: the question the next typed message answers. */
  const [pendingClarify, setPendingClarify] =
    useState<UrbisPendingClarify | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [previewStale, setPreviewStale] = useState(false);
  const [undoError, setUndoError] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);
  /** One Confirm at a time, even on a double-tap in the same tick. */
  const confirmLock = useRef(false);
  const refreshSeq = useRef(0);
  // The ORIGINAL prompt as typed — Confirm must execute this, never a
  // truncated/parsed echo of it (long briefs lost their tail).
  const [askedPrompt, setAskedPrompt] = useState("");
  const router = useRouter();
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const autoAsked = useRef(false);
  useEffect(() => {
    if (autoAsk && initial.trim() && !autoAsked.current) {
      autoAsked.current = true;
      void ask(initial, { pending: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoAsk, initial]);

  async function ask(
    p: string,
    opts?: { pending?: UrbisPendingClarify | null },
  ) {
    if (!p.trim() || phase === "thinking" || confirmLock.current) return;
    setPhase("thinking");
    setResult(null);
    setPreview(null);
    setTargetId(undefined);
    setGuided({});
    setQuestionSlots([]);
    setNotice(null);
    setUndoError(null);
    setPreviewStale(false);
    setAskedPrompt(p);
    try {
      // Typed replies carry the pending clarify question; chips and
      // hand-offs pass pending: null (fresh asks, never answers).
      const pv = await previewUrbis(p, undefined, {
        pending: opts && "pending" in opts ? opts.pending : pendingClarify,
      });
      setPreview(pv);
      setPendingClarify(pv.pending ?? null);
      // Confirm executes the merged prompt when this answered a
      // clarify question, else the prompt as typed.
      setAskedPrompt(pv.effectivePrompt ?? p);
      setEdited(urbisEditedFields(pv));
      setQuestionSlots(pv.answer ? [] : urbisQuestionSlots(pv.parsed));
      if (pv.matches?.length === 1) setTargetId(pv.matches[0].id);
      setPhase(pv.answer ? "done" : "card");
    } catch {
      setPhase("idle");
      setNotice("Urbis could not reach the workspace just now. Nothing was changed — try again.");
    }
  }

  async function confirm() {
    if (!preview || phase === "thinking" || refreshing ||
        previewStale || confirmLock.current) return;
    confirmLock.current = true;
    try {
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
        askedPrompt || preview.parsed.prompt,
        edited,
        targetId,
        guided as GuidedAnswers,
        preview.toolRunId,
        // Exactly the previewed draft (seed + guided baked in).
        preview.pinned,
      );
      setResult(r);
      setPhase("done");
      if (!r.ok) return;
      // Directly to the destination app page — the record itself,
      // with Undo carried along (see urbisDestination/UrbisArrival).
      // Deletes return null here and stay with the result banner.
      const dest = urbisDestination(r, preview.parsed.kind);
      if (dest) {
        announceUrbisArrival(dest);
        onNavigate?.();
        router.push(dest);
      } else {
        router.refresh();
      }
    } catch {
      setPhase("card");
      setNotice(
        "That did not go through. Check Recent Urbis actions before retrying, so nothing is created twice.",
      );
    } finally {
      confirmLock.current = false;
    }
  }

  /**
   * Guided answers / name edits re-preview with the SAME seed, so
   * the plan and pinned draft always include them — Confirm builds
   * exactly what the card shows, never a fresh regeneration.
   */
  async function refreshPreview(nextGuided: GuidedAnswerMap) {
    if (!preview || result) return;
    const seq = ++refreshSeq.current;
    setGuided(nextGuided);
    setRefreshing(true);
    try {
      const pv = await previewUrbis(askedPrompt || preview.parsed.prompt,
        undefined, {
          guided: nextGuided as GuidedAnswers,
          seed: preview.pinned?.seed,
          nameOverride: edited.name?.trim() || undefined,
        });
      if (refreshSeq.current !== seq) return;
      setPreview(pv);
      // Answers may supply detail fields (amount/date/…): fill the
      // still-empty ones from the re-preview, never clobber edits.
      setEdited((prev) => {
        const filled = { ...prev };
        for (const [k, v] of Object.entries(urbisEditedFields(pv)))
          if (!filled[k]?.trim() && v.trim()) filled[k] = v;
        return filled;
      });
      setPreviewStale(false);
    } catch {
      if (refreshSeq.current !== seq) return;
      setPreviewStale(true);
    } finally {
      if (refreshSeq.current === seq) setRefreshing(false);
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

  const p = preview?.parsed;
  const isDelete = p?.kind === "delete";
  const busy = phase === "thinking";

  return (
    <div
      className={
        compact
          ? ""
          : "relative overflow-hidden rounded-[1.75rem] border border-[#e7dfd0] bg-gradient-to-b from-[#fffdf7] via-[#faf6ec] to-[#f3ecdc] p-4 shadow-[0_20px_50px_-28px_rgba(11,56,32,0.5)] sm:p-5"
      }
    >
      {!compact && (
        <>
          <div aria-hidden className="pointer-events-none absolute -left-16 -top-16 h-44 w-44 rounded-full bg-[#ffd964]/35 blur-3xl" />
          <div aria-hidden className="pointer-events-none absolute -right-12 top-6 h-36 w-36 rounded-full bg-[#57a86e]/25 blur-3xl" />
        </>
      )}
      <div className="relative">
        <div className="flex items-center gap-3">
          <UrbisOrb size={compact ? 36 : 46} idSuffix={compact ? "panel-c" : "panel"} halo={!compact} />
          <div className="min-w-0 flex-1">
            {!compact && (
              <p className="text-[15px] font-extrabold tracking-tight text-[#1b1c19]">
                Quick ask
              </p>
            )}
            <p className="text-xs leading-relaxed text-[#5d5546]">
              {compact
                ? "Your own AI — it confirms before changing anything, then takes you straight to it."
                : "Ask Urbis AI — one-off questions and actions, confirmed by you first. Confirm takes you straight to the record. For a saved build with history & versions, start a build project below."}
            </p>
          </div>
        </div>

        {/* Composer — same pill as the console */}
        <div
          className={`mt-3 flex items-end gap-2 rounded-[1.4rem] border bg-white p-1.5 shadow-[0_14px_36px_-18px_rgba(11,56,32,0.45)] transition ${
            listening
              ? "border-red-300 ring-4 ring-red-100"
              : "border-[#e7dfd0] focus-within:border-[#176b3a] focus-within:ring-4 focus-within:ring-[#ffd964]/50"
          }`}
        >
          <AutoGrowTextarea
            ref={inputRef}
            value={prompt}
            ariaLabel="Quick ask — Ask Urbis AI"
            onChange={setPrompt}
            onEnter={() => void ask(prompt)}
            placeholder={
              listening
                ? "Listening… speak now"
                : pendingClarify
                  ? "Type your answer — Urbis remembers the question…"
                  : "Ask Urbis — e.g. create a ticket, show overdue invoices, or paste a long brief…"
            }
            className="max-h-40 px-3 py-2 text-sm leading-relaxed text-[#1b1c19] outline-none placeholder:text-[#a89a7d]"
          />
          <button
            type="button"
            onClick={voice}
            title="Voice input"
            aria-label="Voice input"
            aria-pressed={listening}
            className={`mb-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition active:scale-95 ${
              listening
                ? "animate-pulse bg-red-600 text-white"
                : "bg-[#faf6ec] text-[#5d5546] ring-1 ring-[#e7dfd0] hover:bg-[#eef6ee] hover:text-[#0b3820]"
            }`}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className="h-[18px] w-[18px]" aria-hidden>
              <rect x="9" y="2.5" width="6" height="11" rx="3" />
              <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3.5" />
            </svg>
          </button>
          <button
            type="button"
            onClick={() => void ask(prompt)}
            disabled={!prompt.trim() || busy}
            aria-label="Ask Urbis"
            className="mb-0.5 flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-[#0b3820] px-4 text-sm font-bold text-[#ffd964] shadow-[0_10px_24px_-10px_rgba(11,56,32,0.8)] transition hover:bg-[#12572f] active:scale-95 disabled:cursor-not-allowed disabled:opacity-35 disabled:shadow-none"
          >
            {busy ? (
              <>
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-[#ffd964]/40 border-t-[#ffd964]" aria-hidden />
                <span className="hidden sm:inline">Thinking</span>
              </>
            ) : (
              <>
                Ask
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden>
                  <path d="M12 19V5M5 12l7-7 7 7" />
                </svg>
              </>
            )}
          </button>
        </div>

        {pendingClarify && phase !== "thinking" && (
          <p role="status" className="anim-pop mt-3 flex items-center justify-between gap-3 rounded-2xl bg-[#eef6ee] px-3.5 py-2.5 text-sm font-medium text-[#0b3820] ring-1 ring-[#b9dfc2]">
            <span className="min-w-0">
              Urbis is waiting on your answer: {pendingClarify.question}
            </span>
            <button
              type="button"
              onClick={() => {
                setPendingClarify(null);
                setPreview(null);
                setPhase("idle");
                inputRef.current?.focus();
              }}
              className="shrink-0 rounded-full border border-[#b9dfc2] bg-white px-3 py-1 text-xs font-semibold text-[#12572f] transition hover:bg-[#dcefe0] active:scale-[0.98]"
            >
              Cancel question
            </button>
          </p>
        )}

        {notice && (
          <p role="alert" className="anim-pop mt-3 flex items-center justify-between gap-3 rounded-2xl bg-amber-50 px-3.5 py-2.5 text-sm font-medium text-amber-900 ring-1 ring-amber-200">
            {notice}
            <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className="shrink-0 rounded-full p-1 hover:bg-amber-100">
              <Icon name="x" className="h-4 w-4" />
            </button>
          </p>
        )}

        {phase === "idle" && chips.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {chips.map((chip) => (
              <button
                key={chip.prompt}
                type="button"
                onClick={() => {
                  setPrompt(chip.prompt);
                  void ask(chip.prompt, { pending: null });
                }}
                className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[#e7dfd0] bg-white/85 px-3 py-1.5 text-xs font-medium text-[#2e2a22] shadow-sm transition hover:border-[#176b3a] hover:bg-[#eef6ee] hover:text-[#0b3820] active:scale-[0.98]"
              >
                <Icon name="sparkles" className="h-3 w-3 shrink-0 text-[#176b3a]" />
                <span className="truncate">{chip.label}</span>
              </button>
            ))}
          </div>
        )}
        {phase === "idle" && examples === undefined && fetchedChips === null && (
          <p className="mt-3 text-xs text-[#a89a7d]">Loading suggestions from your workspace…</p>
        )}

        {busy && !preview && (
          <div role="status" aria-live="polite" className="mt-4 flex items-center gap-2.5 rounded-3xl rounded-tl-lg border border-[#e7dfd0] bg-[#fffdf7] px-4 py-3 text-sm font-medium text-[#5d5546]">
            <span className="flex gap-1" aria-hidden>
              {[0, 1, 2].map((i) => (
                <span key={i} className="h-2 w-2 animate-bounce rounded-full bg-[#176b3a]" style={{ animationDelay: `${i * 0.15}s` }} />
              ))}
            </span>
            Urbis is understanding…
          </div>
        )}

        {preview && phase !== "thinking" && (
          <div
            aria-live="polite"
            className={`anim-rise mt-4 overflow-hidden rounded-3xl rounded-tl-lg border bg-[#fffdf7] shadow-[0_16px_40px_-24px_rgba(11,56,32,0.5)] ${
              isDelete ? "border-red-300" : "border-[#e7dfd0]"
            }`}
          >
            <div className="px-4 py-4">
              {preview.answer ? (
                <>
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-[#1b1c19]">
                    {preview.answer}
                  </p>
                  <AnswerLinks links={preview.answerLinks} />
                </>
              ) : p?.kind === "clarify" ? (
                <>
                  <p className="flex items-start gap-2 text-sm font-semibold text-[#1b1c19]">
                    <Icon name="sparkles" className="mt-0.5 h-4 w-4 shrink-0 text-[#176b3a]" />
                    {p.clarify?.question}
                  </p>
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    {(p.clarify?.options ?? []).map((o) => (
                      <button
                        key={o}
                        type="button"
                        onClick={() => {
                          setPrompt(o);
                          void ask(o, { pending: pendingClarify });
                        }}
                        className="rounded-full border border-[#b9dfc2] bg-[#eef6ee] px-3 py-1.5 text-[13px] font-medium text-[#0b3820] transition hover:bg-[#dcefe0] active:scale-[0.98]"
                      >
                        {o}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        setPendingClarify(null);
                        setPreview(null);
                        setPhase("idle");
                        inputRef.current?.focus();
                      }}
                      className="px-2 py-1.5 text-xs font-semibold text-[#5d5546] underline decoration-[#d8cdb6] decoration-2 underline-offset-2 hover:text-[#0b3820]"
                    >
                      Cancel question
                    </button>
                  </div>
                  {(p.awaiting === "amount" || p.awaiting === "date") && !result && (
                    <div className="mt-3">
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                        {Object.entries(edited).map(([k, v]) => (
                          <label key={k} className="text-xs font-semibold capitalize text-[#5d5546]">
                            {k.replace(/_/g, " ")}
                            <input
                              value={v}
                              inputMode={k === "amount" ? "numeric" : undefined}
                              placeholder={k === "amount" ? "e.g. 5000" : k === "date" ? "YYYY-MM-DD" : ""}
                              onChange={(e) => setEdited({ ...edited, [k]: e.target.value })}
                              className="mt-1 w-full rounded-xl border border-[#e7dfd0] bg-white px-2.5 py-1.5 text-sm font-normal normal-case text-[#1b1c19] outline-none transition focus:border-[#176b3a] focus:ring-2 focus:ring-[#ffd964]/60"
                            />
                          </label>
                        ))}
                      </div>
                      <button
                        type="button"
                        onClick={() => void confirm()}
                        disabled={!!urbisConfirmBlocked(preview, edited, targetId)}
                        className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-[#0b3820] px-4 py-2 text-sm font-bold text-[#ffd964] shadow-sm transition hover:bg-[#12572f] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Icon name="check" className="h-4 w-4" /> Confirm
                      </button>
                      {urbisConfirmBlocked(preview, edited, targetId) && (
                        <span className="ml-2 text-xs text-[#a89a7d]">
                          {urbisConfirmBlocked(preview, edited, targetId)}
                        </span>
                      )}
                    </div>
                  )}
                  <p className="mt-2 text-xs text-[#a89a7d]">
                    Or type your answer above — Urbis remembers this question.
                  </p>
                </>
              ) : (
                <>
                  <p className="flex items-start gap-2.5 text-sm font-semibold leading-snug text-[#1b1c19]">
                    <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${isDelete ? "bg-red-700 text-white" : "bg-[#0b3820] text-[#ffd964]"}`}>
                      <Icon name={isDelete ? "trash" : p?.kind === "update" ? "edit" : p?.kind === "generate" ? "sparkles" : "plus"} className="h-4 w-4" />
                    </span>
                    <span className="min-w-0 pt-1">
                      {p?.summary}
                      {!result && (
                        <span className="ml-2 inline-block rounded-full bg-[#ffd964]/70 px-2 py-0.5 align-middle text-[11px] font-bold text-[#0b3820]">
                          Waiting for your confirm
                        </span>
                      )}
                    </span>
                  </p>
                  {preview.plan && preview.plan.length > 0 && (
                    <ol className="mt-3 space-y-1.5">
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

                  {!result && questionSlots.length > 0 && !preview.toolRunId && (
                    <div className="mt-3">
                      <GuidedQuestionFlow
                        slots={questionSlots}
                        answers={guided}
                        refreshing={refreshing}
                        onAnswers={(next) => void refreshPreview(next)}
                      />
                    </div>
                  )}

                  {preview.error && (
                    <p role="alert" className="mt-3 flex items-start gap-2 rounded-2xl bg-red-50 px-3.5 py-2.5 text-sm font-medium text-red-800 ring-1 ring-red-200">
                      <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
                      {preview.error}
                    </p>
                  )}
                  {preview.warning && (
                    <p className="mt-3 flex items-start gap-2 rounded-2xl bg-amber-50 px-3.5 py-2.5 text-sm font-medium text-amber-900 ring-1 ring-amber-200">
                      <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
                      {preview.warning}
                    </p>
                  )}
                  {previewStale && (
                    <p role="alert" className="mt-3 flex items-start gap-2 rounded-2xl bg-amber-50 px-3.5 py-2.5 text-sm font-medium text-amber-900 ring-1 ring-amber-200">
                      <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
                      The preview could not refresh, so Confirm is paused — it must
                      never build a different design than this card shows. Change an
                      answer above to retry.
                    </p>
                  )}

                  {preview.matches && preview.matches.length > 0 && (
                    <fieldset className="mt-3">
                      <legend className="text-xs font-bold uppercase tracking-wide text-[#7d7260]">
                        {preview.matches.length > 1
                          ? `Which ${p?.entity ?? "record"} exactly?`
                          : "Matching record"}
                      </legend>
                      <div className="mt-1.5 space-y-1.5">
                        {preview.matches.map((m) => {
                          const selected = targetId === m.id;
                          return (
                            <label
                              key={m.id}
                              className={`flex cursor-pointer items-center gap-2.5 rounded-2xl px-3 py-2 text-sm ring-1 transition ${
                                selected
                                  ? "bg-[#eef6ee] ring-2 ring-[#176b3a]"
                                  : "bg-white ring-[#e7dfd0] hover:ring-[#b9dfc2]"
                              }`}
                            >
                              <input
                                type="radio"
                                name="urbis-target"
                                checked={selected}
                                onChange={() => setTargetId(m.id)}
                                className="h-4 w-4 shrink-0 accent-[#0b3820]"
                              />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate font-semibold text-[#1b1c19]">{m.label}</span>
                                {m.detail && (
                                  <span className="block truncate text-xs text-[#7d7260]">{m.detail}</span>
                                )}
                              </span>
                              {selected && <Icon name="check" className="h-4 w-4 shrink-0 text-[#176b3a]" />}
                            </label>
                          );
                        })}
                      </div>
                    </fieldset>
                  )}

                  {p && Object.keys(edited).length > 0 && !result && (
                    <div className="mt-3">
                      <p className="text-xs font-bold uppercase tracking-wide text-[#7d7260]">
                        Details — edit anything before confirming
                      </p>
                      <div className="mt-1.5 grid grid-cols-2 gap-2 sm:grid-cols-3">
                        {Object.entries(edited).map(([k, v]) => (
                          <label key={k} className="text-xs font-semibold capitalize text-[#5d5546]">
                            {k.replace(/_/g, " ")}
                            <input
                              value={v}
                              onChange={(e) => setEdited({ ...edited, [k]: e.target.value })}
                              onBlur={() => {
                                if (k === "name" && p.kind === "generate" &&
                                    (p.entity === "page" || p.entity === "form") &&
                                    v.trim() &&
                                    v.trim() !== String(p.fields.name ?? ""))
                                  void refreshPreview(guided);
                              }}
                              className="mt-1 w-full rounded-xl border border-[#e7dfd0] bg-white px-2.5 py-1.5 text-sm font-normal normal-case text-[#1b1c19] outline-none transition focus:border-[#176b3a] focus:ring-2 focus:ring-[#ffd964]/60"
                            />
                          </label>
                        ))}
                      </div>
                    </div>
                  )}

                  {!result && (
                    <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-dashed border-[#e7dfd0] pt-3.5">
                      <button
                        type="button"
                        onClick={() => void confirm()}
                        disabled={
                          refreshing || previewStale ||
                          !!urbisConfirmBlocked(preview, edited, targetId)
                        }
                        className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-bold shadow-sm transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 ${
                          isDelete
                            ? "bg-red-700 text-white hover:bg-red-800"
                            : "bg-[#0b3820] text-[#ffd964] hover:bg-[#12572f]"
                        }`}
                      >
                        <Icon name={isDelete ? "trash" : "check"} className="h-4 w-4" />
                        {isDelete
                          ? "Yes, delete"
                          : preview.toolPending && !preview.toolRunId
                            ? "Preview exact action"
                            : "Confirm"}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPreview(null);
                          setPendingClarify(null);
                          setPhase("idle");
                          inputRef.current?.focus();
                        }}
                        className="rounded-full border border-[#d8cdb6] bg-white px-4 py-2 text-sm font-semibold text-[#453f33] transition hover:bg-[#faf6ec] active:scale-[0.98]"
                      >
                        Cancel
                      </button>
                      <span className="w-full text-xs leading-relaxed text-[#a89a7d] sm:w-auto sm:flex-1">
                        {refreshing
                          ? "Updating the preview with your direction…"
                          : preview.toolRunId
                          ? "This exact preview is what will run — cancel and re-ask to change it."
                          : "Edit any field above before confirming — Urbis learns your corrections."}
                      </span>
                    </div>
                  )}
                </>
              )}
            </div>

            {result && (
              <div
                role="status"
                className={`flex flex-wrap items-center gap-2 border-t px-4 py-3 ${
                  result.ok ? "border-[#b9dfc2] bg-[#eef6ee]" : "border-red-200 bg-red-50"
                }`}
              >
                <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${result.ok ? "bg-[#176b3a] text-white" : "bg-red-700 text-white"}`}>
                  <Icon name={result.ok ? "check" : "x"} className="h-3.5 w-3.5" />
                </span>
                <span className={`min-w-0 flex-1 text-sm font-semibold ${result.ok ? "text-[#0b3820]" : "text-red-800"}`}>
                  {result.message}
                </span>
                {result.ok &&
                  urbisResultLinks(result).map((l) => (
                    <Link
                      key={l.label + l.href}
                      href={l.href}
                      className="inline-flex items-center gap-1 rounded-full bg-[#0b3820] px-3 py-1.5 text-xs font-bold text-[#ffd964] transition hover:bg-[#12572f] active:scale-[0.98]"
                    >
                      {l.label} <Icon name="arrow" className="h-3.5 w-3.5" />
                    </Link>
                  ))}
                {result.actionId && result.ok && (
                  <button
                    type="button"
                    disabled={undoing}
                    onClick={async () => {
                      if (undoing) return;
                      setUndoing(true);
                      setUndoError(null);
                      try {
                        const u = await undoUrbis(result.actionId!);
                        if (u.ok) {
                          setResult(u);
                          router.refresh();
                        } else {
                          // Keep the created result: retry retries
                          // the undo, never re-asks the create.
                          setUndoError(u.message);
                        }
                      } catch {
                        setUndoError(
                          "Undo did not go through — check the record, then retry the undo.");
                      } finally {
                        setUndoing(false);
                      }
                    }}
                    className="rounded-full border border-[#b9dfc2] bg-white px-3 py-1.5 text-xs font-semibold text-[#12572f] transition hover:bg-[#dcefe0] active:scale-[0.98] disabled:opacity-50"
                  >
                    {undoing ? "Undoing…" : undoError ? "Retry undo" : "Undo"}
                  </button>
                )}
                {undoError && (
                  <span role="alert" className="w-full text-xs font-medium text-red-800">
                    {undoError} The record above still exists — retrying retries
                    the undo only, it will not create anything again.
                  </span>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function AnswerLinks({ links }: { links?: { label: string; href: string }[] }) {
  if (!links || links.length === 0) return null;
  return (
    <div className="mt-2.5 flex flex-wrap gap-1.5">
      {links.map((l) => (
        <Link
          key={l.label + l.href}
          href={l.href}
          className="inline-flex items-center gap-1 rounded-full bg-[#eef6ee] px-3 py-1.5 text-xs font-semibold text-[#0b3820] ring-1 ring-[#b9dfc2] transition hover:bg-[#dcefe0] active:scale-[0.98]"
        >
          {l.label} <Icon name="arrow" className="h-3.5 w-3.5" />
        </Link>
      ))}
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
      <UrbisArrival />
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Ask Urbis AI"
        aria-expanded={open}
        className="fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-full bg-[#0b3820] py-2 pl-2 pr-4 text-sm font-bold text-[#ffd964] shadow-[0_18px_40px_-14px_rgba(11,56,32,0.8)] ring-1 ring-[#ffd964]/40 transition hover:scale-105 hover:bg-[#12572f] active:scale-95"
      >
        <UrbisOrb size={30} idSuffix="floating" />
        Ask Urbis
      </button>
      {open && (
        <div className="anim-pop fixed inset-x-3 bottom-20 z-50 mx-auto max-w-xl sm:inset-x-auto sm:right-5 sm:w-[34rem]">
          <div className="max-h-[75dvh] overflow-y-auto rounded-[1.75rem] border border-[#e7dfd0] bg-[#fffdf7] p-4 shadow-[0_30px_70px_-24px_rgba(11,56,32,0.6)]">
            <UrbisPanel
              key={handoff}
              initial={handoff}
              autoAsk={!!handoff}
              onNavigate={() => setOpen(false)}
            />
          </div>
        </div>
      )}
    </>
  );
}
