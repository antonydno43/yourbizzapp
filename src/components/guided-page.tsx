"use client";

/**
 * Universal Urbis entry on the Pages page. Intent comes from the prompt
 * ONLY: a website/page prompt enters the guided flow (sequential
 * tailored questions — engine slots from questionsForRequest merged
 * with the legacy variant/goal/style + bracket name/city questions,
 * possibly none, then build); anything else (form, ticket, lead,
 * deal, invoice…) hands off to the universal Urbis panel's confirm
 * card instead of creating a page. No page is ever created from a
 * non-page prompt typed here.
 *
 * The questioning itself is the shared GuidedQuestionFlow (one
 * question at a time, progress, option cards, typed answers,
 * Next/Back, Skip question, "Just build" escape, editable answer
 * chips) — the same flow the console and compact panel show inside
 * their confirm cards. Answers are actually used: a typed shop name
 * becomes the page/business name, a typed city is answers.location
 * (city alias kept in sync), typed own words for variant/goal/style
 * are appended to the prompt the generator analyses, and every other
 * answer rides in the guided map createGuidedPage receives.
 */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { GuidedAnswers } from "@/lib/urbis/generate";
import type { GuidedSlot } from "@/lib/urbis/questions";
import { routePrompt } from "@/lib/urbis/route";
import { createGuidedPage } from "@/app/dashboard/pages/actions";
import {
  UrbisOrb, UrbisPanel, GuidedQuestionFlow, urbisQuestionSlots,
  type GuidedAnswerMap,
} from "@/components/urbis";

