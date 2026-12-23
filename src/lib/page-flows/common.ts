/**
 * Shared core for public page flows 1-4 (live menu, online order,
 * reservation, enquiry). Server-side only: every function takes the
 * Supabase *service* client plus an already-resolved orgId (the public
 * page resolves org by slug — see src/app/p/[orgSlug]/[pageSlug]) and
 * a plain payload object, so the renderer/server-action layer stays a
 * thin shell and these flows are testable without Next.
 *
 * Reuse, not duplicates:
 *   - honeypot/timing/escaping/email validation: src/lib/security.ts
 *   - rate limiting: src/lib/rate-limit.ts (dynamic import, fail-open)
 *   - email sending: src/lib/email.ts sendEmail/emailShell (dynamic
 *     import), including attachments (reservation .ics is attached
 *     via sendFlowEmail's `attachments`).
 *   - enquiry rate constants/validation: src/lib/page-enquiry.ts
 *   - lead assignment: src/lib/assignment.ts pickAssignee (enquiry.ts)
 *   - customer invoice link: existing portal_tokens magic link
 *     (/portal/[token] already lists the customer's invoices)
 *   - email audit: existing email_logs (queued -> sent/failed)
 *   - owner alerts: existing notifications + profiles email
 *
 * Honesty rules enforced here: a step that did not happen is reported
 * as failed/skipped in `steps`, emails carry their real status, and
 * partial success returns ok=true only when the core record exists —
 * with the failures still listed. Nothing is faked.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  cleanText, escapeHtml, isValidEmail, looksLikeBot,
} from "../security.ts";
import {
  ENQUIRY_RATE_LIMIT, ENQUIRY_RATE_WINDOW_MS,
} from "../page-enquiry.ts";
import { resolveSenderIdentity, type SenderIdentity } from "../email.ts";
import { loadSenderIdentity } from "../email-identity.ts";

export type Svc = SupabaseClient;
export type FlowName =
  | "menu" | "order" | "reservation" | "enquiry" | "custom-record";

export interface FlowStep {
  step: string;
  status: "ok" | "failed" | "skipped";
  detail?: string;
}

export interface FlowEmail {
  kind: string;
  to: string;
  status: "queued" | "sent" | "failed" | "skipped";
  providerId?: string | null;
  logId?: string | null;
  error?: string;
}

export interface FlowError {
  code: string;
  message: string;
  fields?: Record<string, string>;
}

export interface FlowResult<T = Record<string, unknown>> {
  /** True only when the core record for the flow exists. */
  ok: boolean;
  /** True when an idempotency key matched an earlier submission. */
  duplicate?: boolean;
  /** True when the honeypot/timing check tripped (caller may fake success). */
  bot?: boolean;
  submissionId: string | null;
  ids: Record<string, string | null>;
  links: Record<string, string | null>;
  emails: FlowEmail[];
  steps: FlowStep[];
  error?: FlowError;
  data?: T;
}

/** Anti-bot + consent fields every public payload may carry. */
export interface PublicPayloadBase {
  /** Honeypot field value (must be empty for humans). */
  honeypot?: unknown;
  /** form_started_at epoch ms (timing check). */
  startedAt?: unknown;
  /** Client-generated key; same key + flow + org = same submission. */
  idempotencyKey?: string | null;
  /** Explicit marketing/communications consent, when the form asks. */
  consent?: boolean | null;
  pageId?: string | null;
  /** QA test-run marker; recorded as payload_summary.is_test. */
  isTest?: boolean;
}

export interface FlowOptions {
  /** Reject when payload.consent !== true. Default false: transactional
   *  confirmations for order/reservation do not need marketing consent;
   *  cadence/marketing enrolment always checks consent separately. */
  requireConsent?: boolean;
  /** Absolute base URL for links in emails (portal invoice link etc.).
   *  Falls back to lib/app-url appBaseUrl() inside a request. */
  baseUrl?: string | null;
  /** Set false only for trusted internal/test calls. Default true. */
  rateLimit?: boolean;
}

/* ------------------------------------------------------------------ */
/* Pure validation / formatting helpers                                */
/* ------------------------------------------------------------------ */

