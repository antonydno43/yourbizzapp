import crypto from "crypto";

/** Signed ticket-rating links: HMAC(caseId) with a server-only secret. */
function secret(): string {
  return (
    process.env.UNSUBSCRIBE_SECRET ||
    process.env.SUPABASE_SECRET_KEY ||
    "yourbizz-dev-rating-secret"
  );
}

export function ratingToken(caseId: string): string {
  return crypto.createHmac("sha256", secret())
    .update(`rate:${caseId}`).digest("hex").slice(0, 40);
}

export function verifyRatingToken(caseId: string, token: string): boolean {
  const expected = Buffer.from(ratingToken(caseId));
  const given = Buffer.from(token ?? "");
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

export function ratingUrl(caseId: string): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "");
  return `${base}/rate/${caseId}?t=${ratingToken(caseId)}`;
}
