import crypto from "crypto";
import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { apiKeyScopeAllows } from "@/lib/engagement";
import { rateLimitRequest } from "@/lib/rate-limit";

/**
 * Shared public-API authentication: Authorization: Bearer yb_...
 * Keys are stored hashed; workspace resolved from the key only.
 */
export async function authenticateApiKey(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  const plain = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!plain.startsWith("yb_")) return null;
  const svc = await createServiceClient().catch(() => null);
  if (!svc) return null;
  const hash = crypto.createHash("sha256").update(plain).digest("hex");
  const { data: key } = await svc
    .from("api_keys")
    .select("id, org_id, revoked_at, scope")
    .eq("key_hash", hash)
    .maybeSingle();
  if (!key || key.revoked_at) return null;
  const scope = (key as { scope?: string }).scope ?? "write";
  if (!apiKeyScopeAllows(scope, request.method)) return null;
  await svc.from("api_keys")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", key.id);
  return { svc, orgId: key.org_id as string, scope };
}

export const API_RATE_LIMIT_HEADERS = {
  "X-RateLimit-Limit": "120",
  "X-RateLimit-Window": "60s",
  "Retry-After": "60",
} as const;

/**
 * The one guard every public-API route runs first: shared rate
 * limit (120/min) then shared API-key auth. Returns either the
 * authenticated context or the error response to return as-is —
 * routes never re-implement either check (they previously carried
 * seven copies of the rate-limit block, one with weaker headers).
 */
export async function guardApiRequest(request: Request): Promise<
  | { auth: NonNullable<Awaited<ReturnType<typeof authenticateApiKey>>>; response?: undefined }
  | { auth?: undefined; response: NextResponse }
> {
  if (!(await rateLimitRequest("api-v1", 120, 60 * 1000))) {
    return {
      response: NextResponse.json(
        { error: "Rate limit exceeded" },
        { status: 429, headers: { ...API_RATE_LIMIT_HEADERS } },
      ),
    };
  }
  const auth = await authenticateApiKey(request);
  if (!auth) {
    return {
      response: NextResponse.json({ error: "Invalid API key" }, { status: 401 }),
    };
  }
  return { auth };
}
