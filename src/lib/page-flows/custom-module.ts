/**
 * Page flow — Custom module block (Pages as an app builder).
 *
 * A custom-list block the owner explicitly bound to a custom module
 * (liveRecords / allowSubmit, set by the palette — see app-blocks.ts)
 * reads that module's records live and/or accepts a visitor
 * submission that creates a record in the module. This replaces the
 * old limit "custom-list items are block data, no live public module
 * read yet".
 *
 * Public-data safety (the whole point — custom modules are internal
 * CRM objects by default):
 *   - Org-scoped: module resolved by (org_id, slug); the org comes
 *     from the verified public page, never from the visitor.
 *   - Module must be published (status draft/archived never reads;
 *     pre-custom-apps rows without status are the legacy published
 *     modules and read as before).
 *   - Records: live environment only, never sample/test, and a
 *     record carrying a moderation status shows only when that
 *     status is approved/published/active/live/available. Pending /
 *     private / rejected / draft records never leak.
 *   - Fields: if any field is explicitly marked public
 *     (public / is_public / visibility:"public") ONLY those fields
 *     show. Otherwise safe defaults: display-ish types only, and
 *     anything that smells private (email, phone, address, cost,
 *     salary, bank, password, token, internal notes, owner/assignee,
 *     lookup/user/computed) is withheld even if the owner forgot.
 *   - Visitor submissions are forced to status "pending" (held for
 *     approval, like reviews) so a submit form can never publish
 *     itself into the live list. Contact fields submitted are
 *     write-only: the read side withholds them.
 *   - Honeypot + rate limit + idempotency claim reuse common.ts,
 *     exactly like order/reservation/enquiry.
 *
 * No new table, no migration: custom_modules / custom_records /
 * page_flow_submissions already exist.
 */
import {
  StepLog, alertOwners, claimSubmission, cleanText, consentError,
  duplicateResult, escapeHtml, finishSubmission, guardPublicSubmission,
  insertWithFallback, isValidEmail,
  type FlowEmail, type FlowOptions, type FlowResult,
  type PublicPayloadBase, type Svc,
} from "./common.ts";
import { emitFlowEvents, flowEvent, flowEmitWarning } from "./emit.ts";

export interface ModuleField {
  key: string;
  label: string;
  type: string;
  options?: string[];
  required?: boolean;
  /** Explicit public marking from the module schema, when present. */
  public?: boolean;
  /** Role-restricted in the workspace (visibleRoles / fieldVisibility):
   *  never shown on, or collected from, a public page — an explicit
   *  public marking does not override a role restriction. */
  restricted?: boolean;
}

export interface PublicModuleRecord {
  id: string;
  title: string;
  createdAt: string;
  /** Public-safe field values only, keyed by field key. */
  values: Record<string, string | number | boolean | string[]>;
}

export interface PublicModuleData {
  ok: boolean;
  module: { id: string; name: string; slug: string } | null;
  /** Fields safe to display publicly. */
  fields: ModuleField[];
  /** Fields a visitor may submit (write-only contact fields incl.). */
  formFields: ModuleField[];
  records: PublicModuleRecord[];
  warnings: string[];
  error?: string;
}

type Row = Record<string, unknown>;
const rec = (v: unknown): Row =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {};

/* ---------------- field safety (pure, unit-tested) ---------------- */

/** Key/label fragments that must never render on a public page. */
const PRIVATE_RE =
  /(e[-_ ]?mail|phone|mobile|whatsapp|contact|address|password|passwd|secret|token|api[-_ ]?key|otp|pin\b|aadhaar|aadhar|pan\b|gstin|bank|account|ifsc|salary|wage|payroll|cost|margin|profit|internal|private|confidential|owner|assignee|assigned|created[-_ ]?by|notes?\b|remark|dob|date[-_ ]?of[-_ ]?birth|age\b|gender)/i;

/** Types that can ever display publicly. Lookup/user/computed can
 *  resolve to people or derived money — never public by default. */
const DISPLAY_TYPES = new Set([
  "text", "textarea", "number", "currency", "date", "datetime",
  "select", "multi-select", "checkbox",
]);
/** Types a visitor may submit. Email/phone are write-only. */
const SUBMIT_TYPES = new Set([
  ...DISPLAY_TYPES, "email", "phone",
]);
/** System/moderation keys visitors never set or see. */
const SYSTEM_KEYS = new Set([
  "status", "is_test", "page_id", "submitted_at", "moderated_by",
  "moderated_at", "_public_submission", "source",
]);

