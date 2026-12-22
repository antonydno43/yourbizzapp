/**
 * Page flow 5 — Catering enquiry (public page → CRM + Quote).
 *
 * Server-only. Caller passes a Supabase SERVICE client + orgId (resolved
 * from the page slug by the caller, never trusted from the browser) +
 * payload. Returns { ok, ids, emails, warnings, error? } and never
 * claims a record/email that did not actually happen.
 *
 * Reuses existing tables only: contacts, accounts, pipelines,
 * deal_stages, deals, quotes, quote_items, products (Inventory),
 * record_files + private "org-files" storage bucket, projects, tasks,
 * notifications, email_logs, domain_events (QA/idempotency record).
 * No new tables.
 *
 * NOTE (parallel-dev convention): src/lib/page-flows/common.ts did not
 * exist when this file was written, so the minimal helpers below are
 * local copies (validation/honeypot/rate-limit/idempotency/email-log/
 * QA submission record). When common.ts lands, the coordinator can
 * swap these for the shared versions — signatures here stay the same.
 *
 * Deal-Won → Project hook: dashboard moveDealStage
 * (src/app/dashboard/actions.ts) already fires the "deal.won" workflow
 * event, but workflow actions cannot create a project, and there is no
 * clean code hook this module may attach to without editing that file.
 * So: createCateringProjectOnWon() is provided for the coordinator to
 * call from moveDealStage, and ensureCateringWonWorkflow() optionally
 * installs a deal.won workflow that creates a reminder task. Neither
 * runs automatically.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { emailShell, sendEmail, type SenderIdentity } from "@/lib/email";
import { loadSenderIdentity } from "@/lib/email-identity";
import { uploadCheck } from "@/lib/hardening";
import { rateLimit } from "@/lib/rate-limit";
import { cleanText, escapeHtml, isValidEmail, looksLikeBot } from "@/lib/security";

import { emitFlowEvents, flowEvent, flowEmitWarning } from "./emit.ts";

type Svc = SupabaseClient;
type Row = Record<string, unknown>;

export interface FlowEmailOutcome { to: string; ok: boolean; error?: string }
export interface CateringResult {
  ok: boolean;
  ids: {
    contactId?: string; accountId?: string; pipelineId?: string;
    dealId?: string; quoteId?: string; projectId?: string;
    taskIds?: string[]; fileId?: string;
  };
  emails: { ack?: FlowEmailOutcome; internalAlert?: FlowEmailOutcome[] };
  warnings: string[];
  bot?: boolean;
  deduped?: boolean;
  error?: string;
}

export interface CateringPayload {
  name: string;
  email?: string;
  phone?: string;
  company?: string;
  gstin?: string;
  venue?: string;
  cuisine?: string;
  serviceStyle?: string;
  eventType: string;
  guests: number;
  /** ISO date (yyyy-mm-dd). */
  eventDate: string;
  flavours?: string[] | string;
  budgetRupees?: number;
  notes?: string;
  /** Explicit inventory lines; matched to products by id or name. */
  items?: { productId?: string; name?: string; qty: number }[];
  /** Photo bytes if the caller received an upload; filename-only is
   *  recorded honestly as "not uploaded" (see warnings). */
  photo?: { name: string; size: number; bytes?: Uint8Array | ArrayBuffer };
  pageId?: string;
  honeypot?: unknown;
  startedAt?: unknown;
  ip?: string;
  idempotencyKey?: string;
  isTest?: boolean;
}

/* ---------------- minimal local helpers (see header note) ---------------- */

const esc = (v: string) => v.replace(/[%_\\]/g, "\\$&");
const fail = (error: string, warnings: string[] = []): CateringResult =>
  ({ ok: false, ids: {}, emails: {}, warnings, error });

