"use client";

import { useState } from "react";
import Link from "next/link";

const ITEMS = [
  { href: "/dashboard/leads/new", label: "New lead" },
  { href: "/dashboard/tasks", label: "New task" },
  { href: "/dashboard/cases", label: "New ticket" },
  { href: "/dashboard/books", label: "New invoice / expense" },
  { href: "/dashboard/contacts/new", label: "New contact" },
  { href: "/dashboard/deals/new", label: "New deal" },
];

/** Floating quick-add available on every dashboard page. */
export function QuickAdd() {
  const [open, setOpen] = useState(false);
  return (
    <div className="fixed bottom-20 right-4 z-40 sm:bottom-6 sm:right-6">
      {open && (
        <div className="mb-2 w-56 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
          {ITEMS.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setOpen(false)}
              className="block px-4 py-2.5 text-sm font-medium text-slate-700 transition hover:bg-indigo-50 hover:text-indigo-700"
            >
              {item.label}
            </Link>
          ))}
        </div>
      )}
      <button
        onClick={() => setOpen((v) => !v)}
        aria-label="Quick add"
        aria-expanded={open}
        className="ml-auto flex h-12 w-12 items-center justify-center rounded-full bg-indigo-600 text-2xl font-light text-white shadow-lg shadow-indigo-600/30 transition hover:bg-indigo-700"
      >
        {open ? "×" : "+"}
      </button>
    </div>
  );
}
