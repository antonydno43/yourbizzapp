"use client";

import { useState } from "react";
import { inputCls } from "@/components/ui";

/** Public form fields; two-step mode when the form enables it. */
export function PublicFormFields({ multiStep }: { multiStep: boolean }) {
  const [step, setStep] = useState(1);
  const step1 = (
    <>
      <div>
        <label htmlFor="f-name" className="mb-1.5 block text-sm font-medium text-slate-700">Your name *</label>
        <input id="f-name" name="name" required maxLength={120} autoComplete="name" placeholder="Priya Sharma" className={inputCls} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="f-email" className="mb-1.5 block text-sm font-medium text-slate-700">Email</label>
          <input id="f-email" name="email" type="email" maxLength={254} autoComplete="email" placeholder="you@company.com" className={inputCls} />
        </div>
        <div>
          <label htmlFor="f-phone" className="mb-1.5 block text-sm font-medium text-slate-700">Phone / WhatsApp</label>
          <input id="f-phone" name="phone" type="tel" maxLength={20} autoComplete="tel" placeholder="+91…" className={inputCls} />
        </div>
      </div>
    </>
  );
  const step2 = (
    <>
      <div>
        <label htmlFor="f-company" className="mb-1.5 block text-sm font-medium text-slate-700">Company</label>
        <input id="f-company" name="company" maxLength={120} autoComplete="organization" placeholder="Acme Traders" className={inputCls} />
      </div>
      <div>
        <label htmlFor="f-message" className="mb-1.5 block text-sm font-medium text-slate-700">How can we help?</label>
        <textarea id="f-message" name="message" rows={4} maxLength={1000} placeholder="Tell us what you need…" className={inputCls} />
      </div>
    </>
  );

  if (!multiStep) {
    return (
      <>
        {step1}
        {step2}
        <button type="submit" className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-sm shadow-indigo-600/30 transition hover:bg-indigo-700">
          Send enquiry
        </button>
      </>
    );
  }

  return (
    <>
      <div className="flex items-center gap-2" aria-label={`Step ${step} of 2`}>
        {[1, 2].map((n) => (
          <span key={n} className={`h-1.5 flex-1 rounded-full ${step >= n ? "bg-indigo-600" : "bg-slate-200"}`} />
        ))}
        <span className="text-xs font-medium text-slate-500">Step {step} of 2</span>
      </div>
      <div className={step === 1 ? "space-y-4" : "hidden"}>{step1}</div>
      <div className={step === 2 ? "space-y-4" : "hidden"}>{step2}</div>
      {step === 1 ? (
        <button
          type="button"
          onClick={() => {
            const name = document.getElementById("f-name") as HTMLInputElement | null;
            if (name && !name.value.trim()) { name.reportValidity(); return; }
            setStep(2);
          }}
          className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-sm shadow-indigo-600/30 transition hover:bg-indigo-700"
        >
          Continue →
        </button>
      ) : (
        <div className="flex gap-2">
          <button type="button" onClick={() => setStep(1)}
            className="rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            ← Back
          </button>
          <button type="submit" className="flex-1 rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-sm shadow-indigo-600/30 transition hover:bg-indigo-700">
            Send enquiry
          </button>
        </div>
      )}
    </>
  );
}
