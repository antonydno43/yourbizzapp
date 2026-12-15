"use client";

import Link from "next/link";

/** Dashboard safety net: action errors show this instead of a blank crash page. */
export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <p className="text-4xl">⚠️</p>
      <h1 className="mt-3 text-xl font-bold text-slate-900">Something went wrong</h1>
      <p className="mt-2 text-sm leading-relaxed text-slate-500">
        {error.message || "That action could not be completed."}
      </p>
      <div className="mt-6 flex justify-center gap-2">
        <button
          onClick={reset}
          className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
        >
          Try again
        </button>
        <Link
          href="/dashboard"
          className="rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
        >
          Dashboard
        </Link>
      </div>
      {error.digest && (
        <p className="mt-4 text-xs text-slate-400">Error ref: {error.digest}</p>
      )}
    </div>
  );
}
