import { NextResponse } from "next/server";
import { authenticateApiKey } from "@/lib/api-auth";
import { rateLimitRequest } from "@/lib/rate-limit";

/** Public API v1 — contacts (read). Auth: Bearer API key from Settings. */
export async function GET(request: Request) {
  if (!(await rateLimitRequest("api-v1", 120, 60 * 1000))) {
    return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429, headers: { "X-RateLimit-Limit": "120", "X-RateLimit-Window": "60s", "Retry-After": "60" } });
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

import { cleanText, isValidEmail } from "@/lib/security";
import { emitAndProcess } from "@/lib/integration/events";
import { createdIdempotencyKey } from "@/lib/integration/events-core";

export async function POST(request: Request) {
  if (!(await rateLimitRequest("api-v1", 120, 60 * 1000))) {
    return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429, headers: { "X-RateLimit-Limit": "120", "X-RateLimit-Window": "60s", "Retry-After": "60" } });
  }
  const auth = await authenticateApiKey(request);
  if (!auth) return NextResponse.json({ error: "Invalid API key" }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const name = cleanText(body.name, 120);
  const email = cleanText(body.email, 254) || null;
  if (!name) return NextResponse.json({ error: "name is required" }, { status: 400 });
  if (email && !isValidEmail(email)) {
    return NextResponse.json({ error: "email is not valid" }, { status: 400 });
  }
  const [firstName, ...rest] = name.split(/\s+/);
  const { data, error } = await auth.svc.from("contacts").insert({
    org_id: auth.orgId,
    first_name: firstName,
    last_name: rest.join(" ") || "—",
    email,
    phone: cleanText(body.phone, 30) || null,
    title: cleanText(body.title, 80) || null,
  }).select("id").single();
  if (error) return NextResponse.json({ error: "Could not create contact" }, { status: 500 });
  await emitAndProcess(auth.svc, {
    orgId: auth.orgId, eventType: "contact.created",
    aggregateType: "contact", aggregateId: data.id,
    idempotencyKey: createdIdempotencyKey("contact.created", data.id),
    payload: { name, email, phone: cleanText(body.phone, 30) || null, via: "api" },
  }).catch(() => null);
  return NextResponse.json({ id: data.id }, { status: 201 });
}