export function normalizeModuleFields(
  raw: unknown,
  fieldVisibility?: Record<string, string[]> | null,
): ModuleField[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const fields: ModuleField[] = [];
  for (const entry of raw) {
    const o = rec(entry);
    const key = cleanText(o.key ?? o.id, 60);
    if (!key || seen.has(key) || SYSTEM_KEYS.has(key)) continue;
    seen.add(key);
    fields.push({
      key,
      label: cleanText(o.label, 80) || key.replace(/[_-]+/g, " "),
      type: cleanText(o.type, 30).toLowerCase() || "text",
      ...(Array.isArray(o.options)
        ? { options: o.options.map((x) => cleanText(x, 80)).filter(Boolean).slice(0, 50) }
        : {}),
      ...(o.required === true ? { required: true } : {}),
      ...(o.public === true || o.is_public === true ||
          o.visibility === "public"
        ? { public: true } : {}),
      ...((fieldVisibility && key in fieldVisibility &&
            (fieldVisibility[key]?.length ?? 0) < 5) ||
          (Array.isArray(o.visibleRoles) && o.visibleRoles.length < 5) ||
          (Array.isArray(o.visible_roles) && o.visible_roles.length < 5)
        ? { restricted: true } : {}),
    });
    if (fields.length >= 40) break;
  }
  return fields;
}

const isPrivateField = (f: ModuleField) =>
  PRIVATE_RE.test(f.key) || PRIVATE_RE.test(f.label);

/**
 * Fields safe to show publicly. Explicit public marking wins as an
 * allowlist (but a private-looking field stays hidden even then —
 * marking "customer_email" public is treated as a mistake, not an
 * instruction to leak). With no markings, safe defaults apply.
 */
export function publicDisplayFields(fields: ModuleField[]): ModuleField[] {
  const marked = fields.filter((f) => f.public);
  const pool = marked.length ? marked : fields;
  return pool
    .filter((f) => !f.restricted && DISPLAY_TYPES.has(f.type) && !isPrivateField(f))
    .slice(0, 12);
}

/** Fields the visitor form may collect (status/system excluded). */
export function publicFormFields(fields: ModuleField[]): ModuleField[] {
  // Restricted/internal fields are not visitor-collectable either:
  // a public form must not let a visitor set a manager-only field.
  return fields.filter((f) => !f.restricted && SUBMIT_TYPES.has(f.type)).slice(0, 20);
}

const PUBLIC_STATUSES = new Set([
  "approved", "published", "active", "live", "available", "open",
]);

/** A record may show publicly only when live, non-test, and (when it
 *  carries a moderation status) approved. */
export function isPublicRecord(row: Row): boolean {
  if (row.environment != null && row.environment !== "live") return false;
  if (row.is_sample === true) return false;
  const v = rec(row.values);
  if (v.is_test === true || v._public_submission === true &&
      cleanText(v.status, 30).toLowerCase() === "pending") return false;
  const status = cleanText(v.status, 30).toLowerCase();
  if (status && !PUBLIC_STATUSES.has(status)) return false;
  if (v.public === false || v.is_public === false) return false;
  return true;
}

function publicValue(
  field: ModuleField, raw: unknown,
): string | number | boolean | string[] | undefined {
  if (raw == null || raw === "") return undefined;
  if (field.type === "checkbox") return raw === true || raw === "true";
  if (field.type === "number" || field.type === "currency") {
    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
  }
  if (Array.isArray(raw))
    return raw.map((x) => cleanText(x, 120)).filter(Boolean).slice(0, 20);
  if (typeof raw === "object") return undefined;
  return cleanText(raw, field.type === "textarea" ? 2000 : 300);
}

export function toPublicRecord(
  row: Row, displayFields: ModuleField[],
): PublicModuleRecord {
  const v = rec(row.values);
  const values: PublicModuleRecord["values"] = {};
  for (const f of displayFields) {
    const value = publicValue(f, v[f.key]);
    if (value !== undefined) values[f.key] = value;
  }
  return {
    id: String(row.id),
    title: cleanText(row.title, 200) || "Untitled",
    createdAt: cleanText(row.created_at, 40),
    values,
  };
}

/* ---------------- module resolution ---------------- */

