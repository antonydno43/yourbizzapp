import crypto from "crypto";
import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { cleanText, isValidEmail } from "@/lib/security";
import { rateLimitRequest } from "@/lib/rate-limit";
import { fireOutboundWebhooks } from "@/lib/outbound-webhooks";
import { pickAssignee } from "@/lib/assignment";
import { emitAndProcess } from "@/lib/integration/events";
import {
  attributionPayload, createdIdempotencyKey,
} from "@/lib/integration/events-core";

/**
 * Public API v1 — leads.
 * Auth: Authorization: Bearer yb_... (created in Settings > API).
 * Keys are stored hashed; the workspace is resolved from the key,
 * never from the request, so a key can only touch its own workspace.
 */
async function authenticate(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  const plain = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!plain.startsWith("yb_")) return null;
  const svc = await createServiceClient().catch(() => null);
  if (!svc) return null;
  const hash = crypto.createHash("sha256").update(plain).digest("hex");
  const { data: key } = await svc
    .from("api_keys")
    .select("id, org_id, revoked_at")
    .eq("key_hash", hash)
    .maybeSingle();
  if (!key || key.revoked_at) return null;
  await svc.from("api_keys")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", key.id);
  return { svc, orgId: key.org_id as string };
}

export async function GET(request: Request) {
  if (!(await rateLimitRequest("api-v1", 120, 60 * 1000))) {
    return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429, headers: { "X-RateLimit-Limit": "120", "X-RateLimit-Window": "60s", "Retry-After": "60" } });
  }
  const auth = await authenticate(request);
  if (!auth) return NextResponse.json({ error: "Invalid API key" }, { status: 401 });
  const { data, error } = await auth.svc
    .from("leads")
    .select("id, first_name, last_name, company, email, phone, source, status, score, created_at")
    .eq("org_id", auth.orgId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) return NextResponse.json({ error: "Could not load leads" }, { status: 500 });
  return NextResponse.json({ leads: data ?? [] });
}

export async function POST(request: Request) {
  if (!(await rateLimitRequest("api-v1", 120, 60 * 1000))) {
    return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429, headers: { "X-RateLimit-Limit": "120", "X-RateLimit-Window": "60s", "Retry-After": "60" } });
  }
  const auth = await authenticate(request);
  if (!auth) return NextResponse.json({ error: "Invalid API key" }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const name = cleanText(body.name, 120);
  const email = cleanText(body.email, 254) || null;
  const phone = cleanText(body.phone, 30) || null;
  if (!name || (!email && !phone)) {
    return NextResponse.json(
      { error: "name and at least one of email/phone are required" },
      { status: 400 }
    );
  }
  if (email && !isValidEmail(email)) {
    return NextResponse.json({ error: "email is not valid" }, { status: 400 });
  }
  const [firstName, ...rest] = name.split(/\s+/);
  const source = cleanText(body.source, 40) || "api";
  const ownerId = await pickAssignee(auth.orgId, source);
  const { data, error } = await auth.svc
    .from("leads")
    .insert({
      org_id: auth.orgId,
      first_name: firstName,
      last_name: rest.join(" ") || "—",
      company: cleanText(body.company, 120) || null,
      email,
      phone,
      source,
      owner_id: ownerId,
      status: "new",
    })
    .select("id")
    .single();
  if (error) return NextResponse.json({ error: "Could not create lead" }, { status: 500 });
  // Domain event via outbox: workflows + outbound webhooks +
  // timeline, same as every other lead door. Pre-migration emit
  // returns null → legacy inline webhook only. Never both.
  const utm = (body.utm && typeof body.utm === "object")
    ? body.utm as Record<string, string> : body as Record<string, string>;
  const attribution = attributionPayload({
    pageId: cleanText(body.page_id ?? body.pageId, 60) || null,
    formId: cleanText(body.form_id ?? body.formId, 60) || null,
    submissionId: cleanText(body.submission_id ?? body.submissionId, 80) || null,
    utm,
  });
  const clientKey = cleanText(request.headers.get("idempotency-key"), 120);
  const emitted = await emitAndProcess(auth.svc, {
    orgId: auth.orgId, eventType: "lead.created",
    aggregateType: "lead", aggregateId: data.id,
    idempotencyKey: clientKey
      ? `api-lead-created:${clientKey}`
      : createdIdempotencyKey("lead.created", data.id),
    payload: {
      name, email, phone, source, via: "api",
      company: cleanText(body.company, 120) || null, owner_id: ownerId,
      ...attribution,
    },
  }).catch(() => null);
  if (!emitted) {
    await fireOutboundWebhooks(auth.orgId, "lead.created", { id: data.id, name, email, phone, source: "api" });
    try {
      const { fireWorkflows } = await import("@/lib/workflows");
      await fireWorkflows(auth.svc, auth.orgId, "lead.created", {
        id: data.id, first_name: firstName, email, phone, source,
        owner_id: ownerId, ...attribution,
      });
    } catch { /* best-effort, lead already created */ }
  }
  return NextResponse.json({ id: data.id }, { status: 201 });
}
