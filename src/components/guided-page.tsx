"use client";

/**
 * Universal Urbis entry on the Pages page. Intent comes from the prompt
 * ONLY: a website/page prompt enters the guided flow ("A little
 * direction first" — only the questions the prompt left unanswered,
 * possibly none, then build); anything else (form, ticket, lead, deal,
 * invoice…) hands off to the universal Urbis panel's confirm card
 * instead of creating a page. No page is ever created from a non-page
 * prompt typed here.
 *
 * Guided wizard: one question per step, options as selectable cards,
 * a free-text field on every step (type your shop name / city / your
 * own words instead of picking), Next/Back, progress, and "Skip and
 * build" as a secondary link. Root cause of the old dead-end modal:
 * brief-placeholder questions (businessName/location) carry a single
 * option ("Use my workspace name") and clicking an option was the only
 * way forward — no free text, no Next. Answers are actually used:
 * a typed shop name becomes the page/business name, a typed city is
 * answers.location, other typed words are appended to the prompt the
 * generator analyses, and picked variant/goal/style go in answers.
 */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { guidedQuestions, type GuidedAnswers, type GuidedQuestion } from "@/lib/urbis/generate";
import { routePrompt } from "@/lib/urbis/route";
import { createGuidedPage } from "@/app/dashboard/pages/actions";
import { UrbisOrb, UrbisPanel } from "@/components/urbis";

/** Free-text prompt/placeholder per question id. */
const FREE_TEXT: Record<string, { label: string; placeholder: string }> = {
  businessName: { label: "Or type your shop / business name", placeholder: "e.g. Sri Salon" },
  location: { label: "Or type your city", placeholder: "e.g. Chennai" },
  variant: { label: "Or describe it in your own words", placeholder: "e.g. ladies-only bridal studio" },
  goal: { label: "Or describe it in your own words", placeholder: "e.g. get WhatsApp orders" },
  style: { label: "Or describe the look in your own words", placeholder: "e.g. soft pastel, lots of white space" },
};