export interface IndianPhone {
  /** +91XXXXXXXXXX */
  e164: string;
  /** 10-digit national number. */
  national: string;
}

/** Normalise an Indian mobile: accepts +91 / 91 / 0 prefixes and
 *  spaces/dashes. Returns null for anything that is not a 10-digit
 *  mobile starting 6-9. */
export function normalizeIndianPhone(raw: unknown): IndianPhone | null {
  const digits = String(raw ?? "").replace(/\D/g, "");
  const national = digits.length === 12 && digits.startsWith("91")
    ? digits.slice(2)
    : digits.length === 11 && digits.startsWith("0")
      ? digits.slice(1)
      : digits;
  if (!/^[6-9]\d{9}$/.test(national)) return null;
  return { e164: `+91${national}`, national };
}

const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/;

/** GSTIN format check (same rule Books uses for customer_gstin). */
export function normalizeGstin(raw: unknown): string | null {
  const gstin = cleanText(raw, 15).toUpperCase();
  return GSTIN_RE.test(gstin) ? gstin : null;
}

export function splitName(name: string): { firstName: string; lastName: string } {
  const parts = cleanText(name, 120).split(/\s+/).filter(Boolean);
  return {
    firstName: parts[0] ?? "",
    lastName: parts.slice(1).join(" ") || "-",
  };
}

/** ₹ with paise shown only when non-zero: ₹499, ₹499.50, ₹1,299. */
export function formatINR(paise: number): string {
  const rupees = paise / 100;
  return `₹${new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: Number.isInteger(rupees) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(rupees)}`;
}

/** Escape a value for PostgREST ilike patterns. */
export function escapeLike(value: string): string {
  return value.replace(/[%_\\]/g, "\\$&");
}

export function cleanEmail(raw: unknown): string {
  return cleanText(raw, 254).toLowerCase();
}

export { cleanText, escapeHtml, isValidEmail };

/* ------------------------------------------------------------------ */
/* Step log                                                            */
/* ------------------------------------------------------------------ */

export class StepLog {
  steps: FlowStep[] = [];
  ok(step: string, detail?: string) {
    this.steps.push({ step, status: "ok", ...(detail ? { detail } : {}) });
  }
  fail(step: string, detail?: string) {
    this.steps.push({ step, status: "failed", ...(detail ? { detail } : {}) });
  }
  skip(step: string, detail?: string) {
    this.steps.push({ step, status: "skipped", ...(detail ? { detail } : {}) });
  }
  get hasFailures(): boolean {
    return this.steps.some((s) => s.status === "failed");
  }
}

/* ------------------------------------------------------------------ */
/* Supabase helpers                                                    */
/* ------------------------------------------------------------------ */

export interface DbError {
  code?: string | null;
  message?: string | null;
  details?: string | null;
  hint?: string | null;
}

/** True when an insert/select failed because a column is not migrated
 *  yet (PostgREST schema-cache miss or Postgres undefined column) —
 *  the signal to retry with the pre-migration column set instead of
 *  losing the submission. Same classification as page-enquiry.ts. */
export function isMissingColumnError(error: DbError | null | undefined): boolean {
  if (!error) return false;
  const text = `${error.message ?? ""} ${error.details ?? ""} ${error.hint ?? ""}`;
  return error.code === "PGRST204" || error.code === "42703" ||
    (/column|schema cache/i.test(text) && /could not find|does not exist/i.test(text));
}

export function isUniqueViolation(error: DbError | null | undefined): boolean {
  if (!error) return false;
  return error.code === "23505" ||
    /duplicate key|unique/i.test(`${error.message ?? ""} ${error.details ?? ""}`);
}

/**
 * Insert one row, trying progressively stripped variants only when the
 * failure is a missing column (pre-migration database). Any other
 * error stops immediately — real failures are never retried blindly.
 */
