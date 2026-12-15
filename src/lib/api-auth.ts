import crypto from "crypto";
import { createServiceClient } from "@/lib/supabase/server";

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
  if (scope === "read" && request.method !== "GET") return null;
  await svc.from("api_keys")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", key.id);
  return { svc, orgId: key.org_id as string };
}
