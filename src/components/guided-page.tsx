"use client";

/** Guided page creation: prompt -> "A little direction first" (3 quick
 * questions, recommended options, skip-and-build) -> draft in editor. */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { guidedQuestions, type GuidedAnswers } from "@/lib/urbis/generate";
import { createGuidedPage } from "@/app/dashboard/pages/actions";
import { UrbisOrb } from "@/components/urbis";

export function GuidedPageCreator({ orgName }: { orgName: string }) {
  const router = useRouter();
  const [prompt, setPrompt] = useState("");
  const [name, setName] = useState("");
  const [step, setStep] = useState(-1); // -1 closed, 0..2 questions
  const [answers, setAnswers] = useState<GuidedAnswers>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const questions = guidedQuestions(prompt || "business website");

  async function build(finalAnswers: GuidedAnswers) {
    setBusy(true); setError("");
    const r = await createGuidedPage(prompt || `website for ${name || orgName}`,
      name.trim() || orgName, finalAnswers);
    setBusy(false);
    if (r.ok && r.id) router.push(`/dashboard/pages/${r.id}`);
    else setError(r.message ?? "Could not create the page.");
  }
  const choose = (id: string, value: string) => {
    const next = { ...answers, [id]: value };
    setAnswers(next);
    if (step < questions.length - 1) setStep(step + 1);
    else void build(next);
  };
  const q = step >= 0 ? questions[step] : null;
  return (
    <div className="rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] p-5">
      <div className="flex items-center gap-3">
        <UrbisOrb size={38} />
        <div>
          <p className="font-semibold text-slate-900">Create a website with Urbis</p>
          <p className="text-xs text-slate-500">Describe any business — salon, gym, coaching, wedding, repair… Urbis asks 3 quick questions, then builds it from your workspace data.</p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <input value={prompt} onChange={(e) => setPrompt(e.target.value)}
          placeholder="e.g. Create a website for my salon"
          className="min-w-56 flex-1 rounded-xl border border-slate-200 px-4 py-2.5 text-sm" />
        <input value={name} onChange={(e) => setName(e.target.value)}
          placeholder={`Business name (${orgName})`}
          className="w-52 rounded-xl border border-slate-200 px-4 py-2.5 text-sm" />
        <button disabled={busy} onClick={() => { setAnswers({}); setStep(0); }}
          className="rounded-xl bg-emerald-900 px-5 py-2.5 text-sm font-semibold text-yellow-200 disabled:opacity-50">
          ✦ Build with Urbis</button>
      </div>
      {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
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
              <button disabled={busy} onClick={() => void build(answers)}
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