export function GuidedPageCreator({ orgName }: { orgName: string }) {
  const router = useRouter();
  const [prompt, setPrompt] = useState("");
  const [name, setName] = useState("");
  const [step, setStep] = useState(-1); // -1 closed, 0..n questions
  const [questions, setQuestions] = useState<GuidedQuestion[]>([]);
  const [answers, setAnswers] = useState<GuidedAnswers>({});
  const [freeText, setFreeText] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Non-page prompt handed to the universal panel (confirm-card flow).
  const [handoff, setHandoff] = useState<{ prompt: string; entity: string | null } | null>(null);
  const [pending, setPending] = useState({ prompt: "", name: orgName });
  const freeTextRef = useRef<HTMLInputElement>(null);

  const q = step >= 0 ? questions[step] : null;
  const isLast = step === questions.length - 1;

  // Esc closes the wizard (answers are kept if reopened via Ask Urbis
  // again only within this mount; never close mid-build).
  useEffect(() => {
    if (step < 0) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) setStep(-1); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [step, busy]);

  // Focus the free-text field when a name/city question opens (typing is
  // the primary answer there); leave focus alone for choice questions.
  useEffect(() => {
    if (q && (q.id === "businessName" || q.id === "location")) freeTextRef.current?.focus();
  }, [step, q]);

  async function build(finalAnswers: GuidedAnswers, texts: Record<string, string>) {
    setBusy(true); setError("");
    // Resolve answers into what generation actually consumes.
    const typedName = (texts.businessName ?? "").trim();
    const typedCity = (texts.location ?? "").trim();
    const pageName = typedName || pending.name || orgName;
    const extraWords = Object.entries(texts)
      .filter(([id, v]) => v.trim() && id !== "businessName" && id !== "location")
      .map(([, v]) => v.trim());
    const pagePrompt = extraWords.length
      ? `${pending.prompt}. ${extraWords.join(". ")}`
      : pending.prompt;
    const resolved: GuidedAnswers = {
      ...finalAnswers,
      businessName: pageName,
      ...(typedCity ? { location: typedCity } : {}),
    };
    // A typed answer replaces the picked option for that question.
    for (const id of Object.keys(texts))
      if (texts[id].trim() && id !== "businessName" && id !== "location")
        delete resolved[id as keyof GuidedAnswers];
    const r = await createGuidedPage(pagePrompt, pageName, resolved);
    setBusy(false);
    if (r.ok && r.id) { setStep(-1); router.push(`/dashboard/pages/${r.id}?created=1`); }
    // Keep the wizard open on error so the answer can be fixed in place.
    else setError(r.message ?? "Could not create the page.");
  }

  function submit() {
    const typed = prompt.trim();
    setError("");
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
  }

  function startGuided(pagePrompt: string, pageName: string) {
    // Only missing-slot questions; a complete prompt returns [] and
    // builds directly with no modal.
    const qs = guidedQuestions(pagePrompt);
    setPending({ prompt: pagePrompt, name: pageName });
    setFreeText({});
    // Preselect the recommended option so Next always works; the user
    // can change the card or type their own answer instead.
    const preselected: GuidedAnswers = {};
    for (const question of qs) {
      const rec = question.options.find((o) => o.recommended) ?? question.options[0];
      if (rec) preselected[question.id as keyof GuidedAnswers] = rec.value;
    }
    setAnswers(preselected);
    if (!qs.length) {
      // Build with pending set above — inline, since state is async.
      setBusy(true); setError("");
      void createGuidedPage(pagePrompt, pageName, {}).then((r) => {
        setBusy(false);
        if (r.ok && r.id) router.push(`/dashboard/pages/${r.id}?created=1`);
        else setError(r.message ?? "Could not create the page.");
      });
      return;
    }
    setQuestions(qs);
    setStep(0);
  }

  const selected = q ? answers[q.id as keyof GuidedAnswers] : undefined;
  const typedHere = q ? (freeText[q.id] ?? "") : "";
  const next = () => {
    if (busy) return;
    if (isLast) void build(answers, freeText);
    else setStep(step + 1);
  };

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
          {busy && step < 0 ? "Building…" : "✦ Ask Urbis"}</button>
      </div>
      {error && step < 0 && <p className="mt-2 text-sm text-red-700">{error}</p>}
      {handoff && (
        <div className="mt-4 rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4">
          <p className="mb-3 text-sm font-medium text-slate-800">
            That&rsquo;s a {handoff.entity ?? "request"}, not a page — Urbis will handle it here. Nothing is created until you confirm.
          </p>
          <UrbisPanel key={handoff.prompt} compact initial={handoff.prompt} autoAsk />
        </div>
      )}
      {q && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal
          aria-label="A little direction first"
          onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) setStep(-1); }}>
          <div className="w-full max-w-lg rounded-3xl bg-[#fffdf7] p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-xl font-bold text-slate-900">A little direction first</h3>
                <p className="text-sm text-slate-500">A few quick choices to make this page yours.</p>
              </div>
              <button aria-label="Close" disabled={busy} onClick={() => setStep(-1)}
                className="rounded-xl border border-slate-300 px-3 py-1.5 disabled:opacity-50">✕</button>
            </div>
            <div className="mt-5 flex items-center gap-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                Question {step + 1} of {questions.length}</p>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200" aria-hidden>
                <div className="h-full rounded-full bg-emerald-800 transition-all"
                  style={{ width: `${((step + 1) / questions.length) * 100}%` }} />
              </div>
            </div>
            <p className="mt-2 text-lg font-semibold text-slate-900">{q.question}</p>
            <div className="mt-4 space-y-2" role="radiogroup" aria-label={q.question}>
              {q.options.map((o) => {
                const active = !typedHere.trim() && selected === o.value;
                const label = o.value === "workspace"
                  ? `Use my workspace name — ${orgName}` : o.label;
                return (
                  <button key={o.value || "later"} type="button" role="radio" aria-checked={active}
                    disabled={busy}
                    onClick={() => {
                      setAnswers({ ...answers, [q.id]: o.value });
                      setFreeText({ ...freeText, [q.id]: "" });
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-left text-sm font-medium transition disabled:opacity-50 ${
                      active
                        ? "border-emerald-800 bg-emerald-50 ring-2 ring-emerald-800/30"
                        : "border-[#e7dfd0] bg-white hover:border-emerald-700"}`}>
                    <span className="flex items-center gap-2.5">
                      <span aria-hidden className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${
                        active ? "border-emerald-800 bg-emerald-800 text-[11px] text-yellow-200" : "border-slate-300 text-transparent"}`}>✓</span>
                      {label}
                    </span>
                    {o.recommended && <span className="shrink-0 text-xs font-semibold text-emerald-800">Recommended</span>}
                  </button>
                );
              })}
            </div>
            <label className="mt-4 block">
              <span className="text-sm font-medium text-slate-700">
                {(FREE_TEXT[q.id] ?? FREE_TEXT.variant).label}</span>
              <input ref={freeTextRef} value={typedHere} disabled={busy}
                onChange={(e) => setFreeText({ ...freeText, [q.id]: e.target.value })}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); next(); } }}
                placeholder={(FREE_TEXT[q.id] ?? FREE_TEXT.variant).placeholder}
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm focus:border-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-800/20 disabled:opacity-50" />
              {typedHere.trim() && (
                <span className="mt-1 block text-xs text-emerald-800">
                  We&rsquo;ll use “{typedHere.trim()}”{q.id === "businessName" ? " as the business name on the page" : q.id === "location" ? " as the city in the page copy" : " in the page"}.</span>
              )}
            </label>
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
                <p className="mt-1 text-xs text-red-700">Your answers are kept — fix anything above, or try again.</p>
                <button type="button" onClick={() => void build(answers, freeText)}
                  className="mt-2 rounded-lg bg-red-700 px-3.5 py-1.5 text-sm font-semibold text-white">
                  Try again</button>
              </div>
            )}
            <div className="mt-6 flex flex-wrap items-center gap-3">
              {step > 0 && (
                <button type="button" disabled={busy} onClick={() => setStep(step - 1)}
                  className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium disabled:opacity-50">← Back</button>
              )}
              <button type="button" disabled={busy} onClick={next}
                className="rounded-xl bg-emerald-900 px-6 py-2.5 text-sm font-semibold text-yellow-200 disabled:opacity-50">
                {busy ? "Building your page…" : isLast ? "✦ Build my page" : "Next →"}</button>
              <button type="button" disabled={busy}
                onClick={() => void build(answers, freeText)}
                className="ml-auto text-sm font-medium text-slate-500 underline underline-offset-2 disabled:opacity-50">
                Skip and build</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
