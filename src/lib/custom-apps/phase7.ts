/**
 * Custom apps Phase 7 — pure depth layer (no DB, no eval).
 *
 * File-field rules, many-to-many link shaping, report/chart
 * aggregation, record/schema approval decisions, schema-version
 * snapshots and sample-isolation verification. The DB shell is
 * ./service.ts; plan.ts owns schema validation and calls into the
 * validators here so there is one definition of each rule.
 */
import type { AppField, RecordLike } from "./plan.ts";
import { isLiveRecord } from "./plan.ts";

/* ---------------- file fields (real storage) ---------------- */

/** Extensions a file field may accept. Executables/scripts never. */
export const FILE_EXTENSIONS = [
  "pdf", "png", "jpg", "jpeg", "gif", "webp", "svg",
  "doc", "docx", "xls", "xlsx", "csv", "txt", "md",
  "ppt", "pptx", "zip", "mp3", "mp4", "wav",
] as const;

export const MAX_FILE_MB = 25;

export const fileExtension = (name: string): string =>
  (name.toLowerCase().match(/\.([a-z0-9]{1,10})$/)?.[1] ?? "");

/** Validate an upload against a file field's accept/size rules. */
export function validateFileUpload(
  field: Pick<AppField, "label" | "fileAccept" | "fileMaxMb">,
  file: { name: string; size: number },
): string | null {
  const ext = fileExtension(file.name);
  if (!(FILE_EXTENSIONS as readonly string[]).includes(ext))
    return `“${field.label}”: .${ext || "?"} files are not allowed (allowed: ${FILE_EXTENSIONS.join(", ")}).`;
  const accept = (field.fileAccept ?? []).map((a) =>
    a.toLowerCase().replace(/^\./, ""));
  if (accept.length && !accept.includes(ext))
    return `“${field.label}” accepts only: ${accept.join(", ")}.`;
  const maxMb = Math.min(field.fileMaxMb ?? 10, MAX_FILE_MB);
  if (!Number.isFinite(file.size) || file.size <= 0)
    return `“${field.label}”: the file is empty.`;
  if (file.size > maxMb * 1024 * 1024)
    return `“${field.label}” must be at most ${maxMb} MB.`;
  return null;
}

/**
 * Stored file value = private-bucket path
 * "<org_id>/custom/<module_id>/<uuid>-<safe name>". A value that is
 * not exactly that shape (or belongs to another workspace) is not a
 * file this record may claim — crafted paths never validate.
 */
export function isCustomFilePath(
  value: unknown, orgId?: string,
): value is string {
  if (typeof value !== "string" || value.length > 500) return false;
  if (value.includes("..") || value.startsWith("/") || value.includes("\\"))
    return false;
  const m = value.match(
    /^([0-9a-f-]{36})\/custom\/([0-9a-f-]{36})\/([A-Za-z0-9][A-Za-z0-9._-]{0,180})$/i);
  if (!m) return false;
  if (orgId && m[1].toLowerCase() !== orgId.toLowerCase()) return false;
  return (FILE_EXTENSIONS as readonly string[])
    .includes(fileExtension(m[3]));
}

export const customFileName = (path: string): string =>
  path.split("/").pop()?.replace(/^[0-9a-f-]{36}-/i, "") ?? path;

/* ---------------- many-to-many links ---------------- */

export interface RecordLink {
  field_key: string;
  target_record_id: string;
  target_module_id?: string | null;
  environment?: string | null;
}

/** Junction rows for a record's many-to-many values (deduped). */
export function linksForRecord(
  fields: AppField[], values: Record<string, unknown>,
): { field_key: string; target_record_id: string }[] {
  const out: { field_key: string; target_record_id: string }[] = [];
  for (const f of fields) {
    if (f.type !== "many-to-many") continue;
    const raw = values[f.key];
    const ids = Array.isArray(raw) ? raw.map(String) : [];
    for (const id of [...new Set(ids)].slice(0, 100))
      if (/^[A-Za-z0-9_-]{1,64}$/.test(id))
        out.push({ field_key: f.key, target_record_id: id });
  }
  return out;
}

