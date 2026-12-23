"use server";

/**
 * Public page (/p/[orgSlug]/[pageSlug]) server actions.
 *
 * Functional blocks (order, reservation, enquiry, catering, support,
 * reviews-submit, newsletter) delegate to src/lib/page-flows/*.ts via
 * the guarded loader in components/page-flows/server.ts: each flow fn
 * is (serviceClient, orgId, payload) -> result. This layer owns:
 *   - verifying the page really belongs to the org and is published
 *     (org/page ids arrive from the browser and are never trusted),
 *   - client-mirroring server validation before any flow runs,
 *   - mapping form fields to each flow's payload shape and its result
 *     back to the renderer's FlowResult (honest messages; a missing
 *     or failing flow is an error with a retry note, never success),
 *   - analytics beacons and the owner-only QA actions.
 *
 * The legacy enquiry/newsletter cores stay here so existing form and
 * contact blocks keep their exact redirect behaviour; the new blocks
 * prefer the flow modules and fall back to those cores only where
 * they already existed (enquiry lead, newsletter subscriber).
 */

import { redirect } from "next/navigation";
import { createServiceClient } from "@/lib/supabase/server";
import {
  HONEYPOT_FIELD, STARTED_AT_FIELD, cleanText, isValidEmail, looksLikeBot,
} from "@/lib/security";
import { rateLimitRequest, clientIp } from "@/lib/rate-limit";
import { ENQUIRY_RATE_LIMIT, ENQUIRY_RATE_WINDOW_MS, enquiryRateKey, validateEnquiry, classifyLeadInsertError } from "@/lib/page-enquiry";
import { scoreLead } from "@/lib/ai-engine";
import { appBaseUrl } from "@/lib/app-url";
import { loadFlow, workspaceOwner, type FlowName } from "@/components/page-flows/server";
import {
  contactError, guestsError, isFutureOrTodayDate, isValidGstin,
  pickUtm,
} from "@/components/page-flows/validate";
import type {
  AnalyticsEventName, FlowEmailStatus, FlowResult,
} from "@/components/page-flows/types";
import { emitAndProcess } from "@/lib/integration/events";
import {
  attributionPayload, createdIdempotencyKey,
} from "@/lib/integration/events-core";

type Svc = Awaited<ReturnType<typeof createServiceClient>>;
const get = (fd: FormData, k: string) => cleanText(fd.get(k), 2000);
const RETRY = "Your details are still filled in — please try again in a moment.";

/** The page must exist, belong to this org, be published, and not
 *  be deleted. The deleted_at filter is dropped ONLY when that
 *  column does not exist yet (pre Pages-pro migration). */
async function verifiedPage(
  svc: Svc, orgId: string, pageId: string
): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(orgId) || !/^[0-9a-f-]{36}$/i.test(pageId))
    return false;
  const first = await svc.from("pages").select("id")
    .eq("id", pageId).eq("org_id", orgId).eq("is_published", true)
    .is("deleted_at", null)
    .maybeSingle().then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
  if (first.data) return true;
  const err = (first as { error?: { message: string } | null }).error;
  if (!err || !/deleted_at|column|schema cache|PGRST204/i.test(err.message))
    return false;
  const { data } = await svc.from("pages").select("id")
    .eq("id", pageId).eq("org_id", orgId).eq("is_published", true)
    .maybeSingle().then((r) => r, () => ({ data: null }));
  return !!data;
}

function botTripped(fd: FormData): boolean {
  return !!String(fd.get("website") ?? "") ||
    looksLikeBot({ honeypot: fd.get(HONEYPOT_FIELD), startedAt: fd.get(STARTED_AT_FIELD) });
}

/** Attribution + anti-abuse fields every flow payload carries. */
async function basePayload(pageId: string, fd: FormData) {
  return {
    pageId,
    honeypot: fd.get(HONEYPOT_FIELD),
    startedAt: fd.get(STARTED_AT_FIELD),
    consent: fd.get("consent") === "on",
    idempotencyKey: get(fd, "idempotency_key") || get(fd, "submission_id") || undefined,
    submissionId: get(fd, "submission_id") || undefined,
    pageUrl: get(fd, "page_url") || undefined,
    utm: pickUtm((k) => fd.get(k)?.toString()),
    ip: await clientIp().catch(() => undefined),
    isTest: false,
    meta: {
      pageId,
      pageUrl: get(fd, "page_url"),
      submissionId: get(fd, "submission_id"),
      idempotencyKey: get(fd, "idempotency_key") || undefined,
      utm: pickUtm((k) => fd.get(k)?.toString()),
    },
  };
}

