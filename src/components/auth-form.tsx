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
export function AuthForm({ mode, next, initialError }: { mode: "login" | "signup"; next?: string; initialError?: string }) {
  const safeNext = next ? safeRedirectPath(next) : undefined;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [magic, setMagic] = useState(false);
  const [error, setError] = useState<string | null>(initialError ? "That sign-in link did not work or has expired. Please sign in again." : null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const router = useRouter();

  function genericError(): string {
    return mode === "login"
      ? "Invalid email or password. Please check and try again."
      : "We could not create the account. Please check your details and try again.";
  }

  async function googleSignIn() {
    setError(null);
    setBusy(true);
    try {
      const supabase = createClient();
      const { error: oauthError } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/auth/callback${safeNext ? `?next=${encodeURIComponent(safeNext)}` : ""}`,
        },
      });
      if (oauthError) {
        setError("Google sign-in is not available right now. Please use email instead.");
        setBusy(false);
      }
    } catch {
      setError("Google sign-in is not available right now. Please use email instead.");
      setBusy(false);
    }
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
                    <Link href={`/forgot-password${safeNext ? `?next=${encodeURIComponent(safeNext)}` : ""}`} className="text-xs font-medium text-indigo-600 hover:text-indigo-800">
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
              <label className="flex items-start gap-2.5 text-xs leading-relaxed text-slate-500">
                <input type="checkbox" required className="mt-0.5 h-4 w-4 shrink-0 rounded" />
                <span>
                  I agree to the Terms and Privacy Policy and consent to YourBizz
                  processing my data to provide the service (DPDP Act).
                </span>
              </label>
            )}
            {mode === "signup" && (
              <p className="text-center text-xs leading-relaxed text-slate-400">
                By creating an account you agree to our{" "}
                <Link href="/terms" className="font-medium text-indigo-600">Terms</Link> and{" "}
                <Link href="/privacy" className="font-medium text-indigo-600">Privacy Policy</Link>.
              </p>
            )}
          </form>
          <div className="my-4 flex items-center gap-3 text-xs text-slate-400">
            <span className="h-px flex-1 bg-slate-200" /> or <span className="h-px flex-1 bg-slate-200" />
          </div>
          <button
            type="button"
            onClick={googleSignIn}
            disabled={busy}
            className="flex w-full items-center justify-center gap-2.5 rounded-xl border border-slate-300 bg-white py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60"
          >
            <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
              <path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z"/>
              <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/>
              <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16 44 24 44z"/>
              <path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/>
            </svg>
            Continue with Google
          </button>
          <button
            onClick={() => setMagic((m) => !m)}
            className="mt-4 w-full text-center text-sm font-medium text-indigo-600 hover:text-indigo-800"
          >
            {magic ? "Use password instead" : "Email me a magic link instead"}
          </button>
          <p className="mt-6 text-center text-sm text-slate-500">
            {mode === "signup" ? (
              <>Already have an account? <Link href={`/login${safeNext ? `?next=${encodeURIComponent(safeNext)}` : ""}`} className="font-semibold text-indigo-600">Sign in</Link></>
            ) : (
              <>New to YourBizz? <Link href={`/signup${safeNext ? `?next=${encodeURIComponent(safeNext)}` : ""}`} className="font-semibold text-indigo-600">Create an account</Link></>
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