async function loadModule(
  svc: Svc, orgId: string, slug: string,
): Promise<{ row: Row; fields: ModuleField[] } | null> {
  const cleanSlug = cleanText(slug, 60).toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,49}$/.test(cleanSlug)) return null;
  const full = await svc.from("custom_modules")
    .select("id, name, slug, fields, status, config")
    .eq("org_id", orgId).eq("slug", cleanSlug).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  const row = (full.data ?? (await svc.from("custom_modules")
    .select("id, name, slug, fields")
    .eq("org_id", orgId).eq("slug", cleanSlug).maybeSingle()
    .then((r) => r, () => ({ data: null }))).data) as Row | null;
  if (!row) return null;
  // Draft/archived modules are not public. Missing status = legacy
  // module from before the lifecycle column (published by default).
  if (row.status != null && row.status !== "published") return null;
  const config = rec(row.config);
  const fieldVisibility = rec(config.fieldVisibility) as
    Record<string, string[]>;
  return { row, fields: normalizeModuleFields(
    row.fields,
    Object.keys(fieldVisibility).length ? fieldVisibility : null) };
}

/** Every published module of the workspace (palette picker source). */
export async function listPublicModules(
  svc: Svc, orgId: string,
): Promise<{ name: string; slug: string }[]> {
  const full = await svc.from("custom_modules")
    .select("name, slug, status").eq("org_id", orgId)
    .order("name", { ascending: true }).limit(100)
    .then((r) => r, () => ({ data: null }));
  const rows = (full.data ?? (await svc.from("custom_modules")
    .select("name, slug").eq("org_id", orgId)
    .order("name", { ascending: true }).limit(100)
    .then((r) => r, () => ({ data: null }))).data ?? []) as Row[];
  return rows
    .filter((r) => r.status == null || r.status === "published")
    .map((r) => ({ name: cleanText(r.name, 80), slug: cleanText(r.slug, 60) }))
    .filter((m) => m.name && m.slug);
}

/**
 * Live public read for a bound custom-list block. `block` is the
 * stored block: the read happens ONLY when the owner opted in
 * (liveRecords) and named a module — anything else returns ok with
 * no module so the renderer keeps its static fallback.
 */
export async function loadPublicModule(
  svc: Svc, orgId: string,
  block: Record<string, unknown>,
  opts: { limit?: number } = {},
): Promise<PublicModuleData> {
  const empty: PublicModuleData = {
    ok: true, module: null, fields: [], formFields: [],
    records: [], warnings: [],
  };
  if (block?.type !== "custom-list") return empty;
  const slug = cleanText(block.moduleSlug, 60);
  if (!slug || (block.liveRecords !== true && block.allowSubmit !== true))
    return empty;
  const loaded = await loadModule(svc, orgId, slug);
  if (!loaded)
    return { ...empty, warnings: [
      `Custom module "${slug}" is missing, draft or archived — nothing public to show.`] };
  const { row, fields } = loaded;
  const display = publicDisplayFields(fields);
  const formFields = block.allowSubmit === true ? publicFormFields(fields) : [];
  const base: PublicModuleData = {
    ok: true,
    module: { id: String(row.id), name: cleanText(row.name, 80), slug },
    fields: display, formFields, records: [], warnings: [],
  };
  if (block.liveRecords !== true) return base;
  const limit = Math.max(1, Math.min(100, Math.floor(opts.limit ?? 50)));
  const full = await svc.from("custom_records")
    .select("id, title, values, created_at, environment, is_sample")
    .eq("org_id", orgId).eq("module_id", String(row.id))
    .eq("environment", "live").eq("is_sample", false)
    .order("created_at", { ascending: false }).limit(limit * 4)
    .then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
  let rows = full.data as Row[] | null;
  if (!rows) {
    const basic = await svc.from("custom_records")
      .select("id, title, values, created_at")
      .eq("org_id", orgId).eq("module_id", String(row.id))
      .order("created_at", { ascending: false }).limit(limit * 2)
      .then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
    if (!basic.data)
      return { ...base, ok: false,
        error: "Live records could not be loaded right now.",
        warnings: ["custom_records read failed; showing the empty state, not stale copy."] };
    rows = basic.data as Row[];
  }
  base.records = rows.filter(isPublicRecord)
    .slice(0, limit).map((r) => toPublicRecord(r, display));
  return base;
}

/* ---------------- visitor submission ---------------- */

