"use client";

import { useRef } from "react";
import { HONEYPOT_FIELD, STARTED_AT_FIELD } from "@/lib/security";

/**
 * Honeypot anti-bot fields for public forms.
 * The text field is invisible to humans (off-screen, aria-hidden,
 * removed from tab order) but bots that auto-fill every field will
 * complete it. The hidden timestamp lets the server/client reject
 * submissions that arrive faster than a human could type.
 * Pair with looksLikeBot() from lib/security on submit.
 */
export function HoneypotFields() {
  const startedAt = useRef(Date.now());
  return (
    <>
      <div aria-hidden="true" className="absolute -left-[9999px] top-auto h-px w-px overflow-hidden">
        <label>
          Company website
          <input
            type="text"
            name={HONEYPOT_FIELD}
            tabIndex={-1}
            autoComplete="off"
            defaultValue=""
          />
        </label>
      </div>
      <input type="hidden" name={STARTED_AT_FIELD} value={startedAt.current} readOnly />
    </>
  );
}
