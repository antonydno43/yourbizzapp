"use client";

/**
 * Shell for every functional public-page form: client validation,
 * honeypot, hidden attribution (page URL / UTM / submission id),
 * loading + success + honest-error states, and a form_submit beacon
 * on real success only. The server action returns a FlowResult; a
 * failure is shown as a failure with a retry note — never dressed up
 * as success.
 */

import { useRef, useState, useTransition } from "react";
import { HoneypotFields } from "@/components/honeypot";
import { appendAttribution, firePageEvent } from "./Analytics";
import type { FlowBlockContext, FlowResult } from "./types";

export type FlowAction = (formData: FormData) => Promise<FlowResult>;

const newId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `sub-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export function FlowForm({
  ctx, flow, action, submitLabel, validate, onSuccess, successExtra,
  children, className = "relative mt-5 grid grid-cols-1 gap-3 [&>*]:min-w-0 sm:grid-cols-2",
}: {
  ctx: FlowBlockContext;
  /** Flow name for analytics, e.g. "order" | "reservation". */
  flow: string;
  action: FlowAction;
  submitLabel: string;
  /** Client-side check over the FormData; return an error or null. */
  validate?: (fd: FormData) => string | null;
  onSuccess?: (result: FlowResult) => void;
  /** Extra success detail (e.g. order number) rendered in the banner. */
  successExtra?: (result: FlowResult) => React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<FlowResult | null>(null);
  const [clientError, setClientError] = useState<string | null>(null);
  const submissionId = useRef(newId());
  const formRef = useRef<HTMLFormElement>(null);

  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return;
    const fd = new FormData(e.currentTarget);
    const problem = validate?.(fd) ?? null;
    if (problem) { setClientError(problem); setResult(null); return; }
    setClientError(null);
    appendAttribution(fd, ctx.pageUrl, submissionId.current);
    startTransition(async () => {
      let res: FlowResult;
      try {
        res = await action(fd);
      } catch {
        res = { ok: false, error: "unavailable",
          message: "Sorry — we couldn't reach the server. Your details are still filled in; please check your connection and try again." };
      }
      setResult(res);
      if (res.ok) {
        firePageEvent(ctx.orgId, ctx.pageId, "form_submit", { flow });
        onSuccess?.(res);
        formRef.current?.reset();
        submissionId.current = newId(); // next submit is a new submission
      }
    });
  };

  const errorText = clientError ??
    (result && !result.ok
      ? result.message ??
        "Sorry, that didn't go through. Your details are still filled in — please try again in a moment."
      : null);

  return (
    <form ref={formRef} onSubmit={submit} noValidate className={className}>
      <HoneypotFields />
      {/* Hidden attribution (also refreshed at submit with live UTMs). */}
      <input type="hidden" name="page_url" value={ctx.pageUrl} readOnly />
      <input type="hidden" name="submission_id" value={submissionId.current} readOnly />
      {children}
      <div className="sm:col-span-2" aria-live="polite">
        {result?.ok && (
          <p role="status" className="rounded-2xl bg-emerald-900 px-5 py-3 text-center font-medium text-yellow-200">
            ✓ {result.message ?? "Thanks — we received it and will be in touch shortly."}
            {successExtra?.(result)}
            {(result.warnings ?? []).map((w) => (
              <span key={w} className="mt-1 block text-sm font-normal opacity-90">
                Note: {w}
              </span>
            ))}
          </p>
        )}
        {errorText && (
          <p role="alert" className="rounded-2xl bg-red-100 px-5 py-3 text-center font-medium text-red-800">
            {errorText}
          </p>
        )}
      </div>
      <button type="submit" disabled={pending}
        className="max-w-full px-6 py-3 font-semibold break-words disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 sm:col-span-2"
        style={{ background: ctx.theme.button, color: ctx.theme.buttonText,
          borderRadius: ctx.theme.radius }}>
        {pending ? "Sending…" : submitLabel}
      </button>
    </form>
  );
}

/** Section wrapper matching the existing public-page block look. */
export function FlowSection({
  ctx, heading, sub, children, id,
}: {
  ctx: FlowBlockContext; heading: string; sub?: string;
  children: React.ReactNode; id?: string;
}) {
  return (
    <section id={id} className="scroll-mt-24 rounded-3xl p-5 shadow-sm sm:p-8"
      style={{ background: ctx.theme.surface }}>
      <h2 className="text-2xl font-bold sm:text-3xl"
        style={{ fontFamily: ctx.theme.headingFont }}>{heading}</h2>
      {sub && <p className="mt-2" style={{ color: ctx.theme.muted }}>{sub}</p>}
      {children}
    </section>
  );
}
