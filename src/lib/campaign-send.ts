/**
 * Campaign audience + send core — the ONE implementation behind the
 * Campaigns "Send" button and the Urbis campaigns.send tool
 * (Phase 6, no duplicate send path). Consent: email suppressions
 * and do-not-contact leads are always excluded, via the shared
 * campaignAudience filter that stats/preview also use.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { blocksToHtml, type CampaignBlock } from "@/lib/campaign-blocks";
import { emailShell, isEmailConfigured, sendEmail } from "@/lib/email";
import { loadSenderIdentity } from "@/lib/email-identity";
import {
  campaignAudience, type CampaignAudience,
} from "@/lib/integration/insights";
import { escapeHtml } from "@/lib/security";
import { unsubscribeUrl } from "@/lib/unsubscribe";

type Row = Record<string, unknown>;

export interface CampaignAudienceResult extends CampaignAudience {
  campaign: Row;
  suppressedCount: number;
  doNotContactCount: number;
}

async function rows(
  client: SupabaseClient, table: string, orgId: string,
  select: string, build?: (q: never) => unknown
): Promise<Row[]> {
  let q = client.from(table).select(select).eq("org_id", orgId);
  if (build) q = build(q as never) as typeof q;
  const { data } = await q.then((r) => r, () => ({ data: null }));
  return (data ?? []) as unknown as Row[];
}

export async function loadCampaign(
  client: SupabaseClient, orgId: string, campaignId: string
): Promise<Row | null> {
  const { data } = await client.from("campaigns").select("*")
    .eq("id", campaignId).eq("org_id", orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  return (data as Row | null) ?? null;
}

/** Segment audience with consent exclusions, for stats/preview/send. */
export async function campaignAudienceFor(
  client: SupabaseClient, orgId: string, campaign: Row
): Promise<CampaignAudienceResult> {
  const segment = (campaign.segment ?? {}) as
    { source?: string; status?: string; min_score?: number };
  const [leads, suppressed, dnc] = await Promise.all([
    rows(client, "leads", orgId, "id, first_name, email, score, source, status",
      (q) => (q as { not: (c: string, op: string, v: null) => { limit: (n: number) => unknown } })
        .not("email", "is", null).limit(1000)),
    rows(client, "email_suppressions", orgId, "email",
      (q) => (q as { limit: (n: number) => unknown }).limit(5000)),
    rows(client, "leads", orgId, "email",
      (q) => (q as { eq: (c: string, v: boolean) => { not: (c: string, op: string, v: null) => { limit: (n: number) => unknown } } })
        .eq("do_not_contact", true).not("email", "is", null).limit(5000)),
  ]);
  const audience = campaignAudience({
    leads, segment,
    suppressedEmails: suppressed.map((s) => String(s.email ?? "")),
    doNotContactEmails: dnc.map((d) => String(d.email ?? "")),
  });
  return {
    ...audience, campaign,
    suppressedCount: suppressed.length,
    doNotContactCount: dnc.length,
  };
}

export type CampaignSendResult =
  | { ok: true; sent: number; audience: number; excluded: number }
  | { ok: false; error: string; code: "not_found" | "already_sent" | "not_configured" | "empty" };

/**
 * Claim-then-send: sent_at is claimed before mailing anyone, so a
 * second click / concurrent tool execution cannot mail the list
 * twice. Releases the claim only when nothing was delivered.
 */
export async function sendCampaignCore(
  client: SupabaseClient,
  input: { orgId: string; orgName: string; campaignId: string }
): Promise<CampaignSendResult> {
  const campaign = await loadCampaign(client, input.orgId, input.campaignId);
  if (!campaign)
    return { ok: false, code: "not_found", error: "Campaign not found in this workspace." };
  if (campaign.sent_at)
    return {
      ok: false, code: "already_sent",
      error: "This campaign was already sent — duplicate the campaign to send again, so nobody gets it twice.",
    };
  if (!isEmailConfigured())
    return {
      ok: false, code: "not_configured",
      error: "Add RESEND_API_KEY + RESEND_FROM_EMAIL in Vercel to send for real.",
    };
  const { eligible, excluded } = await campaignAudienceFor(
    client, input.orgId, campaign);
  if (!eligible.length)
    return {
      ok: false, code: "empty",
      error: "No consented recipients in this campaign's segment — nothing sent.",
    };
  const sender = await loadSenderIdentity(client, input.orgId);
  const blocks = (Array.isArray(campaign.blocks) ? campaign.blocks : []) as CampaignBlock[];
  const baseHtml = blocks.length > 0
    ? blocksToHtml(blocks, sender.businessName, sender)
    : emailShell(sender.businessName, `<p>${escapeHtml(String(campaign.name))}</p>`, sender);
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
  let sent = 0;
  for (const [index, lead] of eligible.entries()) {
    const email = String(lead.email);
    const variant = campaign.subject_b && index >= splitAt ? "b" : "a";
    const subject = String(
      (variant === "b" ? campaign.subject_b : campaign.subject) ?? campaign.name);
    const html = baseHtml +
      `<p style="margin-top:24px;font-size:12px;color:#94a3b8">` +
      `<a href="${escapeHtml(unsubscribeUrl(input.orgId, email))}">Unsubscribe</a></p>`;
    const res = await sendEmail({ to: email, subject, html, sender });
    await client.from("email_logs").insert({
      org_id: input.orgId, to_email: email, subject,
      status: res.ok ? "sent" : "failed", provider_id: res.providerId ?? null,
      related_type: "campaign", related_id: input.campaignId,
    }).then(() => undefined, () => undefined);
    await client.from("campaign_members").insert({
      campaign_id: input.campaignId, lead_id: lead.id,
      status: res.ok ? "sent" : "bounced", variant, email,
    }).then(() => undefined, () => undefined);
    if (res.ok) sent++;
  }
  await client.from("campaigns").update({
    status: "active", sent_count: sent,
    sent_at: sent > 0 ? new Date().toISOString() : null,
  }).eq("id", input.campaignId).eq("org_id", input.orgId)
    .then(() => undefined, () => undefined);
  if (sent === 0)
    return {
      ok: false, code: "empty",
      error: "Nothing was delivered — the send claim was released so you can retry.",
    };
  return { ok: true, sent, audience: eligible.length, excluded };
}
