/**
 * Page flow 7 — Newsletter double opt-in (public page → Campaigns +
 * Automation).
 *
 * Server-only; service client + orgId + payload in, honest
 * { ok, ids, emails, warnings, error? } out.
 *
 * Model (existing tables only, no duplicates):
 *  - A subscriber is a contacts row tagged "Newsletter"
 *    (custom_values.tags + newsletter_status pending/confirmed) — the
 *    same model src/app/p/actions.ts subscribeNewsletter and the
 *    web-form "subscriber" mapping already use. That older action is
 *    single opt-in; this flow is the double opt-in version. The
 *    coordinator should point the page form at ONE of them.
 *  - Consent is recorded by clearing email_suppressions for the
 *    address — only AFTER the confirm link is clicked, never on the
 *    initial request.
 *  - Campaigns audience is leads-based (src/lib/campaign-send.ts
 *    campaignAudience filters leads by source/status/score), so on
 *    confirm we also upsert a lead (source "website" — the leads
 *    source check constraint does not allow "newsletter" —
 *    utm_source "newsletter", tagged in custom_values). The
 *    "Newsletter" audience_segments row is filter-based
 *    (filter_json), there is no segment-member table to insert into;
 *    membership = the tag/utm markers above. GAP: campaignAudience
 *    does not filter by tag/utm, so a campaign segment of
 *    {source:"website"} would also reach non-newsletter website
 *    leads — coordinator may want to extend that filter.
 *  - Welcome email is sent immediately on confirm. The 10% coupon
 *    email is scheduled +24h through the EXISTING delayed-run
 *    machinery: a workflow_delayed_runs row (processed by
 *    /api/cron/daily via runWorkflowActions send_email). The
 *    workflow_id FK requires a workflows row, so an INACTIVE
 *    container workflow is ensured (inactive so its trigger can
 *    never fire for other records; cron processes delayed runs
 *    regardless of workflow active state).
 *  - Coupon: there is NO customer-coupon table (trial_coupons is
 *    YourBizz trial extension — wrong to reuse). A unique code is
 *    generated, stored on the contact (custom_values.coupon_code)
 *    and emailed after 1 day; redemption is not enforced anywhere
 *    yet. GAP for coordinator migration: a coupons table
 *    (org_id, code unique, percent, contact_id, expires_at,
 *    redeemed_at) if codes must be honoured at checkout.
 *
 * Confirm token: HMAC-signed, expiring (7 days), secret =
 * UNSUBSCRIBE_SECRET || SUPABASE_SECRET_KEY (same secret chain as
 * src/lib/unsubscribe.ts). With neither set the flow fails honestly
 * instead of issuing forgeable links.
 *
 * NOTE: page-flows/common.ts did not exist when this was written;
 * minimal helpers are local (see catering.ts header).
 */
import crypto from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { emailShell, sendEmail, type SenderIdentity } from "@/lib/email";
import { loadSenderIdentity } from "@/lib/email-identity";
import { rateLimit } from "@/lib/rate-limit";
import { cleanText, escapeHtml, isValidEmail, looksLikeBot } from "@/lib/security";
import { unsubscribeUrl } from "@/lib/unsubscribe";

import { emitFlowEvents, flowEvent, flowEmitWarning } from "./emit.ts";

type Svc = SupabaseClient;
type Row = Record<string, unknown>;

export interface FlowEmailOutcome { to: string; ok: boolean; error?: string }
export interface NewsletterResult {
  ok: boolean;
  ids: {
    contactId?: string; leadId?: string; segmentId?: string;
    workflowId?: string; couponDelayedRunId?: string;
  };
  emails: { optIn?: FlowEmailOutcome; welcome?: FlowEmailOutcome };
  warnings: string[];
  bot?: boolean;
  deduped?: boolean;
  alreadyConfirmed?: boolean;
  /** True when the +24h coupon email was actually scheduled. The code
   *  itself is deliberately NOT returned (it is emailed after 1 day). */
  couponScheduled?: boolean;
  error?: string;
}

const esc = (v: string) => v.replace(/[%_\\]/g, "\\$&");
const fail = (error: string, warnings: string[] = []): NewsletterResult =>
  ({ ok: false, ids: {}, emails: {}, warnings, error });

