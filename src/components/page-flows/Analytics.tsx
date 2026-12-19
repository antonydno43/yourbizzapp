"use client";

/**
 * Public-page analytics beacons + UTM capture.
 *
 * Events: page_view (once per page load, from UtmCapture below),
 * view_menu / add_to_cart / checkout_start (menu + cart),
 * form_submit (successful flow + legacy form submissions), and
 * order_paid — which fires ONLY when payment is confirmed paid
 * (Razorpay webhook state), never at checkout for an unpaid order.
 *
 * UTM params are read from the landing URL, kept in sessionStorage so
 * they survive in-site navigation, and attached to every form
 * submission (hidden fields) and beacon. Beacons are fire-and-forget
 * server actions: failures are swallowed here because analytics must
 * never break ordering or forms — the server action itself reports
 * honestly to the QA panel.
 */

import { useEffect } from "react";
import { recordPageEvent } from "@/app/p/actions";
import { pickUtm, UTM_KEYS } from "./validate";
import type { AnalyticsEventName } from "./types";

const UTM_STORE_KEY = "yourbizz_page_utm";

export function currentUtm(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const fromUrl = pickUtm((k) => new URLSearchParams(window.location.search).get(k));
  if (Object.keys(fromUrl).length) {
    try { sessionStorage.setItem(UTM_STORE_KEY, JSON.stringify(fromUrl)); } catch { /* private mode */ }
    return fromUrl;
  }
  try {
    const saved = JSON.parse(sessionStorage.getItem(UTM_STORE_KEY) ?? "{}") as Record<string, unknown>;
    return pickUtm((k) => (typeof saved[k] === "string" ? saved[k] : null));
  } catch {
    return {};
  }
}

/** Fire-and-forget beacon; never throws, never blocks the visitor. */
export function firePageEvent(
  orgId: string, pageId: string, event: AnalyticsEventName,
  meta: Record<string, unknown> = {}
) {
  try {
    void recordPageEvent(orgId, pageId, event, {
      ...meta,
      pageUrl: typeof window !== "undefined" ? window.location.href : "",
      utm: currentUtm(),
    }).catch(() => undefined);
  } catch { /* analytics is best-effort */ }
}

/** Mount once per public page: captures UTMs from the landing URL
 *  and fires the page_view beacon (once per mount). */
export function UtmCapture({ orgId, pageId }: {
  orgId?: string; pageId?: string;
}) {
  useEffect(() => {
    currentUtm();
    if (orgId && pageId)
      firePageEvent(orgId, pageId, "page_view", {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

/** Hidden attribution fields appended to every flow form at submit. */
export function appendAttribution(fd: FormData, pageUrl: string, submissionId: string) {
  fd.set("page_url", typeof window !== "undefined" ? window.location.href : pageUrl);
  fd.set("submission_id", submissionId);
  const utm = currentUtm();
  for (const k of UTM_KEYS) if (utm[k]) fd.set(k, utm[k]);
}