export async function insertWithFallback(
  svc: Svc,
  table: string,
  variants: Record<string, unknown>[],
  select = "id"
): Promise<{ data: Record<string, unknown> | null; error: DbError | null; variant: number }> {
  let lastError: DbError | null = null;
  for (let i = 0; i < variants.length; i++) {
    const { data, error } = await svc.from(table).insert(variants[i])
      .select(select).single()
      .then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
    if (!error && data) {
      return {
        data: data as unknown as Record<string, unknown>,
        error: null, variant: i,
      };
    }
    lastError = error as DbError;
    if (!isMissingColumnError(lastError)) break;
  }
  return { data: null, error: lastError, variant: variants.length - 1 };
}

/* ------------------------------------------------------------------ */
/* Public-submission guard: honeypot + rate limit + consent            */
/* ------------------------------------------------------------------ */

/**
 * Per-flow public rate budgets (per page/org + IP, fail-open).
 * The bucket key matches the public action layer
 * (`page-flow:<flow>:<pageId>` in src/app/p/actions.ts), which also
 * counts each submit — so through /p the effective visitor budget is
 * half these numbers (order 15/hr, reservation 10/hr, enquiry
 * 20/hr); direct callers get the full budget. Either way it stays
 * bounded, and neither layer can be bypassed by skipping the other.
 */
export const FLOW_RATE_LIMITS: Record<Exclude<FlowName, "menu">, { limit: number; windowMs: number }> = {
  order: { limit: 30, windowMs: 60 * 60 * 1000 },
  reservation: { limit: 20, windowMs: 60 * 60 * 1000 },
  enquiry: { limit: ENQUIRY_RATE_LIMIT * 2, windowMs: ENQUIRY_RATE_WINDOW_MS },
  "custom-record": { limit: 20, windowMs: 60 * 60 * 1000 },
};

export interface GuardOutcome {
  bot: boolean;
  rateLimited: boolean;
}

/**
 * Honeypot/timing + per-flow rate limit, mirroring /p and /f public
 * actions (including the security_events audit row). The limiter
 * failing must never block a real customer, so it fails open.
 */
export async function guardPublicSubmission(
  svc: Svc,
  input: {
    orgId: string;
    flow: Exclude<FlowName, "menu">;
    pageId?: string | null;
    honeypot?: unknown;
    startedAt?: unknown;
    rateLimit?: boolean;
  }
): Promise<GuardOutcome> {
  const bot = looksLikeBot({ honeypot: input.honeypot, startedAt: input.startedAt });
  let rateLimited = false;
  if (!bot && input.rateLimit !== false) {
    const budget = FLOW_RATE_LIMITS[input.flow];
    try {
      const { rateLimitRequest } = await import("../rate-limit");
      const allowed = await rateLimitRequest(
        `page-flow:${input.flow}:${input.pageId ?? input.orgId}`,
        budget.limit, budget.windowMs
      );
      rateLimited = !allowed;
    } catch {
      rateLimited = false; // fail open, same as existing public forms
    }
  }
  if (bot || rateLimited) {
    await svc.from("security_events").insert({
      org_id: input.orgId,
      kind: bot ? "honeypot_tripped" : "rate_limited",
      detail: { surface: "page_flow", flow: input.flow, page_id: input.pageId ?? null },
    }).then(() => undefined, () => undefined);
  }
  return { bot, rateLimited };
}

