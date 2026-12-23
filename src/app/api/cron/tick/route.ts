import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { signatureMatches } from "@/lib/billing";

/**
 * Frequent tick (Phase 3-C): the sub-daily counterpart of the daily
 * cron for time-sensitive queues only — outbox retries, delayed
 * workflow steps (minute/hour delays), campaign send chunks and
 * schedule triggers. Vercel's daily cron remains the backstop;
 * point any external pinger (or Vercel Cron on a paid plan) here
 * every few minutes. Fail-closed: without CRON_SECRET nothing runs.
 * Every section is claim/idempotency-guarded, so overlapping ticks
 * and the daily cron cannot double-send.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret)
    return NextResponse.json(
      { error: "CRON_SECRET is not set — tick disabled" }, { status: 503 });
  const auth = request.headers.get("authorization") ?? "";
  const provided = auth.replace(/^Bearer\s+/i, "");
  if (!provided || !signatureMatches(secret, provided))
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const svc = await createServiceClient();
  const summary = {
    outboxDone: 0, outboxDead: 0, delayedRan: 0,
    campaignChunks: 0, campaignSent: 0,
    scheduleEmitted: 0,
  };
  try {
    const { processOutbox, emitScheduleTriggers } =
      await import("@/lib/integration/events");
    const swept = await processOutbox(svc, { limit: 100 })
      .catch(() => ({ processed: 0, done: 0, failed: 0, dead: 0 }));
    summary.outboxDone = swept.done;
    summary.outboxDead = swept.dead;
    const schedule = await emitScheduleTriggers(svc)
      .catch(() => ({ emitted: 0, duplicates: 0 }));
    summary.scheduleEmitted = schedule.emitted;
  } catch { /* pre-migration: outbox absent */ }
  try {
    const { processDueDelayedRuns } = await import("@/lib/workflows");
    summary.delayedRan = (await processDueDelayedRuns(svc, 100)).ran;
  } catch { /* best-effort */ }
  try {
    // Resume queued campaign chunks (one chunk per campaign per tick).
    const { data: queued } = await svc.from("campaign_members")
      .select("campaign_id").eq("status", "queued").limit(500)
      .then((r) => r, () => ({ data: null }));
    const campaignIds = [...new Set(
      ((queued ?? []) as { campaign_id: string }[]).map((r) => r.campaign_id))];
    if (campaignIds.length) {
      const { sendCampaignCore } = await import("@/lib/campaign-send");
      const { data: campaigns } = await svc.from("campaigns")
        .select("id, org_id").in("id", campaignIds).limit(20)
        .then((r) => r, () => ({ data: null }));
      for (const c of (campaigns ?? []) as { id: string; org_id: string }[]) {
        const res = await sendCampaignCore(svc, {
          orgId: c.org_id, orgName: "", campaignId: c.id,
        }).catch(() => null);
        if (res?.ok) {
          summary.campaignChunks++;
          summary.campaignSent += res.sent;
        }
      }
    }
  } catch { /* pre-migration: no queued status */ }
  return NextResponse.json({ ok: true, ...summary });
}