/** Normalise any flow module's result shape to the renderer's. */
function normalizeResult(
  raw: unknown, successMessage: string
): FlowResult {
  const r = (raw ?? {}) as Record<string, unknown>;
  const ok = r.ok === true;
  const ids: FlowResult["ids"] = {};
  if (r.ids && typeof r.ids === "object")
    for (const [k, v] of Object.entries(r.ids as Record<string, unknown>))
      if (typeof v === "string" || typeof v === "number") ids[k] = v;
  // Common-shape flows put display data (orderNumber, paymentStatus…)
  // under `data`; surface the scalar bits the UI needs.
  if (r.data && typeof r.data === "object")
    for (const [k, v] of Object.entries(r.data as Record<string, unknown>))
      if ((typeof v === "string" || typeof v === "number") && !(k in ids))
        ids[k] = v;
  const emails: FlowEmailStatus[] = [];
  const pushEmail = (kind: string, e: unknown) => {
    if (!e || typeof e !== "object") return;
    const o = e as Record<string, unknown>;
    emails.push({
      kind, to: typeof o.to === "string" ? o.to : undefined,
      status: typeof o.status === "string" ? o.status
        : o.ok === true ? "sent" : o.ok === false ? "failed" : "unknown",
      error: typeof o.error === "string" ? o.error : undefined,
    });
  };
  if (Array.isArray(r.emails))
    r.emails.forEach((e) => pushEmail(
      String((e as Record<string, unknown>)?.kind ?? "email"), e));
  else if (r.emails && typeof r.emails === "object")
    for (const [kind, e] of Object.entries(r.emails as Record<string, unknown>))
      (Array.isArray(e) ? e : [e]).forEach((x) => pushEmail(kind, x));

  const warnings = Array.isArray(r.warnings)
    ? r.warnings.filter((w): w is string => typeof w === "string") : [];
  const errObj = r.error && typeof r.error === "object"
    ? (r.error as Record<string, unknown>) : null;
  const errCode = errObj ? String(errObj.code ?? "unavailable")
    : typeof r.error === "string" ? r.error : undefined;
  const errMessage = errObj && typeof errObj.message === "string"
    ? errObj.message
    : typeof r.error === "string" && /[\s:]/.test(r.error) ? r.error
    : warnings[0];

  if (ok) {
    const alreadyConfirmed = r.alreadyConfirmed === true;
    if (alreadyConfirmed) ids.alreadyConfirmed = 1;
    // Success warnings are surfaced, not dropped (catering photo
    // failure, already-subscribed, ack email not sent, ...). The
    // already-confirmed case gets its own truthful message instead
    // of "check your email" when no email was sent.
    const visitorWarnings = warnings.filter(
      (w) => !/owner|internal alert|in-app notification/i.test(w));
    return {
      ok: true, ids, emails,
      paid: ids.paymentStatus === "paid" || r.paid === true,
      ...(visitorWarnings.length ? { warnings: visitorWarnings } : {}),
      message: alreadyConfirmed
        ? "You're already subscribed — no need to confirm again."
        : typeof r.message === "string" && r.message
          ? r.message : successMessage,
    };
  }
  return {
    ok: false, ids, emails, error: errCode ?? "unavailable",
    ...(warnings.length ? { warnings } : {}),
    message: errMessage
      ? `${errMessage}${/[.!]$/.test(errMessage) ? "" : "."} ${RETRY}`
      : `Sorry, that didn't go through. ${RETRY}`,
  };
}

const unavailable = (what: string): FlowResult => ({
  ok: false, error: "unavailable",
  message: `Sorry — ${what} isn't available just now, so nothing was sent. ${RETRY} If it keeps happening, please contact us directly.`,
});

/**
 * Run one flow end-to-end: verify page, rate-limit, load module,
 * call it, normalise. `validate` runs before the flow and returns a
 * visitor-facing error or null.
 */
async function runFlow(
  flow: FlowName, orgId: string, pageId: string, fd: FormData,
  payload: Record<string, unknown>, successMessage: string,
  validate: () => string | null
): Promise<FlowResult> {
  // Bots get a fake success so they learn nothing (existing site-wide
  // convention); real visitors always get the true outcome.
  if (botTripped(fd)) return { ok: true, message: successMessage };
  const problem = validate();
  if (problem) return { ok: false, error: "fields", message: problem };
  const allowed = await rateLimitRequest(
    `page-flow:${flow}:${pageId}`, ENQUIRY_RATE_LIMIT, ENQUIRY_RATE_WINDOW_MS
  ).catch(() => true); // fail open: never block a real customer on the limiter
  if (!allowed)
    return { ok: false, error: "rate",
      message: "You've tried a few times already — please wait a little while before trying again, or contact us directly." };
  let svc: Svc;
  try { svc = await createServiceClient(); }
  catch { return unavailable("this form"); }
  if (!(await verifiedPage(svc, orgId, pageId))) return unavailable("this form");
  const fn = await loadFlow(flow);
  if (!fn) return unavailable("this form");
  try {
    const raw = await fn(svc, orgId, {
      ...payload, ...(await basePayload(pageId, fd)),
    } as never);
    return normalizeResult(raw, successMessage);
  } catch {
    return unavailable("this form");
  }
}

/** Attribution facts (page/form/submission/UTM) for legacy events. */
function legacyAttribution(pageId: string, fd: FormData) {
  return attributionPayload({
    pageId,
    formId: get(fd, "form_id") || null,
    submissionId: get(fd, "submission_id") || null,
    utm: pickUtm((k) => fd.get(k)?.toString()),
  });
}

/**
 * Legacy enquiry/newsletter → the SAME domain events the flow
 * modules emit (lead.created / lead.updated / subscriber.subscribed
 * via the outbox), so Automation/webhooks/timeline fire identically
 * whichever door the visitor used. Best-effort: the record already
 * exists. Pre-migration (emit returns null) fall back to inline
 * workflow fire — never both.
 */
