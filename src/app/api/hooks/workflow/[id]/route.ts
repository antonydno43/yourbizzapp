import { NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { createServiceClient } from "@/lib/supabase/server";
import { runWorkflowActions } from "@/lib/workflows";

/**
 * Webhook trigger: POST /api/hooks/workflow/<id>
 * Header: x-yourbizz-token: <token shown once when generated>
 * Header (optional): Idempotency-Key: <sender's unique delivery id>
 * Body: JSON record (email, phone, name, ...) passed to the actions.
 * Zapier/Zoho-Flow style "catch hook".
 *
 * With an Idempotency-Key, a retried POST (same workflow + key) is
 * deduplicated: the first delivery claims a workflow_runs row under
 * a deterministic event_id (unique per workflow, migration
 * 20261222100000) BEFORE running any action, so concurrent/retried
 * deliveries cannot double-send. A retry after completion returns
 * the original results with duplicate:true; a retry while the first
 * is still running returns 409; the same key with a different body
 * returns 409. Without a key, behaviour is unchanged (every POST
 * runs) — senders that retry should send a key.
 */

/** Deterministic UUID (v5-shaped) for (workflow, idempotency key). */
function claimEventId(workflowId: string, key: string): string {
  const hex = createHash("sha256")
    .update(`workflow-webhook:${workflowId}:${key}`).digest("hex");
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-` +
    `${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const STALE_CLAIM_MS = 10 * 60 * 1000;

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const token = request.headers.get("x-yourbizz-token") ?? "";
  if (!token) return NextResponse.json({ error: "token required" }, { status: 401 });
  const idempotencyKey = (
    request.headers.get("idempotency-key") ??
    request.headers.get("x-idempotency-key") ?? ""
  ).trim().slice(0, 200);
  let record: Record<string, unknown> = {};
  try {
    const body = await request.json();
    if (body && typeof body === "object") record = body as Record<string, unknown>;
  } catch { /* empty record */ }
  const payloadHash = createHash("sha256")
    .update(JSON.stringify(record)).digest("hex");
  try {
    const svc = await createServiceClient();
    const { data: workflow } = await svc.from("workflows")
      .select("id, org_id, actions, is_active, webhook_token_hash")
      .eq("id", id).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!workflow || !workflow.is_active || !workflow.webhook_token_hash) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    const given = createHash("sha256").update(token).digest();
    const expected = Buffer.from(workflow.webhook_token_hash, "hex");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return NextResponse.json({ error: "invalid token" }, { status: 401 });
    }

    /* Claim-first dedupe when the sender supplies a key. */
    let claimId: string | null = null;
    let claimStamp = "";
    if (idempotencyKey) {
      const eventId = claimEventId(workflow.id, idempotencyKey);
      claimStamp = new Date().toISOString();
      const claim = await svc.from("workflow_runs").insert({
        workflow_id: workflow.id,
        event_id: eventId,
        status: "processing",
        detail: {
          webhook: true, idempotency_key: idempotencyKey,
          payload_hash: payloadHash, claimed_at: claimStamp,
        },
      }).select("id").maybeSingle()
        .then((r) => r, () => ({ data: null, error: { message: "unavailable" } }));
      if (claim.data) {
        claimId = String(claim.data.id);
      } else if (/duplicate|unique/i.test(claim.error?.message ?? "")) {
        // Retried delivery: answer from the original run, never re-run.
        const { data: prior } = await svc.from("workflow_runs")
          .select("id, status, detail")
          .eq("workflow_id", workflow.id).eq("event_id", eventId)
          .maybeSingle().then((r) => r, () => ({ data: null }));
        const detail = (prior?.detail ?? {}) as Record<string, unknown>;
        if (detail.payload_hash && detail.payload_hash !== payloadHash) {
          return NextResponse.json(
            { error: "idempotency key already used with a different body" },
            { status: 409 });
        }
        if (prior && prior.status !== "processing") {
          return NextResponse.json({
            ok: prior.status !== "failed", duplicate: true,
            results: Array.isArray(detail.results) ? detail.results : [],
          });
        }
        // Still processing: only a stale claim (crashed first attempt)
        // may be reclaimed, guarded on its exact claim stamp.
        const claimedAt = Date.parse(String(detail.claimed_at ?? ""));
        const stale = !Number.isFinite(claimedAt) ||
          Date.now() - claimedAt > STALE_CLAIM_MS;
        if (!prior || !stale) {
          return NextResponse.json(
            { error: "delivery already in progress", duplicate: true },
            { status: 409 });
        }
        const reclaim = await svc.from("workflow_runs")
          .update({ detail: { ...detail, claimed_at: claimStamp } })
          .eq("id", prior.id).eq("status", "processing")
          .eq("detail->>claimed_at", String(detail.claimed_at ?? ""))
          .select("id").maybeSingle()
          .then((r) => r, () => ({ data: null }));
        if (!reclaim.data) {
          return NextResponse.json(
            { error: "delivery already in progress", duplicate: true },
            { status: 409 });
        }
        claimId = String(prior.id);
      } else {
        // Claim could not be recorded (e.g. event_id migration not
        // applied): fail closed so the sender retries, instead of
        // running actions we cannot dedupe.
        return NextResponse.json(
          { error: "idempotency claim unavailable — retry" }, { status: 503 });
      }
    }

    let results: string[];
    try {
      results = await runWorkflowActions(
        svc, workflow.org_id,
        (Array.isArray(workflow.actions) ? workflow.actions : []) as { type: string }[],
        record);
    } catch (e) {
      results = [`failed: ${e instanceof Error ? e.message : "workflow actions failed"}`];
    }
    const status = results.some((r) => r.startsWith("failed")) ? "failed" : "done";
    if (claimId) {
      // Guarded finish: only this claim holder writes the outcome.
      const { data: finished } = await svc.from("workflow_runs")
        .update({
          status,
          detail: {
            webhook: true, idempotency_key: idempotencyKey,
            payload_hash: payloadHash,
            claimed_at: claimStamp, results,
          },
        })
        .eq("id", claimId).eq("status", "processing")
        .eq("detail->>claimed_at", claimStamp)
        .select("id").maybeSingle()
        .then((r) => r, () => ({ data: null }));
      if (!finished) {
        return NextResponse.json(
          { error: "delivery was reclaimed by a retry", duplicate: true },
          { status: 409 });
      }
    } else {
      await svc.from("workflow_runs").insert({
        workflow_id: workflow.id, status,
        detail: { webhook: true, results },
      }).then(() => undefined, () => undefined);
    }
    return NextResponse.json({ ok: status !== "failed", results });
  } catch {
    return NextResponse.json({ error: "unavailable" }, { status: 503 });
  }
}
