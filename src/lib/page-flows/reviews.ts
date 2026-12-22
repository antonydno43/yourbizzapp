/**
 * Page flow 8 — Reviews (public page → "Reviews" custom module).
 *
 * Server-only; service client + orgId + payload in, honest
 * { ok, ids, emails, warnings, error? } out.
 *
 * Uses the EXISTING custom-module system (custom_modules /
 * custom_records, src/lib/custom-apps) — a "Reviews" module
 * (slug "reviews") is created if missing, never overwritten if the
 * workspace already has one. The separate testimonials table is
 * deliberately NOT written (that would duplicate review storage);
 * approved reviews are read back from the module for display.
 *
 * Moderation: 4–5 stars land as status "pending" and are only shown
 * after setReviewStatus(..., "approved") by an owner/admin/manager.
 * ≤3 stars land as "private", auto-create a Desk ticket (existing
 * createTicketCore) and alert owners — they are never listed publicly.
 *
 * NOTE: page-flows/common.ts did not exist when this was written;
 * minimal helpers are local (see catering.ts header).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createTicketCore } from "@/lib/desk-ticket";
import { emailShell, sendEmail, type SenderIdentity } from "@/lib/email";
import { loadSenderIdentity } from "@/lib/email-identity";
import { rateLimit } from "@/lib/rate-limit";
import { cleanText, escapeHtml, isValidEmail, looksLikeBot } from "@/lib/security";

import { emitFlowEvents, flowEvent, flowEmitWarning } from "./emit.ts";

type Svc = SupabaseClient;
type Row = Record<string, unknown>;

export interface FlowEmailOutcome { to: string; ok: boolean; error?: string }
export type ReviewStatus = "pending" | "approved" | "rejected" | "private";
export interface ReviewsResult {
  ok: boolean;
  ids: { moduleId?: string; reviewId?: string; contactId?: string; ticketId?: string };
  emails: { ack?: FlowEmailOutcome; internalAlert?: FlowEmailOutcome[] };
  warnings: string[];
  status?: ReviewStatus;
  bot?: boolean;
  deduped?: boolean;
  error?: string;
}

export interface ReviewPayload {
  stars: number;
  text: string;
  name: string;
  email?: string;
  orderNo?: string;
  pageId?: string;
  honeypot?: unknown;
  startedAt?: unknown;
  ip?: string;
  idempotencyKey?: string;
  isTest?: boolean;
}

const esc = (v: string) => v.replace(/[%_\\]/g, "\\$&");
const fail = (error: string, warnings: string[] = []): ReviewsResult =>
  ({ ok: false, ids: {}, emails: {}, warnings, error });

export const REVIEWS_MODULE_SLUG = "reviews";
const REVIEW_FIELDS = [
  { key: "stars", label: "Stars (1-5)", type: "number", required: true },
  { key: "review", label: "Review", type: "textarea", required: true },
  { key: "name", label: "Customer name", type: "text", required: true },
  { key: "email", label: "Customer email", type: "text" },
  { key: "order_no", label: "Order no", type: "text" },
  { key: "status", label: "Status", type: "select",
    options: ["pending", "approved", "rejected", "private"] },
];

async function ownerRecipients(svc: Svc, orgId: string) {
  const { data } = await svc.from("organization_members")
    .select("profile_id, role, profiles(email)")
    .eq("org_id", orgId).in("role", ["owner", "admin"])
    .then((r) => r, () => ({ data: null }));
  return ((data ?? []) as Row[]).map((m) => ({
    profileId: String(m.profile_id), role: String(m.role),
    email: cleanText((m.profiles as Row | null)?.email, 160),
  }));
}

async function sendLogged(
  svc: Svc, orgId: string,
  input: { to: string; subject: string; html: string;
           relatedType: string; relatedId?: string;
           sender?: SenderIdentity }
): Promise<FlowEmailOutcome> {
  const sender = input.sender ?? await loadSenderIdentity(svc, orgId);
  const res = await sendEmail({ to: input.to, subject: input.subject, html: input.html, sender })
    .catch((e: Error) => ({ ok: false, providerId: undefined, error: e.message }));
  await svc.from("email_logs").insert({
    org_id: orgId, to_email: input.to, subject: input.subject,
    status: res.ok ? "sent" : "failed", provider_id: res.providerId ?? null,
    related_type: input.relatedType, related_id: input.relatedId ?? null,
  }).then(() => undefined, () => undefined);
  return { to: input.to, ok: res.ok, ...(res.ok ? {} : { error: res.error }) };
}

async function recordSubmission(
  svc: Svc, orgId: string, ids: ReviewsResult["ids"],
  isTest: boolean, idempotencyKey?: string
): Promise<void> {
  // QA/idempotency record only — domain events go via the outbox
  // (emitFlowEvents at the call site), never page_flow.* orphans.
  await svc.from("page_flow_submissions").insert({
    org_id: orgId, flow: "reviews", status: "completed",
    payload_summary: { is_test: isTest }, record_ids: ids,
    idempotency_key: idempotencyKey ?? null,
  }).then(() => undefined, () => undefined);
}

async function findDeduped(
  svc: Svc, orgId: string, idempotencyKey?: string
): Promise<ReviewsResult["ids"] | null> {
  if (!idempotencyKey) return null;
  const { data } = await svc.from("page_flow_submissions").select("record_ids")
    .eq("org_id", orgId).eq("flow", "reviews")
    .eq("idempotency_key", idempotencyKey).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const recordIds = (data as Row | null)?.record_ids as Row | undefined;
  if (recordIds && Object.keys(recordIds).length)
    return recordIds as ReviewsResult["ids"];
  const { data: legacy } = await svc.from("domain_events").select("payload")
    .eq("org_id", orgId).eq("idempotency_key", idempotencyKey)
    .eq("event_type", "page_flow.reviews").maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const payload = (legacy as Row | null)?.payload as Row | undefined;
  return payload?.ids ? (payload.ids as ReviewsResult["ids"]) : null;
}

/** Ensure the Reviews custom module exists; never overwrite an
 *  existing module's fields (the workspace may have customised it). */