async function emitLegacyEvent(
  svc: Svc, orgId: string,
  event: {
    eventType: string; aggregateType: string; aggregateId: string;
    idempotencyKey?: string | null; payload: Record<string, unknown>;
  },
  fallbackRecord: Record<string, unknown>
): Promise<void> {
  const emitted = await emitAndProcess(svc, { orgId, ...event })
    .catch(() => null);
  if (emitted) return;
  try {
    const { fireWorkflows } = await import("@/lib/workflows");
    await fireWorkflows(
      svc, orgId,
      event.eventType as Parameters<typeof fireWorkflows>[2],
      fallbackRecord);
  } catch { /* best-effort, the record already saved */ }
}

const contactOf = (fd: FormData) => ({
  name: get(fd, "name"), phone: get(fd, "phone"), email: get(fd, "email"),
});

/* ---------------- order ---------------- */

export async function submitOrderFlow(
  orgId: string, pageId: string, fd: FormData
): Promise<FlowResult> {
  let items: { productId: string; qty: number }[] = [];
  try {
    const parsed = JSON.parse(get(fd, "items") || "[]") as Record<string, unknown>[];
    items = (Array.isArray(parsed) ? parsed : []).map((i) => ({
      productId: cleanText(i.productId ?? i.id, 60),
      qty: Math.floor(Number(i.qty)),
    })).filter((i) => i.productId && i.qty >= 1 && i.qty <= 50);
  } catch { items = []; }
  const orderTypeRaw = get(fd, "order_type");
  const payload = {
    name: get(fd, "name"), phone: get(fd, "phone"), email: get(fd, "email"),
    orderType: orderTypeRaw === "dine-in" ? "dine_in" : orderTypeRaw,
    tableName: get(fd, "table_number") || null,
    deliveryAddress: get(fd, "delivery_address") || null,
    gstin: get(fd, "gstin").toUpperCase() || null,
    notes: get(fd, "notes") || null,
    paymentMethod: get(fd, "payment_method") || null,
    items,
  };
  return runFlow("order", orgId, pageId, fd, payload,
    "Order placed! We'll confirm it shortly.",
    () =>
      contactError(contactOf(fd), { phoneRequired: true, emailRequired: true }) ??
      (!items.length
        ? "Your cart is empty — add items from the menu first." : null) ??
      (!["pickup", "dine_in", "delivery"].includes(payload.orderType)
        ? "Please choose pickup, dine-in or delivery." : null) ??
      (payload.orderType === "dine_in" && !payload.tableName
        ? "Please add your table number for dine-in." : null) ??
      (payload.orderType === "delivery" &&
        (payload.deliveryAddress ?? "").length < 10
        ? "Please add a full delivery address." : null) ??
      (payload.gstin && !isValidGstin(payload.gstin)
        ? "That GSTIN doesn't look right — please check it, or leave it blank." : null) ??
      (fd.get("consent") !== "on"
        ? "Please tick the consent box so we can contact you about your order." : null)
  );
}

/* ---------------- reservation ---------------- */

export async function submitReservationFlow(
  orgId: string, pageId: string, fd: FormData
): Promise<FlowResult> {
  const payload = {
    name: get(fd, "name"), phone: get(fd, "phone"), email: get(fd, "email"),
    date: get(fd, "date"), time: get(fd, "time"),
    partySize: Math.floor(Number(get(fd, "guests"))),
    occasion: get(fd, "occasion") || null,
    requests: [get(fd, "seating") ? `Seating: ${get(fd, "seating")}` : "",
      get(fd, "notes")].filter(Boolean).join("\n") || null,
  };
  return runFlow("reservation", orgId, pageId, fd, payload,
    "Reservation requested! We'll confirm it shortly.",
    () =>
      contactError(contactOf(fd), { phoneRequired: true }) ??
      (!isFutureOrTodayDate(payload.date)
        ? "Please choose today or a future date." : null) ??
      (!payload.time ? "Please choose a time." : null) ??
      guestsError(get(fd, "guests"), 100) ??
      (fd.get("consent") !== "on"
        ? "Please tick the consent box so we can confirm your reservation." : null)
  );
}

/* ---------------- catering ---------------- */

export async function submitCateringFlow(
  orgId: string, pageId: string, fd: FormData
): Promise<FlowResult> {
  const photo = fd.get("photo");
  let photoPayload: { name: string; size: number; bytes?: Uint8Array } | undefined;
  if (photo instanceof File && photo.size > 0) {
    photoPayload = {
      name: cleanText(photo.name, 160), size: photo.size,
      bytes: new Uint8Array(await photo.arrayBuffer()),
    };
  }
  const budget = Number(get(fd, "budget"));
  const payload = {
    name: get(fd, "name"), phone: get(fd, "phone"),
    email: get(fd, "email") || undefined,
    company: get(fd, "company") || undefined,
    gstin: get(fd, "gstin").toUpperCase() || undefined,
    eventType: get(fd, "event_type"),
    eventDate: get(fd, "event_date"),
    guests: Math.floor(Number(get(fd, "guests"))),
    budgetRupees: Number.isFinite(budget) && budget > 0 ? budget : undefined,
    venue: get(fd, "venue") || undefined,
    cuisine: get(fd, "cuisine") || undefined,
    serviceStyle: get(fd, "service_style") || undefined,
    notes: get(fd, "notes") || undefined,
    photo: photoPayload,
  };
  return runFlow("catering", orgId, pageId, fd, payload,
    "Catering request received! We'll send your quote shortly.",
    () =>
      contactError(contactOf(fd), { phoneRequired: true }) ??
      (!payload.eventType ? "Please choose the event type." : null) ??
      (!isFutureOrTodayDate(payload.eventDate)
        ? "Please choose today or a future event date." : null) ??
      guestsError(get(fd, "guests"), 5000) ??
      (payload.eventType === "corporate" && !payload.company
        ? "Please add your company name for a corporate event." : null) ??
      (payload.gstin && !isValidGstin(payload.gstin)
        ? "That GSTIN doesn't look right — please check it, or leave it blank." : null) ??
      (photoPayload && photoPayload.size > 900_000
        ? "That photo is too large (max 900 KB) — please choose a smaller one." : null) ??
      (fd.get("consent") !== "on"
        ? "Please tick the consent box so we can send your quote." : null)
  );
}