export interface CustomRecordPayload extends PublicPayloadBase {
  moduleSlug: string;
  /** Field values keyed by module field key (untrusted). */
  values: Record<string, unknown>;
  /** Optional explicit title; else derived from the first text field. */
  title?: string;
}

export interface CustomRecordData {
  recordId: string;
  moduleId: string;
  moduleSlug: string;
  status: "pending";
}

/** Validate + coerce visitor values against the module schema.
 *  Unknown keys are dropped (never stored), system keys refused. */
export function validateCustomRecordValues(
  fields: ModuleField[], input: Record<string, unknown>,
): { values: Record<string, unknown>; errors: Record<string, string> } {
  const values: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const f of publicFormFields(fields)) {
    const raw = input?.[f.key];
    const blank = raw == null || raw === "" ||
      (Array.isArray(raw) && raw.length === 0);
    if (blank) {
      if (f.required)
        errors[f.key] = f.type === "checkbox"
          ? `${f.label} must be ticked.` : `${f.label} is required.`;
      continue;
    }
    switch (f.type) {
      case "checkbox":
        values[f.key] = raw === true || raw === "on" || raw === "true";
        if (f.required && values[f.key] !== true)
          errors[f.key] = `${f.label} must be ticked.`;
        break;
      case "number":
      case "currency": {
        const n = Number(raw);
        if (!Number.isFinite(n) || Math.abs(n) > 1e12)
          errors[f.key] = `${f.label} must be a number.`;
        else values[f.key] = n;
        break;
      }
      case "email": {
        const email = cleanText(raw, 254).toLowerCase();
        if (!isValidEmail(email)) errors[f.key] = "That email does not look valid.";
        else values[f.key] = email;
        break;
      }
      case "phone": {
        const digits = cleanText(raw, 20).replace(/[^\d+]/g, "");
        if (digits.replace(/\D/g, "").length < 7)
          errors[f.key] = "That phone number does not look valid.";
        else values[f.key] = digits;
        break;
      }
      case "date":
      case "datetime": {
        const v = cleanText(raw, 40);
        if (Number.isNaN(Date.parse(v)))
          errors[f.key] = `${f.label} must be a valid date.`;
        else values[f.key] = v;
        break;
      }
      case "select": {
        const v = cleanText(raw, 120);
        if (f.options?.length && !f.options.includes(v))
          errors[f.key] = `Please choose a valid ${f.label}.`;
        else values[f.key] = v;
        break;
      }
      case "multi-select": {
        const list = (Array.isArray(raw) ? raw : [raw])
          .map((x) => cleanText(x, 120)).filter(Boolean);
        if (f.options?.length && list.some((v) => !f.options!.includes(v)))
          errors[f.key] = `Please choose valid ${f.label} options.`;
        else values[f.key] = list.slice(0, 20);
        break;
      }
      default:
        values[f.key] = cleanText(raw, f.type === "textarea" ? 2000 : 300);
    }
  }
  return { values, errors };
}