export async function ensureReviewsModule(
  svc: Svc, orgId: string
): Promise<{ ok: boolean; moduleId?: string; created?: boolean; error?: string }> {
  const { data: existing } = await svc.from("custom_modules").select("id")
    .eq("org_id", orgId).eq("slug", REVIEWS_MODULE_SLUG).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (existing) return { ok: true, moduleId: (existing as Row).id as string, created: false };
  // Base columns first (pre custom-apps migration), then with status.
  for (const row of [
    { org_id: orgId, name: "Reviews", slug: REVIEWS_MODULE_SLUG,
      icon: "⭐", fields: REVIEW_FIELDS, status: "published" },
    { org_id: orgId, name: "Reviews", slug: REVIEWS_MODULE_SLUG,
      icon: "⭐", fields: REVIEW_FIELDS },
  ] as Record<string, unknown>[]) {
    const { data, error } = await svc.from("custom_modules").insert(row)
      .select("id").single().then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
    if (!error && data)
      return { ok: true, moduleId: (data as Row).id as string, created: true };
    if (error && /duplicate|unique/i.test(error.message)) {
      const { data: raced } = await svc.from("custom_modules").select("id")
        .eq("org_id", orgId).eq("slug", REVIEWS_MODULE_SLUG).maybeSingle()
        .then((r) => r, () => ({ data: null }));
      if (raced) return { ok: true, moduleId: (raced as Row).id as string, created: false };
    }
  }
  return { ok: false, error: "Reviews module could not be created (custom_modules unavailable — CRM-depth migration applied?)." };
}

