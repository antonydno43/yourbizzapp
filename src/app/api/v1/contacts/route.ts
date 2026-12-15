import { NextResponse } from "next/server";
import { authenticateApiKey } from "@/lib/api-auth";
import { rateLimitRequest } from "@/lib/rate-limit";

/** Public API v1 — contacts (read). Auth: Bearer API key from Settings. */
export async function GET(request: Request) {
  if (!(await rateLimitRequest("api-v1", 120, 60 * 1000))) {
    return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429 });
  }
  const auth = await authenticateApiKey(request);
  if (!auth) return NextResponse.json({ error: "Invalid API key" }, { status: 401 });
  const { data, error } = await auth.svc
    .from("contacts")
    .select("id, first_name, last_name, email, phone, title, lifecycle_stage, created_at")
    .eq("org_id", auth.orgId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) return NextResponse.json({ error: "Could not load contacts" }, { status: 500 });
  return NextResponse.json({ contacts: data ?? [] });
}
