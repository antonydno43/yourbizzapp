"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Card, Badge, Field, inputCls } from "@/components/ui";

/**
 * Two-factor authentication (TOTP) via Supabase Auth MFA.
 * Enroll → scan QR in an authenticator app → verify code.
 */
export function MfaCard() {
  const [factorId, setFactorId] = useState<string | null>(null);
  const [verified, setVerified] = useState(false);
  const [qr, setQr] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const supabase = createClient();
        const { data } = await supabase.auth.mfa.listFactors();
        const totp = data?.totp?.find((f) => f.status === "verified");
        if (totp) {
          setFactorId(totp.id);
          setVerified(true);
        }
      } catch {
        /* MFA unavailable — card explains on enroll attempt */
      }
    })();
  }, []);

  async function enroll() {
    setBusy(true);
    setMessage(null);
    try {
      const supabase = createClient();
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp" });
      if (error || !data) {
        setMessage("Could not start MFA setup. It may need enabling in Supabase Auth settings.");
      } else {
        setFactorId(data.id);
        setQr(data.totp.qr_code);
        setSecret(data.totp.secret);
      }
    } catch {
      setMessage("Could not start MFA setup right now.");
    }
    setBusy(false);
  }

  async function verify() {
    if (!factorId || code.trim().length < 6) return;
    setBusy(true);
    setMessage(null);
    try {
      const supabase = createClient();
      const { data: challenge, error: challengeError } =
        await supabase.auth.mfa.challenge({ factorId });
      if (challengeError || !challenge) throw new Error("challenge failed");
      const { error } = await supabase.auth.mfa.verify({
        factorId,
        challengeId: challenge.id,
        code: code.trim(),
      });
      if (error) {
        setMessage("That code did not match. Check your authenticator app and try again.");
      } else {
        setVerified(true);
        setQr(null);
        setSecret(null);
        setMessage("Two-factor authentication is on. Your account is safer now.");
      }
    } catch {
      setMessage("Verification failed. Please try again.");
    }
    setBusy(false);
  }

  async function disable() {
    if (!factorId) return;
    setBusy(true);
    try {
      const supabase = createClient();
      await supabase.auth.mfa.unenroll({ factorId });
      setVerified(false);
      setFactorId(null);
      setMessage("Two-factor authentication turned off.");
    } catch {
      setMessage("Could not turn off MFA right now.");
    }
    setBusy(false);
  }

  return (
    <Card className="p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold text-slate-900">Two-factor authentication</h2>
        <Badge tone={verified ? "green" : "slate"}>{verified ? "on" : "off"}</Badge>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-slate-500">
        Protect your account with an authenticator app (Google Authenticator,
        Authy, 1Password). Strongly recommended for owners and admins.
      </p>
      {message && <p className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-700">{message}</p>}
      {qr && (
        <div className="mt-4 flex flex-wrap items-start gap-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={qr} alt="MFA QR code" width={160} height={160} className="rounded-xl border border-slate-200" />
          <div className="min-w-0 flex-1 space-y-3">
            <p className="text-xs text-slate-500">
              Scan with your authenticator app, or enter this secret manually:
              <code className="mt-1 block break-all rounded-lg bg-slate-50 px-2 py-1.5 font-mono text-[11px]">{secret}</code>
            </p>
            <Field label="6-digit code">
              <input
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                inputMode="numeric"
                placeholder="123456"
                className={inputCls}
              />
            </Field>
            <button
              type="button"
              onClick={verify}
              disabled={busy || code.length < 6}
              className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              Verify & turn on
            </button>
          </div>
        </div>
      )}
      {!qr && (
        <button
          type="button"
          onClick={verified ? disable : enroll}
          disabled={busy}
          className={`mt-4 rounded-xl px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50 ${
            verified ? "bg-red-600 hover:bg-red-700" : "bg-indigo-600 hover:bg-indigo-700"
          }`}
        >
          {busy ? "Please wait…" : verified ? "Turn off MFA" : "Set up MFA"}
        </button>
      )}
    </Card>
  );
}
