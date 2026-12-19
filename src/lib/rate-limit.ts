import { headers } from "next/headers";

/**
 * Best-effort in-memory rate limiter for public/server actions.
 *
 * On Vercel each function instance keeps its own map, so this stops
 * naive floods from one source rather than being a hard global quota.
 * It is defence-in-depth alongside the honeypot, Supabase Auth rate
 * limits/CAPTCHA, and Postgres RLS — never the only control.
 */

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 10000;

export function rateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now()
): boolean {
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    if (buckets.size >= MAX_BUCKETS) buckets.clear();
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= limit;
}

/** Client IP from proxy headers (Vercel sets x-forwarded-for). */
export async function clientIp(): Promise<string> {
  try {
    const h = await headers();
    const forwarded = h.get("x-forwarded-for");
    if (forwarded) return forwarded.split(",")[0].trim();
    return h.get("x-real-ip") ?? "unknown";
  } catch {
    return "unknown";
  }
}

/** Rate-limit the current request by IP + action name. */
export async function rateLimitRequest(
  action: string,
  limit: number,
  windowMs: number
): Promise<boolean> {
  const ip = await clientIp();
  return rateLimit(`${action}:${ip}`, limit, windowMs);
}

/**
 * Rate-limit an authenticated action per workspace+user (Phase 7).
 * Keying on session identity — never client-supplied ids — so one
 * member cannot burn another workspace's budget.
 */
export function rateLimitActor(
  action: string,
  orgId: string,
  userId: string,
  budget: { limit: number; windowMs: number }
): boolean {
  return rateLimit(`${action}:${orgId}:${userId}`, budget.limit, budget.windowMs);
}
