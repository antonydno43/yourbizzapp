import crypto from "crypto";

/**
 * Signed unsubscribe tokens: HMAC(orgId + email) with a server-only
 * secret, so links in sequence/campaign emails cannot be forged to
 * unsubscribe someone else. Falls back to the Supabase secret key
 * (already server-only) when UNSUBSCRIBE_SECRET is not set.
 */
function secret(): string {
  return (
    process.env.UNSUBSCRIBE_SECRET ||
    process.env.SUPABASE_SECRET_KEY ||
    "yourbizz-dev-unsubscribe-secret"
  );
}

export function unsubscribeToken(orgId: string, email: string): string {
  return crypto
    .createHmac("sha256", secret())
    .update(`${orgId}:${email.toLowerCase()}`)
    .digest("hex")
    .slice(0, 40);
}

export function verifyUnsubscribeToken(
  orgId: string,
  email: string,
  token: string
): boolean {
  const expected = unsubscribeToken(orgId, email);
  const a = Buffer.from(expected);
  const b = Buffer.from(token ?? "");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function unsubscribeUrl(orgId: string, email: string): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "");
  const params = new URLSearchParams({
    org: orgId,
    email: email.toLowerCase(),
    token: unsubscribeToken(orgId, email),
  });
  return `${base}/unsubscribe?${params.toString()}`;
}