/* ---------------- support + tracking ---------------- */

export async function submitSupportFlow(
  orgId: string, pageId: string, fd: FormData
): Promise<FlowResult> {
  const payload = {
    name: get(fd, "name"), email: get(fd, "email"),
    phone: get(fd, "phone") || undefined,
    issue: get(fd, "subject"),
    category: get(fd, "category") || undefined,
    priority: ["low", "medium", "high", "urgent"].includes(get(fd, "priority"))
      ? get(fd, "priority") : undefined,
    orderNo: get(fd, "order_number") || undefined,
    message: get(fd, "message"),
  };
  return runFlow("support", orgId, pageId, fd, payload,
    "Support request received! We'll reply by email.",
    () =>
      contactError(contactOf(fd), { emailRequired: true }) ??
      (!payload.issue ? "Please add a short subject." : null) ??
      (payload.message.length < 10
        ? "Please describe the issue in a little more detail." : null) ??
      (fd.get("consent") !== "on"
        ? "Please tick the consent box so we can reply to you." : null)
  );
}

export async function trackSupportTicket(
  orgId: string, pageId: string, ticket: string, email: string
): Promise<FlowResult> {
  const notFound: FlowResult = { ok: false, error: "not-found",
    message: "We couldn't find a ticket matching that number and email — please check both and try again." };
  if (!cleanText(ticket, 80) || !isValidEmail(cleanText(email, 160)))
    return notFound;
  let svc: Svc;
  try { svc = await createServiceClient(); }
  catch { return unavailable("ticket tracking"); }
  if (!(await verifiedPage(svc, orgId, pageId))) return unavailable("ticket tracking");
  const fn = await loadFlow("support", "support-track");
  if (!fn) return unavailable("ticket tracking");
  try {
    const raw = (await fn(svc, orgId, {
      ticketId: cleanText(ticket, 80), email: cleanText(email, 160),
      meta: { pageId, pageUrl: "", submissionId: "", utm: {} },
    } as never)) as unknown as Record<string, unknown>;
    if (raw?.ok !== true)
      return { ok: false, error: "not-found",
        message: typeof raw?.error === "string" ? raw.error : notFound.message };
    const t = (raw.ticket ?? {}) as Record<string, unknown>;
    const bits = [
      t.ticketCode ? `Ticket ${String(t.ticketCode)}` : "Your ticket",
      t.subject ? `“${String(t.subject)}”` : "",
      t.status ? `is currently ${String(t.status)}` : "",
      t.priority ? `(priority: ${String(t.priority)})` : "",
    ].filter(Boolean).join(" ");
    return { ok: true, message: `${bits}. We'll email you when it moves.` };
  } catch {
    return unavailable("ticket tracking");
  }
}

/* ---------------- reviews-submit ---------------- */

export async function submitReviewFlow(
  orgId: string, pageId: string, fd: FormData
): Promise<FlowResult> {
  const stars = Math.floor(Number(get(fd, "rating")));
  const payload = {
    stars, text: get(fd, "review"), name: get(fd, "name"),
    email: get(fd, "email") || undefined,
    title: get(fd, "title") || undefined,
    orderNo: get(fd, "order_number") || undefined,
  };
  return runFlow("reviews", orgId, pageId, fd, payload,
    "Thanks for your review! It will appear once approved.",
    () =>
      (stars < 1 || stars > 5 ? "Please tap the stars to rate us." : null) ??
      contactError(contactOf(fd), {}) ??
      (payload.text.length < 3
        ? "Please write a few words about your experience." : null) ??
      (fd.get("consent") !== "on"
        ? "Please tick the consent box so we can publish your review." : null)
  );
}

/* ---------------- enquiry (flow first, legacy core fallback) ---------------- */

/**
 * Legacy enquiry core: creates/updates the CRM lead exactly as the
 * original public-page form did. Returns a FlowResult whose `error`
 * is the legacy banner code (rate/fields/unavailable).
 */
