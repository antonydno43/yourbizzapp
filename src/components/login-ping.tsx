"use client";

import { useEffect } from "react";

/** Pings once per browser session so owners see login history. */
export function LoginPing() {
  useEffect(() => {
    try {
      if (sessionStorage.getItem("yourbizz_login_pinged")) return;
      sessionStorage.setItem("yourbizz_login_pinged", "1");
      void fetch("/api/login-event", { method: "POST" }).catch(() => undefined);
    } catch { /* best-effort */ }
  }, []);
  return null;
}
