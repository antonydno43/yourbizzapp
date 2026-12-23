/**
 * Phase 2 CRM depth — pure logic (no I/O, unit-testable):
 * field-level permissions catalog/resolution, duplicate grouping,
 * merge field-fill planning, assignment-rule choice, lead-scoring
 * configuration. Server enforcement lives in crm-permissions.ts /
 * crm-merge.ts / dashboard actions; this file only decides.
 */

export type CrmEntity = "leads" | "contacts" | "accounts" | "deals";
export type FieldAccess = "edit" | "readonly" | "hidden";
export type CrmRole = "owner" | "admin" | "manager" | "rep" | "viewer";

export interface CrmFieldDef {
  key: string;
  label: string;
}

/**
 * Fields an owner/admin may hide or lock per role. Identity fields
 * (names, deal title, account name) are deliberately NOT hideable —
 * a record you cannot identify is useless and breaks every list.
 */
export const CRM_FIELD_CATALOG: Record<CrmEntity, CrmFieldDef[]> = {
  leads: [
    { key: "email", label: "Email" },
    { key: "phone", label: "Phone" },
    { key: "company", label: "Company" },
    { key: "source", label: "Source" },
    { key: "status", label: "Status" },
    { key: "score", label: "Score / rating" },
    { key: "territory", label: "Territory" },
  ],
  contacts: [
    { key: "email", label: "Email" },
    { key: "phone", label: "Phone" },
    { key: "title", label: "Job title" },
    { key: "lifecycle_stage", label: "Lifecycle stage" },
    { key: "account_id", label: "Account link" },
  ],
  accounts: [
    { key: "phone", label: "Phone" },
    { key: "website", label: "Website" },
    { key: "industry", label: "Industry" },
    { key: "type", label: "Type" },
    { key: "billing_city", label: "Billing city" },
    { key: "billing_country", label: "Billing country" },
    { key: "territory", label: "Territory" },
  ],
  deals: [
    { key: "amount_paise", label: "Amount" },
    { key: "probability", label: "Probability" },
    { key: "expected_close_date", label: "Expected close date" },
    { key: "stage", label: "Stage" },
    { key: "forecast_category", label: "Forecast category" },
    { key: "territory", label: "Territory" },
  ],
};

/** Roles field rules may target. Owner/admin always keep full access
 *  so a workspace can never lock its own administrators out. */
export const FIELD_RULE_ROLES: CrmRole[] = ["manager", "rep", "viewer"];

export interface FieldPermissionRow {
  entity: string;
  field: string;
  role: string;
  access: string;
}

export function isCatalogField(entity: CrmEntity, field: string): boolean {
  return CRM_FIELD_CATALOG[entity].some((f) => f.key === field);
}

/**
 * Resolve access for one role+entity. Unknown rows are ignored;
 * owner/admin bypass; viewer defaults to readonly on everything
 * (viewers already cannot write anywhere).
 */
export function resolveFieldAccess(
  rows: FieldPermissionRow[],
  entity: CrmEntity,
  role: string
): Map<string, FieldAccess> {
  const out = new Map<string, FieldAccess>();
  for (const def of CRM_FIELD_CATALOG[entity]) {
    out.set(def.key, role === "viewer" ? "readonly" : "edit");
  }
  if (role === "owner" || role === "admin") return out;
  for (const row of rows) {
    if (row.entity !== entity || row.role !== role) continue;
    if (!isCatalogField(entity, row.field)) continue;
    if (row.access === "hidden" || row.access === "readonly" || row.access === "edit") {
      out.set(row.field, row.access);
    }
  }
  return out;
}

export function hiddenFields(access: Map<string, FieldAccess>): Set<string> {
  return new Set([...access.entries()].filter(([, a]) => a === "hidden").map(([k]) => k));
}

export function lockedFields(access: Map<string, FieldAccess>): Set<string> {
  // Hidden implies not editable; readonly implies visible but locked.
  return new Set(
    [...access.entries()].filter(([, a]) => a !== "edit").map(([k]) => k)
  );
}

/**
 * Column list for a PostgREST select with hidden columns REMOVED, so
 * hidden values never leave the database for this role (server-side
 * query enforcement, not just render masking). `always` columns
 * (id, created_at, names…) are kept.
 */
export function visibleColumns(
  wanted: string[],
  hidden: Set<string>
): string[] {
  return wanted.filter((c) => !hidden.has(c));
}

/** Null out hidden keys on a fetched row (defence in depth for
 *  select("*") detail pages and joined rows). */