export async function submitPageEnquiry(
  orgId: string, pageId: string, fd: FormData
): Promise<FlowResult> {
  if (String(fd.get("website") ?? "") || String(fd.get("company_website") ?? ""))
    return { ok: true, message: "Thanks! We received your enquiry and will contact you shortly." };
  const allowed = await rateLimitRequest(
    enquiryRateKey(pageId), ENQUIRY_RATE_LIMIT, ENQUIRY_RATE_WINDOW_MS
  ).catch(() => true);
  if (!allowed) return { ok: false, error: "rate" };
  const name = cleanText(fd.get("name"), 120);
  const phone = cleanText(fd.get("phone"), 20);
  const email = cleanText(fd.get("email"), 160);
  const extras: string[] = [];
  for (const [key, value] of fd.entries()) {
    if (["name", "phone", "email", "message", "website", "company_website",
         "consent", "form_started_at", "page_url", "submission_id",
         "idempotency_key", "form_id",
         "utm_source", "utm_medium", "utm_campaign", "utm_term",
         "utm_content"].includes(key)) continue;
    const v = cleanText(value, 300);
    if (v && v !== "on") extras.push(`${key.replace(/[_-]+/g, " ")}: ${v}`);
    else if (v === "on") extras.push(key.replace(/[_-]+/g, " "));
  }
  const message = [cleanText(fd.get("message"), 1000), ...extras]
    .filter(Boolean).join("\n").slice(0, 1000);
  if (validateEnquiry({ name, phone, email }) || fd.get("consent") !== "on")
    return { ok: false, error: "fields" };
  const validEmail = isValidEmail(email) ? email : null;
  try {
    const svc = await createServiceClient();
    // org/page ids arrive from the browser and are never trusted:
    // without this, anyone could inject leads into any workspace
    // (or a draft/deleted page) with the service client.
    if (!(await verifiedPage(svc, orgId, pageId)))
      return { ok: false, error: "unavailable" };
    const parts = name.split(/\s+/);
    const lead = {
      org_id: orgId, first_name: parts[0], last_name: parts.slice(1).join(" ") || "-",
      phone: phone || null, email: validEmail, source: "website",
      rating: "warm", score: scoreLead({ source: "website", status: "new", hasEmail: !!validEmail, hasPhone: !!phone,
        hasCompany: false, daysSinceCreated: 0, activityCount: 0, lastActivityDaysAgo: 0 }).score,
      ...(message ? { company: message.slice(0, 120) } : {}),
    };
    let inserted = await svc.from("leads")
      .insert({ ...lead, page_id: pageId }).select("id").maybeSingle()
      .then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
    if (classifyLeadInsertError(inserted.error) === "missing-page-id") {
      inserted = await svc.from("leads").insert(lead).select("id").maybeSingle()
        .then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
    }
    const kind = classifyLeadInsertError(inserted.error);
    const attribution = legacyAttribution(pageId, fd);
    const eventPayload = {
      flow: "enquiry_legacy", name, email: validEmail,
      phone: phone || null, source: "website", ...attribution,
    };
    if (!kind && inserted.data?.id) {
      await emitLegacyEvent(svc, orgId, {
        eventType: "lead.created", aggregateType: "lead",
        aggregateId: inserted.data.id,
        idempotencyKey: createdIdempotencyKey("lead.created", inserted.data.id),
        payload: eventPayload,
      }, {
        id: inserted.data.id, first_name: lead.first_name,
        last_name: lead.last_name, email: validEmail,
        phone: phone || null, source: "website", ...attribution,
      });
    } else if (kind === "duplicate" && validEmail) {
      const patch: Record<string, string> = { updated_at: new Date().toISOString() };
      if (phone) patch.phone = phone;
      if (message) patch.company = message.slice(0, 120);
      const { data: existing } = await svc.from("leads")
        .update(patch).eq("org_id", orgId)
        .ilike("email", validEmail.replace(/[%_\\]/g, "\\$&"))
        .select("id").maybeSingle()
        .then((r) => r, () => ({ data: null }));
      // Returning enquirer: lead.updated, exactly like the enquiry
      // flow — never a second lead.created for the same lead.
      if (existing?.id) {
        const submissionId = get(fd, "submission_id");
        await emitLegacyEvent(svc, orgId, {
          eventType: "lead.updated", aggregateType: "lead",
          aggregateId: existing.id,
          idempotencyKey: submissionId
            ? `lead-updated:${existing.id}:${submissionId}` : null,
          payload: { ...eventPayload, returning_enquirer: true },
        }, {
          id: existing.id, email: validEmail, phone: phone || null,
          source: "website", ...attribution,
        });
      }
    } else if (kind) {
      return { ok: false, error: "unavailable" };
    }
  } catch {
    return { ok: false, error: "unavailable" };
  }
  await recordServerFormSubmit(orgId, pageId, "enquiry-legacy");
  return { ok: true, message: "Thanks! We received your enquiry and will contact you shortly." };
}

