"use client";

import Link from "next/link";
import { UrbisOrb } from "@/components/urbis/orb";

/** Urbis AI error state — honest message, retry, and a way out. */
export default function AIError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-center py-16 text-center">
      <UrbisOrb size={72} idSuffix="error" halo />
      <h1 className="mt-6 text-xl font-extrabold tracking-tight text-[#1b1c19]">
        Urbis hit a snag
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-[#7d7260]">
        {error.message || "The Urbis page could not load. Nothing in your workspace was changed."}
      </p>
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        <button
          type="button"
          onClick={reset}
          className="rounded-full bg-[#0b3820] px-5 py-2.5 text-sm font-bold text-[#ffd964] transition hover:bg-[#12572f] active:scale-[0.98]"
        >
          Try again
        </button>
        <Link
          href="/dashboard"
          className="rounded-full border border-[#d8cdb6] bg-[#fffdf7] px-5 py-2.5 text-sm font-semibold text-[#453f33] transition hover:bg-[#faf6ec] active:scale-[0.98]"
        >
          Back to dashboard
        </Link>
      </div>
      {error.digest && (
        <p className="mt-4 text-xs text-[#a89a7d]">Error ref: {error.digest}</p>
      )}
    </div>
  );
}
