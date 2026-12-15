"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

/** DPDP-friendly cookie notice; remembers choice locally. */
export function CookieBanner() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    try {
      if (!localStorage.getItem("yb-cookie-ok")) setShow(true);
    } catch { /* private mode */ }
  }, []);
  if (!show) return null;
  return (
    <div className="fixed inset-x-4 bottom-4 z-50 mx-auto flex max-w-2xl flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-5 py-4 shadow-xl">
      <p className="text-sm text-slate-600">
        We use essential cookies to keep you signed in. No ad tracking.{" "}
        <Link href="/privacy" className="font-semibold text-indigo-700 underline">
          Privacy policy
        </Link>
      </p>
      <button
        onClick={() => {
          try { localStorage.setItem("yb-cookie-ok", "1"); } catch { /* noop */ }
          setShow(false);
        }}
        className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
      >
        Got it
      </button>
    </div>
  );
}