export async function submitEnquiryFlowAction(
  orgId: string, pageId: string, fd: FormData
): Promise<FlowResult> {
  const answers: Record<string, string> = {};
  for (const [k, v] of fd.entries())
    if (typeof v === "string" && !["company_website", "form_started_at"].includes(k))
      answers[k] = cleanText(v, 1000);
  const utm = pickUtm((k) => fd.get(k)?.toString());
  const extraLines = Object.entries(answers)
    .filter(([k, v]) => v && !["name", "phone", "email", "message",
      "subject", "page_url", "submission_id", "consent",
      "utm_source", "utm_medium", "utm_campaign", "utm_term",
      "utm_content"].includes(k))
    .map(([k, v]) => `${k.replace(/[_-]+/g, " ")}: ${v}`);
  const payload = {
    name: get(fd, "name"), phone: get(fd, "phone") || null,
    email: get(fd, "email") || null,
    message: [get(fd, "subject") ? `Subject: ${get(fd, "subject")}` : "",
      get(fd, "message"), ...extraLines].filter(Boolean).join("\n") || null,
    utmSource: utm.utm_source ?? null, utmMedium: utm.utm_medium ?? null,
    utmCampaign: utm.utm_campaign ?? null, utmTerm: utm.utm_term ?? null,
    utmContent: utm.utm_content ?? null,
    answers,
  };
  const validate = () =>
    contactError(contactOf(fd), {}) ??
    (!get(fd, "phone") && !isValidEmail(get(fd, "email"))
      ? "Please add a phone number or a valid email so we can reply." : null) ??
    (fd.get("consent") !== "on"
      ? "Please tick the consent box so we can contact you about your enquiry." : null);
  // Prefer the enquiry flow module; until it lands, the legacy CRM
  // lead core handles the block (same destination, no fake success).
  const fn = await loadFlow("enquiry").catch(() => null);
  if (!fn) {
    if (botTripped(fd))
      return { ok: true, message: "Thanks! We received your enquiry and will contact you shortly." };
    const problem = validate();
    if (problem) return { ok: false, error: "fields", message: problem };
    let svc: Svc;
    try { svc = await createServiceClient(); }
    catch { return unavailable("this form"); }
    if (!(await verifiedPage(svc, orgId, pageId))) return unavailable("this form");
    const res = await submitPageEnquiry(orgId, pageId, fd);
    return res.ok ? res : {
      ...res,
      message: res.error === "rate"
        ? "You've sent a few enquiries already — please wait a little while, or contact us directly."
        : res.error === "fields"
          ? "Please add your name and a phone or valid email."
          : `Sorry, we couldn't send your enquiry just now. ${RETRY}`,
    };
  }
  return runFlow("enquiry", orgId, pageId, fd, payload,
    "Thanks! We received your enquiry and will contact you shortly.", validate);
}

/* ---------------- newsletter ---------------- */

/**
 * Legacy newsletter core (existing campaign-subscriber model: a
 * contacts row + clearing any email_suppressions opt-out). Used by
 * the original form/contact blocks via redirect, and as fallback for
 * the newsletter block until its flow module is present.
 */
async function newsletterCore(
  orgId: string, pageId: string, fd: FormData
): Promise<FlowResult> {
  if (botTripped(fd))
    return { ok: true, message: "You are on the list — thanks for subscribing!" };
  const allowed = await rateLimitRequest(
    `page-newsletter:${pageId}`, ENQUIRY_RATE_LIMIT, ENQUIRY_RATE_WINDOW_MS
  ).catch(() => true);
  if (!allowed) return { ok: false, error: "rate" };
  const email = cleanText(fd.get("email"), 160).toLowerCase();
  const name = cleanText(fd.get("name"), 120);
  if (!isValidEmail(email) || fd.get("consent") !== "on")
    return { ok: false, error: "fields" };
  try {
    const svc = await createServiceClient();
    const { data: existing } = await svc.from("contacts")
      .select("id").eq("org_id", orgId)
      .ilike("email", email.replace(/[%_\\]/g, "\\$&"))
      .maybeSingle().then((r) => r, () => ({ data: null }));
    let newContactId: string | null = null;
    if (!existing) {
      const parts = (name || email.split("@")[0]).split(/\s+/);
      const { data: created, error } = await svc.from("contacts").insert({
        org_id: orgId, first_name: parts[0] || "Subscriber",
        last_name: parts.slice(1).join(" ") || "-",
        email, lifecycle_stage: "lead",
      }).select("id").maybeSingle()
        .then((r) => r, () => ({ data: null, error: { code: "insert-failed" } }));
      if (error && error.code !== "23505")
        return { ok: false, error: "unavailable" };
      // 23505 = a concurrent signup won the race; that path emits.
      newContactId = created?.id ?? null;
    }
    await svc.from("email_suppressions").delete()
      .eq("org_id", orgId).ilike("email", email.replace(/[%_\\]/g, "\\$&"))
      .then(() => undefined, () => undefined);
    // Same events as the newsletter flow's confirm step. Only a
    // genuinely new subscriber emits — an existing contact
    // re-subscribing must not re-fire welcome workflows. The
    // idempotency key matches the flow's, so a later confirm of
    // the same contact dedupes instead of double-firing.
    if (newContactId) {
      const attribution = legacyAttribution(pageId, fd);
      const payload = {
        flow: "newsletter_legacy", email, consent: true, ...attribution,
      };
      await emitLegacyEvent(svc, orgId, {
        eventType: "subscriber.subscribed", aggregateType: "contact",
        aggregateId: newContactId,
        idempotencyKey: createdIdempotencyKey("subscriber.subscribed", newContactId),
        payload,
      }, { id: newContactId, email, ...attribution });
      await emitAndProcess(svc, {
        orgId, eventType: "contact.created", aggregateType: "contact",
        aggregateId: newContactId,
        idempotencyKey: createdIdempotencyKey("contact.created", newContactId),
        payload,
      }).catch(() => null);
    }
  } catch {
    return { ok: false, error: "unavailable" };
  }
  return { ok: true, message: "You are on the list — thanks for subscribing!" };
}

/** Redirect-based action for legacy form/contact newsletter blocks.
 *  Routes through the SAME double opt-in flow as the newsletter
 *  block (submitNewsletterFlow) — legacy signups are no longer
 *  single opt-in. Banner distinguishes check-email vs already-on-list. */
