"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { Logo } from "@/components/brand";
import { HoneypotFields } from "@/components/honeypot";
import { inputCls } from "@/components/ui";
import { safeRedirectPath } from "@/lib/redirect";
import {
  HONEYPOT_FIELD,
  STARTED_AT_FIELD,
  isValidEmail,
  looksLikeBot,
  validatePassword,
} from "@/lib/security";

/**
 * Sign up / sign in.
 * Security: honeypot + fill-time anti-bot check, strong password
 * policy on signup, and generic error messages that never reveal
 * whether an email address has an account (no enumeration).
 * Supabase Auth additionally rate-limits and can enforce CAPTCHA
 * (Authentication → Bot and Abuse Protection in the dashboard).
 */
export function AuthForm({ mode, next }: { mode: "login" | "signup"; next?: string }) {
  const safeNext = next ? safeRedirectPath(next) : undefined;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [magic, setMagic] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const router = useRouter();

  function genericError(): string {
    return mode === "login"
      ? "Invalid email or password. Please check and try again."
      : "We could not create the account. Please check your details and try again.";
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);

    // Anti-bot: honeypot filled or submitted faster than a human can
    // type → silently pretend success, never call the auth API.
    const data = new FormData(formRef.current ?? undefined);
    if (
      looksLikeBot({
        honeypot: data.get(HONEYPOT_FIELD),
        startedAt: data.get(STARTED_AT_FIELD),
      })
    ) {
      setMessage("Check your inbox to continue.");
      return;
    }

    const cleanEmail = email.trim().toLowerCase();
    if (!isValidEmail(cleanEmail)) {
      setError("Please enter a valid email address.");
      return;
    }
    if (mode === "signup" && !magic) {
      const passwordError = validatePassword(password);
      if (passwordError) {
        setError(passwordError);
        return;
      }
      if (name.trim().length < 2) {
        setError("Please enter your full name.");
        return;
      }
    }

    setBusy(true);
    const supabase = createClient();
    const callback = `${window.location.origin}/auth/callback${
      safeNext ? `?next=${encodeURIComponent(safeNext)}` : ""
    }`;
    try {
      if (magic) {
        const { error } = await supabase.auth.signInWithOtp({
          email: cleanEmail,
          options: { emailRedirectTo: callback },
        });
        if (error) throw error;
        // Same message whether or not the account exists.
        setMessage("If that email can sign in, a magic link is on its way. Check your inbox.");
      } else if (mode === "signup") {
        const { error } = await supabase.auth.signUp({
          email: cleanEmail,
          password,
          options: {
            data: { full_name: name.trim().slice(0, 80) },
            emailRedirectTo: callback,
          },
        });
        if (error) throw error;
        setMessage(
          "Almost there — check your inbox to confirm your email, then sign in. Your 14-day Growth trial starts when you create your workspace."
        );
      } else {
        const { error } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password,
        });
        if (error) throw error;
        router.push(safeNext || "/dashboard");
        router.refresh();
      }
    } catch {
      setError(genericError());
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-md">
        <div className="mb-8 flex justify-center">
          <Logo />
        </div>
        <div className="anim-pop relative rounded-3xl border border-slate-200 bg-white p-6 shadow-xl shadow-slate-900/5 sm:p-8">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            {mode === "signup" ? "Create your workspace" : "Welcome back"}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {mode === "signup"
              ? "Free forever plan · 14-day Growth trial · No card required."
              : "Sign in to your YourBizz workspace."}
          </p>
          <form ref={formRef} onSubmit={submit} className="relative mt-6 space-y-4" noValidate>
            <HoneypotFields />
            {mode === "signup" && !magic && (
              <div>
                <label htmlFor="auth-name" className="mb-1.5 block text-sm font-medium text-slate-700">Full name</label>
                <input id="auth-name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Aarav Sharma" autoComplete="name" maxLength={80} className={inputCls} />
              </div>
            )}
            <div>
              <label htmlFor="auth-email" className="mb-1.5 block text-sm font-medium text-slate-700">Work email</label>
              <input id="auth-email" required type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" autoComplete="email" maxLength={254} className={inputCls} />
            </div>
            {!magic && (
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label htmlFor="auth-password" className="block text-sm font-medium text-slate-700">Password</label>
                  {mode === "login" && (
                    <Link href="/forgot-password" className="text-xs font-medium text-indigo-600 hover:text-indigo-800">
                      Forgot password?
                    </Link>
                  )}
                </div>
                <input
                  id="auth-password"
                  required
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••"
                  autoComplete={mode === "signup" ? "new-password" : "current-password"}
                  maxLength={128}
                  className={inputCls}
                />
                {mode === "signup" && (
                  <p className="mt-1.5 text-xs text-slate-400">
                    At least 10 characters, with a letter and a number.
                  </p>
                )}
              </div>
            )}
            {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
            {message && <p role="status" className="rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{message}</p>}
            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-sm shadow-indigo-600/30 transition hover:bg-indigo-700 disabled:opacity-60"
            >
              {busy ? "Please wait…" : magic ? "Send magic link" : mode === "signup" ? "Create account" : "Sign in"}
            </button>
            {mode === "signup" && (
              <p className="text-center text-xs leading-relaxed text-slate-400">
                By creating an account you agree to our{" "}
                <Link href="/terms" className="font-medium text-indigo-600">Terms</Link> and{" "}
                <Link href="/privacy" className="font-medium text-indigo-600">Privacy Policy</Link>.
              </p>
            )}
          </form>
          <button
            onClick={() => setMagic((m) => !m)}
            className="mt-4 w-full text-center text-sm font-medium text-indigo-600 hover:text-indigo-800"
          >
            {magic ? "Use password instead" : "Email me a magic link instead"}
          </button>
          <p className="mt-6 text-center text-sm text-slate-500">
            {mode === "signup" ? (
              <>Already have an account? <Link href="/login" className="font-semibold text-indigo-600">Sign in</Link></>
            ) : (
              <>New to YourBizz? <Link href="/signup" className="font-semibold text-indigo-600">Create an account</Link></>
            )}
          </p>
        </div>
        <p className="mt-4 text-center text-xs text-slate-400">
          Protected by honeypot anti-bot checks and encrypted sessions.
          All email is delivered via Resend only.
        </p>
      </div>
    </div>
  );
}
