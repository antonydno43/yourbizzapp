"use client";

import { useEffect } from "react";

/** Reports uncaught browser errors to /api/client-error (best-effort). */
export function ErrorReporter() {
  useEffect(() => {
    function report(message: string) {
      try {
        navigator.sendBeacon?.(
          "/api/client-error",
          new Blob(
            [JSON.stringify({ message, path: window.location.pathname })],
            { type: "application/json" }
          )
        );
      } catch {
        /* never let reporting break the app */
      }
    }
    const onError = (e: ErrorEvent) => report(e.message || "window error");
    const onRejection = (e: PromiseRejectionEvent) =>
      report(e.reason instanceof Error ? e.reason.message : "unhandled rejection");
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);
  return null;
}
