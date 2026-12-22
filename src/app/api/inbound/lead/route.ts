import { NextResponse } from "next/server";
import crypto from "crypto";
import { createServiceClient } from "@/lib/supabase/server";
import { cleanText, isValidEmail } from "@/lib/security";
import { scoreLead } from "@/lib/ai-engine";
import { pickAssignee } from "@/lib/assignment";
import { emitAndProcess } from "@/lib/integration/events";
import {
  attributionPayload, createdIdempotencyKey,
} from "@/lib/integration/events-core";

/**
 * Generic lead-capture webhook for IndiaMART / JustDial / Facebook Lead
 * Ads / Zapier / Make. Fail-closed: requires INBOUND_LEAD_SECRET header
 * (x-yourbizz-secret) and an explicit org_id in the payload.
 * POST { org_id, name, email, phone, company, source, message }
 */
export async function POST(request: Request) {
  const secret = process.env.INBOUND_LEAD_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "not configured" }, { status: 503 });
  }
  const provided = request.headers.get("x-yourbizz-secret") ?? "";
  const a = Buffer.from(provided);
  const b = Buffer.from(secret);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const payload = await request.json().catch(() => null) as
    Record<string, unknown> | null;
  if (!payload) return NextResponse.json({ error: "bad json" }, { status: 400 });

  const orgId = cleanText(payload.org_id, 60);
  const name = cleanText(payload.name, 120);
  const email = cleanText(payload.email, 254).toLowerCase() || null;
  const phone = cleanText(payload.phone, 20) || null;
  const company = cleanText(payload.company, 120) || null;
  const source = cleanText(payload.source, 40) || "webhook";
  if (!orgId || !name || (!email && !phone) || (email && !isValidEmail(email))) {
    return NextResponse.json({ error: "invalid lead" }, { status: 400 });
  }

  const svc = await createServiceClient().catch(() => null);
  if (!svc) return NextResponse.json({ error: "unavailable" }, { status: 503 });
  const { data: org } = await svc.from("organizations")
    .select("id").eq("id", orgId).maybeSingle();
  if (!org) return NextResponse.json({ error: "unknown workspace" }, { status: 404 });

  const [firstName, ...rest] = name.split(/\s+/);
  const { score, band } = scoreLead({
    source: "website", status: "new", hasEmail: !!email, hasPhone: !!phone,
    hasCompany: !!company, daysSinceCreated: 0, activityCount: 0,
    lastActivityDaysAgo: null,
  });
  const ownerId = await pickAssignee(orgId, source);
  const { data: lead, error } = await svc.from("leads").insert({
    org_id: orgId, first_name: firstName, last_name: rest.join(" ") || "-",
    company, email, phone, source, owner_id: ownerId, rating: band, score,
  }).select("id").single();
  if (error) {
    // Duplicate email: treat as success (idempotent for webhook retries).
    if (/duplicate|unique/i.test(error.message)) {
      return NextResponse.json({ ok: true, duplicate: true });
    }
    return NextResponse.json({ error: "could not create lead" }, { status: 500 });
  }
  // Domain event via outbox (workflows/webhooks/timeline), same as
  // every other lead door. Duplicate-webhook retries returned
  // above, so this fires once per created lead. Pre-migration
  // fallback: inline workflow fire only — never both.
  const utm = (payload.utm && typeof payload.utm === "object")
    ? payload.utm as Record<string, string>
    : payload as Record<string, string>;
  const attribution = attributionPayload({
    pageId: cleanText(payload.page_id ?? payload.pageId, 60) || null,
    formId: cleanText(payload.form_id ?? payload.formId, 60) || null,
    submissionId: cleanText(
      payload.submission_id ?? payload.submissionId ?? payload.external_id, 80) || null,
    utm,
  });
  const emitted = await emitAndProcess(svc, {
    orgId, eventType: "lead.created",
    aggregateType: "lead", aggregateId: lead.id,
    idempotencyKey: createdIdempotencyKey("lead.created", lead.id),
    payload: {
      name, email, phone, company, source, via: "inbound_webhook",
      owner_id: ownerId, ...attribution,
    },
  }).catch(() => null);
  if (!emitted) {
    try {
      const { fireWorkflows } = await import("@/lib/workflows");
      await fireWorkflows(svc, orgId, "lead.created", {
        id: lead.id, first_name: firstName, email, phone, company,
        source, owner_id: ownerId, ...attribution,
      });
    } catch { /* best-effort, lead already created */ }
  }
  await svc.from("automation_runs").insert({
    org_id: orgId, rule_name: `lead-capture:${source}`,
    detail: `Lead ${lead.id} created via webhook`,
  }).then(() => undefined, () => undefined);
  return NextResponse.json({ ok: true, lead_id: lead.id });
}
