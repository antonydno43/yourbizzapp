/**
 * Campaign audience + send core — the ONE implementation behind the
 * Campaigns "Send" button and the Urbis campaigns.send tool
 * (Phase 6, no duplicate send path). Consent: email suppressions
 * and do-not-contact people are always excluded, via the shared
 * campaignAudience filter that stats/preview also use.
 *
 * Audience (Phase 3-C): leads, contacts, subscribers (contacts with
 * recorded email_opt_in) or all — deduped by email. Saved
 * audience_segments are resolved into the segment filter. Loads are
 * paginated (no silent 1,000 cap); `truncated` says if the safety
 * ceiling was hit.
 *
 * Chunked send + resume: recipients are first queued as
 * campaign_members rows (status 'queued'), then mailed in chunks.
 * A timeout/crash leaves queued rows behind; calling send again
 * RESUMES the remaining queue instead of refusing as "already
 * sent" — nobody already mailed is mailed again (per-member claim
 * queued→sending). Pre-migration (no 'queued' status) it falls back
 * to the legacy sequential send.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { blocksToHtml, type CampaignBlock } from "@/lib/campaign-blocks";
import { emailShell, isEmailConfigured } from "@/lib/email";
import {
  dispatchEmail, loadEmailExclusions, unsubscribeFooter,
} from "@/lib/send-core";
import { loadSenderIdentity } from "@/lib/email-identity";
import {
  campaignAudience, type CampaignAudience, type CampaignSegment,
} from "@/lib/integration/insights";
import { escapeHtml } from "@/lib/security";

type Row = Record<string, unknown>;

export const CAMPAIGN_AUDIENCE_CEILING = 20000;
export const CAMPAIGN_CHUNK_SIZE = 200;

export interface CampaignAudienceResult extends CampaignAudience {
  campaign: Row;
  suppressedCount: number;
  doNotContactCount: number;
  truncated: boolean;
  segment: CampaignSegment;
}

async function loadAll(
  client: SupabaseClient, table: string, orgId: string, select: string,
): Promise<{ rows: Row[]; truncated: boolean; error: boolean }> {
  const rows: Row[] = [];
  for (let from = 0; from < CAMPAIGN_AUDIENCE_CEILING; from += 1000) {
    const { data, error } = await client.from(table).select(select)
      .eq("org_id", orgId).not("email", "is", null)
      .order("created_at", { ascending: true })
      .range(from, from + 999)
      .then((r) => r, () => ({ data: null, error: { message: "x" } }));
    if (error) return { rows, truncated: false, error: true };
    const page = (data ?? []) as unknown as Row[];
    rows.push(...page);
    if (page.length < 1000) return { rows, truncated: false, error: false };
  }
  return { rows, truncated: true, error: false };
}

export async function loadCampaign(
  client: SupabaseClient, orgId: string, campaignId: string
): Promise<Row | null> {
  const { data } = await client.from("campaigns").select("*")
    .eq("id", campaignId).eq("org_id", orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  return (data as Row | null) ?? null;
}

/** Merge a saved audience segment under the campaign's inline segment. */
export async function resolveCampaignSegment(
  client: SupabaseClient, orgId: string, campaign: Row,
): Promise<CampaignSegment> {
  const inline = (campaign.segment ?? {}) as CampaignSegment;
  if (!inline.segment_id) return inline;
  const { data } = await client.from("audience_segments")
    .select("filter_json").eq("id", inline.segment_id).eq("org_id", orgId)
    .maybeSingle().then((r) => r, () => ({ data: null }));
  const saved = ((data as Row | null)?.filter_json ?? {}) as CampaignSegment;
  return {
    ...saved, ...inline,
    audience: inline.audience ?? saved.audience ?? "contacts",
  };
}