export async function subscribeNewsletter(
  orgId: string, pageId: string, back: string, anchor: string, formData: FormData
) {
  const res = await submitNewsletterFlow(orgId, pageId, formData);
  const outcome = res.ok
    ? (res.ids?.alreadyConfirmed ? "subscribed=already" : "subscribed=1")
    : `nerror=${res.error ?? "unavailable"}`;
  if (res.ok) await recordServerFormSubmit(orgId, pageId, "newsletter-legacy");
  redirect(`${back}?${outcome}#${anchor || "section-contact"}`);
}

/** Newsletter block: double opt-in flow when present, else the core. */
export async function submitNewsletterFlow(
  orgId: string, pageId: string, fd: FormData
): Promise<FlowResult> {
  const validate = () =>
    (!isValidEmail(get(fd, "email"))
      ? "Please add a valid email address." : null) ??
    (fd.get("consent") !== "on"
      ? "Please tick the consent box to subscribe." : null);
  const fn = await loadFlow("newsletter").catch(() => null);
  if (!fn) {
    const problem = validate();
    if (problem) return { ok: false, error: "fields", message: problem };
    let svc: Svc;
    try { svc = await createServiceClient(); }
    catch { return unavailable("newsletter signup"); }
    if (!(await verifiedPage(svc, orgId, pageId)))
      return unavailable("newsletter signup");
    const res = await newsletterCore(orgId, pageId, fd);
    return res.ok ? res : { ...res, message:
      res.error === "rate"
        ? "You've tried a few times already — please wait a little while before subscribing."
        : res.error === "fields"
          ? "Please add a valid email and tick the consent box to subscribe."
          : `Sorry, we couldn't subscribe you just now. ${RETRY}` };
  }
  const base = await appBaseUrl().catch(() => "");
  return runFlow("newsletter", orgId, pageId, fd, {
    email: get(fd, "email").toLowerCase(),
    name: get(fd, "name") || undefined,
    confirmUrlBase: base ? `${base}/newsletter/confirm` : undefined,
  }, "Almost there — please check your email and click the confirmation link to finish subscribing.",
  validate);
}

/* ---------------- custom module (live records + submit) ---------------- */

/**
 * Visitor submission into a bound custom module. The module slug and
 * field values arrive from the browser and are never trusted: the
 * flow re-resolves the module inside this org, drops unknown/system
 * fields, validates against the module schema and holds the record
 * pending approval. Page verification + honeypot + rate limit are
 * runFlow's, same as every other public flow.
 */
export async function submitCustomModuleFlow(
  orgId: string, pageId: string, moduleSlug: string, fd: FormData
): Promise<FlowResult> {
  const values: Record<string, unknown> = {};
  for (const key of new Set(fd.keys())) {
    if (!key.startsWith("cm_")) continue;
    const all = fd.getAll(key).filter((v) => typeof v === "string") as string[];
    values[key.slice(3)] = all.length > 1 ? all : (all[0] ?? "");
  }
  return runFlow("custom-module", orgId, pageId, fd,
    { moduleSlug: cleanText(moduleSlug, 60), values },
    "Thanks! Your entry was received and will appear once approved.",
    () => (!cleanText(moduleSlug, 60)
      ? "This section is not connected to a module right now." : null) ??
      (!Object.keys(values).length
        ? "Please fill in the form first." : null) ??
      (fd.get("consent") !== "on"
        ? "Please tick the consent box so we can review your entry." : null));
}

/* ---------------- analytics beacons ---------------- */

const ANALYTICS_EVENTS: AnalyticsEventName[] = [
  "page_view", "view_menu", "add_to_cart", "checkout_start",
  "order_paid", "form_submit",
];

/** Server-side form_submit for legacy redirect forms (enquiry /
 *  newsletter), which have no client FlowForm beacon. Best-effort:
 *  analytics never blocks or fails the submission itself.
 *  order_paid semantics: only confirmed-paid (webhook) state counts;
 *  it is never fired here or at checkout for unpaid orders. */
async function recordServerFormSubmit(
  orgId: string, pageId: string, flow: string
): Promise<void> {
  try {
    await recordPageEvent(orgId, pageId, "form_submit", { flow });
  } catch { /* best-effort */ }
}

/**
 * Fire-and-forget beacon (page_view / view_menu / add_to_cart /
 * checkout_start / order_paid / form_submit, with UTM capture).
 * Returns an honest result for QA; the client never blocks on it.
 */
export async function recordPageEvent(
  orgId: string, pageId: string, event: AnalyticsEventName,
  meta: Record<string, unknown> = {}
): Promise<FlowResult> {
  if (!ANALYTICS_EVENTS.includes(event))
    return { ok: false, error: "fields", message: "Unknown analytics event." };
  const allowed = await rateLimitRequest(
    `page-analytics:${pageId}`, 300, ENQUIRY_RATE_WINDOW_MS
  ).catch(() => true);
  if (!allowed) return { ok: false, error: "rate" };
  let svc: Svc;
  try { svc = await createServiceClient(); }
  catch { return { ok: false, error: "unavailable" }; }
  if (!(await verifiedPage(svc, orgId, pageId)))
    return { ok: false, error: "unavailable" };
  const fn = await loadFlow("analytics").catch(() => null);
  if (!fn) return { ok: false, error: "unavailable",
    message: "Analytics flow module not integrated yet; event not recorded." };
  try {
    const utm = (meta.utm && typeof meta.utm === "object")
      ? pickUtm((k) => String((meta.utm as Record<string, unknown>)[k] ?? ""))
      : {};
    const metadata = Object.fromEntries(Object.entries(meta)
      .filter(([k]) => !["utm", "pageUrl"].includes(k))
      .map(([k, v]) => [k, typeof v === "string" ? cleanText(v, 300) : v]));
    const raw = await fn(svc, orgId, {
      event, pageId,
      path: cleanText(meta.pageUrl, 300) || undefined,
      utmSource: utm.utm_source, utmMedium: utm.utm_medium,
      utmCampaign: utm.utm_campaign,
      metadata, ip: await clientIp().catch(() => undefined),
      meta: { pageId, pageUrl: cleanText(meta.pageUrl, 500),
        submissionId: "", utm },
    } as never);
    return normalizeResult(raw, "Recorded.");
  } catch {
    return { ok: false, error: "unavailable" };
  }
}

