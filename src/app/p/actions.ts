"use server";

/**
 * Public page (/p/[orgSlug]/[pageSlug]) server actions that are not the
 * enquiry form (that stays with the page, lib/page-enquiry.ts).
 *
 * Newsletter signup reuses the existing campaign-subscriber model —
 * there is no subscribers table: a subscriber is a contacts row, and
 * consent is recorded by clearing any email_suppressions opt-out for
 * that address, exactly as the web-form "subscriber" CRM mapping does
 * in src/app/f/actions.ts. Same defences as other public forms:
 * honeypot + minimum fill time (fake success for bots) and per-page
 * per-IP rate limiting.
 */

import { redirect } from "next/navigation";
import { createServiceClient } from "@/lib/supabase/server";
import {
  HONEYPOT_FIELD, STARTED_AT_FIELD, cleanText, isValidEmail, looksLikeBot,
} from "@/lib/security";
import { rateLimitRequest } from "@/lib/rate-limit";
import { ENQUIRY_RATE_LIMIT, ENQUIRY_RATE_WINDOW_MS } from "@/lib/page-enquiry";

export async function subscribeNewsletter(
  orgId: string, pageId: string, back: string, anchor: string, formData: FormData
) {
  const done = (outcome: string) =>
    redirect(`${back}?${outcome}#${anchor || "section-contact"}`);
  // Bots get a fake success so they learn nothing.
  if (
    String(formData.get("website") ?? "") ||
    looksLikeBot({
      honeypot: formData.get(HONEYPOT_FIELD),
      startedAt: formData.get(STARTED_AT_FIELD),
    })
  ) {
    done("subscribed=1");
  }
  const allowed = await rateLimitRequest(
    `page-newsletter:${pageId}`, ENQUIRY_RATE_LIMIT, ENQUIRY_RATE_WINDOW_MS
  ).catch(() => true); // fail open: never block a real signup on the limiter
  if (!allowed) done("nerror=rate");

  const email = cleanText(formData.get("email"), 160).toLowerCase();
  const name = cleanText(formData.get("name"), 120);
  // Explicit consent is required before anyone becomes a subscriber
  // (same rule as the form builder's subscriber mapping).
  if (!isValidEmail(email) || formData.get("consent") !== "on") {
    done("nerror=fields");
  }

  try {
    const svc = await createServiceClient();
    const { data: existing } = await svc.from("contacts")
      .select("id").eq("org_id", orgId)
      .ilike("email", email.replace(/[%_\\]/g, "\\$&"))
      .maybeSingle().then((r) => r, () => ({ data: null }));
    if (!existing) {
      const parts = (name || email.split("@")[0]).split(/\s+/);
      const { error } = await svc.from("contacts").insert({
        org_id: orgId, first_name: parts[0] || "Subscriber",
        last_name: parts.slice(1).join(" ") || "-",
        email, lifecycle_stage: "lead",
      });
      // Unique-email race = already subscribed; anything else is real.
      if (error && error.code !== "23505") done("nerror=unavailable");
    }
    // Consent given now: re-subscribing clears a prior opt-out.
    await svc.from("email_suppressions").delete()
      .eq("org_id", orgId).ilike("email", email.replace(/[%_\\]/g, "\\$&"))
      .then(() => undefined, () => undefined);
  } catch (err) {
    if (err && typeof err === "object" && "digest" in err &&
        String((err as { digest?: unknown }).digest).startsWith("NEXT_REDIRECT")) throw err;
    done("nerror=unavailable");
  }
  done("subscribed=1");
}