export function GuidedPageCreator({ orgName }: { orgName: string }) {
  const router = useRouter();
  const [prompt, setPrompt] = useState("");
  const [name, setName] = useState("");
  const [open, setOpen] = useState(false);
  const [questions, setQuestions] = useState<GuidedSlot[]>([]);
  const [answers, setAnswers] = useState<GuidedAnswerMap>({});
  const [busy, setBusyState] = useState(false);
  // Ref guard: state alone lets a double-Enter in the same tick start
  // two builds (two pages) before React re-renders with busy=true.
  const busyRef = useRef(false);
  const setBusy = (v: boolean) => { busyRef.current = v; setBusyState(v); };
  const [error, setError] = useState("");
  // Non-page prompt handed to the universal panel (confirm-card flow).
  const [handoff, setHandoff] = useState<{ prompt: string; entity: string | null } | null>(null);
  const [pending, setPending] = useState({ prompt: "", name: orgName });

  // Esc closes the wizard (never mid-build; answers are kept in state
  // if the same prompt is asked again within this mount).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) setOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, busy]);

  async function build(
    finalAnswers: GuidedAnswerMap,
    pagePrompt = pending.prompt,
    pageNameHint = pending.name,
    slots = questions,
  ) {
    if (busyRef.current) return; // double-Enter / double-click guard
    setBusy(true); setError("");
    try {
      // Resolve answers into what generation actually consumes.
      const typedName = (finalAnswers.businessName ?? "").trim();
      const pageName =
        typedName && typedName !== "workspace"
          ? typedName
          : pageNameHint || orgName;
      const city = (finalAnswers.city ?? finalAnswers.location ?? "").trim();
      const resolved: GuidedAnswerMap = {
        ...finalAnswers,
        businessName: pageName,
        ...(city ? { location: city, city } : {}),
      };
      // Typed own words for the legacy choice questions are not valid
      // variant/goal/style values — append them to the prompt the
      // generator analyses instead (engine slot answers stay in the
      // guided map for the wiring to apply).
      const extraWords: string[] = [];
      for (const slot of slots) {
        if (!["variant", "goal", "style"].includes(slot.id)) continue;
        const value = (finalAnswers[slot.id] ?? "").trim();
        if (value && !slot.options?.some((o) => o.value === value)) {
          extraWords.push(value);
          delete resolved[slot.id];
        }
      }
      const promptWithWords = extraWords.length
        ? `${pagePrompt}. ${extraWords.join(". ")}`
        : pagePrompt;
      const r = await createGuidedPage(
        promptWithWords, pageName, resolved as GuidedAnswers);
      if (r.ok && r.id) { setOpen(false); router.push(`/dashboard/pages/${r.id}?created=1`); }
      // Keep the wizard open on error so the answer can be fixed in place.
      else setError(r.message ?? "Could not create the page.");
    } catch (e) {
      // A thrown server action must not lock the wizard on "Building…".
      setError(`Could not create the page: ${e instanceof Error ? e.message : "network error"} — your answers are kept, try again.`);
    } finally { setBusy(false); }
  }

  function submit() {
    if (busyRef.current) return;
    const typed = prompt.trim();
    setError("");
    try {
      if (!typed) {
        // No prompt: the button itself is the explicit page request.
        const pageName = name.trim() || orgName;
        startGuided(`website for ${pageName}`, pageName);
        return;
      }
      const route = routePrompt(typed, "pages");
      if (!route.needsGuided) {
        // Form/ticket/lead/… — universal panel, confirm card, no page.
        setHandoff({ prompt: typed, entity: route.entity });
        return;
      }
      setHandoff(null);
      // Name: explicit input > name in the prompt > workspace name.
      const parsedName = String(route.parsed.fields.name ?? "").trim();
      startGuided(typed, name.trim() || parsedName || orgName);
    } catch (e) {
      setError(`Something went wrong: ${e instanceof Error ? e.message : "please try again"}`);
    }
  }

  function startGuided(pagePrompt: string, pageName: string) {
    // Only missing-slot questions (engine + legacy page, deduped);
    // a complete prompt returns [] and builds directly, no modal.
    const slots = urbisQuestionSlots({
      entity: "page", kind: "generate",
      prompt: pagePrompt, fields: { name: pageName },
    });
    setPending({ prompt: pagePrompt, name: pageName });
    setQuestions(slots);
    setAnswers({});
    if (!slots.length) {
      void build({}, pagePrompt, pageName, slots);
      return;
    }
    setOpen(true);
  }

  return (
    <div className="rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] p-5">
      <div className="flex items-center gap-3">
        <UrbisOrb size={38} />
        <div>
          <p className="font-semibold text-slate-900">Ask Urbis — website, form, ticket, anything</p>
          <p className="text-xs text-slate-500">Describe what you want in your own words. A website prompt gets a few quick questions, then builds from your workspace data; a form, ticket or lead prompt is handled as exactly that — never turned into a page.</p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <input id="urbis-prompt-input" value={prompt} onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") submit(); }}
          placeholder="e.g. Create a website for my salon — or: create a form for appointments"
          className="min-w-56 flex-1 scroll-mt-24 rounded-xl border border-slate-200 px-4 py-2.5 text-sm" />
        <input value={name} onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") submit(); }}
          placeholder={`Business name (${orgName})`}
          className="w-52 rounded-xl border border-slate-200 px-4 py-2.5 text-sm" />
        <button disabled={busy} onClick={submit}
          className="rounded-xl bg-emerald-900 px-5 py-2.5 text-sm font-semibold text-yellow-200 disabled:opacity-50">
          {busy && !open ? "Building…" : "✦ Ask Urbis"}</button>
      </div>
      {error && !open && <p className="mt-2 text-sm text-red-700">{error}</p>}
      {handoff && (
        <div className="mt-4 rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4">
          <p className="mb-3 text-sm font-medium text-slate-800">
            That&rsquo;s a {handoff.entity ?? "request"}, not a page — Urbis will handle it here. Nothing is created until you confirm.
          </p>
          <UrbisPanel key={handoff.prompt} compact initial={handoff.prompt} autoAsk />
        </div>
      )}
      {open && questions.length > 0 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal
          aria-label="A little direction first"
          onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) setOpen(false); }}>
          <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-3xl bg-[#fffdf7] p-5 shadow-2xl sm:p-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-xl font-bold text-slate-900">A little direction first</h3>
                <p className="text-sm text-slate-500">A few quick questions, tailored to your website prompt.</p>
              </div>
              <button aria-label="Close" disabled={busy} onClick={() => setOpen(false)}
                className="rounded-xl border border-slate-300 px-3 py-1.5 disabled:opacity-50">✕</button>
            </div>
            <div className="mt-4">
              <GuidedQuestionFlow
                slots={questions}
                answers={answers}
                onAnswers={setAnswers}
                onComplete={(next) => void build(next)}
                onJustBuild={(next) => void build(next)}
                disabled={busy}
                allowOwnWords
                autoFocusText
                completeLabel="✦ Build my page"
                heading="Tailored to your website"
              />
            </div>
            {busy && (
              <div className="mt-5" role="status" aria-live="polite">
                <p className="flex items-center gap-2 text-sm font-medium text-emerald-900">
                  <span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-emerald-800 border-t-transparent" />
                  Building your page from your answers…</p>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-200" aria-hidden>
                  <div className="h-full w-2/3 animate-pulse rounded-full bg-emerald-800" />
                </div>
              </div>
            )}
            {error && !busy && (
              <div className="mt-4 rounded-2xl border border-red-200 bg-red-50 px-4 py-3" role="alert">
                <p className="text-sm text-red-800">{error}</p>
                <p className="mt-1 text-xs text-red-700">Your answers are kept — tap an answer above to change it, or try again.</p>
                <button type="button" onClick={() => void build(answers)}
                  className="mt-2 rounded-lg bg-red-700 px-3.5 py-1.5 text-sm font-semibold text-white">
                  Try again</button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