export async function submitReview(
  svc: Svc, orgId: string, payload: ReviewPayload
): Promise<ReviewsResult> {
  const warnings: string[] = [];
  const isTest = payload.isTest === true;
  const tag = isTest ? "[TEST] " : "";

  if (looksLikeBot({ honeypot: payload.honeypot, startedAt: payload.startedAt }))
    return { ok: true, ids: {}, emails: {}, warnings, bot: true };
  if (!rateLimit(`page-flow-reviews:${orgId}:${payload.ip ?? "unknown"}`, 10, 3600_000))
    return fail("rate_limited", ["Too many reviews from this connection; try again later."]);

  const deduped = await findDeduped(svc, orgId, payload.idempotencyKey);
  if (deduped) return { ok: true, ids: deduped, emails: {}, warnings, deduped: true };

  const stars = Math.floor(Number(payload.stars));
  const text = cleanText(payload.text, 2000);
  const name = cleanText(payload.name, 120);
  const email = cleanText(payload.email, 160).toLowerCase();
  const orderNo = cleanText(payload.orderNo, 60);
  if (!Number.isFinite(stars) || stars < 1 || stars > 5)
    return fail("fields", ["Stars must be between 1 and 5."]);
  if (!text || !name) return fail("fields", ["Your name and review text are required."]);
  if (email && !isValidEmail(email)) return fail("fields", ["That email does not look valid."]);

  const mod = await ensureReviewsModule(svc, orgId);
  if (!mod.ok || !mod.moduleId) return fail("unavailable", [mod.error ?? "Reviews module unavailable."]);

  /* Link/create contact when an email was given. */
  let contactId: string | undefined;
  let contactCreated = false;
  if (email) {
    const { data: existing } = await svc.from("contacts").select("id")
      .eq("org_id", orgId).ilike("email", esc(email)).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    contactId = (existing as Row | null)?.id as string | undefined;
    if (!contactId) {
      const parts = name.split(/\s+/);
      const { data } = await svc.from("contacts").insert({
        org_id: orgId, first_name: parts[0],
        last_name: parts.slice(1).join(" ") || "-",
        email, lifecycle_stage: "customer",
      }).select("id").single().then((r) => r, () => ({ data: null }));
      contactId = (data as Row | null)?.id as string | undefined;
      contactCreated = Boolean(contactId);
      if (!contactId) warnings.push("Contact could not be created; review saved without a contact link.");
    }
    if (contactId && isTest) {
      const { data } = await svc.from("contacts").select("custom_values")
        .eq("org_id", orgId).eq("id", contactId).maybeSingle()
        .then((r) => r, () => ({ data: null }));
      if (data) {
        const current = ((data as Row).custom_values ?? {}) as Record<string, unknown>;
        await svc.from("contacts").update({
          custom_values: { ...current, is_test: true, qa_created: contactCreated },
        }).eq("org_id", orgId).eq("id", contactId).then(() => undefined, () => undefined);
      }
    }
  }

  const status: ReviewStatus = stars >= 4 ? "pending" : "private";
  const values: Record<string, unknown> = {
    stars, review: text, name, email: email || null,
    order_no: orderNo || null, status,
    is_test: isTest, page_id: payload.pageId ?? null,
    submitted_at: new Date().toISOString(),
  };
  let reviewId: string | undefined;
  for (const row of [
    { org_id: orgId, module_id: mod.moduleId, contact_id: contactId ?? null,
      title: `${tag}${stars}★ — ${name}`, values,
      environment: isTest ? "test" : "live" },
    { org_id: orgId, module_id: mod.moduleId, contact_id: contactId ?? null,
      title: `${tag}${stars}★ — ${name}`, values },
  ] as Record<string, unknown>[]) {
    const { data, error } = await svc.from("custom_records").insert(row)
      .select("id").single().then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
    if (!error && data) { reviewId = (data as Row).id as string; break; }
  }
  if (!reviewId) return fail("unavailable", ["Review could not be saved."]);

  const ids: ReviewsResult["ids"] = { moduleId: mod.moduleId, reviewId, contactId };
  const sender = await loadSenderIdentity(svc, orgId,
    { pageId: payload.pageId });
  const business = sender.businessName;
  const owners = await ownerRecipients(svc, orgId);
  const emails: ReviewsResult["emails"] = {};

  if (stars <= 3) {
    /* Low review: Desk ticket + owner alert, never shown publicly. */
    const ownerId = owners.find((o) => o.role === "owner")?.profileId
      ?? owners[0]?.profileId;
    try {
      if (!ownerId) throw new Error("no owner/admin member to own the ticket");
      const ticket = await createTicketCore(svc, {
        orgId, userId: ownerId,
        subject: `${tag}Low review (${stars}★)${orderNo ? ` — order ${orderNo}` : ""} from ${name}`,
        description: `${text}\n\nReview record: ${reviewId}\nFrom: ${name}${email ? ` <${email}>` : ""}`,
        priority: stars === 1 ? "high" : "medium",
        contactId: contactId ?? null, ticketType: "problem",
        channel: "web", category: "review", customerEmail: email || null,
      });
      ids.ticketId = String(ticket.id);
      await svc.from("cases").update({
        custom_values: { flow: "reviews", review_id: reviewId, is_test: isTest },
      }).eq("org_id", orgId).eq("id", ids.ticketId)
        .then(() => undefined, () => undefined);
    } catch (e) {
      warnings.push(`Desk ticket for low review not created (${(e as Error).message}); review record ${reviewId} still saved.`);
    }
  }

  const alertTitle = stars >= 4
    ? `${tag}New ${stars}★ review awaiting approval`
    : `${tag}Low ${stars}★ review — ticket raised`;
  if (owners.length) {
    await svc.from("notifications").insert(owners.map((o) => ({
      org_id: orgId, profile_id: o.profileId, title: alertTitle,
      body: `${name}: ${text.slice(0, 160)}`,
      link: stars >= 4 ? "/dashboard/custom" : "/dashboard/cases",
    }))).then(() => undefined, () => undefined);
  }
  emails.internalAlert = [];
  for (const o of owners.filter((x) => isValidEmail(x.email))) {
    emails.internalAlert.push(await sendLogged(svc, orgId, {
      to: o.email, subject: alertTitle,
      html: emailShell(alertTitle,
        `<p>${escapeHtml(name)} rated ${stars}/5${orderNo ? ` (order ${escapeHtml(orderNo)})` : ""}:</p>` +
        `<p>${escapeHtml(text)}</p>` +
        (stars >= 4
          ? `<p>Approve it in the Reviews module before it appears publicly.</p>`
          : `<p>A Desk ticket was raised${ids.ticketId ? ` (${escapeHtml(ids.ticketId)})` : ""}. This review is private and will not be shown.</p>`), sender),
      relatedType: "custom_record", relatedId: reviewId,
      sender: { ...sender, replyTo: email || null },
    }));
  }
  if (emails.internalAlert.some((e) => !e.ok))
    warnings.push("Owner alert email failed for at least one owner/admin (in-app notification was still created).");

  if (email) {
    emails.ack = await sendLogged(svc, orgId, {
      to: email,
      subject: `${tag}Thanks for your review — ${business}`,
      html: emailShell("Thanks for your feedback",
        `<p>Hi ${escapeHtml(name)}, thanks for rating us ${stars}/5.</p>` +
        (stars >= 4
          ? `<p>Your review will appear once our team approves it.</p>`
          : `<p>Sorry we fell short — our team has been alerted and will follow up.</p>`), sender),
      relatedType: "custom_record", relatedId: reviewId, sender,
    });
    if (!emails.ack.ok) warnings.push(`Review acknowledgement email not sent (${emails.ack.error}).`);
  }

  const emitOutcome = await emitFlowEvents(svc, orgId, isTest, [
    flowEvent("custom_record.created", "custom_record", reviewId, {
      flow: "reviews", module_slug: REVIEWS_MODULE_SLUG,
      module_name: "Reviews", title: `${stars}★ — ${name}`,
      stars, status, contact_id: contactId ?? null,
    }),
    ids.ticketId
      ? flowEvent("case.created", "case", ids.ticketId, {
          flow: "reviews", subject: `Low review (${stars}★) from ${name}`,
          priority: stars === 1 ? "high" : "medium",
          contact_id: contactId ?? null, email: email || null, name,
        })
      : null,
    contactCreated && contactId
      ? flowEvent("contact.created", "contact", contactId, {
          flow: "reviews", email, name,
        })
      : null,
  ]);
  if (flowEmitWarning(emitOutcome)) warnings.push(flowEmitWarning(emitOutcome)!);
  await recordSubmission(svc, orgId, ids, isTest, payload.idempotencyKey);
  return { ok: true, ids, emails, warnings, status };
}

