import { NextResponse } from "next/server";
import { authenticateApiKey } from "@/lib/api-auth";
import { rateLimitRequest } from "@/lib/rate-limit";

/** Public API v1 — deals (read). Auth: Bearer API key from Settings. */
export async function GET(request: Request) {
  if (!(await rateLimitRequest("api-v1", 120, 60 * 1000))) {
    return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429, headers: { "X-RateLimit-Limit": "120", "X-RateLimit-Window": "60s", "Retry-After": "60" } });
  }
  const auth = await authenticateApiKey(request);
  if (!auth) return NextResponse.json({ error: "Invalid API key" }, { status: 401 });
  const { data, error } = await auth.svc
    .from("deals")
    .select("id, title, stage, amount_paise, probability, expected_close_date, created_at")
    .eq("org_id", auth.orgId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) return NextResponse.json({ error: "Could not load deals" }, { status: 500 });
  return NextResponse.json({ deals: data ?? [] });
}

import { cleanText } from "@/lib/security";

export async function POST(request: Request) {
  if (!(await rateLimitRequest("api-v1", 120, 60 * 1000))) {
    return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429, headers: { "X-RateLimit-Limit": "120", "X-RateLimit-Window": "60s", "Retry-After": "60" } });
  }
  const auth = await authenticateApiKey(request);
  if (!auth) return NextResponse.json({ error: "Invalid API key" }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const title = cleanText(body.title, 160);
  if (!title) return NextResponse.json({ error: "title is required" }, { status: 400 });
  const amountRupees = Number(body.amount_rupees);
  const { data, error } = await auth.svc.from("deals").insert({
    org_id: auth.orgId,
    title,
    stage: cleanText(body.stage, 60) || "Qualification",
    amount_paise: Number.isFinite(amountRupees) && amountRupees > 0
      ? Math.round(Math.min(amountRupees, 100_000_000) * 100) : 0,
    probability: Math.min(100, Math.max(0, Math.trunc(Number(body.probability)) || 10)),
  }).select("id").single();
  if (error) return NextResponse.json({ error: "Could not create deal" }, { status: 500 });
  return NextResponse.json({ id: data.id }, { status: 201 });
}
