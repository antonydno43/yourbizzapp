import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { cleanText, escapeHtml, isValidEmail } from "@/lib/security";
import { rateLimit } from "@/lib/rate-limit";
import { confirmNewsletterSignup } from "@/lib/page-flows/newsletter";

/**
 * Newsletter double opt-in confirm endpoint.
 *
 * URL contract (built by src/lib/page-flows/newsletter.ts
 * requestNewsletterSignup, with confirmUrlBase =
 * <app>/newsletter/confirm from src/app/p/actions.ts):
 *   GET /newsletter/confirm?org=<orgId>&email=<email>&token=<token>
 *
 * On success/failure the visitor is redirected back to the page they
 * subscribed from (contacts.custom_values.newsletter_page_id) with
 * the existing banner params (subscribed=1 / nerror=...) plus
 * newsletter=confirmed|expired|invalid for an exact banner. When the
 * originating page cannot be resolved, a small honest HTML page is
 * returned instead of redirecting somewhere wrong.
 */

type Outcome = "confirmed" | "expired" | "invalid" | "unavailable";

const MESSAGES: Record<Outcome, { title: string; body: string }> = {
  confirmed: {
    title: "Subscription confirmed",
    body: "You are on the list — thanks for subscribing! A welcome email is on its way.",
  },
  expired: {
    title: "Confirmation link expired",
    body: "This confirmation link has expired. Please subscribe again from the signup form to get a fresh link — you have not been subscribed yet.",
  },
  invalid: {
    title: "Confirmation link invalid",
    body: "This confirmation link is not valid. Please subscribe again from the signup form to get a fresh link — you have not been subscribed.",
  },
  unavailable: {
    title: "Could not confirm just now",
    body: "Something went wrong on our side and your subscription was not confirmed. Please click the link again in a moment.",
  },
};

/** Label-only expiry check: the token body is org:email:expiry; the
 *  signature is verified inside confirmNewsletterSignup, so a forged
 *  body can only change which honest banner is shown, never state. */
function tokenLooksExpired(orgId: string, email: string, token: string): boolean {
  try {
    const body = Buffer.from(token.split(".")[0] ?? "", "base64url").toString("utf8");
    const [tokenOrg, tokenEmail, expiry] = body.split(":");
    return tokenOrg === orgId && tokenEmail === email.toLowerCase() &&
      Number.isFinite(Number(expiry)) && Number(expiry) < Date.now();
  } catch {
    return false;
  }
}

function htmlPage(outcome: Outcome): NextResponse {
  const { title, body } = MESSAGES[outcome];
  const ok = outcome === "confirmed";
  return new NextResponse(
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="robots" content="noindex"><title>${escapeHtml(title)}</title></head>` +
    `<body style="font-family:Inter,Arial,sans-serif;background:#faf6ec;padding:24px">` +
    `<div style="max-width:520px;margin:48px auto;background:#fff;border-radius:16px;` +
    `padding:28px;border:1px solid #e7dfd0;text-align:center">` +
    `<div style="font-size:20px;font-weight:800;color:#176b3a">YourBizz</div>` +
    `<h1 style="color:${ok ? "#176b3a" : "#b91c1c"};font-size:22px;margin:16px 0 8px">` +
    `${ok ? "✓ " : ""}${escapeHtml(title)}</h1>` +
    `<p style="color:#334155;line-height:1.6">${escapeHtml(body)}</p>` +
    `</div></body></html>`,
    {
      status: ok ? 200 : outcome === "unavailable" ? 503 : 400,
      headers: { "content-type": "text/html; charset=utf-8" },
    }
  );
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const orgId = cleanText(url.searchParams.get("org"), 60);
  const email = cleanText(url.searchParams.get("email"), 160).toLowerCase();
  const token = cleanText(url.searchParams.get("token"), 500);

  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (!rateLimit(`newsletter-confirm:${ip}`, 30, 3600_000))
    return htmlPage("unavailable");

  if (!/^[0-9a-f-]{36}$/i.test(orgId) || !isValidEmail(email) || !token)
    return htmlPage("invalid");

  let outcome: Outcome;
  let svc: Awaited<ReturnType<typeof createServiceClient>>;
  try {
    svc = await createServiceClient();
    const result = await confirmNewsletterSignup(svc, orgId, { email, token });
    outcome = result.ok
      ? "confirmed"
      : result.error === "invalid_or_expired_token"
        ? (tokenLooksExpired(orgId, email, token) ? "expired" : "invalid")
        : "unavailable";
    if (!result.ok)
      console.error(`Newsletter confirm failed (${outcome}):`, result.error, result.warnings);
  } catch (err) {
    console.error("Newsletter confirm failed:", err);
    return htmlPage("unavailable");
  }

  // Redirect back to the originating page when it can be resolved.
  try {
    const { data: contact } = await svc.from("contacts")
      .select("custom_values").eq("org_id", orgId)
      .ilike("email", email.replace(/[%_\\]/g, "\\$&"))
      .maybeSingle().then((r) => r, () => ({ data: null }));
    const pageId = (contact?.custom_values as Record<string, unknown> | null)
      ?.newsletter_page_id;
    if (typeof pageId === "string" && /^[0-9a-f-]{36}$/i.test(pageId)) {
      const [{ data: page }, { data: org }] = await Promise.all([
        svc.from("pages").select("slug, is_published, deleted_at")
          .eq("id", pageId).eq("org_id", orgId).maybeSingle()
          .then((r) => r, () => ({ data: null })),
        svc.from("organizations").select("slug").eq("id", orgId)
          .maybeSingle().then((r) => r, () => ({ data: null })),
      ]);
      if (page?.slug && page.is_published && !page.deleted_at && org?.slug) {
        const params = new URLSearchParams({ newsletter: outcome });
        if (outcome === "confirmed") params.set("subscribed", "1");
        else params.set("nerror", outcome);
        return NextResponse.redirect(
          new URL(`/p/${org.slug}/${page.slug}?${params.toString()}`,
            url.origin),
          303
        );
      }
    }
  } catch (err) {
    console.error("Newsletter confirm redirect lookup failed:", err);
  }
  return htmlPage(outcome);
}