export interface PublicReview {
  id: string; stars: number; text: string; name: string; createdAt: string;
}

/** Approved reviews only — pending/private/rejected never leak, and
 *  customer email/order are never returned. */
export async function listApprovedReviews(
  svc: Svc, orgId: string, input: { limit?: number } = {}
): Promise<{ ok: boolean; reviews: PublicReview[]; average: number | null;
             count: number; warnings: string[]; error?: string }> {
  const limit = Math.max(1, Math.min(100, Math.floor(input.limit ?? 20)));
  const { data: mod } = await svc.from("custom_modules").select("id")
    .eq("org_id", orgId).eq("slug", REVIEWS_MODULE_SLUG).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!mod)
    return { ok: true, reviews: [], average: null, count: 0,
             warnings: ["Reviews module does not exist yet; no reviews to show."] };
  const { data, error } = await svc.from("custom_records")
    .select("id, values, created_at")
    .eq("org_id", orgId).eq("module_id", (mod as Row).id as string)
    .eq("values->>status", "approved")
    .order("created_at", { ascending: false }).limit(limit)
    .then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
  if (error) return { ok: false, reviews: [], average: null, count: 0, warnings: [], error: error.message };
  const reviews = ((data ?? []) as Row[])
    .filter((r) => ((r.values ?? {}) as Row).is_test !== true)
    .map((r) => {
      const v = (r.values ?? {}) as Row;
      return {
        id: String(r.id),
        stars: Math.max(1, Math.min(5, Math.floor(Number(v.stars)) || 0)),
        text: cleanText(v.review, 2000),
        name: cleanText(v.name, 120),
        createdAt: String(r.created_at),
      };
    })
    .filter((r) => r.stars >= 1 && r.text);
  return {
    ok: true, reviews, count: reviews.length,
    average: reviews.length
      ? Math.round((reviews.reduce((s, r) => s + r.stars, 0) / reviews.length) * 10) / 10
      : null,
    warnings: [],
  };
}