/** Segment audience with consent exclusions, for stats/preview/send. */
export async function campaignAudienceFor(
  client: SupabaseClient, orgId: string, campaign: Row
): Promise<CampaignAudienceResult> {
  const segment = await resolveCampaignSegment(client, orgId, campaign);
  const kind = segment.audience ?? "leads";
  const empty = { rows: [] as Row[], truncated: false, error: false };
  const [leadsLoad, contactsLoad, exclusions] = await Promise.all([
    kind === "leads" || kind === "all"
      ? loadAll(client, "leads", orgId,
          "id, first_name, email, score, source, status")
      : Promise.resolve(empty),
    kind !== "leads"
      ? (async () => {
          // email_opt_in arrives with the Phase 3-C migration; without
          // it subscribers honestly resolve to nobody (never presumed).
          const full = await loadAll(client, "contacts", orgId,
            "id, first_name, email, lifecycle_stage, email_opt_in");
          return full.error
            ? loadAll(client, "contacts", orgId,
                "id, first_name, email, lifecycle_stage")
            : full;
        })()
      : Promise.resolve(empty),
    loadEmailExclusions(client, orgId),
  ]);
  const audience = campaignAudience({
    leads: leadsLoad.rows, contacts: contactsLoad.rows, segment,
    suppressedEmails: exclusions.suppressedEmails,
    doNotContactEmails: exclusions.doNotContactEmails,
  });
  return {
    ...audience, campaign, segment,
    truncated: leadsLoad.truncated || contactsLoad.truncated,
    suppressedCount: exclusions.suppressedCount,
    doNotContactCount: exclusions.doNotContactCount,
  };
}

export type CampaignSendResult =
  | { ok: true; sent: number; audience: number; excluded: number;
      remaining: number; resumed: boolean }
  | { ok: false; error: string;
      code: "not_found" | "already_sent" | "not_configured" | "empty" };

async function queuedMembers(
  client: SupabaseClient, campaignId: string, limit: number,
): Promise<Row[] | null> {
  const staleBefore = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data, error } = await client.from("campaign_members")
    .select("id, lead_id, contact_id, email, variant, status, claimed_at")
    .eq("campaign_id", campaignId)
    .or(`status.eq.queued,and(status.eq.sending,claimed_at.lt.${staleBefore}),and(status.eq.sending,claimed_at.is.null)`)
    .order("created_at", { ascending: true }).limit(limit)
    .then((r) => r, () => ({ data: null, error: { message: "x" } }));
  if (error) return null; // pre-migration: no claimed_at / queued status
  return (data ?? []) as unknown as Row[];
}

async function finishChunk(
  client: SupabaseClient,
  input: { orgId: string; campaignId: string },
  campaign: Row, sentThisChunk: number, remaining: number,
  audienceTotal?: number,
) {
  const prior = Number(campaign.sent_count ?? 0);
  await client.from("campaigns").update({
    status: "active",
    sent_count: prior + sentThisChunk,
    sent_at: remaining > 0 || prior + sentThisChunk > 0
      ? (campaign.sent_at ?? new Date().toISOString()) : null,
  }).eq("id", input.campaignId).eq("org_id", input.orgId)
    .then(() => undefined, () => undefined);
  // send_state/send_total arrive with the Phase 3-C migration; a
  // failure here must not lose the counts above, so it is separate.
  await client.from("campaigns").update({
    send_state: remaining > 0 ? "sending" : "sent",
    ...(audienceTotal !== undefined ? { send_total: audienceTotal } : {}),
  }).eq("id", input.campaignId).eq("org_id", input.orgId)
    .then(() => undefined, () => undefined);
}

/**
 * Claim-then-send in chunks. First call queues the whole audience
 * then mails one chunk; later calls resume the queue. `remaining`
 * > 0 means call again (UI button / cron) to continue.
 */
