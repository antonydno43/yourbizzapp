"use client";

import { useEffect } from "react";
import { clearNewApiKeyFlash } from "@/app/dashboard/phase-actions";

/**
 * Show-once API key: the plaintext arrives via a short-lived httpOnly
 * flash cookie (never the URL). As soon as this renders we clear the
 * cookie server-side, so a refresh/back cannot show the key again.
 */
export function ApiKeyFlash({ apiKey }: { apiKey: string }) {
  useEffect(() => {
    void clearNewApiKeyFlash().catch(() => undefined);
  }, []);
  return (
    <div className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <b>Copy your API key now — it is shown only once:</b>
      <code className="mt-1 block break-all rounded-lg bg-white px-3 py-2 font-mono text-xs">
        {apiKey}
      </code>
    </div>
  );
}