/** Moderation: owner/admin/manager only. */
export async function setReviewStatus(
  svc: Svc, orgId: string,
  input: { reviewId: string; status: "approved" | "rejected" | "pending";
           actorUserId: string }
): Promise<ReviewsResult> {
  const { data: member } = await svc.from("organization_members")
    .select("role").eq("org_id", orgId).eq("profile_id", input.actorUserId)
    .maybeSingle().then((r) => r, () => ({ data: null }));
  const role = cleanText((member as Row | null)?.role, 30);
  if (!["owner", "admin", "manager"].includes(role))
    return fail("forbidden", ["Only an owner, admin or manager can moderate reviews."]);

  const { data: record } = await svc.from("custom_records")
    .select("id, module_id, values").eq("org_id", orgId)
    .eq("id", input.reviewId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!record) return fail("not_found", ["Review not found in this workspace."]);
  const values = { ...(((record as Row).values ?? {}) as Row),
    status: input.status, moderated_by: input.actorUserId,
    moderated_at: new Date().toISOString() };
  const { error } = await svc.from("custom_records").update({ values })
    .eq("org_id", orgId).eq("id", input.reviewId)
    .then((r) => r, () => ({ error: { message: "update failed" } }));
  if (error) return fail("unavailable", [`Review status not updated: ${error.message}`]);
  return {
    ok: true, emails: {}, warnings: [], status: input.status,
    ids: { moduleId: (record as Row).module_id as string, reviewId: input.reviewId },
  };
}