export async function sendCampaignCore(
  client: SupabaseClient,
  input: { orgId: string; orgName: string; campaignId: string;
           chunkSize?: number }
): Promise<CampaignSendResult> {
  const campaign = await loadCampaign(client, input.orgId, input.campaignId);
  if (!campaign)
    return { ok: false, code: "not_found", error: "Campaign not found in this workspace." };
  if (!isEmailConfigured())
    return {
      ok: false, code: "not_configured",
      error: "Add RESEND_API_KEY + RESEND_FROM_EMAIL in Vercel to send for real.",
    };
  const chunkSize = Math.min(1000, Math.max(1, input.chunkSize ?? CAMPAIGN_CHUNK_SIZE));
  const sender = await loadSenderIdentity(client, input.orgId);
  const blocks = (Array.isArray(campaign.blocks) ? campaign.blocks : []) as CampaignBlock[];
  const baseHtml = blocks.length > 0
    ? blocksToHtml(blocks, sender.businessName, sender)
    : emailShell(sender.businessName, `<p>${escapeHtml(String(campaign.name))}</p>`, sender);
  const mailOne = (email: string, variant: string) =>
    dispatchEmail(client, {
      orgId: input.orgId, to: email,
      subject: String((variant === "b" ? campaign.subject_b : campaign.subject)
        ?? campaign.name),
      html: baseHtml + unsubscribeFooter(input.orgId, email), sender,
      relatedType: "campaign", relatedId: input.campaignId,
    });

  // ---- Resume path: a queue already exists -------------------------
  const pending = await queuedMembers(client, input.campaignId, chunkSize);
  if (pending && pending.length > 0) {
    let sent = 0;
    for (const member of pending) {
      if (member.status !== "queued" && member.status !== "sending")
        continue; // already mailed — never again
      const { data: claimed } = await client.from("campaign_members")
        .update({ status: "sending", claimed_at: new Date().toISOString() })
        .eq("id", member.id).eq("status", member.status)
        .select("id").maybeSingle().then((r) => r, () => ({ data: null }));
      if (!claimed) continue;
      const res = await mailOne(String(member.email), String(member.variant ?? "a"));
      await client.from("campaign_members").update({
        status: res.ok ? "sent" : "bounced",
        provider_id: res.providerId ?? null,
      }).eq("id", member.id).then(() => undefined, () => undefined);
      if (res.ok) sent++;
    }
    const { count } = await client.from("campaign_members")
      .select("id", { count: "exact", head: true })
      .eq("campaign_id", input.campaignId).eq("status", "queued")
      .then((r) => r, () => ({ count: null }));
    const left = count ?? 0;
    await finishChunk(client, input, campaign, sent, left);
    return { ok: true, sent, audience: sent + left, excluded: 0,
      remaining: left, resumed: true };
  }
  if (campaign.sent_at)
    return {
      ok: false, code: "already_sent",
      error: "This campaign was already sent — duplicate the campaign to send again, so nobody gets it twice.",
    };

  // ---- First send: build audience, claim, queue, mail chunk 1 -----
  const { eligible, excluded } = await campaignAudienceFor(
    client, input.orgId, campaign);
  if (!eligible.length)
    return {
      ok: false, code: "empty",
      error: "No consented recipients in this campaign's segment — nothing sent.",
    };
  const { data: claimed } = await client.from("campaigns")
    .update({ sent_at: new Date().toISOString() })
    .eq("id", input.campaignId).eq("org_id", input.orgId).is("sent_at", null)
    .select("id").maybeSingle().then((r) => r, () => ({ data: null }));
  if (!claimed)
    return {
      ok: false, code: "already_sent",
      error: "This campaign is already sending or was sent — nobody gets it twice.",
    };
  const splitPercent = Number(campaign.ab_split_percent ?? 50);
  const splitAt = Math.round(eligible.length * splitPercent / 100);
  const memberRows = eligible.map((person, index) => ({
    campaign_id: input.campaignId,
    lead_id: person._kind === "lead" ? person.id : null,
    contact_id: person._kind === "contact" ? person.id : null,
    status: "queued",
    variant: campaign.subject_b && index >= splitAt ? "b" : "a",
    email: String(person.email),
  }));
  let queued = true;
  for (let i = 0; i < memberRows.length; i += 500) {
    const { error } = await client.from("campaign_members")
      .insert(memberRows.slice(i, i + 500))
      .then((r) => r, () => ({ error: { message: "insert failed" } }));
    if (error) { queued = false; break; }
  }
  if (queued) {
    const first = await sendCampaignCore(client, { ...input, chunkSize });
    if (first.ok)
      return { ...first, audience: eligible.length, excluded, resumed: false };
    return first;
  }
  // Roll back any queued rows so the legacy path cannot double-record.
  await client.from("campaign_members").delete()
    .eq("campaign_id", input.campaignId).eq("status", "queued")
    .then(() => undefined, () => undefined);
  // Pre-migration fallback: legacy sequential send.
  let sent = 0;
  for (const row of memberRows) {
    const res = await mailOne(row.email, row.variant);
    const member = { ...row, status: res.ok ? "sent" : "bounced" };
    const { error: memberError } = await client.from("campaign_members")
      .insert({ ...member, provider_id: res.providerId ?? null })
      .then((r) => r, () => ({ error: { message: "insert failed" } }));
    if (memberError)
      await client.from("campaign_members").insert(member)
        .then(() => undefined, () => undefined);
    if (res.ok) sent++;
  }
  await finishChunk(client, input, campaign, sent, 0, eligible.length);
  if (sent === 0)
    return {
      ok: false, code: "empty",
      error: "Nothing was delivered — the send claim was released so you can retry.",
    };
  return { ok: true, sent, audience: eligible.length, excluded,
    remaining: 0, resumed: false };
}
