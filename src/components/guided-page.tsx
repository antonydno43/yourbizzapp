"use client";

/**
 * Universal Urbis entry on the Pages page. Intent comes from the prompt
 * ONLY: a website/page prompt enters the guided flow ("A little
 * direction first" — only the questions the prompt left unanswered,
 * possibly none, then build); anything else (form, ticket, lead, deal,
 * invoice…) hands off to the universal Urbis panel's confirm card
 * instead of creating a page. No page is ever created from a non-page
 * prompt typed here.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { guidedQuestions, type GuidedAnswers, type GuidedQuestion } from "@/lib/urbis/generate";
import { routePrompt } from "@/lib/urbis/route";
import { createGuidedPage } from "@/app/dashboard/pages/actions";
import { UrbisOrb, UrbisPanel } from "@/components/urbis";

export function GuidedPageCreator({ orgName }: { orgName: string }) {
  const router = useRouter();
  const [prompt, setPrompt] = useState("");
  const [name, setName] = useState("");
  const [step, setStep] = useState(-1); // -1 closed, 0..n questions
  const [questions, setQuestions] = useState<GuidedQuestion[]>([]);
  const [answers, setAnswers] = useState<GuidedAnswers>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Non-page prompt handed to the universal panel (confirm-card flow).
  const [handoff, setHandoff] = useState<{ prompt: string; entity: string | null } | null>(null);
  const [pending, setPending] = useState({ prompt: "", name: orgName });

  async function build(finalAnswers: GuidedAnswers, pagePrompt: string, pageName: string) {
    setBusy(true); setError("");
    const r = await createGuidedPage(pagePrompt, pageName, finalAnswers);
    setBusy(false);
    if (r.ok && r.id) router.push(`/dashboard/pages/${r.id}?created=1`);
    else { setError(r.message ?? "Could not create the page."); setStep(-1); }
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
    // Clarify only if truly missing — orgName always exists, so never.
    const parsedName = String(route.parsed.fields.name ?? "").trim();
    startGuided(typed, name.trim() || parsedName || orgName);
  }

  function startGuided(pagePrompt: string, pageName: string) {
    // Only missing-slot questions; a complete prompt returns [] and
    // builds directly with no modal.
    const qs = guidedQuestions(pagePrompt);
    setAnswers({});
    if (!qs.length) { void build({}, pagePrompt, pageName); return; }
    setQuestions(qs);
    setStep(0);
    // Remember what we're building for the modal's build calls.
    setPending({ prompt: pagePrompt, name: pageName });
  }

  const choose = (id: string, value: string) => {
    const next = { ...answers, [id]: value };
    setAnswers(next);
    if (step < questions.length - 1) setStep(step + 1);
    else void build(next, pending.prompt, pending.name);
  };
  const q = step >= 0 ? questions[step] : null;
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
        <input value={prompt} onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") submit(); }}
          placeholder="e.g. Create a website for my salon — or: create a form for appointments"
          className="min-w-56 flex-1 rounded-xl border border-slate-200 px-4 py-2.5 text-sm" />
        <input value={name} onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") submit(); }}
          placeholder={`Business name (${orgName})`}
          className="w-52 rounded-xl border border-slate-200 px-4 py-2.5 text-sm" />
        <button disabled={busy} onClick={submit}
          className="rounded-xl bg-emerald-900 px-5 py-2.5 text-sm font-semibold text-yellow-200 disabled:opacity-50">
          {busy ? "Building…" : "✦ Ask Urbis"}</button>
      </div>
      {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
      {handoff && (
        <div className="mt-4 rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4">
          <p className="mb-3 text-sm font-medium text-slate-800">
            That&rsquo;s a {handoff.entity ?? "request"}, not a page — Urbis will handle it here. Nothing is created until you confirm.
          </p>
          <UrbisPanel key={handoff.prompt} compact initial={handoff.prompt} autoAsk />
        </div>
      )}
      {q && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal>
          <div className="w-full max-w-lg rounded-3xl bg-[#fffdf7] p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-xl font-bold text-slate-900">A little direction first</h3>
                <p className="text-sm text-slate-500">A few quick choices to make this page yours.</p>
              </div>
              <button aria-label="Close" onClick={() => setStep(-1)}
                className="rounded-xl border border-slate-300 px-3 py-1.5">✕</button>
            </div>
            <p className="mt-5 text-xs font-semibold uppercase tracking-wide text-slate-400">
              Question {step + 1} of {questions.length}</p>
            <p className="mt-1 text-lg font-semibold text-slate-900">{q.question}</p>
            <div className="mt-4 space-y-2">
              {q.options.map((o) => (
                <button key={o.value} disabled={busy} onClick={() => choose(q.id, o.value)}
                  className="flex w-full items-center justify-between rounded-2xl border border-[#e7dfd0] bg-white px-4 py-3 text-left text-sm font-medium hover:border-emerald-700 disabled:opacity-50">
                  <span>○ {o.label}</span>
                  {o.recommended && <span className="text-xs font-semibold text-emerald-800">Recommended</span>}
                </button>
              ))}
            </div>
            <div className="mt-5 flex items-center justify-between">
              <button disabled={busy} onClick={() => void build(answers, pending.prompt, pending.name)}
                className="text-sm font-medium text-slate-600 underline">
                {busy ? "Building…" : "Skip and build"}</button>
              {step > 0 && <button onClick={() => setStep(step - 1)}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium">← Back</button>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
