"use client";

import { useFormStatus } from "react-dom";

/**
 * Submit button that locks itself while its form is submitting.
 * Prevents the classic double-click / Enter-spam duplicate creation:
 * the first click wins, every later click is ignored until the
 * server responds. (Server-side dedupe is the backstop.)
 */
export function SubmitButton({
  children,
  pendingText = "Working…",
  className = "",
}: {
  children: React.ReactNode;
  pendingText?: string;
  className?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      aria-disabled={pending}
      className={`${className} disabled:cursor-not-allowed disabled:opacity-60`}
    >
      {pending ? pendingText : children}
    </button>
  );
}
