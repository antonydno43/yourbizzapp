"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { Logo } from "@/components/brand";
import { HoneypotFields } from "@/components/honeypot";
import { inputCls } from "@/components/ui";
import { HONEYPOT_FIELD, STARTED_AT_FIELD, isValidEmail, looksLikeBot } from "@/lib/security";
import { safeRedirectPath } from "@/lib/redirect";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const [next, setNext] = useState<string | null>(null);
  useEffect(() => {
    const raw = new URLSearchParams(window.location.search).get("next");
    if (raw) setNext(safeRedirectPath(raw));
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    const data = new FormData(formRef.current ?? undefined);
    // Honeypot/timing bot check: fake success, no email sent.
    if (looksLikeBot({ honeypot: data.get(HONEYPOT_FIELD), startedAt: data.get(STARTED_AT_FIELD) })) {
      setMessage("If an account exists for that email, a reset link is on its way.");
      return;
    }
    const cleanEmail = email.trim().toLowerCase();
    if (!isValidEmail(cleanEmail)) {
      setError("Please enter a valid email address.");
      return;
    }
    setBusy(true);
    try {
      const supabase = createClient();
      await supabase.auth.resetPasswordForEmail(cleanEmail, {
        redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(next ? `/reset-password?next=${encodeURIComponent(next)}` : "/reset-password")}`,
      });
    } catch {
      // Deliberately ignored: the response is identical whether or
      // not the account exists, so this page cannot enumerate users.
    } finally {
      setBusy(false);
      setMessage("If an account exists for that email, a reset link is on its way. Check your inbox.");
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-md">
        <div className="mb-8 flex justify-center"><Logo /></div>
        <div className="anim-pop relative rounded-3xl border border-slate-200 bg-white p-6 shadow-xl shadow-slate-900/5 sm:p-8">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Reset your password</h1>
          <p className="mt-1 text-sm text-slate-500">
            Enter your work email and we will send you a secure reset link.
          </p>
          <form ref={formRef} onSubmit={submit} className="relative mt-6 space-y-4" noValidate>
            <HoneypotFields />
            <div>
              <label htmlFor="reset-email" className="mb-1.5 block text-sm font-medium text-slate-700">Work email</label>
              <input id="reset-email" required type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" autoComplete="email" maxLength={254} className={inputCls} />
            </div>
            {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
            {message && <p role="status" className="rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{message}</p>}
            <button type="submit" disabled={busy} className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-sm shadow-indigo-600/30 transition hover:bg-indigo-700 disabled:opacity-60">
              {busy ? "Sending…" : "Send reset link"}
            </button>
          </form>
          <p className="mt-6 text-center text-sm text-slate-500">
            Remembered it? <Link href={`/login${next ? `?next=${encodeURIComponent(next)}` : ""}`} className="font-semibold text-indigo-600">Sign in</Link>
          </p>
        </div>
      </div>
    </div>
  );
}
