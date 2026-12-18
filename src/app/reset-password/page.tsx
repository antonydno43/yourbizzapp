"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { Logo } from "@/components/brand";
import { inputCls } from "@/components/ui";
import { validatePassword } from "@/lib/security";
import { safeRedirectPath } from "@/lib/redirect";

export default function ResetPasswordPage() {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [ready, setReady] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  useEffect(() => {
    // The reset email lands on /auth/callback, which exchanges the
    // code for a session and redirects here. Without that session
    // there is nothing to reset.
    createClient()
      .auth.getUser()
      .then(({ data }) => setReady(Boolean(data.user)))
      .catch(() => setReady(false));
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const passwordError = validatePassword(password);
    if (passwordError) {
      setError(passwordError);
      return;
    }
    if (password !== confirm) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      const { error } = await createClient().auth.updateUser({ password });
      if (error) throw error;
      router.push(safeRedirectPath(new URLSearchParams(window.location.search).get("next")));
      router.refresh();
    } catch {
      setError("We could not update the password. Request a fresh reset link and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-md">
        <div className="mb-8 flex justify-center"><Logo /></div>
        <div className="anim-pop rounded-3xl border border-slate-200 bg-white p-6 shadow-xl shadow-slate-900/5 sm:p-8">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Choose a new password</h1>
          {ready === false ? (
            <div className="mt-4 space-y-4">
              <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800">
                This reset link is invalid or has expired.
              </p>
              <Link href="/forgot-password" className="block rounded-xl bg-indigo-600 py-3 text-center text-sm font-semibold text-white hover:bg-indigo-700">
                Request a new reset link
              </Link>
            </div>
          ) : (
            <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
              <div>
                <label htmlFor="new-password" className="mb-1.5 block text-sm font-medium text-slate-700">New password</label>
                <input id="new-password" required type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" maxLength={128} className={inputCls} />
                <p className="mt-1.5 text-xs text-slate-400">At least 10 characters, with a letter and a number.</p>
              </div>
              <div>
                <label htmlFor="confirm-password" className="mb-1.5 block text-sm font-medium text-slate-700">Confirm new password</label>
                <input id="confirm-password" required type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" maxLength={128} className={inputCls} />
              </div>
              {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
              <button type="submit" disabled={busy || ready === null} className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-sm shadow-indigo-600/30 transition hover:bg-indigo-700 disabled:opacity-60">
                {busy ? "Updating…" : "Update password"}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