/* ---------------- owner QA actions ---------------- */

async function qaAction(
  variant: "qa-run" | "qa-delete", orgId: string, pageId: string,
  successMessage: string, extra: Record<string, unknown> = {}
): Promise<FlowResult> {
  // Re-verify ownership on every call — the panel UI is not trusted.
  const owner = await workspaceOwner(orgId);
  if (!owner)
    return { ok: false, error: "forbidden",
      message: "Only the workspace owner can use the QA panel." };
  let svc: Svc;
  try { svc = await createServiceClient(); }
  catch { return unavailable("the QA panel"); }
  const fn = await loadFlow("qa", variant).catch(() => null);
  if (!fn)
    return { ok: false, error: "unavailable",
      message: "QA flow module (src/lib/page-flows/qa.ts) is not integrated yet — nothing was run or deleted." };
  try {
    const raw = (await fn(svc, orgId, {
      userId: owner.userId, pageId, isTest: true, ...extra,
      meta: { pageId, pageUrl: "", submissionId: variant, utm: {}, isTest: true },
    } as never)) as unknown as Record<string, unknown>;
    const res = normalizeResult(raw, successMessage);
    // QA run/delete report steps/deleted counts + warnings; surface
    // the honest summary instead of a bare success line.
    const steps = Array.isArray(raw?.steps) ? raw.steps as Record<string, unknown>[] : [];
    const deleted = raw?.deleted && typeof raw.deleted === "object"
      ? Object.values(raw.deleted as Record<string, unknown>)
          .reduce((n: number, v) => n + (Number(v) || 0), 0) : null;
    const warnings = Array.isArray(raw?.warnings)
      ? (raw.warnings as string[]).filter(Boolean) : [];
    if (steps.length) {
      const passed = steps.filter((x) => x.ok === true).length;
      const skipped = steps.filter((x) => x.skipped === true);
      res.message = `QA run finished: ${passed}/${steps.length} flows passed` +
        (skipped.length ? `, ${skipped.length} skipped (not passed)` : "") +
        steps.filter((x) => x.ok !== true)
          .map((x) => ` · ${String(x.flow)} ${x.skipped ? "skipped" : "failed"}${x.error ? ` (${String(x.error)})` : ""}`)
          .join("") +
        ". Refresh this page to see the recorded submissions, then delete the test data.";
      res.ok = raw.ok === true;
    } else if (deleted !== null) {
      res.message = `Deleted ${deleted} test record(s). Refresh to confirm the list is clean.` +
        (warnings.length ? ` Note: ${warnings.join(" ")}` : "");
    }
    return res;
  } catch {
    return unavailable("the QA panel");
  }
}

export async function runQaTestsAction(
  orgId: string, pageId: string, testEmail: string, pageUrl: string
): Promise<FlowResult> {
  const email = cleanText(testEmail, 160).toLowerCase();
  if (!isValidEmail(email))
    return { ok: false, error: "fields",
      message: "Add a valid test inbox email — QA sends real test mail there." };
  const base = await appBaseUrl().catch(() => "");
  // WhatsApp phone from the page's whatsapp/whatsapp-cta block, so QA
  // can verify the real chat URL (and ensureMenuAutoReply in qa.ts
  // can install the MENU rule against the absolute menu URL).
  let whatsappPhone: string | undefined;
  try {
    const svc = await createServiceClient();
    const { data } = await svc.from("pages").select("blocks")
      .eq("id", pageId).eq("org_id", orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    const blocks = Array.isArray(data?.blocks) ? data.blocks : [];
    const wa = blocks.find((b: Record<string, unknown>) =>
      b?.type === "whatsapp-cta" || b?.type === "whatsapp");
    const phone = typeof wa?.phone === "string" ? wa.phone : "";
    if (phone.replace(/\D/g, "").length >= 10) whatsappPhone = phone;
  } catch { /* QA whatsapp step reports unconfigured honestly */ }
  const absolutePage = pageUrl.startsWith("http")
    ? pageUrl : base ? `${base}${pageUrl.startsWith("/") ? "" : "/"}${pageUrl}` : "";
  return qaAction("qa-run", orgId, pageId,
    "Tests finished — refresh this page to see the updated results.", {
      testEmail: email,
      confirmUrlBase: base ? `${base}/newsletter/confirm` : undefined,
      menuUrl: absolutePage ? `${absolutePage}#section-live-menu` : undefined,
      whatsappPhone,
    });
}

export async function deleteQaTestDataAction(
  orgId: string, pageId: string
): Promise<FlowResult> {
  return qaAction("qa-delete", orgId, pageId,
    "Test data deleted — refresh to confirm the list is clean.");
}