/** Reverse view: which records link TO this record, grouped by field. */
export function reverseLinks<T extends { id: string }>(
  recordId: string,
  links: (RecordLink & { record_id: string })[],
  recordsById: Map<string, T>,
): { field_key: string; records: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const link of links) {
    if (link.target_record_id !== recordId) continue;
    const rec = recordsById.get(link.record_id);
    if (!rec) continue;
    const list = groups.get(link.field_key) ?? [];
    if (!list.some((r) => r.id === rec.id)) list.push(rec);
    groups.set(link.field_key, list);
  }
  return [...groups.entries()].map(([field_key, records]) =>
    ({ field_key, records }));
}

/* ---------------- reports / charts ---------------- */

export interface ReportSpec {
  id: string;
  title: string;
  kind: "count" | "group_by" | "sum" | "avg" | "min" | "max" | "monthly";
  /** Field grouped by (group_by/sum/avg/min/max) or summed. */
  groupField?: string;
  /** Numeric field aggregated for sum/avg/min/max. */
  valueField?: string;
  chart?: "bar" | "line" | "pie" | "number";
}

export interface ReportResult {
  spec: ReportSpec;
  total: number;
  value: number;
  series: { key: string; value: number; share: number }[];
}

const numOf = (v: unknown): number | null => {
  const n = typeof v === "number" ? v
    : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/**
 * Aggregate LIVE records only (samples/test excluded defensively,
 * exactly like moduleAnalytics). Series shares sum to ~1 for
 * pie/bar rendering; monthly buckets by created_at (YYYY-MM).
 */
export function buildReport(
  spec: ReportSpec, records: RecordLike[],
): ReportResult {
  const live = records.filter(isLiveRecord);
  const finish = (
    buckets: Map<string, number[]>, sortByValue = true,
  ): ReportResult => {
    const series = [...buckets.entries()].map(([key, nums]) => {
      let value: number;
      if (spec.kind === "avg")
        value = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
      else if (spec.kind === "min") value = nums.length ? Math.min(...nums) : 0;
      else if (spec.kind === "max") value = nums.length ? Math.max(...nums) : 0;
      else value = nums.reduce((a, b) => a + b, 0);
      return { key, value: Math.round(value * 100) / 100, share: 0 };
    });
    if (sortByValue)
      series.sort((a, b) => b.value - a.value || a.key.localeCompare(b.key));
    else series.sort((a, b) => a.key.localeCompare(b.key));
    const totalValue = series.reduce((s, x) => s + x.value, 0);
    for (const s of series)
      s.share = totalValue > 0 ? s.value / totalValue : 0;
    return {
      spec, total: live.length,
      value: spec.kind === "count" || spec.kind === "monthly"
        ? live.length : Math.round(totalValue * 100) / 100,
      series: series.slice(0, 50),
    };
  };

  if (spec.kind === "count")
    return { spec, total: live.length, value: live.length, series: [] };
  if (spec.kind === "monthly") {
    const buckets = new Map<string, number[]>();
    for (const r of live) {
      const month = typeof r.created_at === "string"
        ? r.created_at.slice(0, 7) : "";
      if (!/^\d{4}-\d{2}$/.test(month)) continue;
      buckets.set(month, [...(buckets.get(month) ?? []), 1]);
    }
    return finish(buckets, false);
  }
  const buckets = new Map<string, number[]>();
  for (const r of live) {
    const rawGroup = spec.groupField ? r.values?.[spec.groupField] : undefined;
    const groups = Array.isArray(rawGroup)
      ? rawGroup.map(String) : [String(rawGroup ?? "").trim() || "—"];
    for (const group of groups) {
      const list = buckets.get(group) ?? [];
      if (spec.kind === "group_by") list.push(1);
      else {
        const n = spec.valueField ? numOf(r.values?.[spec.valueField]) : null;
        if (n !== null) list.push(n);
      }
      buckets.set(group, list);
    }
  }
  return finish(buckets);
}

export function validateReportSpec(
  spec: ReportSpec, fields: AppField[],
): string[] {
  const errors: string[] = [];
  if (!spec.id || !/^[a-z][a-z0-9_-]{0,49}$/.test(spec.id))
    errors.push(`Report id “${spec.id}” is not valid.`);
  if (!spec.title?.trim() || spec.title.length > 80)
    errors.push("Report needs a title of at most 80 characters.");
  if (!["count", "group_by", "sum", "avg", "min", "max", "monthly"]
      .includes(spec.kind))
    errors.push(`Report “${spec.title}”: unknown kind “${spec.kind}”.`);
  const byKey = new Map(fields.map((f) => [f.key, f]));
  if (["group_by", "sum", "avg", "min", "max"].includes(spec.kind)) {
    if (!spec.groupField || !byKey.has(spec.groupField))
      errors.push(`Report “${spec.title}” groups by unknown field “${spec.groupField}”.`);
  }
  if (["sum", "avg", "min", "max"].includes(spec.kind)) {
    const f = spec.valueField ? byKey.get(spec.valueField) : undefined;
    if (!f) errors.push(`Report “${spec.title}” aggregates unknown field “${spec.valueField}”.`);
    else if (!["number", "currency", "computed"].includes(f.type))
      errors.push(`Report “${spec.title}” field “${f.label}” is ${f.type}, not numeric.`);
  }
  if (spec.chart && !["bar", "line", "pie", "number"].includes(spec.chart))
    errors.push(`Report “${spec.title}”: unknown chart “${spec.chart}”.`);
  return errors;
}

/** Sensible default reports when the schema defines none. */
export function defaultReports(
  moduleName: string, fields: AppField[],
): ReportSpec[] {
  const reports: ReportSpec[] = [
    { id: "total", title: `Total ${moduleName}`, kind: "count", chart: "number" },
    { id: "monthly", title: `${moduleName} per month`, kind: "monthly", chart: "line" },
  ];
  const group = fields.find((f) =>
    ["select", "multi-select", "checkbox"].includes(f.type));
  const money = fields.find((f) =>
    ["currency", "number", "computed"].includes(f.type));
  if (group)
    reports.push({
      id: `by_${group.key}`, title: `${moduleName} by ${group.label}`,
      kind: "group_by", groupField: group.key, chart: "bar",
    });
  if (group && money)
    reports.push({
      id: `sum_${money.key}_by_${group.key}`,
      title: `Total ${money.label} by ${group.label}`,
      kind: "sum", groupField: group.key, valueField: money.key,
      chart: "pie",
    });
  return reports;
}

export function reportToCsv(result: ReportResult): string {
  const esc = (v: string | number) =>
    /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
  const lines = [["group", "value", "share"],
    ...result.series.map((s) => [s.key, s.value, s.share.toFixed(4)])];
  return lines.map((l) => l.map(esc).join(",")).join("\n");
}

/* ---------------- approvals (records + schema changes) ---------------- */

export interface ApprovalConfig {
  enabled: boolean;
  /** Roles that may decide; empty = owner/admin/manager. */
  approverRoles?: string[];
  /** Select field whose value tracks approval state, if any. */
  statusField?: string;
  pendingValue?: string;
  approvedValue?: string;
  rejectedValue?: string;
  /** Ask for approval on create, on update, or both. */
  on?: "create" | "update" | "both";
}

export const approverRolesOf = (cfg?: ApprovalConfig | null): string[] =>
  cfg?.approverRoles?.length
    ? cfg.approverRoles : ["owner", "admin", "manager"];

export function canDecideApproval(
  cfg: ApprovalConfig | null | undefined, role: string,
  requestedBy?: string | null, userId?: string,
): boolean {
  if (role === "owner" || role === "admin") return true;
  // Nobody approves their own request (owner/admin exempt: a solo
  // workspace must not deadlock).
  if (requestedBy && userId && requestedBy === userId) return false;
  return approverRolesOf(cfg).includes(role);
}

/** Should this save open an approval request? Live records only. */
export function approvalNeeded(
  cfg: ApprovalConfig | null | undefined,
  event: "create" | "update", environment: "live" | "test",
  values: Record<string, unknown>,
): boolean {
  if (!cfg?.enabled || environment !== "live") return false;
  const on = cfg.on ?? "both";
  if (on !== "both" && on !== event) return false;
  // With a status field, only the pending value asks (saving an
  // already-approved record must not re-ask forever).
  if (cfg.statusField && cfg.pendingValue)
    return String(values[cfg.statusField] ?? "") === cfg.pendingValue;
  return true;
}

/** Status-field value a decision writes back, or null. */
export function approvalStatusValue(
  cfg: ApprovalConfig | null | undefined,
  decision: "approved" | "rejected",
): { field: string; value: string } | null {
  if (!cfg?.statusField) return null;
  const value = decision === "approved"
    ? cfg.approvedValue : cfg.rejectedValue;
  return value ? { field: cfg.statusField, value } : null;
}

/* ---------------- schema versioning ---------------- */

export interface SchemaSnapshot {
  version: number;
  fields: AppField[];
  config: Record<string, unknown>;
  hash: string;
}

/** Stable content hash (FNV-1a over canonical JSON) for snapshots. */
export function schemaHash(
  fields: unknown, config: unknown,
): string {
  const canonical = (v: unknown): string => {
    if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
    if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
    const entries = Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, x]) =>
      `${JSON.stringify(k)}:${canonical(x)}`).join(",")}}`;
  };
  const text = canonical({ fields, config });
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function schemaSnapshot(
  version: number, fields: AppField[],
  config: Record<string, unknown>,
): SchemaSnapshot {
  return {
    version, fields: structuredClone(fields),
    config: structuredClone(config),
    hash: schemaHash(fields, config),
  };
}

/* ---------------- sample isolation verification ---------------- */

export interface IsolationViolation { recordId: string; detail: string }

/**
 * Verify (not assume) sample/test isolation over a record set plus
 * its many-to-many links: samples must be test environment, live
 * records must not link to test/sample records, and no record may
 * be both sample and live. Used by tests and the design screen.
 */
export function verifySampleIsolation(
  records: (RecordLike & { id: string })[],
  links: (RecordLink & { record_id: string })[] = [],
): IsolationViolation[] {
  const violations: IsolationViolation[] = [];
  const byId = new Map(records.map((r) => [r.id, r]));
  for (const r of records) {
    if (r.is_sample && r.environment !== "test")
      violations.push({
        recordId: r.id,
        detail: `Sample record “${r.title}” is in environment “${r.environment ?? "live"}”, not test.`,
      });
    if (isLiveRecord(r))
      for (const f of ["related_record_id"] as const) {
        const targetId = (r as unknown as Record<string, unknown>)[f];
        const target = typeof targetId === "string"
          ? byId.get(targetId) : undefined;
        if (target && !isLiveRecord(target))
          violations.push({
            recordId: r.id,
            detail: `Live record “${r.title}” links to test/sample record “${target.title}”.`,
          });
      }
  }
  for (const link of links) {
    const source = byId.get(link.record_id);
    const target = byId.get(link.target_record_id);
    if (source && target && isLiveRecord(source) && !isLiveRecord(target))
      violations.push({
        recordId: source.id,
        detail: `Live record “${source.title}” many-to-many links (${link.field_key}) to test/sample record “${target.title}”.`,
      });
    if (link.environment && source &&
        link.environment !== (source.environment ?? "live"))
      violations.push({
        recordId: link.record_id,
        detail: `Link (${link.field_key}) environment “${link.environment}” does not match its record.`,
      });
  }
  return violations;
}

/* ---------------- workflow specs on records ---------------- */

/** Automation actions a custom-app workflow may install (existing engine). */
export const CUSTOM_WORKFLOW_ACTIONS = [
  "create_task", "notify_team", "send_email", "send_whatsapp",
  "create_case", "log_activity", "webhook_post", "approval",
  "update_field", "assign_owner",
] as const;

export const CUSTOM_WORKFLOW_TRIGGERS = [
  "custom_record.created", "custom_record.updated",
  "custom_record.deleted",
] as const;

export interface CustomWorkflowSpec {
  name: string;
  trigger: string;
  action: string;
  /** Optional field condition installed as the workflow condition. */
  conditionField?: string;
  conditionEquals?: string;
  /** Action parameters passed through to the Automation engine. */
  params?: Record<string, unknown>;
}