async function ownerRecipients(svc: Svc, orgId: string) {
  const { data } = await svc.from("organization_members")
    .select("profile_id, profiles(email)")
    .eq("org_id", orgId).in("role", ["owner", "admin"])
    .then((r) => r, () => ({ data: null }));
  return ((data ?? []) as Row[]).map((m) => ({
    profileId: String(m.profile_id),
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

async function notifyOwners(
  svc: Svc, orgId: string, title: string, body: string, link: string,
  sender?: SenderIdentity
): Promise<FlowEmailOutcome[]> {
  const owners = await ownerRecipients(svc, orgId);
  if (owners.length) {
    await svc.from("notifications").insert(owners.map((o) => ({
      org_id: orgId, profile_id: o.profileId, title, body, link,
    }))).then(() => undefined, () => undefined);
  }
  const outcomes: FlowEmailOutcome[] = [];
  for (const o of owners.filter((x) => isValidEmail(x.email))) {
    outcomes.push(await sendLogged(svc, orgId, {
      to: o.email, subject: title,
      html: emailShell(title, `<p>${escapeHtml(body)}</p>`, sender),
      relatedType: "page_flow_catering", sender,
    }));
  }
  return outcomes;
}

/** QA/idempotency record: domain_events (existing) + best-effort
 *  page_flow_submissions if the parallel migration creates it. */
async function recordSubmission(
  svc: Svc, orgId: string, ids: CateringResult["ids"],
  isTest: boolean, idempotencyKey?: string
): Promise<void> {
  // QA/idempotency record only — domain events go via the outbox
  // (emitFlowEvents at the call site), never page_flow.* orphans.
  await svc.from("page_flow_submissions").insert({
    org_id: orgId, flow: "catering", status: "completed",
    payload_summary: { is_test: isTest }, record_ids: ids,
    idempotency_key: idempotencyKey ?? null,
  }).then(() => undefined, () => undefined);
}

async function findDeduped(
  svc: Svc, orgId: string, idempotencyKey?: string
): Promise<CateringResult["ids"] | null> {
  if (!idempotencyKey) return null;
  const { data } = await svc.from("page_flow_submissions").select("record_ids")
    .eq("org_id", orgId).eq("flow", "catering")
    .eq("idempotency_key", idempotencyKey).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const recordIds = (data as Row | null)?.record_ids as Row | undefined;
  if (recordIds && Object.keys(recordIds).length)
    return recordIds as CateringResult["ids"];
  const { data: legacy } = await svc.from("domain_events").select("payload")
    .eq("org_id", orgId).eq("idempotency_key", idempotencyKey)
    .eq("event_type", "page_flow.catering").maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const ids = (legacy as Row | null)?.payload as Row | undefined;
  return ids?.ids ? (ids.ids as CateringResult["ids"]) : null;
}

/** Merge tags/flags into contacts.custom_values; degrade pre-migration. */
async function tagContact(
  svc: Svc, orgId: string, contactId: string,
  patch: Record<string, unknown>, addTags: string[]
): Promise<void> {
  const { data } = await svc.from("contacts").select("custom_values")
    .eq("org_id", orgId).eq("id", contactId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!data) return;
  const current = ((data as Row).custom_values ?? {}) as Record<string, unknown>;
  const tags = Array.from(new Set([
    ...(Array.isArray(current.tags) ? current.tags.map(String) : []), ...addTags,
  ]));
  await svc.from("contacts")
    .update({ custom_values: { ...current, ...patch, tags } })
    .eq("org_id", orgId).eq("id", contactId)
    .then(() => undefined, () => undefined);
}

/* ------------------------------ flow ------------------------------ */

const CATERING_STAGES = [
  { name: "New", position: 0, probability_default: 10, forecast_category: "pipeline" },
  { name: "Tasting / Quote", position: 1, probability_default: 40, forecast_category: "pipeline" },
  { name: "Confirmed", position: 2, probability_default: 80, forecast_category: "commit" },
  { name: "Won", position: 3, probability_default: 100, is_closed_won: true, forecast_category: "closed" },
  { name: "Lost", position: 4, probability_default: 0, is_closed_lost: true, forecast_category: "closed" },
];

async function ensureCateringPipeline(
  svc: Svc, orgId: string, warnings: string[]
): Promise<string | null> {
  const { data: existing } = await svc.from("pipelines").select("id")
    .eq("org_id", orgId).ilike("name", "Catering").maybeSingle()
    .then((r) => r, () => ({ data: null }));
  let pipelineId = (existing as Row | null)?.id as string | undefined;
  if (!pipelineId) {
    const { data, error } = await svc.from("pipelines").insert({
      org_id: orgId, name: "Catering", color: "rose",
      is_default: false, position: 10,
    }).select("id").single().then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
    if (error || !data) {
      warnings.push(`Catering pipeline could not be created (${error?.message ?? "unknown"}); deal saved without a pipeline.`);
      return null;
    }
    pipelineId = (data as Row).id as string;
  }
  const { data: stages } = await svc.from("deal_stages").select("name")
    .eq("org_id", orgId).eq("pipeline_id", pipelineId)
    .then((r) => r, () => ({ data: null }));
  const have = new Set(((stages ?? []) as Row[]).map((s) => String(s.name)));
  for (const stage of CATERING_STAGES.filter((s) => !have.has(s.name))) {
    // A stage name may already exist in another pipeline (pre-pipeline
    // unique constraint); deals.stage is a name, so that still works.
    const { error } = await svc.from("deal_stages")
      .insert({ org_id: orgId, pipeline_id: pipelineId, ...stage })
      .then((r) => r, () => ({ error: { message: "insert failed" } }));
    if (error) {
      const retry = await svc.from("deal_stages").insert({
        org_id: orgId, pipeline_id: pipelineId,
        name: stage.name, position: stage.position,
        probability_default: stage.probability_default,
        is_closed_won: stage.is_closed_won ?? false,
        is_closed_lost: stage.is_closed_lost ?? false,
      }).then((r) => r, () => ({ error: { message: "insert failed" } }));
      if (retry.error)
        warnings.push(`Stage "${stage.name}" not created (${retry.error.message}); it may already exist in another pipeline.`);
    }
  }
  return pipelineId;
}

export async function submitCatering(
  svc: Svc, orgId: string, payload: CateringPayload
): Promise<CateringResult> {
  const warnings: string[] = [];
  const isTest = payload.isTest === true;
  const tag = isTest ? "[TEST] " : "";

  if (looksLikeBot({ honeypot: payload.honeypot, startedAt: payload.startedAt }))
    return { ok: true, ids: {}, emails: {}, warnings, bot: true };
  if (!rateLimit(`page-flow-catering:${orgId}:${payload.ip ?? "unknown"}`, 10, 3600_000))
    return fail("rate_limited", ["Too many catering enquiries from this connection; try again later."]);

  const deduped = await findDeduped(svc, orgId, payload.idempotencyKey);
  if (deduped) return { ok: true, ids: deduped, emails: {}, warnings, deduped: true };

  const name = cleanText(payload.name, 120);
  const email = cleanText(payload.email, 160).toLowerCase();
  const phone = cleanText(payload.phone, 24);
  const eventType = cleanText(payload.eventType, 80);
  const guests = Math.floor(Number(payload.guests));
  const eventDate = cleanText(payload.eventDate, 10);
  const flavours = (Array.isArray(payload.flavours)
    ? payload.flavours : String(payload.flavours ?? "").split(","))
    .map((f) => cleanText(f, 60)).filter(Boolean).slice(0, 20);
  const budgetPaise = Number.isFinite(Number(payload.budgetRupees)) && Number(payload.budgetRupees) > 0
    ? Math.round(Math.min(Number(payload.budgetRupees), 100_000_000) * 100) : 0;

  if (!name || !eventType) return fail("fields", ["Name and event type are required."]);
  if (!isValidEmail(email) && phone.replace(/\D/g, "").length < 10)
    return fail("fields", ["A valid email or phone number is required."]);
  if (!Number.isFinite(guests) || guests < 1 || guests > 100_000)
    return fail("fields", ["Guest count must be between 1 and 100000."]);
  const when = new Date(`${eventDate}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate) || Number.isNaN(when.getTime()))
    return fail("fields", ["Event date must be yyyy-mm-dd."]);
  if (when.getTime() < Date.now() - 2 * 86400_000)
    return fail("fields", ["Event date is in the past."]);

  /* Account (only when a company was given) + Contact upsert. */
  let accountId: string | undefined;
  let accountCreated = false;
  const company = cleanText(payload.company, 120);
  if (company) {
    const { data } = await svc.from("accounts").select("id")
      .eq("org_id", orgId).ilike("name", esc(company)).limit(1).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    accountId = (data as Row | null)?.id as string | undefined;
    if (!accountId) {
      const { data: created, error } = await svc.from("accounts").insert({
        org_id: orgId, name: `${tag}${company}`, type: "prospect",
      }).select("id").single().then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
      if (error || !created) warnings.push(`Account not created (${error?.message ?? "unknown"}).`);
      else { accountId = (created as Row).id as string; accountCreated = true; }
    }
  }

  let contactId: string | undefined;
  let contactCreated = false;
  if (email) {
    const { data } = await svc.from("contacts").select("id, account_id")
      .eq("org_id", orgId).ilike("email", esc(email)).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    contactId = (data as Row | null)?.id as string | undefined;
    if (contactId && accountId && !(data as Row).account_id)
      await svc.from("contacts").update({ account_id: accountId })
        .eq("org_id", orgId).eq("id", contactId).then(() => undefined, () => undefined);
  }
  if (!contactId && phone) {
    const { data } = await svc.from("contacts").select("id")
      .eq("org_id", orgId).eq("phone", phone).limit(1).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    contactId = (data as Row | null)?.id as string | undefined;
  }
  if (!contactId) {
    const parts = name.split(/\s+/);
    const { data, error } = await svc.from("contacts").insert({
      org_id: orgId, account_id: accountId ?? null,
      first_name: parts[0], last_name: parts.slice(1).join(" ") || "-",
      email: email || null, phone: phone || null, lifecycle_stage: "lead",
    }).select("id").single().then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
    if (error || !data) return fail("unavailable", [`Contact could not be saved: ${error?.message ?? "unknown"}`]);
    contactId = (data as Row).id as string;
    contactCreated = true;
  }
  await tagContact(svc, orgId, contactId, {
    last_catering_at: new Date().toISOString(),
    ...(isTest ? { is_test: true, qa_created: contactCreated } : {}),
  }, ["Catering"]);

  /* Deal in the Catering pipeline, stage New. */
  const pipelineId = await ensureCateringPipeline(svc, orgId, warnings);
  const venue = cleanText(payload.venue, 300);
  const cuisine = cleanText(payload.cuisine, 80);
  const serviceStyle = cleanText(payload.serviceStyle, 80);
  const gstin = cleanText(payload.gstin, 15).toUpperCase();
  const summary = [
    `Event: ${eventType}`, `Guests: ${guests}`, `Date: ${eventDate}`,
    company ? `Company: ${company}` : "",
    gstin ? `GSTIN: ${gstin}` : "",
    venue ? `Venue: ${venue}` : "",
    cuisine ? `Cuisine: ${cuisine}` : "",
    serviceStyle ? `Service style: ${serviceStyle}` : "",
    flavours.length ? `Flavours: ${flavours.join(", ")}` : "",
    budgetPaise ? `Budget: ₹${(budgetPaise / 100).toLocaleString("en-IN")}` : "",
    cleanText(payload.notes, 1000) ? `Notes: ${cleanText(payload.notes, 1000)}` : "",
    payload.photo ? `Reference photo: ${cleanText(payload.photo.name, 120)}` : "",
  ].filter(Boolean).join("\n");
  const dealBase: Row = {
    org_id: orgId, account_id: accountId ?? null, contact_id: contactId,
    title: `${tag}Catering — ${eventType} (${guests} guests, ${eventDate})`,
    stage: "New", amount_paise: budgetPaise, probability: 10,
    expected_close_date: eventDate,
    source: isTest ? "page-catering TEST" : "page-catering",
  };
  let dealId: string | undefined;
  for (const row of [
    { ...dealBase, pipeline_id: pipelineId,
      custom_values: { flow: "catering", event_type: eventType, guests,
        flavours, event_date: eventDate, is_test: isTest,
        company: company || null, gstin: gstin || null,
        venue: venue || null, cuisine: cuisine || null,
        service_style: serviceStyle || null,
        page_id: payload.pageId ?? null } },
    { ...dealBase, pipeline_id: pipelineId },
    dealBase,
  ]) {
    const { data, error } = await svc.from("deals").insert(row)
      .select("id").single().then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
    if (!error && data) { dealId = (data as Row).id as string; break; }
    if (row === dealBase) return fail("unavailable", [`Deal could not be saved: ${error?.message ?? "unknown"}`]);
  }

  /* Draft quote with Inventory line items where they match. */
  let quoteId: string | undefined;
  const { data: quote, error: quoteError } = await svc.from("quotes").insert({
    org_id: orgId, deal_id: dealId, account_id: accountId ?? null,
    contact_id: contactId, status: "draft", valid_until: eventDate,
    notes: `${tag}Draft from catering enquiry — review quantities and prices before sending.\n${summary}`,
  }).select("id").single().then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
  if (quoteError || !quote) {
    warnings.push(`Draft quote not created (${quoteError?.message ?? "unknown"}); deal was saved.`);
  } else {
    quoteId = (quote as Row).id as string;
    const lines: Row[] = [];
    const wanted = (payload.items ?? []).slice(0, 50);
    for (const item of wanted) {
      const qty = Math.max(1, Math.min(100_000, Math.floor(Number(item.qty)) || 1));
      let product: Row | null = null;
      if (item.productId) {
        const { data } = await svc.from("products")
          .select("id, name, price_paise").eq("org_id", orgId)
          .eq("id", item.productId).maybeSingle().then((r) => r, () => ({ data: null }));
        product = data as Row | null;
      } else if (item.name) {
        const { data } = await svc.from("products")
          .select("id, name, price_paise").eq("org_id", orgId)
          .ilike("name", esc(cleanText(item.name, 120))).limit(1).maybeSingle()
          .then((r) => r, () => ({ data: null }));
        product = data as Row | null;
      }
      lines.push({
        quote_id: quoteId, product_id: product?.id ?? null,
        description: cleanText(product?.name ?? item.name, 200) || "Catering item",
        qty, unit_price_paise: Number(product?.price_paise ?? 0),
      });
      if (!product) warnings.push(`No Inventory product matched "${cleanText(item.name, 60)}"; line priced at ₹0 for review.`);
    }
    if (!lines.length) {
      for (const flavour of flavours) {
        const { data } = await svc.from("products")
          .select("id, name, price_paise").eq("org_id", orgId)
          .eq("active", true).ilike("name", `%${esc(flavour)}%`)
          .limit(1).maybeSingle().then((r) => r, () => ({ data: null }));
        if (data) lines.push({
          quote_id: quoteId, product_id: (data as Row).id,
          description: `${cleanText((data as Row).name, 160)} (per guest)`,
          qty: guests, unit_price_paise: Number((data as Row).price_paise ?? 0),
        });
      }
    }
    if (!lines.length) {
      lines.push({
        quote_id: quoteId, product_id: null,
        description: `Catering — ${eventType} for ${guests} guests${flavours.length ? ` (${flavours.join(", ")})` : ""}`,
        qty: 1, unit_price_paise: budgetPaise,
      });
      warnings.push("No Inventory products matched the flavours; quote has one placeholder line at the stated budget (₹0 if none given).");
    }
    const { error: itemsError } = await svc.from("quote_items").insert(lines)
      .then((r) => r, () => ({ error: { message: "insert failed" } }));
    if (itemsError) warnings.push(`Quote line items not saved (${itemsError.message}).`);
    const total = lines.reduce(
      (sum, l) => sum + Number(l.qty) * Number(l.unit_price_paise), 0);
    if (!budgetPaise && total > 0 && dealId)
      await svc.from("deals").update({ amount_paise: total })
        .eq("org_id", orgId).eq("id", dealId).then(() => undefined, () => undefined);
  }

  /* Reference photo: real upload when bytes were supplied. */
  let fileId: string | undefined;
  if (payload.photo) {
    const photoName = cleanText(payload.photo.name, 120);
    if (payload.photo.bytes && dealId) {
      const check = uploadCheck({ name: photoName, size: payload.photo.size });
      if (!check.ok) {
        warnings.push(`Photo not uploaded: ${check.error} Filename recorded on the deal/quote.`);
      } else {
        const safeName = photoName.replace(/[^\w.\- ]+/g, "_").slice(0, 120);
        const path = `${orgId}/deal/${dealId}/${Date.now()}-${safeName}`;
        const { error: uploadError } = await svc.storage.from("org-files")
          .upload(path, payload.photo.bytes, { contentType: check.contentType })
          .then((r) => r, () => ({ error: { message: "upload failed" } }));
        if (uploadError) {
          warnings.push(`Photo upload failed (${uploadError.message}); filename recorded on the deal/quote.`);
        } else {
          const { data: fileRow } = await svc.from("record_files").insert({
            org_id: orgId, related_type: "deal", related_id: dealId,
            file_name: safeName, storage_path: path,
            size_bytes: payload.photo.size,
          }).select("id").single().then((r) => r, () => ({ data: null }));
          fileId = (fileRow as Row | null)?.id as string | undefined;
          if (!fileId) warnings.push("Photo stored but record_files row was not created.");
        }
      }
    } else {
      warnings.push(`Photo "${photoName}" was filename-only (no file bytes reached the server); recorded on the deal/quote, not uploaded.`);
    }
  }

  const ids: CateringResult["ids"] = {
    contactId, accountId, pipelineId: pipelineId ?? undefined,
    dealId, quoteId, fileId,
  };
  const sender = await loadSenderIdentity(svc, orgId,
    { pageId: payload.pageId });
  const business = sender.businessName;
  const emails: CateringResult["emails"] = {};
  if (isValidEmail(email)) {
    emails.ack = await sendLogged(svc, orgId, {
      to: email,
      subject: `${tag}Your catering enquiry with ${business}`,
      html: emailShell("Catering enquiry received",
        `<p>Hi ${escapeHtml(name)}, thanks for your catering enquiry.</p>` +
        `<p>${escapeHtml(summary).replace(/\n/g, "<br/>")}</p>` +
        `<p>We will review it and get back with a quote. This email is an acknowledgement, not a confirmed booking.</p>`, sender),
      relatedType: "deal", relatedId: dealId, sender,
    });
    if (!emails.ack.ok) warnings.push(`Acknowledgement email not sent (${emails.ack.error}).`);
  }
  emails.internalAlert = await notifyOwners(svc, orgId,
    `${tag}New catering enquiry — ${eventType}, ${guests} guests`,
    `${name} (${email || phone}) — ${summary.replace(/\n/g, "; ")}`,
    "/dashboard/deals", { ...sender, replyTo: email || null });
  if (emails.internalAlert.some((e) => !e.ok))
    warnings.push("Internal alert email failed for at least one owner/admin (in-app notification was still created).");

  const emitOutcome = await emitFlowEvents(svc, orgId, isTest, [
    flowEvent("deal.created", "deal", dealId, {
      flow: "catering", event_type: eventType, guests,
      amount_paise: budgetPaise, contact_id: contactId,
      account_id: accountId ?? null, email, phone, name,
    }),
    quoteId ? flowEvent("quote.created", "quote", quoteId, {
      flow: "catering", deal_id: dealId, contact_id: contactId,
    }) : null,
    contactCreated && contactId
      ? flowEvent("contact.created", "contact", contactId, {
          flow: "catering", email, phone, name,
        })
      : null,
    accountCreated && accountId
      ? flowEvent("account.created", "account", accountId, {
          flow: "catering", name: company,
        })
      : null,
  ]);
  if (flowEmitWarning(emitOutcome)) warnings.push(flowEmitWarning(emitOutcome)!);
  await recordSubmission(svc, orgId, ids, isTest, payload.idempotencyKey);
  return { ok: true, ids, emails, warnings };
}

/**
 * Deal-Won → Project with prep/bake/deliver tasks. Idempotent: a
 * project whose description carries this deal id is returned as-is.
 * Coordinator: call this from moveDealStage when the new stage
 * is_closed_won (see header — no clean existing hook to self-attach).
 */
export async function createCateringProjectOnWon(
  svc: Svc, orgId: string, dealId: string
): Promise<CateringResult> {
  const warnings: string[] = [];
  const { data: deal } = await svc.from("deals")
    .select("id, title, stage, account_id, amount_paise, expected_close_date, pipeline_id")
    .eq("org_id", orgId).eq("id", dealId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!deal) return fail("not_found", ["Deal not found in this workspace."]);
  const d = deal as Row;

  const { data: stage } = await svc.from("deal_stages")
    .select("is_closed_won").eq("org_id", orgId).eq("name", String(d.stage))
    .maybeSingle().then((r) => r, () => ({ data: null }));
  const won = (stage as Row | null)?.is_closed_won === true ||
    /^(won|closed won)$/i.test(String(d.stage));
  if (!won)
    return fail("not_won", [`Deal stage is "${String(d.stage)}", not a won stage; no project created.`]);

  const { data: existingProject } = await svc.from("projects").select("id")
    .eq("org_id", orgId).ilike("description", `%deal:${dealId}%`)
    .limit(1).maybeSingle().then((r) => r, () => ({ data: null }));
  if (existingProject)
    return { ok: true, ids: { dealId, projectId: (existingProject as Row).id as string },
             emails: {}, warnings, deduped: true };

  const eventDate = cleanText(d.expected_close_date, 10) ||
    new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
  const due = new Date(`${eventDate}T09:00:00Z`);
  const isTest = /TEST/.test(String(d.title));
  const { data: project, error } = await svc.from("projects").insert({
    org_id: orgId, account_id: d.account_id ?? null,
    name: `${isTest ? "[TEST] " : ""}${cleanText(d.title, 140)} — fulfilment`,
    description: `Catering fulfilment for deal:${dealId}. Event date ${eventDate}.`,
    status: "planned",
    start_date: new Date(due.getTime() - 7 * 86400_000).toISOString().slice(0, 10),
    due_date: eventDate, budget_paise: Number(d.amount_paise ?? 0),
  }).select("id").single().then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
  if (error || !project)
    return fail("unavailable", [`Project could not be created: ${error?.message ?? "unknown"}`]);
  const projectId = (project as Row).id as string;

  const taskDefs = [
    { title: "Prep — confirm quantities, ingredients and staffing", offsetDays: -2 },
    { title: "Bake / cook — production for the event", offsetDays: 0 },
    { title: "Deliver — transport, set up and hand over", offsetDays: 0 },
  ];
  const taskIds: string[] = [];
  for (const t of taskDefs) {
    const { data: task, error: taskError } = await svc.from("tasks").insert({
      org_id: orgId, project_id: projectId,
      title: `${isTest ? "[TEST] " : ""}${t.title}`,
      description: `Catering deal ${dealId}; event ${eventDate}.`,
      due_at: new Date(due.getTime() + t.offsetDays * 86400_000).toISOString(),
      priority: "high", status: "open",
      related_type: "deal", related_id: dealId,
    }).select("id").single().then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
    if (taskError || !task) warnings.push(`Task "${t.title}" not created (${taskError?.message ?? "unknown"}).`);
    else taskIds.push((task as Row).id as string);
  }
  return { ok: true, ids: { dealId, projectId, taskIds }, emails: {}, warnings };
}

/**
 * Optional bridge using the EXISTING deal.won workflow event: installs
 * (once) an active workflow that creates a reminder task when a deal
 * is won. It cannot create the project itself — workflow actions have
 * no create-project type — so the task tells the team to run the
 * project step. Opt-in only; submitCatering never calls this.
 */
export async function ensureCateringWonWorkflow(
  svc: Svc, orgId: string
): Promise<{ ok: boolean; workflowId?: string; error?: string }> {
  const name = "Catering deal won → fulfilment reminder";
  const { data: existing } = await svc.from("workflows").select("id")
    .eq("org_id", orgId).eq("name", name).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (existing) return { ok: true, workflowId: (existing as Row).id as string };
  const { data, error } = await svc.from("workflows").insert({
    org_id: orgId, name, trigger_event: "deal.won", conditions: {},
    actions: [{
      type: "create_task", priority: "high", due_days: 0,
      title: "Catering deal won — create fulfilment project (prep/bake/deliver)",
      description: "Open the won catering deal and create its fulfilment project with prep, bake and deliver tasks.",
      related_type: "deal",
    }],
    is_active: true,
  }).select("id").single().then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
  if (error || !data) return { ok: false, error: error?.message ?? "unknown" };
  return { ok: true, workflowId: (data as Row).id as string };
}