export function stripHiddenFields<T extends Record<string, unknown>>(
  row: T,
  hidden: Set<string>
): T {
  if (hidden.size === 0) return row;
  const copy: Record<string, unknown> = { ...row };
  for (const key of hidden) {
    if (key in copy) copy[key] = null;
    // score/rating travel together on leads.
    if (key === "score" && "rating" in copy) copy.rating = null;
  }
  return copy as T;
}

/**
 * Guard an update payload: returns the first locked field whose
 * submitted value differs from the stored value, or null when the
 * edit is allowed. Resubmitting the unchanged value (a form that
 * still renders the field) is allowed so readonly never breaks
 * unrelated edits; changing or clearing a locked field is refused.
 */
export function lockedFieldViolation(
  payload: Record<string, unknown>,
  current: Record<string, unknown> | null,
  locked: Set<string>
): string | null {
  for (const field of locked) {
    if (!(field in payload)) continue;
    const next = payload[field] ?? null;
    const prev = current?.[field] ?? null;
    if (String(next ?? "") !== String(prev ?? "")) return field;
  }
  return null;
}

/** Drop locked keys from a payload (bulk edits: skip, don't fail all). */
export function withoutLockedFields(
  payload: Record<string, unknown>,
  locked: Set<string>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (!locked.has(k)) out[k] = v;
  }
  return out;
}

/* ---------------- duplicate detection ---------------- */

export interface DedupeRecord {
  id: string;
  created_at?: string | null;
  email?: string | null;
  phone?: string | null;
  /** Display name (person or account). */
  name?: string | null;
  company?: string | null;
  website?: string | null;
}

