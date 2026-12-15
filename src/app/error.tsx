"use client";

import Link from "next/link";

/** Global safety net: any uncaught page/action error lands here with a way back. */
export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="flex min-h-full items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-8 text-center shadow-xl shadow-slate-900/5">
        <p className="text-4xl">⚠️</p>
        <h1 className="mt-3 text-xl font-bold text-slate-900">Something went wrong</h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-500">
          {error.message || "The page hit an unexpected error."}
        </p>
        <div className="mt-6 flex gap-2">
          <button
            onClick={reset}
            className="flex-1 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Try again
          </button>
          <Link
            href="/dashboard"
            className="flex-1 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-center text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            Dashboard
          </Link>
        </div>
        {error.digest && (
          <p className="mt-4 text-xs text-slate-400">Error ref: {error.digest}</p>
        )}
      </div>
    </div>
  );
}