export async function submitCustomRecord(
  svc: Svc, orgId: string, payload: CustomRecordPayload,
  options?: FlowOptions,
): Promise<FlowResult<CustomRecordData>> {
  const log = new StepLog();
  const emails: FlowEmail[] = [];
  const ids: Record<string, string | null> = {
    record_id: null, module_id: null,
  };
  const links: Record<string, string | null> = {};
  const fail = async (
    code: string, message: string,
    fields?: Record<string, string>, submissionId?: string | null,
  ): Promise<FlowResult<CustomRecordData>> => {
    await finishSubmission(svc, submissionId ?? null, {
      status: "failed", ids, links, steps: log.steps, emails, error: message,
    });
    return { ok: false, submissionId: submissionId ?? null, ids, links,
      emails, steps: log.steps,
      error: { code, message, ...(fields ? { fields } : {}) } };
  };

  const guard = await guardPublicSubmission(svc, {
    orgId, flow: "custom-record", pageId: payload.pageId,
    honeypot: payload.honeypot, startedAt: payload.startedAt,
    rateLimit: options?.rateLimit,
  });
  if (guard.bot)
    return { ok: false, bot: true, submissionId: null, ids, links, emails,
      steps: log.steps,
      error: { code: "rejected", message: "Submission rejected." } };
  if (guard.rateLimited)
    return fail("rate",
      "You've sent a few entries already — please wait a little while, or contact us directly.");
  const consent = consentError(payload, options);
  if (consent) return fail("consent", consent, { consent });

  const loaded = await loadModule(svc, orgId, payload.moduleSlug);
  if (!loaded)
    return fail("unavailable",
      "This section is not available right now — please contact us directly.");
  const { row: mod, fields } = loaded;
  ids.module_id = String(mod.id);
  links.module = `/dashboard/modules/${cleanText(mod.slug, 60)}`;

  const { values, errors } =
    validateCustomRecordValues(fields, payload.values ?? {});
  if (Object.keys(errors).length)
    return fail("validation", "Please check the highlighted fields.", errors);
  if (!Object.keys(values).length)
    return fail("validation", "Please fill in at least one field.",
      { values: "Nothing was filled in." });

  const claim = await claimSubmission(svc, {
    orgId, flow: "custom-record", pageId: payload.pageId,
    idempotencyKey: payload.idempotencyKey,
    payloadSummary: {
      ...(payload.isTest ? { is_test: true } : {}),
      module_slug: cleanText(mod.slug, 60),
      field_keys: Object.keys(values),
      consent: payload.consent ?? null,
    },
  });
  if (claim.duplicate) return duplicateResult<CustomRecordData>(claim);
  if (claim.tableMissing)
    log.skip("submission_record",
      "page_flow_submissions not migrated yet; hard idempotency unavailable (20261219200000).");
  else log.ok("submission_record", "Idempotency key claimed.");

  const firstText = publicFormFields(fields)
    .find((f) => ["text", "textarea"].includes(f.type) &&
      typeof values[f.key] === "string" && values[f.key]);
  const title = (cleanText(payload.title, 200) ||
    (firstText ? cleanText(values[firstText.key], 200) : "") ||
    `Website entry — ${cleanText(mod.name, 80)}`).slice(0, 200);
  const isTest = payload.isTest === true;
  const recordValues: Record<string, unknown> = {
    ...values,
    // Held for approval: never self-publishes into the live list.
    status: "pending",
    _public_submission: true,
    source: "website",
    is_test: isTest,
    page_id: payload.pageId ?? null,
    submitted_at: new Date().toISOString(),
  };
  const inserted = await insertWithFallback(svc, "custom_records", [
    { org_id: orgId, module_id: String(mod.id), title,
      values: recordValues, environment: isTest ? "test" : "live" },
    { org_id: orgId, module_id: String(mod.id), title,
      values: recordValues },
  ]);
  if (!inserted.data) {
    log.fail("record_create", inserted.error?.message ?? "insert failed");
    return fail("unavailable",
      "Your entry could not be saved — please try again in a moment.",
      undefined, claim.submissionId);
  }
  const recordId = String(inserted.data.id);
  ids.record_id = recordId;
  log.ok("record_create",
    `Record created in ${cleanText(mod.name, 80)} (pending approval).`);

  const emitOutcome = await emitFlowEvents(svc, orgId, isTest, [
    flowEvent("custom_record.created", "custom_record", recordId, {
      flow: "custom-module",
      module_slug: cleanText(mod.slug, 60),
      module_name: cleanText(mod.name, 80),
      title, status: "pending",
    }),
  ]);
  if (flowEmitWarning(emitOutcome)) log.fail("events", flowEmitWarning(emitOutcome)!);
  else log.ok("events", "custom_record.created emitted for Automation/webhooks.");

  await alertOwners(svc, orgId, log, emails, {
    kind: "custom_record_alert",
    subject: `New ${cleanText(mod.name, 80)} entry awaiting approval`,
    bodyHtml:
      `<p>A visitor submitted a new <strong>${escapeHtml(cleanText(mod.name, 80))}</strong> ` +
      `entry from your website:</p><p><strong>${escapeHtml(title)}</strong></p>` +
      `<p>It is held as <strong>pending</strong> and will not show on the ` +
      `website until you approve it in Custom modules.</p>`,
    notifyTitle: `New ${cleanText(mod.name, 80)} entry to approve`,
    notifyBody: title,
    link: links.module!,
    relatedType: "custom_record", relatedId: recordId,
    pageId: payload.pageId,
  });

  await finishSubmission(svc, claim.submissionId, {
    status: log.hasFailures ? "partial" : "completed",
    ids, links, steps: log.steps, emails,
  });
  return {
    ok: true, submissionId: claim.submissionId, ids, links, emails,
    steps: log.steps,
    data: { recordId, moduleId: String(mod.id),
      moduleSlug: cleanText(mod.slug, 60), status: "pending" },
  };
}