async function sendLogged(
  svc: Svc, orgId: string,
  input: { to: string; subject: string; html: string; relatedId?: string;
           sender?: SenderIdentity }
): Promise<FlowEmailOutcome> {
  const sender = input.sender ?? await loadSenderIdentity(svc, orgId);
  const res = await sendEmail({ to: input.to, subject: input.subject, html: input.html, sender })
    .catch((e: Error) => ({ ok: false, providerId: undefined, error: e.message }));
  await svc.from("email_logs").insert({
    org_id: orgId, to_email: input.to, subject: input.subject,
    status: res.ok ? "sent" : "failed", provider_id: res.providerId ?? null,
    related_type: "contact", related_id: input.relatedId ?? null,
  }).then(() => undefined, () => undefined);
  return { to: input.to, ok: res.ok, ...(res.ok ? {} : { error: res.error }) };
}

async function recordSubmission(
  svc: Svc, orgId: string, flow: string, ids: NewsletterResult["ids"],
  isTest: boolean, idempotencyKey?: string
): Promise<void> {
  // QA/idempotency record only — domain events go via the outbox
  // (emitFlowEvents at the call sites), never page_flow.* orphans.
  await svc.from("page_flow_submissions").insert({
    org_id: orgId, flow, status: "completed",
    payload_summary: { is_test: isTest }, record_ids: ids,
    idempotency_key: idempotencyKey ?? null,
  }).then(() => undefined, () => undefined);
}

/* ------------------------- confirm token ------------------------- */

function tokenSecret(): string | null {
  return process.env.UNSUBSCRIBE_SECRET || process.env.SUPABASE_SECRET_KEY || null;
}

const TOKEN_TTL_MS = 7 * 86400_000;

/**
 * Server-only: build a signed confirm token. Exported for the QA
 * runner (qa.ts) so it can exercise confirm without reading email.
 * Never expose this to the browser — whoever holds a token can
 * confirm that address.
 */
export function buildNewsletterConfirmToken(
  orgId: string, email: string, now: number = Date.now()
): string | null {
  const secret = tokenSecret();
  if (!secret) return null;
  const body = `${orgId}:${email.toLowerCase()}:${now + TOKEN_TTL_MS}`;
  const sig = crypto.createHmac("sha256", secret).update(body).digest("hex");
  return `${Buffer.from(body).toString("base64url")}.${sig}`;
}

export function verifyNewsletterConfirmToken(
  orgId: string, email: string, token: string, now: number = Date.now()
): boolean {
  const secret = tokenSecret();
  if (!secret || !token) return false;
  const [encoded, sig] = token.split(".");
  if (!encoded || !sig) return false;
  let body = "";
  try { body = Buffer.from(encoded, "base64url").toString("utf8"); }
  catch { return false; }
  const [tokenOrg, tokenEmail, expiry] = body.split(":");
  if (tokenOrg !== orgId || tokenEmail !== email.toLowerCase()) return false;
  if (!Number.isFinite(Number(expiry)) || Number(expiry) < now) return false;
  const expected = crypto.createHmac("sha256", secret).update(body).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(sig);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* --------------------------- contact --------------------------- */

async function upsertContact(
  svc: Svc, orgId: string, email: string, name: string, isTest: boolean
): Promise<{ contactId: string; created: boolean; custom: Record<string, unknown> } | null> {
  const { data: existing } = await svc.from("contacts")
    .select("id, custom_values").eq("org_id", orgId)
    .ilike("email", esc(email)).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (existing)
    return {
      contactId: (existing as Row).id as string, created: false,
      custom: (((existing as Row).custom_values ?? {}) as Record<string, unknown>),
    };
  const parts = (name || email.split("@")[0]).split(/\s+/);
  const { data, error } = await svc.from("contacts").insert({
    org_id: orgId, first_name: parts[0] || "Subscriber",
    last_name: parts.slice(1).join(" ") || "-",
    email, lifecycle_stage: "lead",
  }).select("id").single().then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
  if (error || !data) {
    // Unique-email race: someone created it between select and insert.
    const { data: raced } = await svc.from("contacts")
      .select("id, custom_values").eq("org_id", orgId)
      .ilike("email", esc(email)).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!raced) return null;
    return {
      contactId: (raced as Row).id as string, created: false,
      custom: (((raced as Row).custom_values ?? {}) as Record<string, unknown>),
    };
  }
  void isTest;
  return { contactId: (data as Row).id as string, created: true, custom: {} };
}

