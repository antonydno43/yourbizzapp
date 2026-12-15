"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Power-user shortcuts (ignored while typing in a field):
 *  /  global search · n  new lead · d  dashboard · b  books · t  tasks
 */
export function KeyboardShortcuts() {
  const router = useRouter();
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      const routes: Record<string, string> = {
        "/": "/dashboard/search",
        n: "/dashboard/leads/new",
        d: "/dashboard",
        b: "/dashboard/books",
        t: "/dashboard/tasks",
      };
      const route = routes[e.key.toLowerCase()];
      if (route) {
        e.preventDefault();
        router.push(route);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router]);
  return null;
}