export function normalizeEmail(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

/** Last 10 digits — matches Indian numbers with/without +91 / 0. */
export function normalizePhone(phone: string | null | undefined): string {
  const digits = (phone ?? "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

export function normalizeNameKey(name: string | null | undefined): string {
  return (name ?? "")
    .toLowerCase()
    .replace(/\b(pvt|private|ltd|limited|llp|inc|co|company|the)\b/g, " ")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeWebsiteKey(website: string | null | undefined): string {
  return (website ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/.*$/, "");
}

export interface DuplicateGroup<T extends DedupeRecord> {
  /** Why these records matched, e.g. "same email". */
  reason: string;
  records: T[];
}

/**
 * Group likely duplicates: same email, else same phone, else same
 * normalised name (+company/website when present). A record joins
 * at most one group (strongest signal wins). Groups of <2 dropped.
 * Records keep input order — callers pass oldest-first so records[0]
 * is the natural survivor.
 */
export function findDuplicateGroups<T extends DedupeRecord>(
  records: T[]
): DuplicateGroup<T>[] {
  const claimed = new Set<string>();
  const groups: DuplicateGroup<T>[] = [];
  const passes: { reason: string; key: (r: T) => string }[] = [
    { reason: "same email", key: (r) => normalizeEmail(r.email) },
    {
      reason: "same phone",
      key: (r) => {
        const p = normalizePhone(r.phone);
        return p.length >= 10 ? p : "";
      },
    },
    {
      reason: "same name & company",
      key: (r) => {
        const n = normalizeNameKey(r.name);
        const c = normalizeNameKey(r.company) || normalizeWebsiteKey(r.website);
        return n && c ? `${n}|${c}` : "";
      },
    },
    {
      reason: "same name & website",
      key: (r) => {
        const n = normalizeNameKey(r.name);
        const w = normalizeWebsiteKey(r.website);
        return n && w ? `${n}|${w}` : "";
      },
    },
  ];
  for (const pass of passes) {
    const byKey = new Map<string, T[]>();
    for (const r of records) {
      if (claimed.has(r.id)) continue;
      const k = pass.key(r);
      if (!k) continue;
      const list = byKey.get(k) ?? [];
      list.push(r);
      byKey.set(k, list);
    }
    for (const list of byKey.values()) {
      if (list.length < 2) continue;
      for (const r of list) claimed.add(r.id);
      groups.push({ reason: pass.reason, records: list });
    }
  }
  return groups;
}

/**
 * Fields to copy onto the survivor: only blanks on the survivor,
 * filled from the first duplicate that has a value. custom_values
 * merge key-wise with the survivor winning. Never overwrites.
 */
export function planMergeFill(
  survivor: Record<string, unknown>,
  duplicates: Record<string, unknown>[],
  fillableFields: string[]
): Record<string, unknown> {
  const fill: Record<string, unknown> = {};
  const blank = (v: unknown) =>
    v === null || v === undefined || (typeof v === "string" && v.trim() === "");
  for (const field of fillableFields) {
    if (!blank(survivor[field])) continue;
    for (const dupe of duplicates) {
      if (!blank(dupe[field])) {
        fill[field] = dupe[field];
        break;
      }
    }
  }
  const survivorCustom =
    survivor.custom_values && typeof survivor.custom_values === "object"
      ? (survivor.custom_values as Record<string, unknown>)
      : {};
  const mergedCustom: Record<string, unknown> = {};
  for (const dupe of [...duplicates].reverse()) {
    if (dupe.custom_values && typeof dupe.custom_values === "object") {
      Object.assign(mergedCustom, dupe.custom_values as Record<string, unknown>);
    }
  }
  Object.assign(mergedCustom, survivorCustom);
  if (JSON.stringify(mergedCustom) !== JSON.stringify(survivorCustom)) {
    fill.custom_values = mergedCustom;
  }
  return fill;
}

/* ---------------- assignment rules ---------------- */

export interface AssignmentRule {
  id: string;
  source: string;
  assignee_id: string;
  territory?: string | null;
  min_score?: number | null;
  last_assigned_at?: string | null;
  active?: boolean;
}

export interface AssignmentLead {
  source: string;
  territory?: string | null;
  score?: number | null;
}

/**
 * Pick the winning rule: a rule matches when source is the lead's
 * source or "any", territory is unset/"any" or equals the lead's
 * (case-insensitive), and min_score is unset or <= lead score.
 * More specific rules win (exact source > any, territory set > unset,
 * higher min_score > lower); ties break round-robin by
 * least-recently-assigned. Returns null when nothing matches.
 */
export function chooseAssignmentRule(
  rules: AssignmentRule[],
  lead: AssignmentLead
): AssignmentRule | null {
  const leadTerritory = (lead.territory ?? "").trim().toLowerCase();
  const matching = rules.filter((r) => {
    if (r.active === false) return false;
    if (r.source !== "any" && r.source !== lead.source) return false;
    const t = (r.territory ?? "").trim().toLowerCase();
    if (t && t !== "any" && t !== leadTerritory) return false;
    if (r.min_score !== null && r.min_score !== undefined) {
      if ((lead.score ?? 0) < r.min_score) return false;
    }
    return true;
  });
  if (matching.length === 0) return null;
  const specificity = (r: AssignmentRule) =>
    (r.source !== "any" ? 4 : 0) +
    ((r.territory ?? "").trim() ? 2 : 0) +
    (r.min_score !== null && r.min_score !== undefined ? 1 : 0);
  matching.sort((a, b) => {
    const spec = specificity(b) - specificity(a);
    if (spec !== 0) return spec;
    const minScore = (b.min_score ?? -1) - (a.min_score ?? -1);
    if (minScore !== 0) return minScore;
    const at = a.last_assigned_at ? Date.parse(a.last_assigned_at) : 0;
    const bt = b.last_assigned_at ? Date.parse(b.last_assigned_at) : 0;
    return at - bt;
  });
  return matching[0];
}

/* ---------------- lead scoring configuration ---------------- */

export interface ScoringWeights {
  sourcePoints: Record<string, number>;
  qualifiedPoints: number;
  contactedPoints: number;
  hotThreshold: number;
  warmThreshold: number;
}

export const DEFAULT_SCORING_WEIGHTS: ScoringWeights = {
  sourcePoints: {
    referral: 25, event: 20, website: 15, social: 12,
    advertisement: 10, cold_call: 5, other: 8,
  },
  qualifiedPoints: 20,
  contactedPoints: 10,
  hotThreshold: 70,
  warmThreshold: 40,
};

const clampInt = (v: unknown, min: number, max: number, fallback: number) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/** Merge a stored (possibly partial/hostile) config over defaults. */
export function normalizeScoringWeights(raw: unknown): ScoringWeights {
  const cfg = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rawSources =
    cfg.sourcePoints && typeof cfg.sourcePoints === "object"
      ? (cfg.sourcePoints as Record<string, unknown>)
      : {};
  const sourcePoints: Record<string, number> = {};
  for (const [source, def] of Object.entries(DEFAULT_SCORING_WEIGHTS.sourcePoints)) {
    sourcePoints[source] = clampInt(rawSources[source], 0, 60, def);
  }
  const hot = clampInt(cfg.hotThreshold, 1, 100, DEFAULT_SCORING_WEIGHTS.hotThreshold);
  const warm = Math.min(
    hot - 1,
    clampInt(cfg.warmThreshold, 0, 99, DEFAULT_SCORING_WEIGHTS.warmThreshold)
  );
  return {
    sourcePoints,
    qualifiedPoints: clampInt(cfg.qualifiedPoints, 0, 60, DEFAULT_SCORING_WEIGHTS.qualifiedPoints),
    contactedPoints: clampInt(cfg.contactedPoints, 0, 60, DEFAULT_SCORING_WEIGHTS.contactedPoints),
    hotThreshold: hot,
    warmThreshold: Math.max(0, warm),
  };
}