async function patchContactCustom(
  svc: Svc, orgId: string, contactId: string,
  current: Record<string, unknown>, patch: Record<string, unknown>
): Promise<boolean> {
  const tags = Array.from(new Set([
    ...(Array.isArray(current.tags) ? current.tags.map(String) : []),
    "Newsletter",
  ]));
  const { error } = await svc.from("contacts")
    .update({ custom_values: { ...current, ...patch, tags } })
    .eq("org_id", orgId).eq("id", contactId)
    .then((r) => r, () => ({ error: { message: "update failed" } }));
  return !error;
}

/* ------------------------------ flow ------------------------------ */

export interface NewsletterRequestPayload {
  email: string;
  name?: string;
  /** Explicit consent checkbox — must be true. */
  consent: boolean;
  /** Absolute URL of the confirm endpoint, e.g.
   *  https://app.example.com/newsletter/confirm. Falls back to
   *  NEXT_PUBLIC_APP_URL + /newsletter/confirm. */
  confirmUrlBase?: string;
  pageId?: string;
  honeypot?: unknown;
  startedAt?: unknown;
  ip?: string;
  isTest?: boolean;
}

export async function requestNewsletterSignup(
  svc: Svc, orgId: string, payload: NewsletterRequestPayload
): Promise<NewsletterResult> {
  const warnings: string[] = [];
  const isTest = payload.isTest === true;
  const tag = isTest ? "[TEST] " : "";

  if (looksLikeBot({ honeypot: payload.honeypot, startedAt: payload.startedAt }))
    return { ok: true, ids: {}, emails: {}, warnings, bot: true };
  if (!rateLimit(`page-flow-newsletter:${orgId}:${payload.ip ?? "unknown"}`, 10, 3600_000))
    return fail("rate_limited", ["Too many signup requests from this connection; try again later."]);

  const email = cleanText(payload.email, 160).toLowerCase();
  if (!isValidEmail(email)) return fail("fields", ["A valid email is required."]);
  if (payload.consent !== true)
    return fail("fields", ["Explicit consent is required before subscribing."]);

  const base = cleanText(payload.confirmUrlBase, 300) ||
    ((process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "")
      ? `${(process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "")}/newsletter/confirm`
      : "");
  if (!/^https?:\/\//.test(base))
    return fail("confirm_url_not_configured",
      ["No confirm URL available: pass confirmUrlBase or set NEXT_PUBLIC_APP_URL. Nobody was subscribed."]);
  const token = buildNewsletterConfirmToken(orgId, email);
  if (!token)
    return fail("token_secret_not_configured",
      ["UNSUBSCRIBE_SECRET / SUPABASE_SECRET_KEY is not set, so a signed confirm link cannot be issued. Nobody was subscribed."]);

  const contact = await upsertContact(
    svc, orgId, email, cleanText(payload.name, 120), isTest);
  if (!contact) return fail("unavailable", ["Contact could not be saved."]);
  if (contact.custom.newsletter_status === "confirmed")
    return {
      ok: true, ids: { contactId: contact.contactId }, emails: {},
      warnings: ["Already confirmed; no second opt-in email sent."],
      alreadyConfirmed: true,
    };

  const patched = await patchContactCustom(svc, orgId, contact.contactId,
    contact.custom, {
      newsletter_status: "pending",
      newsletter_requested_at: new Date().toISOString(),
      newsletter_page_id: payload.pageId ?? null,
      ...(isTest ? { is_test: true, qa_created: contact.created } : {}),
    });
  if (!patched)
    warnings.push("Pending status/tag could not be stored on the contact (custom_values unavailable?); confirm link still works.");

  const params = new URLSearchParams({ org: orgId, email, token });
  const confirmUrl = `${base}${base.includes("?") ? "&" : "?"}${params.toString()}`;
  const sender = await loadSenderIdentity(svc, orgId,
    { pageId: payload.pageId });
  const business = sender.businessName;
  const optIn = await sendLogged(svc, orgId, {
    to: email,
    subject: `${tag}Confirm your subscription to ${business}`,
    html: emailShell("Confirm your subscription",
      `<p>Please confirm you want to receive emails from ${escapeHtml(business)}.</p>` +
      `<p><a href="${escapeHtml(confirmUrl)}">Confirm subscription</a></p>` +
      `<p>This link expires in 7 days. If you did not request this, ignore this email — you will not be subscribed.</p>`, sender),
    relatedId: contact.contactId, sender,
  });
  if (!optIn.ok)
    return {
      ok: false, ids: { contactId: contact.contactId },
      emails: { optIn }, warnings,
      error: `opt_in_email_failed: ${optIn.error ?? "unknown"}`,
    };
  const emitOutcome = await emitFlowEvents(svc, orgId, isTest, [
    contact.created
      ? flowEvent("contact.created", "contact", contact.contactId, {
          flow: "newsletter_request", email,
          newsletter_status: "pending",
        })
      : null,
  ]);
  if (flowEmitWarning(emitOutcome)) warnings.push(flowEmitWarning(emitOutcome)!);
  await recordSubmission(svc, orgId, "newsletter_request",
    { contactId: contact.contactId }, isTest);
  return { ok: true, ids: { contactId: contact.contactId }, emails: { optIn }, warnings };
}

export interface NewsletterConfirmPayload {
  email: string;
  token: string;
  isTest?: boolean;
}

export async function confirmNewsletterSignup(
  svc: Svc, orgId: string, payload: NewsletterConfirmPayload
): Promise<NewsletterResult> {
  const warnings: string[] = [];
  const isTest = payload.isTest === true;
  const tag = isTest ? "[TEST] " : "";
  const email = cleanText(payload.email, 160).toLowerCase();
  if (!isValidEmail(email) ||
      !verifyNewsletterConfirmToken(orgId, email, cleanText(payload.token, 500)))
    return fail("invalid_or_expired_token",
      ["This confirmation link is invalid or has expired. Request a new one from the signup form."]);

  const contact = await upsertContact(svc, orgId, email, "", isTest);
  if (!contact) return fail("unavailable", ["Contact could not be saved."]);
  const alreadyConfirmed = contact.custom.newsletter_status === "confirmed";

  const patched = await patchContactCustom(svc, orgId, contact.contactId,
    contact.custom, {
      newsletter_status: "confirmed",
      newsletter_confirmed_at: new Date().toISOString(),
      ...(isTest ? { is_test: true, qa_created: contact.created } : {}),
    });
  if (!patched)
    warnings.push("Confirmed status/tag could not be stored on the contact (custom_values unavailable?).");

  // Consent proven by the click: clear any prior opt-out, exactly as
  // the existing subscriber model does.
  await svc.from("email_suppressions").delete()
    .eq("org_id", orgId).ilike("email", esc(email))
    .then(() => undefined, () => undefined);
  // Recorded email opt-in — the audience Campaigns "subscribers"
  // (and the Newsletter saved segment) sends to.
  await svc.from("contacts").update({
    email_opt_in: true,
    email_opt_in_at: new Date().toISOString(),
    email_opt_in_source: "newsletter_double_opt_in",
  }).eq("org_id", orgId).eq("id", contact.contactId)
    .then(() => undefined, () => undefined);

  /* Campaigns segment (filter-based) + leads row for the audience. */
  let segmentId: string | undefined;
  const { data: segment } = await svc.from("audience_segments").select("id")
    .eq("org_id", orgId).ilike("name", "Newsletter").maybeSingle()
    .then((r) => r, () => ({ data: null }));
  segmentId = (segment as Row | null)?.id as string | undefined;
  if (!segmentId) {
    const { data, error } = await svc.from("audience_segments").insert({
      org_id: orgId, name: "Newsletter",
      filter_json: { audience: "subscribers", tag: "Newsletter", source: "website", utm_source: "newsletter" },
    }).select("id").single().then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
    if (error || !data) warnings.push(`Newsletter segment not created (${error?.message ?? "unknown"}).`);
    else segmentId = (data as Row).id as string;
  }

  let leadId: string | undefined;
  let leadCreated = false;
  const { data: existingLead } = await svc.from("leads").select("id")
    .eq("org_id", orgId).ilike("email", esc(email)).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  leadId = (existingLead as Row | null)?.id as string | undefined;
  if (!leadId) {
    const parts = email.split("@")[0].split(/[._-]+/);
    for (const row of [
      { org_id: orgId, first_name: parts[0] || "Subscriber",
        last_name: parts.slice(1).join(" ") || "-", email,
        source: "website", utm_source: "newsletter",
        custom_values: { tags: ["Newsletter"], newsletter_status: "confirmed",
          is_test: isTest, qa_created: isTest } },
      { org_id: orgId, first_name: parts[0] || "Subscriber",
        last_name: parts.slice(1).join(" ") || "-", email, source: "website" },
    ] as Record<string, unknown>[]) {
      const { data, error } = await svc.from("leads").insert(row)
        .select("id").single().then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
      if (!error && data) { leadId = (data as Row).id as string; leadCreated = true; break; }
    }
    if (!leadId)
      warnings.push("Lead row for Campaigns audience could not be created; contact is subscribed but campaign sends (leads-based) may not reach them.");
  }

  const ids: NewsletterResult["ids"] = {
    contactId: contact.contactId, leadId, segmentId,
  };
  if (alreadyConfirmed) {
    return {
      ok: true, ids, emails: {},
      warnings: [...warnings, "Already confirmed; welcome/coupon not re-sent."],
      alreadyConfirmed: true, couponScheduled: false,
    };
  }

  const sender = await loadSenderIdentity(svc, orgId, {
    pageId: typeof contact.custom.newsletter_page_id === "string"
      ? contact.custom.newsletter_page_id : null,
  });
  const business = sender.businessName;
  const welcome = await sendLogged(svc, orgId, {
    to: email,
    subject: `${tag}Welcome to ${business}`,
    html: emailShell(`Welcome to ${business}`,
      `<p>Thanks for confirming your subscription.</p>` +
      `<p>Tomorrow we will email you a 10% welcome coupon.</p>` +
      `<p style="font-size:12px"><a href="${escapeHtml(unsubscribeUrl(orgId, email))}">Unsubscribe</a></p>`, sender),
    relatedId: contact.contactId, sender,
  });
  if (!welcome.ok)
    warnings.push(`Welcome email not sent (${welcome.error}); subscription is still confirmed.`);

  /* 10% coupon after 1 day via existing delayed-run machinery. */
  const couponCode = `WELCOME10-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  let workflowId: string | undefined;
  let couponDelayedRunId: string | undefined;
  const workflowName = "Newsletter welcome coupon (page flow)";
  const { data: workflow } = await svc.from("workflows").select("id")
    .eq("org_id", orgId).eq("name", workflowName).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  workflowId = (workflow as Row | null)?.id as string | undefined;
  if (!workflowId) {
    const { data, error } = await svc.from("workflows").insert({
      org_id: orgId, name: workflowName,
      // Inactive container: only exists to satisfy the delayed-run FK.
      trigger_event: "form.submitted", conditions: {}, actions: [],
      is_active: false,
    }).select("id").single().then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
    if (error || !data)
      warnings.push(`Coupon workflow container not created (${error?.message ?? "unknown"}); coupon email NOT scheduled.`);
    else workflowId = (data as Row).id as string;
  }
  if (workflowId) {
    const { data, error } = await svc.from("workflow_delayed_runs").insert({
      org_id: orgId, workflow_id: workflowId,
      actions: [{
        type: "send_email",
        subject: `${tag}Your 10% welcome coupon from ${business}`,
        body: `Thanks for subscribing to ${business}.\n\nYour 10% coupon code: ${couponCode}\n\nShow or enter this code when you order. One use per customer.`,
      }],
      record: { id: contact.contactId, email, is_test: isTest },
      run_at: new Date(Date.now() + 86400_000).toISOString(),
      status: "pending",
    }).select("id").single().then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
    if (error || !data)
      warnings.push(`Coupon delayed run not scheduled (${error?.message ?? "unknown"}); coupon email will NOT be sent.`);
    else couponDelayedRunId = (data as Row).id as string;
  }
  if (couponDelayedRunId) {
    ids.workflowId = workflowId;
    ids.couponDelayedRunId = couponDelayedRunId;
    // Store the code on the contact for support lookups. No coupons
    // table exists, so redemption is not enforced (see header GAP).
    await patchContactCustom(svc, orgId, contact.contactId,
      { ...contact.custom, newsletter_status: "confirmed" },
      { coupon_code: couponCode, coupon_percent: 10,
        coupon_scheduled_at: new Date().toISOString() });
  }

  const emitOutcome = await emitFlowEvents(svc, orgId, isTest, [
    flowEvent("subscriber.subscribed", "contact", contact.contactId, {
      flow: "newsletter_confirm", email, lead_id: leadId ?? null,
      consent: true,
    }, `subscriber-subscribed:${contact.contactId}`),
    leadCreated && leadId
      ? flowEvent("lead.created", "lead", leadId, {
          flow: "newsletter_confirm", email, source: "website",
        })
      : null,
    contact.created
      ? flowEvent("contact.created", "contact", contact.contactId, {
          flow: "newsletter_confirm", email,
        })
      : null,
  ]);
  if (flowEmitWarning(emitOutcome)) warnings.push(flowEmitWarning(emitOutcome)!);
  await recordSubmission(svc, orgId, "newsletter_confirm", ids, isTest);
  return {
    ok: true, ids, emails: { welcome }, warnings,
    couponScheduled: Boolean(couponDelayedRunId),
  };
}