/** Consent gate. Returns an error message, or null when satisfied. */
export function consentError(
  payload: PublicPayloadBase,
  options?: FlowOptions
): string | null {
  if (options?.requireConsent && payload.consent !== true) {
    return "Please tick the consent box so we can contact you about this.";
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Submission record (QA panel) + idempotency claim                    */
/* ------------------------------------------------------------------ */

export interface ClaimedSubmission {
  submissionId: string | null;
  /** Set when this idempotency key was already processed. */
  duplicate: {
    status: string;
    ids: Record<string, string | null>;
    links: Record<string, string | null>;
    emails: FlowEmail[];
    steps: FlowStep[];
  } | null;
  /** True when page_flow_submissions is not migrated yet. */
  tableMissing: boolean;
  /** The key actually used (generated when the client sent none). */
  idempotencyKey: string;
  clientKeySupplied: boolean;
}

function newIdempotencyKey(): string {
  return `pf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Claim a submission row before doing any work. The unique
 * (org_id, flow, idempotency_key) index is what makes a double submit
 * return the original result instead of creating a second order /
 * reservation / lead. A previously *failed* submission may be retried
 * with the same key (row is reused); completed/partial returns the
 * stored outcome; still-processing returns duplicate with that status
 * so the caller can say "already received".
 */
export async function claimSubmission(
  svc: Svc,
  input: {
    orgId: string;
    flow: Exclude<FlowName, "menu">;
    pageId?: string | null;
    idempotencyKey?: string | null;
    payloadSummary: Record<string, unknown>;
  }
): Promise<ClaimedSubmission> {
  const clientKey = cleanText(input.idempotencyKey, 120) || null;
  const key = clientKey ?? newIdempotencyKey();
  const base = {
    tableMissing: false,
    idempotencyKey: key,
    clientKeySupplied: !!clientKey,
  };
  const { data, error } = await svc.from("page_flow_submissions").insert({
    org_id: input.orgId,
    page_id: input.pageId ?? null,
    flow: input.flow,
    idempotency_key: key,
    status: "processing",
    payload_summary: input.payloadSummary,
  }).select("id").single()
    .then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));

  if (data) {
    return { ...base, submissionId: String((data as { id: string }).id), duplicate: null };
  }
  // Unique violation FIRST: Postgres names the constraint
  // (page_flow_submissions_idempotency_uidx) in the message, so a
  // "message mentions the table => table missing" check ahead of
  // this made hard idempotency unreachable and double submits
  // created second records.
  if (!(isUniqueViolation(error as DbError) && clientKey) &&
      (isMissingColumnError(error as DbError) ||
       (error as DbError)?.code === "PGRST205" ||
       /relation .*page_flow_submissions.* does not exist|could not find the table/i
         .test(String((error as DbError)?.message ?? "")))) {
    return { ...base, submissionId: null, duplicate: null, tableMissing: true };
  }
  if (isUniqueViolation(error as DbError) && clientKey) {
    const { data: existing } = await svc.from("page_flow_submissions")
      .select("id, status, record_ids, record_links, steps, email_statuses")
      .eq("org_id", input.orgId).eq("flow", input.flow)
      .eq("idempotency_key", key).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (existing) {
      const row = existing as Record<string, unknown>;
      const status = String(row.status ?? "processing");
      if (status === "failed" || status === "rejected") {
        // Retry of a failed attempt: reuse the row, reprocess.
        await svc.from("page_flow_submissions")
          .update({ status: "processing", error: null,
            payload_summary: input.payloadSummary })
          .eq("id", row.id).then(() => undefined, () => undefined);
        return { ...base, submissionId: String(row.id), duplicate: null };
      }
      return {
        ...base,
        submissionId: String(row.id),
        duplicate: {
          status,
          ids: (row.record_ids ?? {}) as Record<string, string | null>,
          links: (row.record_links ?? {}) as Record<string, string | null>,
          emails: (row.email_statuses ?? []) as FlowEmail[],
          steps: (row.steps ?? []) as FlowStep[],
        },
      };
    }
  }
  // Claim failed for an unknown reason: proceed without the QA row
  // rather than losing a real order/enquiry; caller reports the step.
  return { ...base, submissionId: null, duplicate: null, tableMissing: true };
}

/** Finalise the QA row with per-step truth. Best-effort, never throws. */
export async function finishSubmission(
  svc: Svc,
  submissionId: string | null,
  outcome: {
    status: "completed" | "partial" | "failed" | "rejected";
    ids: Record<string, string | null>;
    links: Record<string, string | null>;
    steps: FlowStep[];
    emails: FlowEmail[];
    error?: string | null;
  }
): Promise<void> {
  if (!submissionId) return;
  await svc.from("page_flow_submissions").update({
    status: outcome.status,
    record_ids: outcome.ids,
    record_links: outcome.links,
    steps: outcome.steps,
    email_statuses: outcome.emails,
    error: outcome.error ?? null,
  }).eq("id", submissionId).then(() => undefined, () => undefined);
}

/** Build the duplicate result returned for a repeated submit. */
export function duplicateResult<T>(
  claim: ClaimedSubmission,
  data?: T
): FlowResult<T> {
  const dup = claim.duplicate!;
  const done = dup.status === "completed" || dup.status === "partial";
  return {
    ok: done,
    duplicate: true,
    submissionId: claim.submissionId,
    ids: dup.ids,
    links: dup.links,
    emails: dup.emails,
    steps: [
      ...dup.steps,
      { step: "idempotency", status: "ok",
        detail: `Duplicate submit ignored; original submission is ${dup.status}.` },
    ],
    ...(done ? {} : {
      error: {
        code: "in_progress",
        message: "This submission was already received and is being processed.",
      },
    }),
    ...(data !== undefined ? { data } : {}),
  };
}

/* ------------------------------------------------------------------ */
/* Org context + GST config                                            */
/* ------------------------------------------------------------------ */

export interface OrgFlowContext {
  id: string;
  /** organizations.name — the workspace name (internal use). */
  name: string;
  /** Customer-facing business name: custom_brand_name, else the
   *  workspace name unless slug-like/test. Page-originated mail
   *  refines this with the page title via loadSenderIdentity. */
  businessName: string;
  slug: string | null;
  gstin: string | null;
  compositionScheme: boolean;
  settings: Record<string, unknown>;
  /** GST % from Books/org config, or null when unconfigured. */
  configuredGstRate: number | null;
}

function gstRateFromSettings(settings: Record<string, unknown>): number | null {
  const books = (settings.books ?? {}) as Record<string, unknown>;
  for (const v of [books.gst_rate, books.tax_percent, settings.gst_rate,
                   settings.default_gst_rate, settings.tax_percent]) {
    const n = Number(v);
    if (v != null && Number.isFinite(n) && n >= 0 && n <= 100) return n;
  }
  return null;
}

export async function loadOrgContext(
  svc: Svc, orgId: string
): Promise<OrgFlowContext | null> {
  const full = await svc.from("organizations")
    .select("id, name, slug, gstin, composition_scheme, custom_brand_name, settings")
    .eq("id", orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const row = (full.data ?? (await svc.from("organizations")
    .select("id, name, slug, gstin, composition_scheme, settings")
    .eq("id", orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }))).data ??
    (await svc.from("organizations")
      .select("id, name, slug, gstin, settings")
      .eq("id", orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }))).data) as
    Record<string, unknown> | null;
  if (!row) return null;
  const settings = (row.settings ?? {}) as Record<string, unknown>;
  return {
    id: String(row.id),
    name: String(row.name ?? "the business"),
    businessName: resolveSenderIdentity({
      brandName: (row.custom_brand_name as string) ?? null,
      orgName: (row.name as string) ?? null,
    }).name,
    slug: (row.slug as string) ?? null,
    gstin: (row.gstin as string) ?? null,
    compositionScheme: row.composition_scheme === true,
    settings,
    configuredGstRate: gstRateFromSettings(settings),
  };
}

/**
 * GST rate for one item, in priority order: explicit override ->
 * composition scheme (0%, composition dealers do not charge GST) ->
 * per-product gst_rate -> org Books config -> restaurant POS default
 * 5% (the rate POS already applies in depth3-actions addPosItem).
 */
export function resolveGstRate(input: {
  override?: number | null;
  compositionScheme?: boolean;
  productRate?: number | null;
  orgRate?: number | null;
}): number {
  if (input.override != null && Number.isFinite(input.override)) {
    return Math.min(100, Math.max(0, input.override));
  }
  if (input.compositionScheme) return 0;
  if (input.productRate != null && Number.isFinite(input.productRate)) {
    return Math.min(100, Math.max(0, input.productRate));
  }
  if (input.orgRate != null && Number.isFinite(input.orgRate)) {
    return Math.min(100, Math.max(0, input.orgRate));
  }
  return 5;
}

/* ------------------------------------------------------------------ */
/* Contact upsert (shared by order + reservation)                      */
/* ------------------------------------------------------------------ */

export interface UpsertContactOutcome {
  id: string | null;
  created: boolean;
  matchedBy: "email" | "phone" | null;
  error?: string;
}

/**
 * Find-or-create a CRM contact by email first (unique index), then by
 * phone last-10-digits. Missing email/phone on the matched record are
 * filled in; existing values are never overwritten by public input.
 */
export async function upsertContact(
  svc: Svc,
  orgId: string,
  input: {
    name: string;
    email?: string | null;
    phone?: string | null;
    lifecycleStage?: string;
    /** Upgrade lead/mql/sql to this stage on match (e.g. customer). */
    upgradeStageTo?: string;
  }
): Promise<UpsertContactOutcome> {
  const email = input.email && isValidEmail(input.email) ? cleanEmail(input.email) : null;
  const phone = input.phone ? normalizeIndianPhone(input.phone) : null;
  const phoneValue = phone?.e164 ?? (cleanText(input.phone, 20) || null);

  type Row = { id: string; email: string | null; phone: string | null;
               lifecycle_stage: string | null };
  let existing: Row | null = null;
  let matchedBy: "email" | "phone" | null = null;

  if (email) {
    const { data } = await svc.from("contacts")
      .select("id, email, phone, lifecycle_stage")
      .eq("org_id", orgId).ilike("email", escapeLike(email))
      .limit(1).maybeSingle().then((r) => r, () => ({ data: null }));
    if (data) { existing = data as Row; matchedBy = "email"; }
  }
  if (!existing && phone) {
    const { data } = await svc.from("contacts")
      .select("id, email, phone, lifecycle_stage")
      .eq("org_id", orgId).ilike("phone", `%${phone.national}`)
      .limit(20).then((r) => r, () => ({ data: null }));
    const hit = ((data ?? []) as Row[]).find(
      (r) => normalizeIndianPhone(r.phone)?.national === phone.national);
    if (hit) { existing = hit; matchedBy = "phone"; }
  }

  if (existing) {
    const patch: Record<string, unknown> = {};
    if (!existing.email && email) patch.email = email;
    if (!existing.phone && phoneValue) patch.phone = phoneValue;
    if (input.upgradeStageTo &&
        ["lead", "mql", "sql"].includes(existing.lifecycle_stage ?? "")) {
      patch.lifecycle_stage = input.upgradeStageTo;
    }
    if (Object.keys(patch).length) {
      patch.updated_at = new Date().toISOString();
      await svc.from("contacts").update(patch)
        .eq("org_id", orgId).eq("id", existing.id)
        .then(() => undefined, () => undefined);
    }
    return { id: existing.id, created: false, matchedBy };
  }

  const { firstName, lastName } = splitName(input.name);
  const { data, error } = await svc.from("contacts").insert({
    org_id: orgId,
    first_name: firstName || "Customer",
    last_name: lastName,
    email,
    phone: phoneValue,
    lifecycle_stage: input.lifecycleStage ?? "lead",
  }).select("id").single()
    .then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
  if (data) return { id: String((data as { id: string }).id), created: true, matchedBy: null };
  // Unique-email race: another submit created it first — reuse it.
  if (isUniqueViolation(error as DbError) && email) {
    const { data: raced } = await svc.from("contacts").select("id")
      .eq("org_id", orgId).ilike("email", escapeLike(email))
      .maybeSingle().then((r) => r, () => ({ data: null }));
    if (raced) {
      return { id: String((raced as { id: string }).id), created: false, matchedBy: "email" };
    }
  }
  return { id: null, created: false, matchedBy: null,
           error: (error as DbError)?.message ?? "contact insert failed" };
}

/* ------------------------------------------------------------------ */
/* Owner recipients, notifications, email with audit log               */
/* ------------------------------------------------------------------ */

export interface OwnerRecipient { profileId: string; email: string | null; role: string }

export async function ownerRecipients(
  svc: Svc, orgId: string
): Promise<OwnerRecipient[]> {
  const { data: members } = await svc.from("organization_members")
    .select("profile_id, role").eq("org_id", orgId)
    .in("role", ["owner", "admin"])
    .then((r) => r, () => ({ data: null }));
  const rows = (members ?? []) as { profile_id: string; role: string }[];
  if (!rows.length) return [];
  const { data: profiles } = await svc.from("profiles")
    .select("id, email").in("id", rows.map((r) => r.profile_id))
    .then((r) => r, () => ({ data: null }));
  const emailById = new Map(
    ((profiles ?? []) as { id: string; email: string }[])
      .map((p) => [p.id, p.email]));
  // Owner first so alerts/tasks land on the owner when present.
  return rows
    .map((r) => ({
      profileId: r.profile_id,
      email: emailById.get(r.profile_id) ?? null,
      role: r.role,
    }))
    .sort((a, b) => (a.role === "owner" ? -1 : 0) - (b.role === "owner" ? -1 : 0));
}

export async function notifyOwners(
  svc: Svc, orgId: string,
  input: { title: string; body: string; link: string },
  recipients?: OwnerRecipient[]
): Promise<{ notified: number; error?: string }> {
  const people = recipients ?? await ownerRecipients(svc, orgId);
  if (!people.length) return { notified: 0, error: "no owner/admin members" };
  const { error } = await svc.from("notifications").insert(
    people.map((p) => ({
      org_id: orgId, profile_id: p.profileId,
      title: input.title.slice(0, 200), body: input.body.slice(0, 500),
      link: input.link,
    }))
  ).then((r) => r, () => ({ error: { message: "insert failed" } }));
  return error
    ? { notified: 0, error: (error as DbError).message ?? "notification failed" }
    : { notified: people.length };
}

/**
 * Send one email through the existing Resend helper and audit it in
 * email_logs as queued -> sent/failed (the cron claim pattern, so a
 * crash mid-send still leaves a truthful queued row). Email not
 * configured is a reported failure, never a fake success.
 */
export async function sendFlowEmail(
  svc: Svc,
  orgId: string,
  input: {
    kind: string;
    to: string;
    subject: string;
    bodyHtml: string;
    text?: string;
    attachments?: { filename: string; content?: string | Buffer;
                    path?: string; contentType?: string }[];
    relatedType?: string;
    relatedId?: string | null;
    /** Sender identity (business From name + Reply-To). When omitted
     *  it is resolved here from the org (+ pageId when given), so no
     *  page-flow email can fall back to the workspace/platform name. */
    sender?: SenderIdentity;
    pageId?: string | null;
  }
): Promise<FlowEmail> {
  const to = cleanEmail(input.to);
  if (!isValidEmail(to)) {
    return { kind: input.kind, to: input.to, status: "skipped",
             error: "no valid email address" };
  }
  let logId: string | null = null;
  const { data: claim } = await svc.from("email_logs").insert({
    org_id: orgId, to_email: to, subject: input.subject.slice(0, 300),
    status: "queued",
    related_type: input.relatedType ?? null,
    related_id: input.relatedId ?? null,
  }).select("id").single().then((r) => r, () => ({ data: null }));
  if (claim) logId = String((claim as { id: string }).id);

  const sender = input.sender ??
    await loadSenderIdentity(svc, orgId, { pageId: input.pageId });
  let result: { ok: boolean; providerId?: string; error?: string };
  try {
    const { sendEmail, emailShell } = await import("../email");
    result = await sendEmail({
      to, subject: input.subject,
      html: emailShell(input.subject, input.bodyHtml, sender),
      text: input.text,
      sender,
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
    });
  } catch (err) {
    result = { ok: false, error: err instanceof Error ? err.message : "send failed" };
  }

  const status = result.ok ? "sent" : "failed";
  if (logId) {
    await svc.from("email_logs").update({
      status, provider_id: result.providerId ?? null,
    }).eq("id", logId).then(() => undefined, () => undefined);
  } else {
    const { data: logged } = await svc.from("email_logs").insert({
      org_id: orgId, to_email: to, subject: input.subject.slice(0, 300),
      status, provider_id: result.providerId ?? null,
      related_type: input.relatedType ?? null,
      related_id: input.relatedId ?? null,
    }).select("id").single().then((r) => r, () => ({ data: null }));
    if (logged) logId = String((logged as { id: string }).id);
  }
  return {
    kind: input.kind, to, status, logId,
    providerId: result.providerId ?? null,
    ...(result.ok ? {} : { error: result.error ?? "send failed" }),
  };
}

/** Owner alert email(s) + in-app notification, reported as steps. */
export async function alertOwners(
  svc: Svc, orgId: string, log: StepLog, emails: FlowEmail[],
  input: {
    kind: string; subject: string; bodyHtml: string; text?: string;
    attachments?: { filename: string; content?: string | Buffer;
                    path?: string; contentType?: string }[];
    notifyTitle: string; notifyBody: string; link: string;
    relatedType?: string; relatedId?: string | null;
    /** Business sender identity; replyTo should be the customer so
     *  the owner can reply straight to them from the alert. */
    sender?: SenderIdentity;
    pageId?: string | null;
  }
): Promise<OwnerRecipient[]> {
  const recipients = await ownerRecipients(svc, orgId);
  const emailable = recipients.filter((r) => r.email && isValidEmail(r.email));
  if (!emailable.length) {
    log.fail("owner_alert_email", "No owner/admin email on file for this workspace.");
    emails.push({ kind: input.kind, to: "", status: "failed",
                  error: "no owner/admin email on file" });
  } else {
    // One alert to the owner (admins get the in-app notification) so a
    // busy page does not spam every admin's inbox per order.
    const sent = await sendFlowEmail(svc, orgId, {
      kind: input.kind, to: emailable[0].email!, subject: input.subject,
      bodyHtml: input.bodyHtml, text: input.text,
      attachments: input.attachments,
      relatedType: input.relatedType, relatedId: input.relatedId,
      sender: input.sender, pageId: input.pageId,
    });
    emails.push(sent);
    if (sent.status === "sent") log.ok("owner_alert_email", `Sent to ${sent.to}.`);
    else log.fail("owner_alert_email", sent.error ?? sent.status);
  }
  const note = await notifyOwners(svc, orgId, {
    title: input.notifyTitle, body: input.notifyBody, link: input.link,
  }, recipients);
  if (note.notified > 0) log.ok("owner_notification", `${note.notified} member(s) notified.`);
  else log.fail("owner_notification", note.error ?? "not notified");
  return recipients;
}

/* ------------------------------------------------------------------ */
/* Customer portal link (existing magic-link invoice view)             */
/* ------------------------------------------------------------------ */

export async function resolveBaseUrl(options?: FlowOptions): Promise<string> {
  const given = cleanText(options?.baseUrl, 300).replace(/\/$/, "");
  if (given) return given;
  try {
    const { appBaseUrl } = await import("../app-url");
    return await appBaseUrl();
  } catch {
    return "";
  }
}

/**
 * Create a portal magic link so the customer can view their invoice
 * at /portal/[token] (existing page; token stored hashed, 30-day
 * expiry from the table default). Returns null when no base URL is
 * known — the email then carries the invoice summary without a link
 * and the step says so.
 */
export async function createPortalLink(
  svc: Svc, orgId: string, email: string, baseUrl: string
): Promise<string | null> {
  if (!baseUrl || !isValidEmail(email)) return null;
  try {
    const { randomBytes, createHash } = await import("crypto");
    const plain = randomBytes(24).toString("hex");
    const hash = createHash("sha256").update(plain).digest("hex");
    const { error } = await svc.from("portal_tokens").insert({
      org_id: orgId, email: cleanEmail(email), token_hash: hash,
    }).then((r) => r, () => ({ error: { message: "insert failed" } }));
    if (error) return null;
    return `${baseUrl}/portal/${plain}`;
  } catch {
    return null;
  }
}

/** Dashboard links recorded on the QA row / returned to the caller. */
export const dashboardLinks = {
  contact: (id: string) => `/dashboard/contacts/${id}`,
  lead: (id: string) => `/dashboard/leads/${id}`,
  posOrder: (id: string) => `/dashboard/pos?order=${id}`,
  invoice: (id: string) => `/dashboard/books/${id}`,
  calendar: () => "/dashboard/calendar",
  approvals: () => "/dashboard/approvals",
  tasks: () => "/dashboard/tasks",
};
