import type { SupabaseClient } from "@supabase/supabase-js";
import { emailShell, isEmailConfigured } from "@/lib/email";
import { loadSenderIdentity } from "@/lib/email-identity";
import { escapeHtml } from "@/lib/security";
import { logAudit } from "@/lib/audit";
import {
  checkSendConsent, dispatchEmail, dispatchWhatsApp, unsubscribeFooter,
} from "@/lib/send-core";
import { isPublicHttpsUrl } from "@/lib/hardening";

/**
 * Automation engine (Phase 3).
 *
 * Conditions v2 (stored in workflows.conditions, all shapes accepted):
 *   legacy single filter   { field: "status", equals: "new" }
 *                          { field: "priority", in: ["high", "urgent"] }
 *   v2 single rule         { field: "amount_paise", operator: "gt", value: 500000 }
 *   v2 group               { op: "and" | "or", conditions: [rule | group, ...] }
 *                          (also { logic, rules }, { all: [...] }, { any: [...] })
 *   unenforced note        { note: "only for big customers" } — runs always,
 *                          evaluateConditions() reports enforced:false so the
 *                          UI can say so instead of pretending it filters.
 * Operators: eq, neq, gt, gte, lt, lte, contains, isBlank, isNotBlank,
 * in, notIn (aliases: equals, =, !=, >, <, >=, <=, is, is_not, includes).
 *
 * Merge tags in message/title/body text: {{name}} {{first_name}} {{email}}
 * {{phone}} {{company}} {{record.<field>}} {{record.<nested.field>}} and
 * bare {{field}}. A tag with no value renders empty (never the literal
 * {{tag}}, never invented data) and is reported in the step result.
 *
 * Approval steps pause the run: an approvals row + a task are created and
 * the remaining steps are parked in workflow_delayed_runs behind an
 * approval_gate marker with a far-future run_at, so cron can never fire
 * them unapproved. resumeWorkflowApproval() (call it when an approval is
 * decided) runs or cancels the parked steps. The run row is marked
 * "waiting" when the status check allows it; until a migration widens
 * workflow_runs.status it falls back to "processing" with
 * detail.waiting_approval = true — never "done".
 *
 * Loop guard: a workflow never re-fires on its own writes. Producers can
 * stamp the record with _origin / _workflow_chain / _workflow_depth /
 * _changed_fields; same-instance writes are also remembered briefly
 * (recordWorkflowWrite) so an update event echoing our own write back at
 * the same workflow is skipped. update_field/assign_owner no-op when the
 * value is already set, so no update event is churned at all.
 */

export type WorkflowEvent =
  | "lead.created"
  | "deal.created"
  | "deal.stage_changed"
  | "deal.won"
  | "deal.lost"
  | "case.created"
  | "task.overdue"
  | "invoice.overdue"
  | "leave.requested"
  | "custom_record.created"
  | "custom_record.updated"
  | "pos.order_settled"
  | "inventory.low_stock"
  | "invoice.payment_recorded"
  | "invoice.paid"
  | "case.assigned"
  | "case.status_changed"
  | "campaign.sent"
  | "form.submitted"
  | "pos.order_created"
  | "booking.created"
  | "subscriber.subscribed"
  | "schedule.daily"
  | "schedule.weekly";

export interface WorkflowAction { type: string; [k: string]: unknown }

export const WORKFLOW_ACTION_TYPES = [
  "send_email", "send_whatsapp", "create_task", "notify_team",
  "create_case", "log_activity", "set_lead_status", "update_deal_stage",
  "webhook_post", "delay",
  // Phase 3
  "assign_owner", "create_deal", "create_invoice_draft", "create_project",
  "update_field", "approval",
  // Phase 3-C branching markers (flat list, builder-friendly)
  "branch", "else", "end_branch",
] as const;

interface WorkflowRow {
  id: string;
  org_id: string;
  name: string;
  conditions: Record<string, unknown>;
  actions: WorkflowAction[];
}

type Rec = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const isRec = (v: unknown): v is Rec =>
  !!v && typeof v === "object" && !Array.isArray(v);

/* ================= conditions v2 (pure) ================= */

export type ConditionOperator =
  | "eq" | "neq" | "gt" | "gte" | "lt" | "lte"
  | "contains" | "notContains" | "startsWith"
  | "isBlank" | "isNotBlank" | "in" | "notIn";

const OPERATOR_ALIASES: Record<string, ConditionOperator> = {
  eq: "eq", equals: "eq", equal: "eq", is: "eq", "=": "eq", "==": "eq",
  neq: "neq", not_equals: "neq", is_not: "neq", "!=": "neq", "<>": "neq",
  gt: "gt", greater_than: "gt", ">": "gt",
  gte: "gte", ">=": "gte", greater_or_equal: "gte",
  lt: "lt", less_than: "lt", "<": "lt",
  lte: "lte", "<=": "lte", less_or_equal: "lte",
  contains: "contains", includes: "contains", has: "contains",
  notcontains: "notContains", not_contains: "notContains",
  startswith: "startsWith", starts_with: "startsWith",
  isblank: "isBlank", is_blank: "isBlank", blank: "isBlank",
  empty: "isBlank", is_empty: "isBlank",
  isnotblank: "isNotBlank", is_not_blank: "isNotBlank",
  not_blank: "isNotBlank", filled: "isNotBlank", is_not_empty: "isNotBlank",
  in: "in", one_of: "in",
  notin: "notIn", not_in: "notIn",
};

export function normalizeOperator(raw: unknown): ConditionOperator | null {
  if (typeof raw !== "string") return null;
  return OPERATOR_ALIASES[raw.trim().toLowerCase()] ?? null;
}

/** Field lookup: flat key first, then dotted path into nested objects. */
export function recordField(record: Rec, field: string): unknown {
  if (field in record) return record[field];
  let cur: unknown = record;
  for (const part of field.split(".")) {
    if (!isRec(cur) || !(part in cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

const isBlankValue = (v: unknown) =>
  v === undefined || v === null ||
  (typeof v === "string" && v.trim() === "") ||
  (Array.isArray(v) && v.length === 0);

function asNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.replace(/[₹,\s]/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Loose equality for condition values: "5000" = 5000, "High" = "high",
 *  "true" = true. Blank only equals blank. */
export function conditionEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (isBlankValue(a) || isBlankValue(b))
    return isBlankValue(a) && isBlankValue(b);
  const na = asNumber(a), nb = asNumber(b);
  if (na !== null && nb !== null) return na === nb;
  if (typeof a === "boolean" || typeof b === "boolean")
    return String(a).toLowerCase() === String(b).toLowerCase();
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

function compareOrdered(a: unknown, b: unknown): number | null {
  const na = asNumber(a), nb = asNumber(b);
  if (na !== null && nb !== null) return na - nb;
  if (isBlankValue(a) || isBlankValue(b)) return null;
  // ISO dates/timestamps compare correctly as strings.
  const sa = String(a), sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

export interface ConditionEvaluation {
  matched: boolean;
  /** false when nothing enforceable was stored (empty / note-only). */
  enforced: boolean;
  detail: string[];
}

function evalRule(rule: Rec, record: Rec, detail: string[]): boolean {
  const field = str(rule.field);
  if (!field) { detail.push("rule without a field — treated as not met"); return false; }
  const actual = recordField(record, field);
  let operator = normalizeOperator(rule.operator ?? rule.op);
  let expected: unknown = rule.value;
  // Legacy shapes.
  if (!operator && rule.equals !== undefined) { operator = "eq"; expected = rule.equals; }
  if (!operator && Array.isArray(rule.in)) { operator = "in"; expected = rule.in; }
  if (!operator) {
    detail.push(`${field}: unknown operator ${JSON.stringify(rule.operator ?? rule.op ?? "")} — treated as not met`);
    return false;
  }
  let ok: boolean;
  switch (operator) {
    case "eq": ok = conditionEquals(actual, expected); break;
    case "neq": ok = !conditionEquals(actual, expected); break;
    case "gt": { const c = compareOrdered(actual, expected); ok = c !== null && c > 0; break; }
    case "gte": { const c = compareOrdered(actual, expected); ok = c !== null && c >= 0; break; }
    case "lt": { const c = compareOrdered(actual, expected); ok = c !== null && c < 0; break; }
    case "lte": { const c = compareOrdered(actual, expected); ok = c !== null && c <= 0; break; }
    case "contains":
      ok = Array.isArray(actual)
        ? actual.some((v) => conditionEquals(v, expected))
        : !isBlankValue(actual) &&
          String(actual).toLowerCase().includes(String(expected ?? "").toLowerCase());
      break;
    case "notContains":
      ok = isBlankValue(actual) ||
        !String(actual).toLowerCase().includes(String(expected ?? "").toLowerCase());
      break;
    case "startsWith":
      ok = !isBlankValue(actual) &&
        String(actual).toLowerCase().startsWith(String(expected ?? "").toLowerCase());
      break;
    case "isBlank": ok = isBlankValue(actual); break;
    case "isNotBlank": ok = !isBlankValue(actual); break;
    case "in": case "notIn": {
      const list = Array.isArray(expected) ? expected
        : typeof expected === "string"
          ? expected.split(",").map((v) => v.trim()).filter(Boolean)
          : null;
      ok = list !== null && (operator === "in"
        ? list.some((v) => conditionEquals(actual, v))
        : !list.some((v) => conditionEquals(actual, v)));
      break;
    }
  }
  detail.push(
    `${field} ${operator} ${JSON.stringify(expected ?? null)} ` +
    `(record: ${JSON.stringify(actual ?? null)}) → ${ok ? "yes" : "no"}`);
  return ok;
}

function evalNode(node: unknown, record: Rec, detail: string[]): boolean | null {
  // null = nothing enforceable here (empty / note-only).
  if (Array.isArray(node)) {
    if (!node.length) return null;
    const parts = node.map((n) => evalNode(n, record, detail));
    if (parts.every((p) => p === null)) return null;
    return parts.every((p) => p !== false);
  }
  if (!isRec(node) || Object.keys(node).length === 0) return null;
  const groupList =
    (Array.isArray(node.conditions) && node.conditions) ||
    (Array.isArray(node.rules) && node.rules) ||
    (Array.isArray(node.all) && node.all) ||
    (Array.isArray(node.any) && node.any) || null;
  if (groupList) {
    if (!groupList.length) return null;
    const isOr = Array.isArray(node.any) ||
      /^(or|any)$/i.test(str(node.op ?? node.logic ?? node.match));
    const parts = groupList.map((n) => evalNode(n, record, detail));
    if (parts.every((p) => p === null)) return null;
    return isOr ? parts.some((p) => p === true)
                : parts.every((p) => p !== false);
  }
  if (str(node.field)) return evalRule(node, record, detail);
  if (str(node.note)) {
    detail.push(`note only (“${str(node.note)}”) — not enforced by the engine`);
    return null;
  }
  return null;
}

/** Evaluate stored conditions against a record, with a human detail
 *  trail for run logs / dry-run. Empty or note-only conditions match
 *  (legacy behaviour) but report enforced:false. */
export function evaluateConditions(
  conditions: unknown, record: Rec,
): ConditionEvaluation {
  const detail: string[] = [];
  const result = evalNode(conditions, record ?? {}, detail);
  if (result === null)
    return { matched: true, enforced: false,
             detail: detail.length ? detail : ["no conditions — always runs"] };
  return { matched: result, enforced: true, detail };
}

/** Does a record satisfy a workflow's conditions? (legacy name/shape) */
export function matchesConditions(
  conditions: Record<string, unknown>, record: Rec,
): boolean {
  return evaluateConditions(conditions, record).matched;
}


/* ================= branching + delay timing (pure) ================= */

/**
 * Expand flat branch markers into one nested branch action:
 *   branch{field,operator,value} …then steps… else …else steps… end_branch
 * Nested branches are supported. Unmatched else/end_branch markers
 * are dropped (validation warns in the builder); an unclosed branch
 * runs to the end of the list. Already-nested branch actions
 * ({type:"branch", then:[], else:[]}) pass through.
 */
export function expandBranches(actions: WorkflowAction[]): WorkflowAction[] {
  const out: WorkflowAction[] = [];
  let i = 0;
  while (i < (actions ?? []).length) {
    const a = actions[i];
    if (a.type === "else" || a.type === "end_branch") { i++; continue; }
    if (a.type !== "branch" || Array.isArray(a.then)) { out.push(a); i++; continue; }
    let depth = 1; let elseAt = -1; let j = i + 1;
    for (; j < actions.length; j++) {
      if (actions[j].type === "branch" && !Array.isArray(actions[j].then)) depth++;
      else if (actions[j].type === "end_branch") { depth--; if (!depth) break; }
      else if (actions[j].type === "else" && depth === 1 && elseAt < 0) elseAt = j;
    }
    const thenPart = actions.slice(i + 1, elseAt >= 0 ? elseAt : j);
    const elsePart = elseAt >= 0 ? actions.slice(elseAt + 1, j) : [];
    out.push({ ...a, then: expandBranches(thenPart),
               else: expandBranches(elsePart) });
    i = j + 1;
  }
  return out;
}

/** Which side of a branch a record takes, with a human detail. */
export function branchDecision(
  action: WorkflowAction, record: Rec,
): { take: "then" | "else"; detail: string } {
  const conditions = action.conditions ?? (action.field
    ? { op: "and", conditions: [{
        field: action.field,
        operator: action.operator ?? "eq",
        value: action.value ?? "",
      }] }
    : {});
  const ev = evaluateConditions(conditions, record ?? {});
  return {
    take: ev.matched ? "then" : "else",
    detail: `branch ${ev.matched ? "matched" : "did not match"} ` +
      `(${ev.detail.join("; ")}) — running the ${ev.matched ? "then" : "else"} steps`,
  };
}

/**
 * When a delay step resumes. Granularity: minutes (min 1), hours,
 * days, or an explicit `until` ISO timestamp / `until_time` "HH:MM"
 * (next occurrence, IST — the workspace timezone convention used by
 * the cron producers). Capped at 30 days. Actual firing cadence is
 * the cron/tick interval; the stored run_at is exact.
 */
export function delayRunAt(action: WorkflowAction, now = new Date()): Date {
  const cap = now.getTime() + 30 * 86400000;
  const until = str(action.until);
  if (until) {
    const t = Date.parse(until);
    if (Number.isFinite(t) && t > now.getTime())
      return new Date(Math.min(t, cap));
  }
  const untilTime = str(action.until_time);
  const m = untilTime.match(/^(\d{1,2}):(\d{2})$/);
  if (m) {
    // Next HH:MM in Asia/Kolkata (UTC+5:30, no DST).
    const ist = new Date(now.getTime() + 330 * 60000);
    const target = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(),
      ist.getUTCDate(), Number(m[1]), Number(m[2])) - 330 * 60000;
    return new Date(target > now.getTime() ? target : target + 86400000);
  }
  const minutes = Number(action.minutes);
  const hours = Number(action.hours);
  const days = Number(action.days);
  const totalMinutes =
    (Number.isFinite(minutes) && minutes > 0 ? minutes : 0) +
    (Number.isFinite(hours) && hours > 0 ? hours * 60 : 0) +
    (Number.isFinite(days) && days > 0 ? days * 1440 : 0);
  const mins = Math.min(30 * 1440, Math.max(1, totalMinutes || 60));
  return new Date(now.getTime() + mins * 60000);
}

/** Every field referenced by a condition tree (loop-guard input). */
export function conditionFields(conditions: unknown): string[] {
  const out = new Set<string>();
  const walk = (node: unknown) => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!isRec(node)) return;
    if (str(node.field)) out.add(str(node.field));
    for (const k of ["conditions", "rules", "all", "any"])
      if (Array.isArray(node[k])) (node[k] as unknown[]).forEach(walk);
  };
  walk(conditions);
  return [...out];
}

/* ================= merge tags (pure) ================= */

export const SAMPLE_WORKFLOW_RECORD: Rec = {
  id: "sample-record",
  name: "Asha Verma", first_name: "Asha", last_name: "Verma",
  customer_name: "Asha Verma", company: "Verma Traders",
  email: "asha@example.com", customer_email: "asha@example.com",
  phone: "+91 98765 43210", customer_phone: "+91 98765 43210",
  status: "new", stage: "Qualification", priority: "high",
  source: "website", title: "Sample enquiry", subject: "Sample request",
  amount_paise: 500000, total_paise: 590000, number: "INV-SAMPLE",
};

function tagValue(record: Rec, tag: string): unknown {
  const key = tag.trim();
  if (key === "name") {
    const full = [str(record.first_name), str(record.last_name)]
      .filter(Boolean).join(" ");
    return str(record.name) || str(record.customer_name) || full ||
      str(record.company) || undefined;
  }
  if (key === "email") return str(record.email) || str(record.customer_email) || undefined;
  if (key === "phone") return str(record.phone) || str(record.customer_phone) || undefined;
  if (key === "company") return str(record.company) || str(record.account_name) || undefined;
  const path = key.startsWith("record.") ? key.slice("record.".length) : key;
  return recordField(record, path);
}

export interface RenderedText { text: string; missing: string[]; used: string[] }

/** Render {{merge tags}}. Missing values become empty text and are
 *  listed — never invented, never left as a literal {{tag}} in a real
 *  send. With sample:true, absent known fields fall back to sample
 *  values and unknown tags stay visible so the preview is honest. */
export function renderMergeTags(
  template: string, record: Rec, opts: { sample?: boolean } = {},
): RenderedText {
  const missing: string[] = [];
  const used: string[] = [];
  const text = String(template ?? "").replace(
    /\{\{\s*([A-Za-z0-9_.]+)\s*\}\}/g,
    (whole, tag: string) => {
      let value = tagValue(record ?? {}, tag);
      if (isBlankValue(value) && opts.sample)
        value = tagValue(SAMPLE_WORKFLOW_RECORD, tag);
      if (isBlankValue(value)) {
        if (!missing.includes(tag)) missing.push(tag);
        return opts.sample ? whole : "";
      }
      if (!used.includes(tag)) used.push(tag);
      return typeof value === "object" ? JSON.stringify(value) : String(value);
    });
  // Tidy gaps left by missing tags ("Hello !" → "Hello!").
  const tidied = missing.length && !opts.sample
    ? text.replace(/[ \t]{2,}/g, " ").replace(/ +([!.,;:?])/g, "$1")
    : text;
  return { text: tidied, missing, used };
}

/** Sample preview of a template (builder UI / dry-run). */
export function renderSampleMergeTags(
  template: string, record: Rec = {},
): RenderedText {
  return renderMergeTags(template, record, { sample: true });
}

const missingNote = (missing: string[]) =>
  missing.length ? ` (missing merge tags: ${missing.join(", ")})` : "";

/* ================= record tables + update allowlist (pure) ================= */

const TABLE_ALIASES: Record<string, string> = {
  lead: "leads", leads: "leads",
  contact: "contacts", contacts: "contacts", customer: "contacts",
  account: "accounts", accounts: "accounts", company: "accounts",
  deal: "deals", deals: "deals",
  case: "cases", cases: "cases", ticket: "cases", tickets: "cases",
  task: "tasks", tasks: "tasks",
  project: "projects", projects: "projects",
  invoice: "invoices", invoices: "invoices",
  quote: "quotes", quotes: "quotes",
};

export function normalizeRecordTable(raw: unknown): string | null {
  const key = str(raw).toLowerCase().replace(/[\s-]+/g, "_");
  return TABLE_ALIASES[key] ?? null;
}

/** Table a trigger event's record lives in, when that is unambiguous. */
export function tableForEvent(event: string): string | null {
  const prefix = String(event ?? "").split(".")[0];
  return { lead: "leads", deal: "deals", case: "cases",
           invoice: "invoices", task: "tasks" }[prefix] ?? null;
}

/** Resolve which table an action targets: explicit action table, then
 *  the record's own _table/table/record_type stamp, then the trigger. */
export function resolveActionTable(
  action: WorkflowAction, record: Rec, ctxTable?: string | null,
): string | null {
  return normalizeRecordTable(
    action.table ?? action.entity ?? action.record_type ?? action.target_table) ??
    normalizeRecordTable(record._table ?? record.table ?? record.record_type) ??
    ctxTable ?? null;
}

type FieldRule =
  | { kind: "text"; max?: number }
  | { kind: "enum"; values: string[] }
  | { kind: "int"; min?: number; max?: number }
  | { kind: "date" }
  | { kind: "email" };

const PRIORITIES = ["low", "medium", "high", "urgent"];

/** update_field may only touch these tables/fields. owner_id is
 *  deliberately absent (assign_owner validates workspace membership),
 *  org_id/id/money-paid states can never be set by a workflow. */
export const UPDATE_FIELD_ALLOWLIST: Record<string, Record<string, FieldRule>> = {
  leads: {
    status: { kind: "enum", values: ["new", "contacted", "qualified", "unqualified", "converted"] },
    rating: { kind: "enum", values: ["cold", "warm", "hot"] },
    score: { kind: "int", min: 0, max: 100 },
    source: { kind: "enum", values: ["website", "referral", "social", "advertisement", "event", "cold_call", "other"] },
    company: { kind: "text" }, first_name: { kind: "text" },
    last_name: { kind: "text" }, email: { kind: "email" }, phone: { kind: "text" },
  },
  contacts: {
    lifecycle_stage: { kind: "enum", values: ["lead", "mql", "sql", "customer", "churned"] },
    first_name: { kind: "text" }, last_name: { kind: "text" },
    email: { kind: "email" }, phone: { kind: "text" }, title: { kind: "text" },
  },
  accounts: {
    name: { kind: "text" },
    type: { kind: "enum", values: ["customer", "prospect", "partner", "vendor"] },
    industry: { kind: "text" }, website: { kind: "text" },
    phone: { kind: "text" }, billing_city: { kind: "text" },
    billing_country: { kind: "text" },
  },
  deals: {
    title: { kind: "text" }, stage: { kind: "text" },
    amount_paise: { kind: "int", min: 0 },
    probability: { kind: "int", min: 0, max: 100 },
    expected_close_date: { kind: "date" },
    lost_reason: { kind: "text" }, source: { kind: "text" },
  },
  cases: {
    subject: { kind: "text" },
    status: { kind: "enum", values: ["open", "in_progress", "waiting", "resolved", "closed"] },
    priority: { kind: "enum", values: PRIORITIES },
  },
  tasks: {
    title: { kind: "text" },
    status: { kind: "enum", values: ["open", "in_progress", "done", "cancelled"] },
    priority: { kind: "enum", values: PRIORITIES },
    due_at: { kind: "date" },
  },
  projects: {
    name: { kind: "text" }, description: { kind: "text", max: 2000 },
    status: { kind: "enum", values: ["planned", "active", "on_hold", "completed", "cancelled"] },
    due_date: { kind: "date" }, budget_paise: { kind: "int", min: 0 },
  },
  invoices: {
    // Never "paid"/"sent" from a workflow — that would fake money/mail.
    status: { kind: "enum", values: ["draft", "cancelled"] },
    notes: { kind: "text", max: 2000 }, due_date: { kind: "date" },
  },
  quotes: {
    status: { kind: "enum", values: ["draft", "rejected", "expired"] },
    notes: { kind: "text", max: 2000 }, valid_until: { kind: "date" },
  },
};

/** Tables whose rows have owner_id (assign_owner targets). */
export const OWNER_TABLES = [
  "leads", "contacts", "accounts", "deals", "cases", "tasks",
  "projects", "invoices", "quotes",
];

export type UpdateFieldCheck =
  | { ok: true; table: string; field: string; value: unknown }
  | { ok: false; reason: string };

/** Validate + coerce an update_field action (pure; used live + dry-run). */
export function validateUpdateField(
  action: WorkflowAction, record: Rec, ctxTable?: string | null,
): UpdateFieldCheck {
  const table = resolveActionTable(action, record, ctxTable);
  if (!table)
    return { ok: false, reason: "skipped: update_field needs a table (could not tell which record this is)" };
  const field = str(action.field);
  if (!field) return { ok: false, reason: "skipped: update_field has no field" };
  if (field === "owner_id")
    return { ok: false, reason: "skipped: use assign_owner to change the owner (membership is checked)" };
  const rule = UPDATE_FIELD_ALLOWLIST[table]?.[field];
  if (!rule)
    return { ok: false, reason: `skipped: ${table}.${field} is not an automation-editable field` };
  const rendered = typeof action.value === "string"
    ? renderMergeTags(action.value, record).text : action.value;
  switch (rule.kind) {
    case "enum": {
      const v = str(rendered).toLowerCase().replace(/[\s-]+/g, "_");
      if (!rule.values.includes(v))
        return { ok: false, reason: `skipped: ${field} must be one of ${rule.values.join("/")}, not “${str(rendered)}”` };
      return { ok: true, table, field, value: v };
    }
    case "int": {
      const n = asNumber(rendered);
      if (n === null)
        return { ok: false, reason: `skipped: ${field} needs a number, not “${String(rendered ?? "")}”` };
      const v = Math.round(n);
      if ((rule.min !== undefined && v < rule.min) ||
          (rule.max !== undefined && v > rule.max))
        return { ok: false, reason: `skipped: ${field} must be between ${rule.min ?? "-∞"} and ${rule.max ?? "∞"}` };
      return { ok: true, table, field, value: v };
    }
    case "email": {
      const v = str(rendered).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))
        return { ok: false, reason: `skipped: “${str(rendered)}” is not a valid email` };
      return { ok: true, table, field, value: v };
    }
    case "date": {
      const v = str(rendered);
      if (!v || Number.isNaN(Date.parse(v)))
        return { ok: false, reason: `skipped: ${field} needs a date, not “${v}”` };
      return { ok: true, table, field, value: v };
    }
    default: {
      const v = str(rendered).slice(0, rule.max ?? 500);
      if (!v) return { ok: false, reason: `skipped: ${field} would be set empty` };
      return { ok: true, table, field, value: v };
    }
  }
}

/* ================= loop guard ================= */

export const MAX_WORKFLOW_DEPTH = 3;

interface RecentWrite { workflowId: string; value: unknown; at: number }
const recentWrites = new Map<string, RecentWrite>();
const RECENT_WRITE_MS = 60_000;

/** Remember a workflow's own write so its echo event cannot re-fire it.
 *  Same-instance only — producers that re-emit should also stamp
 *  _origin/_workflow_chain/_changed_fields on the record. */
export function recordWorkflowWrite(
  orgId: string, table: string, recordId: unknown,
  field: string, value: unknown, workflowId: string,
): void {
  if (!recordId) return;
  const now = Date.now();
  if (recentWrites.size > 500)
    for (const [k, w] of recentWrites)
      if (now - w.at > RECENT_WRITE_MS) recentWrites.delete(k);
  recentWrites.set(`${orgId}:${table}:${String(recordId)}:${field}`,
    { workflowId, value, at: now });
}

export function isSelfTriggeredWrite(
  orgId: string, table: string | null, record: Rec,
  workflowId: string, now = Date.now(),
): string | null {
  if (!table || !record.id) return null;
  for (const [key, w] of recentWrites) {
    if (now - w.at > RECENT_WRITE_MS) continue;
    const prefix = `${orgId}:${table}:${String(record.id)}:`;
    if (!key.startsWith(prefix) || w.workflowId !== workflowId) continue;
    const field = key.slice(prefix.length);
    if (conditionEquals(record[field], w.value))
      return `own write to ${field} echoed back`;
  }
  return null;
}

export interface LoopGuardDecision { skip: boolean; reason?: string }

/** Pure loop-guard decision for one workflow about to run. */
export function workflowLoopGuard(input: {
  workflowId: string;
  event: string;
  record: Rec;
  conditions?: unknown;
  actions?: WorkflowAction[];
  /** Same-instance echo check result (isSelfTriggeredWrite). */
  selfWrite?: string | null;
}): LoopGuardDecision {
  const { record } = input;
  const depth = Number(record._workflow_depth ?? record.workflow_depth ?? 0);
  if (Number.isFinite(depth) && depth >= MAX_WORKFLOW_DEPTH)
    return { skip: true, reason: `loop guard: workflow chain depth ${depth} reached` };
  const chain = Array.isArray(record._workflow_chain)
    ? record._workflow_chain.map(String) : [];
  if (chain.includes(input.workflowId))
    return { skip: true, reason: "loop guard: this workflow already ran in this chain (its own update re-triggered it)" };
  const origin = str(record._origin ?? record.origin);
  if (origin === `workflow:${input.workflowId}`)
    return { skip: true, reason: "loop guard: record change originated from this workflow" };
  if (input.selfWrite)
    return { skip: true, reason: `loop guard: ${input.selfWrite}` };
  // Changed-fields: on update events, if the producer told us what
  // changed and none of the condition fields changed, this run cannot
  // be newly-true — it is an echo of some other write. Only applied
  // when conditions actually reference fields (else we cannot tell).
  const changed = Array.isArray(record._changed_fields)
    ? record._changed_fields.map(String)
    : Array.isArray(record.changed_fields)
      ? (record.changed_fields as unknown[]).map(String) : null;
  if (changed && /\.(updated|stage_changed|status_changed|assigned)$/.test(input.event)) {
    const fields = conditionFields(input.conditions);
    if (fields.length && !fields.some((f) => changed.includes(f)))
      return { skip: true, reason: `loop guard: changed fields (${changed.join(", ") || "none"}) do not include any condition field (${fields.join(", ")})` };
    // A workflow whose only writes are to the changed fields, seeing
    // its own origin stamp, is the classic self-loop.
    if (origin.startsWith("workflow:") && input.actions?.length) {
      const written = new Set(input.actions.flatMap((a) =>
        a.type === "update_field" && str(a.field) ? [str(a.field)]
        : a.type === "assign_owner" ? ["owner_id"]
        : a.type === "set_lead_status" ? ["status"]
        : a.type === "update_deal_stage" ? ["stage"] : []));
      if (written.size && changed.length &&
          changed.every((f) => written.has(f)) &&
          origin === `workflow:${input.workflowId}`)
        return { skip: true, reason: "loop guard: only fields this workflow writes changed" };
    }
  }
  return { skip: false };
}

/** Stamp for records parked/resumed by the engine (chain + depth). */
function stampedRecord(record: Rec, workflowId?: string): Rec {
  const chain = Array.isArray(record._workflow_chain)
    ? record._workflow_chain.map(String) : [];
  if (workflowId && !chain.includes(workflowId)) chain.push(workflowId);
  const depth = Number(record._workflow_depth ?? 0);
  return { ...record, _workflow_chain: chain,
           _workflow_depth: (Number.isFinite(depth) ? depth : 0) + 1,
           _origin: workflowId ? `workflow:${workflowId}` : record._origin };
}

/* ================= recipients + consent (Phase 0 gates — keep) ================= */

/** Recipient on a record: CRM rows use email/phone, Books/Desk rows
 *  use customer_email/customer_phone — both must reach the customer. */
export function workflowRecipient(record: Rec): { email: string; phone: string } {
  return {
    email: str(record.email) || str(record.customer_email),
    phone: str(record.phone) || str(record.customer_phone),
  };
}

/**
 * Consent gates — thin wrappers over the shared send core
 * (src/lib/send-core.ts, Phase 8 dedupe). The core loads the
 * email_suppressions / do-not-contact / whatsapp_opt_in facts and
 * decides; these wrappers only translate its decision code into
 * the workflow step-result wording users already see. Returns the
 * skip reason, or null when sending is allowed.
 */
async function emailConsentBlock(
  svc: SupabaseClient, orgId: string, to: string, record: Rec,
): Promise<string | null> {
  const consent = await checkSendConsent(svc, {
    orgId, channel: "email", email: to,
    relatedId: (record.id as string) ?? null,
    recordDoNotContact: record.do_not_contact === true,
  });
  if (consent.allowed) return null;
  return consent.code === "suppressed"
    ? "skipped: recipient unsubscribed (suppression list)"
    : "skipped: recipient is do-not-contact";
}

async function whatsAppConsentBlock(
  svc: SupabaseClient, orgId: string, phone: string, record: Rec,
): Promise<string | null> {
  const consent = await checkSendConsent(svc, {
    orgId, channel: "whatsapp", phone,
    relatedId: (record.id as string) ?? null,
    recordOptIn: typeof record.whatsapp_opt_in === "boolean"
      ? record.whatsapp_opt_in : null,
    recordDoNotContact: record.do_not_contact === true,
  });
  if (consent.allowed) return null;
  return consent.code === "do_not_contact"
    ? "skipped: recipient is do-not-contact"
    : "skipped: recipient has not opted in to WhatsApp";
}

/* ================= action execution ================= */

interface RunContext {
  workflowId?: string;
  workflowName?: string;
  event?: string;
  recordTable?: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidOrNull = (v: unknown) => (typeof v === "string" && UUID_RE.test(v) ? v : null);

/** Is this profile a member of the workspace? (assign/owner guard) */
async function isOrgMember(
  svc: SupabaseClient, orgId: string, profileId: string,
): Promise<boolean> {
  if (!uuidOrNull(profileId)) return false;
  const { data } = await svc.from("organization_members")
    .select("profile_id").eq("org_id", orgId).eq("profile_id", profileId)
    .maybeSingle().then((r) => r, () => ({ data: null }));
  return !!data;
}

/** Owner for a created row: explicit action owner (member-checked),
 *  else the trigger record's owner. Returns [ownerId, note]. */
async function resolveOwner(
  svc: SupabaseClient, orgId: string,
  action: WorkflowAction, record: Rec,
): Promise<[string | null, string]> {
  const wanted = str(action.owner_id ?? action.assignee_id);
  if (wanted) {
    if (await isOrgMember(svc, orgId, wanted)) return [wanted, ""];
    return [uuidOrNull(record.owner_id),
            " (chosen owner is not a workspace member — kept record owner)"];
  }
  return [uuidOrNull(record.owner_id), ""];
}

/** Amount in paise from action/record: *_paise wins, plain amount /
 *  amount_rupees are rupees. */
function amountPaise(action: WorkflowAction, record: Rec): number {
  const paise = asNumber(action.amount_paise ?? action.total_paise);
  if (paise !== null) return Math.max(0, Math.round(paise));
  const rupees = asNumber(action.amount_rupees ?? action.amount);
  if (rupees !== null) return Math.max(0, Math.round(rupees * 100));
  const fromRecord = asNumber(record.amount_paise ?? record.total_paise);
  return fromRecord !== null ? Math.max(0, Math.round(fromRecord)) : 0;
}

const priorityOf = (v: unknown) =>
  PRIORITIES.includes(str(v).toLowerCase()) ? str(v).toLowerCase() : "medium";

async function runAction(
  svc: SupabaseClient, orgId: string,
  action: WorkflowAction, record: Rec, ctx: RunContext = {},
): Promise<string> {
  const render = (v: unknown, fallback = "") =>
    renderMergeTags(str(v) || fallback, record);
  switch (action.type) {
    case "create_task": {
      const title = render(action.title, "Follow up");
      const description = render(action.description);
      const relatedType = ["lead", "contact", "account", "deal", "case"]
        .includes(str(action.related_type)) ? str(action.related_type) : undefined;
      const { error } = await svc.from("tasks").insert({
        org_id: orgId,
        owner_id: uuidOrNull(record.owner_id),
        title: title.text || "Follow up",
        description: description.text,
        due_at: action.due_days
          ? new Date(Date.now() + Number(action.due_days) * 86400000).toISOString()
          : null,
        priority: priorityOf(action.priority),
        related_type: relatedType,
        related_id: uuidOrNull(record.id),
      });
      if (error) throw new Error(error.message);
      return "task created" + missingNote([...title.missing, ...description.missing]);
    }
    case "send_email": {
      if (str(action.recipient) && str(action.recipient) !== "record")
        return `skipped: “${str(action.recipient)}” recipient is not supported yet — email not sent to the wrong person`;
      const to = workflowRecipient(record).email;
      if (!to) return "skipped: no email on record";
      const blocked = await emailConsentBlock(svc, orgId, to, record);
      if (blocked) return blocked;
      if (!isEmailConfigured()) return "skipped: email not configured";
      const sender = await loadSenderIdentity(svc, orgId);
      const subject = render(action.subject,
        `Update from ${sender.businessName}`);
      const body = render(action.body ?? action.message,
        "Hello! Here's an update on your enquiry.");
      const res = await dispatchEmail(svc, {
        orgId,
        to,
        subject: subject.text,
        html: emailShell(
          subject.text,
          escapeHtml(body.text).replace(/\n/g, "<br/>") +
            unsubscribeFooter(orgId, to),
          sender
        ),
        sender,
        relatedType: "workflow",
        relatedId: uuidOrNull(record.id),
      });
      return (res.ok ? "email sent" : `email failed: ${res.error}`) +
        missingNote([...subject.missing, ...body.missing]);
    }
    case "send_whatsapp": {
      if (str(action.recipient) && str(action.recipient) !== "record")
        return `skipped: “${str(action.recipient)}” recipient is not supported yet — WhatsApp not sent to the wrong person`;
      const phone = workflowRecipient(record).phone;
      if (!phone) return "skipped: no phone on record";
      const blocked = await whatsAppConsentBlock(svc, orgId, phone, record);
      if (blocked) return blocked;
      const body = render(action.body ?? action.message,
        "Hello! Thanks for reaching out.");
      const res = await dispatchWhatsApp(svc, {
        orgId,
        to: phone,
        body: body.text,
        templateName: (action.template as string) || undefined,
        relatedId: uuidOrNull(record.id),
      });
      return (res.ok ? "whatsapp sent" : `whatsapp failed: ${res.error}`) +
        missingNote(body.missing);
    }
    case "set_lead_status": {
      if (!record.id) return "skipped: no record";
      if (conditionEquals(record.status, action.status))
        return `skipped: lead already ${String(action.status)} (loop guard)`;
      // Org-scoped: a webhook-supplied record id must never move a
      // lead in another workspace.
      const { data: updated, error } = await svc
        .from("leads")
        .update({ status: String(action.status) })
        .eq("id", record.id as string).eq("org_id", orgId)
        .select("id").maybeSingle();
      if (error) throw new Error(error.message);
      if (!updated) return "skipped: lead not found in this workspace";
      if (ctx.workflowId)
        recordWorkflowWrite(orgId, "leads", record.id, "status",
          String(action.status), ctx.workflowId);
      return `lead status → ${action.status}`;
    }
    case "log_activity": {
      const subject = render(action.subject, "Workflow note");
      const body = render(action.body);
      await svc.from("activities").insert({
        org_id: orgId,
        owner_id: uuidOrNull(record.owner_id),
        kind: "note",
        subject: subject.text,
        body: body.text,
        related_id: uuidOrNull(record.id),
      });
      return "activity logged" + missingNote([...subject.missing, ...body.missing]);
    }
    case "notify_team": {
      const { data: members } = await svc.from("organization_members")
        .select("profile_id").eq("org_id", orgId).limit(100);
      if (!members?.length) return "skipped: no members";
      const title = render(action.title, "Workflow alert");
      const body = render(action.body ?? action.message);
      await svc.from("notifications").insert(members.map((m) => ({
        org_id: orgId, profile_id: m.profile_id,
        title: title.text,
        body: body.text,
        link: String(action.link ?? "/dashboard"),
      })));
      return `notified ${members.length} teammate(s)` +
        missingNote([...title.missing, ...body.missing]);
    }
    case "create_case": {
      const subject = render(action.subject, "Follow-up needed");
      const description = render(action.description);
      const { error } = await svc.from("cases").insert({
        org_id: orgId,
        subject: subject.text,
        description: description.text,
        priority: priorityOf(action.priority),
        customer_email: workflowRecipient(record).email || null,
      }).then((r) => r, () => ({ error: { message: "pre-migration" } }));
      if (error) {
        const retry = await svc.from("cases").insert({
          org_id: orgId,
          subject: subject.text,
          description: description.text,
          priority: priorityOf(action.priority),
        });
        if (retry.error) throw new Error(retry.error.message);
      }
      return "ticket created" + missingNote([...subject.missing, ...description.missing]);
    }
    case "webhook_post": {
      const url = String(action.url ?? "");
      // SSRF guard: https on a public host only — no localhost,
      // private/LAN, link-local or cloud-metadata addresses, no
      // embedded credentials (shared hardening check).
      if (!isPublicHttpsUrl(url))
        return "skipped: webhook URL must be https on a public host";
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        // Minimal facts, never the full record (which can carry
        // personal/financial fields the receiver has no claim to).
        body: JSON.stringify({
          event: "yourbizz.workflow",
          record_id: (record.id as string) ?? null,
          status: (record.status as string) ?? null,
          stage: (record.stage as string) ?? null,
        }),
        signal: AbortSignal.timeout(10000),
        redirect: "manual",
      });
      return res.ok ? `webhook posted (${res.status})` : `webhook failed: ${res.status}`;
    }
    case "update_deal_stage": {
      if (!record.id) return "skipped: no record";
      if (conditionEquals(record.stage, action.stage))
        return `skipped: deal already at ${String(action.stage)} (loop guard)`;
      const { data: updated, error } = await svc.from("deals")
        .update({ stage: String(action.stage ?? "") })
        .eq("id", record.id as string).eq("org_id", orgId)
        .select("id").maybeSingle();
      if (error) throw new Error(error.message);
      if (!updated) return "skipped: deal not found in this workspace";
      if (ctx.workflowId)
        recordWorkflowWrite(orgId, "deals", record.id, "stage",
          String(action.stage ?? ""), ctx.workflowId);
      return `deal stage → ${action.stage}`;
    }
    case "assign_owner": {
      const owner = str(action.owner_id ?? action.assignee_id ?? action.profile_id);
      if (!owner) return "skipped: no owner chosen for assign_owner";
      const table = resolveActionTable(action, record, ctx.recordTable);
      if (!table || !OWNER_TABLES.includes(table))
        return "skipped: could not tell which record to assign";
      if (!record.id) return "skipped: no record";
      if (str(record.owner_id) === owner)
        return "skipped: already assigned to that owner (loop guard)";
      if (!(await isOrgMember(svc, orgId, owner)))
        return "skipped: chosen owner is not a member of this workspace";
      const { data: updated, error } = await svc.from(table)
        .update({ owner_id: owner })
        .eq("id", record.id as string).eq("org_id", orgId)
        .select("id").maybeSingle()
        .then((r) => r, () => ({ data: null, error: { message: "unavailable" } }));
      if (error) throw new Error(error.message);
      if (!updated) return `skipped: ${table} record not found in this workspace`;
      if (ctx.workflowId)
        recordWorkflowWrite(orgId, table, record.id, "owner_id", owner, ctx.workflowId);
      return `owner assigned (${table})`;
    }
    case "create_deal": {
      const title = render(action.title, "Deal for {{name}}");
      const [ownerId, ownerNote] = await resolveOwner(svc, orgId, action, record);
      const table = resolveActionTable(action, record, ctx.recordTable);
      const probability = asNumber(action.probability);
      const { data, error } = await svc.from("deals").insert({
        org_id: orgId,
        owner_id: ownerId,
        account_id: uuidOrNull(record.account_id) ??
          (table === "accounts" ? uuidOrNull(record.id) : null),
        contact_id: uuidOrNull(record.contact_id) ??
          (table === "contacts" ? uuidOrNull(record.id) : null),
        title: (title.text || "New deal").slice(0, 200),
        stage: str(action.stage) || "Qualification",
        amount_paise: amountPaise(action, record),
        probability: probability === null ? 10
          : Math.min(100, Math.max(0, Math.round(probability))),
        source: str(action.source) || "automation",
      }).select("id").maybeSingle();
      if (error) throw new Error(error.message);
      return `deal created${data?.id ? ` (${data.id})` : ""}` +
        ownerNote + missingNote(title.missing);
    }
    case "create_invoice_draft": {
      const customer = render(action.customer_name, "{{name}}");
      const notes = render(action.notes);
      const [ownerId, ownerNote] = await resolveOwner(svc, orgId, action, record);
      const table = resolveActionTable(action, record, ctx.recordTable);
      const subtotal = amountPaise(action, record);
      const taxPercentRaw = asNumber(action.tax_percent);
      const taxPercent = taxPercentRaw === null ? 18
        : Math.min(100, Math.max(0, taxPercentRaw));
      const tax = Math.round(subtotal * taxPercent / 100);
      const dueDays = asNumber(action.due_days);
      const row = {
        org_id: orgId,
        owner_id: ownerId,
        account_id: uuidOrNull(record.account_id) ??
          (table === "accounts" ? uuidOrNull(record.id) : null),
        contact_id: uuidOrNull(record.contact_id) ??
          (table === "contacts" ? uuidOrNull(record.id) : null),
        customer_name: (customer.text || workflowRecipient(record).email ||
          "Customer").slice(0, 200),
        customer_email: workflowRecipient(record).email || null,
        status: "draft",
        subtotal_paise: subtotal, tax_percent: taxPercent,
        tax_paise: tax, total_paise: subtotal + tax,
        due_date: dueDays !== null
          ? new Date(Date.now() + dueDays * 86400000).toISOString().slice(0, 10)
          : null,
        notes: notes.text || null,
      };
      // number is unique per workspace; retry with a fresh suffix.
      let created: { id: string; number: string } | null = null;
      let lastError = "";
      for (let attempt = 0; attempt < 3 && !created; attempt++) {
        const number = str(action.number) && attempt === 0
          ? str(action.number)
          : `AUTO-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-` +
            Math.random().toString(36).slice(2, 8).toUpperCase();
        const { data, error } = await svc.from("invoices")
          .insert({ ...row, number }).select("id, number").maybeSingle();
        if (!error && data) created = data as { id: string; number: string };
        else {
          lastError = error?.message ?? "insert failed";
          if (!/duplicate|unique/i.test(lastError)) break;
        }
      }
      if (!created) throw new Error(lastError || "invoice draft failed");
      let itemNote = "";
      if (subtotal > 0) {
        const item = render(action.item_description ?? action.item ?? action.title, "Services");
        const { error: itemError } = await svc.from("invoice_items").insert({
          invoice_id: created.id, description: item.text || "Services",
          qty: 1, unit_price_paise: subtotal,
        }).then((r) => r, () => ({ error: { message: "unavailable" } }));
        if (itemError)
          itemNote = " (line item could not be added — check the draft)";
      }
      return `invoice draft created (${created.number}, not sent)` +
        itemNote + ownerNote + missingNote([...customer.missing, ...notes.missing]);
    }
    case "create_project": {
      const name = render(action.name ?? action.title, "Project for {{name}}");
      const description = render(action.description);
      const [ownerId, ownerNote] = await resolveOwner(svc, orgId, action, record);
      const table = resolveActionTable(action, record, ctx.recordTable);
      const status = ["planned", "active", "on_hold", "completed", "cancelled"]
        .includes(str(action.status).toLowerCase())
        ? str(action.status).toLowerCase() : "planned";
      const dueDays = asNumber(action.due_days);
      const { data, error } = await svc.from("projects").insert({
        org_id: orgId,
        owner_id: ownerId,
        account_id: uuidOrNull(record.account_id) ??
          (table === "accounts" ? uuidOrNull(record.id) : null),
        name: (name.text || "New project").slice(0, 200),
        description: description.text || null,
        status,
        due_date: str(action.due_date) || (dueDays !== null
          ? new Date(Date.now() + dueDays * 86400000).toISOString().slice(0, 10)
          : null),
        budget_paise: amountPaise(action, record),
      }).select("id").maybeSingle();
      if (error) throw new Error(error.message);
      return `project created${data?.id ? ` (${data.id})` : ""}` +
        ownerNote + missingNote([...name.missing, ...description.missing]);
    }
    case "update_field": {
      const check = validateUpdateField(action, record, ctx.recordTable);
      if (!check.ok) return check.reason;
      if (!record.id) return "skipped: no record";
      // Read current value org-scoped: verifies the row is in this
      // workspace and makes the no-op (loop) guard truthful even when
      // the trigger record is stale.
      const { data: current, error: readError } = await svc.from(check.table)
        .select(check.field)
        .eq("id", record.id as string).eq("org_id", orgId)
        .maybeSingle()
        .then((r) => r, () => ({ data: null, error: { message: "unavailable" } }));
      if (readError) return `skipped: could not read ${check.table} record (${readError.message})`;
      if (!current) return `skipped: ${check.table} record not found in this workspace`;
      if (conditionEquals((current as unknown as Rec)[check.field], check.value))
        return `skipped: ${check.field} already ${JSON.stringify(check.value)} (loop guard)`;
      const { data: updated, error } = await svc.from(check.table)
        .update({ [check.field]: check.value })
        .eq("id", record.id as string).eq("org_id", orgId)
        .select("id").maybeSingle();
      if (error) throw new Error(error.message);
      if (!updated) return `skipped: ${check.table} record not found in this workspace`;
      if (ctx.workflowId)
        recordWorkflowWrite(orgId, check.table, record.id,
          check.field, check.value, ctx.workflowId);
      return `${check.table}.${check.field} → ${JSON.stringify(check.value)}`;
    }
    default:
      return `unknown action: ${action.type}`;
  }
}

/* ================= dry-run / test mode (pure, no writes) ================= */

export interface DryRunStep {
  index: number;
  type: string;
  status: "would_run" | "skipped" | "would_pause" | "would_delay"
        | "waiting_approval" | "delayed" | "unknown";
  detail: string;
  rendered?: Record<string, string>;
  missingTags: string[];
}

export interface DryRunResult {
  conditions: ConditionEvaluation;
  steps: DryRunStep[];
  /** One-line summary per step, same shape as live run results. */
  results: string[];
}

/** Simulate a workflow against a record (sample record by default):
 *  evaluates conditions, renders merge tags, checks record-level
 *  consent flags and action validity — writes nothing, sends nothing.
 *  Live-only checks (suppression list, do-not-contact table, WhatsApp
 *  opt-in lookup, member validation) are named in the step detail. */
export function dryRunWorkflow(input: {
  conditions?: unknown;
  actions: WorkflowAction[];
  record?: Rec;
  triggerEvent?: string;
}): DryRunResult {
  const record = input.record ?? { ...SAMPLE_WORKFLOW_RECORD };
  const conditions = evaluateConditions(input.conditions ?? {}, record);
  const ctxTable = input.triggerEvent ? tableForEvent(input.triggerEvent) : null;
  const steps: DryRunStep[] = [];
  let gate: "approval" | "delay" | null = null;

  const render = (v: unknown, fallback = "") => {
    const r = renderMergeTags(str(v) || fallback, record);
    return r;
  };

  (input.actions ?? []).forEach((action, index) => {
    const type = str(action.type) || "unknown";
    const step: DryRunStep = { index, type, status: "would_run",
                               detail: "", missingTags: [] };
    const rendered: Record<string, string> = {};
    const addRendered = (key: string, v: unknown, fallback = "") => {
      const r = render(v, fallback);
      rendered[key] = r.text;
      for (const m of r.missing)
        if (!step.missingTags.includes(m)) step.missingTags.push(m);
      return r.text;
    };

    if (!conditions.matched) {
      step.status = "skipped";
      step.detail = "conditions not met — step would not run";
    } else if (gate === "approval") {
      step.status = "waiting_approval";
      step.detail = "runs only after the approval above is approved";
    } else if (gate === "delay") {
      step.status = "delayed";
      step.detail = "runs after the delay above";
    } else switch (type) {
      case "delay": {
        step.status = "would_delay";
        step.detail = `would wait until ${delayRunAt(action).toISOString()}, then continue`;
        gate = "delay";
        break;
      }
      case "branch": {
        const d = branchDecision(action, record);
        step.detail = d.detail;
        break;
      }
      case "else":
        step.detail = "else branch starts (steps run only when the branch above did not match)";
        break;
      case "end_branch":
        step.detail = "branch ends";
        break;
      case "approval": case "request_approval": case "approval_gate": {
        step.status = "would_pause";
        step.detail = "would create an approval request + task and pause " +
          "the remaining steps until it is approved (rejected = they never run)";
        addRendered("title", action.title, "Approval needed");
        if (str(action.approver)) rendered.approver = str(action.approver);
        gate = "approval";
        break;
      }
      case "send_email": {
        const to = workflowRecipient(record).email;
        if (str(action.recipient) && str(action.recipient) !== "record") {
          step.status = "skipped";
          step.detail = `skipped: “${str(action.recipient)}” recipient is not supported yet`;
          break;
        }
        addRendered("subject", action.subject, "Update from YourBizz");
        addRendered("body", action.body ?? action.message,
          "Hello! Here's an update on your enquiry.");
        if (!to) { step.status = "skipped"; step.detail = "skipped: no email on record"; }
        else if (record.do_not_contact === true) {
          step.status = "skipped"; step.detail = "skipped: recipient is do-not-contact";
        } else step.detail = `would email ${to} (live run also checks the unsubscribe/suppression and do-not-contact lists)`;
        break;
      }
      case "send_whatsapp": {
        const phone = workflowRecipient(record).phone;
        if (str(action.recipient) && str(action.recipient) !== "record") {
          step.status = "skipped";
          step.detail = `skipped: “${str(action.recipient)}” recipient is not supported yet`;
          break;
        }
        addRendered("body", action.body ?? action.message,
          "Hello! Thanks for reaching out.");
        if (!phone) { step.status = "skipped"; step.detail = "skipped: no phone on record"; }
        else if (record.do_not_contact === true) {
          step.status = "skipped"; step.detail = "skipped: recipient is do-not-contact";
        } else if (record.whatsapp_opt_in === false) {
          step.status = "skipped"; step.detail = "skipped: recipient has not opted in to WhatsApp";
        } else step.detail = `would WhatsApp ${phone} (live run also verifies recorded opt-in)`;
        break;
      }
      case "create_task":
        addRendered("title", action.title, "Follow up");
        addRendered("description", action.description);
        step.detail = "would create a task";
        break;
      case "notify_team":
        addRendered("title", action.title, "Workflow alert");
        addRendered("body", action.body ?? action.message);
        step.detail = "would notify workspace members";
        break;
      case "create_case":
        addRendered("subject", action.subject, "Follow-up needed");
        addRendered("description", action.description);
        step.detail = "would create a ticket";
        break;
      case "log_activity":
        addRendered("subject", action.subject, "Workflow note");
        addRendered("body", action.body);
        step.detail = "would log an activity note";
        break;
      case "set_lead_status":
        step.detail = conditionEquals(record.status, action.status)
          ? `skipped: lead already ${String(action.status)} (loop guard)`
          : `would set lead status → ${String(action.status ?? "")}`;
        if (step.detail.startsWith("skipped")) step.status = "skipped";
        break;
      case "update_deal_stage":
        step.detail = conditionEquals(record.stage, action.stage)
          ? `skipped: deal already at ${String(action.stage)} (loop guard)`
          : `would move deal stage → ${String(action.stage ?? "")}`;
        if (step.detail.startsWith("skipped")) step.status = "skipped";
        break;
      case "webhook_post":
        if (!isPublicHttpsUrl(str(action.url))) {
          step.status = "skipped";
          step.detail = "skipped: webhook URL must be https on a public host";
        } else step.detail = `would POST a minimal event to ${str(action.url)}`;
        break;
      case "assign_owner": {
        const table = resolveActionTable(action, record, ctxTable);
        const owner = str(action.owner_id ?? action.assignee_id ?? action.profile_id);
        if (!owner) {
          step.status = "skipped";
          step.detail = "skipped: no owner chosen for assign_owner";
        } else if (!table || !OWNER_TABLES.includes(table)) {
          step.status = "skipped";
          step.detail = "skipped: could not tell which record to assign";
        } else if (str(record.owner_id) === owner) {
          step.status = "skipped";
          step.detail = "skipped: already assigned to that owner (loop guard)";
        } else step.detail =
          `would assign ${table} record to ${owner} (live run checks they are a workspace member)`;
        break;
      }
      case "create_deal":
        addRendered("title", action.title, "Deal for {{name}}");
        step.detail = "would create a deal";
        break;
      case "create_invoice_draft":
        addRendered("customer_name", action.customer_name, "{{name}}");
        addRendered("title", action.title ?? action.item_description, "Services");
        addRendered("notes", action.notes);
        step.detail = "would create a draft invoice (not sent, not paid)";
        break;
      case "create_project":
        addRendered("name", action.name ?? action.title, "Project for {{name}}");
        addRendered("description", action.description);
        step.detail = "would create a project";
        break;
      case "update_field": {
        const check = validateUpdateField(action, record, ctxTable);
        if (!check.ok) { step.status = "skipped"; step.detail = check.reason; }
        else if (conditionEquals(record[check.field], check.value)) {
          step.status = "skipped";
          step.detail = `skipped: ${check.field} already ${JSON.stringify(check.value)} (loop guard)`;
        } else step.detail =
          `would set ${check.table}.${check.field} → ${JSON.stringify(check.value)}`;
        break;
      }
      default:
        step.status = "unknown";
        step.detail = `unknown action: ${type} — live run would skip it`;
    }
    if (Object.keys(rendered).length) step.rendered = rendered;
    if (step.missingTags.length)
      step.detail += missingNote(step.missingTags);
    steps.push(step);
  });

  return { conditions, steps,
           results: steps.map((s) => `[dry-run] ${s.type}: ${s.detail}`) };
}

/* ================= delay + approval parking ================= */

// Parked approval steps must never become cron-due on their own:
// resumeWorkflowApproval() is the only way they run.
const APPROVAL_PARK_RUN_AT = "2999-01-01T00:00:00.000Z";

interface ExecuteOutcome {
  results: string[];
  waitingApprovalId?: string;
}

async function parkActions(
  svc: SupabaseClient, orgId: string, workflowId: string,
  actions: WorkflowAction[], record: Rec, runAt: string,
): Promise<boolean> {
  const { error } = await svc.from("workflow_delayed_runs").insert({
    org_id: orgId, workflow_id: workflowId, actions, status: "pending",
    record: stampedRecord(record, workflowId), run_at: runAt,
  }).then((r) => r, () => ({ error: { message: "unavailable" } }));
  return !error;
}

/** Create the approval request + task. Returns approval id or null. */
async function createApprovalRequest(
  svc: SupabaseClient, orgId: string,
  action: WorkflowAction, record: Rec, ctx: RunContext,
  remainingCount: number,
): Promise<{ id: string; title: string } | null> {
  const title = renderMergeTags(
    str(action.title) || "Approval needed: {{name}}", record).text
    .slice(0, 160) || "Approval needed";
  const approver = str(action.approver);
  const detail = [
    str(action.description ?? action.body) &&
      renderMergeTags(str(action.description ?? action.body), record).text,
    ctx.workflowName ? `Workflow: ${ctx.workflowName}` : "",
    ctx.event ? `Trigger: ${ctx.event}` : "",
    record.id ? `Record: ${String(record.id)}` : "",
    approver ? `Approver: ${approver}` : "",
    remainingCount
      ? `${remainingCount} workflow step(s) are paused until this is approved.`
      : "",
  ].filter(Boolean).join("\n");
  const amount = amountPaise(action, record);
  const { data, error } = await svc.from("approvals").insert({
    org_id: orgId, kind: "other", title, status: "pending",
    detail: detail || null,
    amount_paise: amount > 0 ? amount : null,
    requested_by: uuidOrNull(record.owner_id),
  }).select("id").maybeSingle()
    .then((r) => r, () => ({ data: null, error: { message: "unavailable" } }));
  if (error || !data?.id) return null;
  // Task for the approver (explicit member, else record owner).
  const approverId = str(action.approver_id ?? action.owner_id);
  const taskOwner = approverId && await isOrgMember(svc, orgId, approverId)
    ? approverId : uuidOrNull(record.owner_id);
  await svc.from("tasks").insert({
    org_id: orgId, owner_id: taskOwner,
    title: `Approval needed: ${title}`.slice(0, 200),
    description: detail,
    due_at: new Date(Date.now() + 86400000).toISOString(),
    priority: "high",
    related_id: uuidOrNull(record.id),
  }).then(() => undefined, () => undefined);
  if (taskOwner) {
    await svc.from("notifications").insert({
      org_id: orgId, profile_id: taskOwner,
      title: "Approval needed", body: title, link: "/dashboard/approvals",
    }).then(() => undefined, () => undefined);
  }
  return { id: data.id as string, title };
}

/** Run an action list, honouring delay (park remainder) and approval
 *  (create request, park remainder behind a gate, stop). Without a
 *  workflowId there is nowhere to park, so delay is skipped (legacy
 *  direct-run behaviour) and approval stops the rest honestly. */
async function executeActions(
  svc: SupabaseClient, orgId: string,
  actions: WorkflowAction[], record: Rec, ctx: RunContext,
): Promise<ExecuteOutcome> {
  const results: string[] = [];
  const expanded = expandBranches(actions ?? []);
  for (let i = 0; i < expanded.length; i++) {
    const action = expanded[i];
    if (action.type === "branch") {
      const decision = branchDecision(action, record);
      results.push(decision.detail);
      const chosen = (decision.take === "then" ? action.then : action.else) as
        WorkflowAction[] | undefined;
      // Chosen steps + everything after the branch run as one list,
      // so delay/approval inside a branch parks the true remainder.
      const rest = await executeActions(svc, orgId,
        [...(chosen ?? []), ...expanded.slice(i + 1)], record, ctx);
      results.push(...rest.results);
      return { results, waitingApprovalId: rest.waitingApprovalId };
    }
    if (action.type === "delay") {
      const remaining = expanded.slice(i + 1);
      if (!remaining.length) { results.push("delay with no steps after it"); break; }
      if (!ctx.workflowId) { results.push("delay skipped in direct run"); continue; }
      const runAt = delayRunAt(action);
      const parked = await parkActions(svc, orgId, ctx.workflowId, remaining,
        record, runAt.toISOString());
      results.push(parked
        ? `delayed ${remaining.length} step(s) until ${runAt.toISOString()}`
        : `failed: could not schedule the ${remaining.length} delayed step(s) — they were not run`);
      break;
    }
    if (action.type === "approval" || action.type === "request_approval") {
      const remaining = expanded.slice(i + 1);
      const approval = await createApprovalRequest(
        svc, orgId, action, record, ctx, remaining.length);
      if (!approval) {
        results.push("failed: approval request could not be created — remaining steps were not run");
        break;
      }
      if (!remaining.length) {
        results.push(`approval requested (${approval.id}) — no steps after it`);
        return { results, waitingApprovalId: approval.id };
      }
      if (!ctx.workflowId) {
        results.push(`approval requested (${approval.id}); remaining ${remaining.length} step(s) not run — direct runs cannot pause, re-run after approval`);
        return { results, waitingApprovalId: approval.id };
      }
      const parked = await parkActions(svc, orgId, ctx.workflowId,
        [{ type: "approval_gate", approval_id: approval.id }, ...remaining],
        record, APPROVAL_PARK_RUN_AT);
      results.push(parked
        ? `approval requested (${approval.id}) — run paused, ${remaining.length} step(s) waiting for approval`
        : `approval requested (${approval.id}) but the remaining ${remaining.length} step(s) could not be parked — they were not run; re-run after approval`);
      return { results, waitingApprovalId: approval.id };
    }
    if (action.type === "approval_gate") {
      // Reached only via cron/direct run of a parked list (resume
      // strips the gate itself). Never run past an undecided gate.
      const approvalId = str(action.approval_id);
      const { data } = approvalId
        ? await svc.from("approvals").select("status")
            .eq("id", approvalId).eq("org_id", orgId).maybeSingle()
            .then((r) => r, () => ({ data: null }))
        : { data: null };
      if (data?.status === "approved") {
        results.push("approval approved — continuing");
        continue;
      }
      results.push(data?.status === "rejected"
        ? "approval rejected — remaining steps cancelled"
        : "waiting for approval — remaining steps not run");
      break;
    }
    try {
      results.push(await runAction(svc, orgId, action, record, ctx));
    } catch (e) {
      results.push(`failed: ${(e as Error).message}`);
    }
  }
  return { results };
}

/**
 * Call after an approval is decided: runs the steps parked behind it
 * (approved) or cancels them (rejected). Still-pending is a no-op
 * that reports waiting. Safe to call repeatedly — parked rows are
 * claimed pending→processing/done before anything executes.
 */
export async function resumeWorkflowApproval(
  svc: SupabaseClient, orgId: string, approvalId: string,
): Promise<{ status: string; resumed: number; results: string[] }> {
  const { data: approval } = await svc.from("approvals")
    .select("id, status").eq("id", approvalId).eq("org_id", orgId)
    .maybeSingle().then((r) => r, () => ({ data: null }));
  if (!approval) return { status: "not_found", resumed: 0, results: [] };
  if (approval.status === "pending")
    return { status: "waiting", resumed: 0, results: ["approval still pending"] };

  // Server-side gate lookup (jsonb containment) instead of scanning
  // the org's pending delayed runs: the old scan capped at 200 rows,
  // so an approval parked behind >200 pending delays never resumed,
  // and every resume transferred up to 200 full action lists. Stale
  // 'processing' rows are included so a resume that crashed
  // mid-execute can be reclaimed instead of stranding the steps.
  // Falls back to the scan if containment is unavailable.
  let parked: Rec[] | null = null;
  try {
    const { data, error } = await svc.from("workflow_delayed_runs")
      .select("*").eq("org_id", orgId)
      .in("status", ["pending", "processing"])
      .contains("actions", [{ type: "approval_gate", approval_id: approvalId }])
      .order("created_at", { ascending: true }).limit(50)
      .then((r) => r, () => ({ data: null, error: { message: "unavailable" } }));
    if (!error && data) parked = data as Rec[];
  } catch { /* fall through to scan */ }
  if (!parked) {
    const { data } = await svc.from("workflow_delayed_runs")
      .select("*").eq("org_id", orgId).eq("status", "pending")
      .order("created_at", { ascending: true }).limit(200)
      .then((r) => r, () => ({ data: null }));
    parked = (data ?? []) as Rec[];
  }
  const staleBefore = Date.now() - 10 * 60 * 1000;
  const mine = parked.filter((run) =>
    Array.isArray(run.actions) &&
    (run.actions as WorkflowAction[]).some((a) =>
      a.type === "approval_gate" && str(a.approval_id) === approvalId) &&
    (run.status === "pending" ||
      (run.status === "processing" &&
        (!run.claimed_at ||
          new Date(String(run.claimed_at)).getTime() < staleBefore))));

  const results: string[] = [];
  let resumed = 0;
  for (const run of mine) {
    // Claim first so a double-decide / double-call cannot double-run.
    // Reclaiming a stale processing row also matches its exact prior
    // claimed_at stamp, so two reclaimers cannot both win.
    const claimStamp = new Date().toISOString();
    const guardClaim = <T extends {
      eq: (k: string, v: unknown) => T;
      is: (k: string, v: null) => T;
    }>(q: T): T => {
      let guarded = q.eq("id", run.id as string)
        .eq("status", String(run.status));
      if (run.status === "processing")
        guarded = run.claimed_at
          ? guarded.eq("claimed_at", run.claimed_at as string)
          : guarded.is("claimed_at", null);
      return guarded;
    };
    let claimedStatus = "processing";
    let claimed = await guardClaim(svc.from("workflow_delayed_runs")
      .update({ status: "processing", claimed_at: claimStamp }))
      .select("id").maybeSingle()
      .then((r) => r, () => ({ data: null, error: { message: "unavailable" } }));
    if (!claimed.data && claimed.error) {
      // Pre-20261222100000: no 'processing' status / claimed_at
      // column — claim to done (still atomic on the prior status).
      claimedStatus = "done";
      claimed = await guardClaim(svc.from("workflow_delayed_runs")
        .update({ status: "done" }))
        .select("id").maybeSingle()
        .then((r) => r, () => ({ data: null, error: { message: "unavailable" } }));
    }
    if (!claimed.data) continue; // someone else resumed it
    resumed++;
    const actions = (run.actions as WorkflowAction[])
      .filter((a) => !(a.type === "approval_gate" &&
                       str(a.approval_id) === approvalId));
    const record = isRec(run.record) ? run.record : {};
    let runResults: string[];
    let runStatus: string;
    if (approval.status === "approved") {
      try {
        const outcome = await executeActions(svc, orgId, actions, record, {
          workflowId: run.workflow_id as string,
          recordTable: resolveActionTable({ type: "" }, record, null),
        });
        runResults = outcome.results;
        runStatus = outcome.waitingApprovalId ? "waiting"
          : runResults.some((r) => r.startsWith("failed")) ? "failed" : "done";
      } catch (e) {
        runResults = [`failed: ${e instanceof Error ? e.message : "resume failed"}`];
        runStatus = "failed";
      }
    } else {
      runResults = [`approval rejected — ${actions.length} parked step(s) cancelled`];
      runStatus = "skipped";
    }
    results.push(...runResults);
    // Delayed-run status check has no waiting/skipped: parked row is
    // done either way; the workflow_runs log carries the true state.
    // Guarded by our claim so a stale-reclaimer that already
    // finished the row is not overwritten by this late write.
    let finishQuery = svc.from("workflow_delayed_runs")
      .update({ status: runStatus === "failed" ? "failed" : "done" })
      .eq("id", run.id as string).eq("status", claimedStatus);
    if (claimedStatus === "processing")
      finishQuery = finishQuery.eq("claimed_at", claimStamp);
    await finishQuery.then(() => undefined, () => undefined);
    const log = {
      workflow_id: run.workflow_id,
      record_id: uuidOrNull(record.id),
      status: runStatus,
      detail: { approval_id: approvalId, approval_status: approval.status,
                waiting_approval: runStatus === "waiting",
                results: runResults },
    };
    const { error: logError } = await svc.from("workflow_runs").insert(log)
      .then((r) => r, () => ({ error: { message: "unavailable" } }));
    if (logError && runStatus === "waiting")
      await svc.from("workflow_runs")
        .insert({ ...log, status: "processing" })
        .then(() => undefined, () => undefined);
  }
  return { status: String(approval.status), resumed, results };
}

/* ================= firing ================= */

/**
 * Fire all active workflows for an event. Trigger conditions are
 * evaluated before any step runs; runs are logged to workflow_runs.
 * Failures in one action never block the others or the triggering
 * mutation.
 *
 * Idempotency: when the caller passes the domain event id (outbox
 * delivery), each workflow first CLAIMS its run row
 * (unique (event_id, workflow_id), migration 20261222100000) — an
 * outbox re-delivery after a crash hits the unique index and skips
 * instead of re-sending/re-creating. Pre-migration the claim insert
 * fails because the event_id column / 'processing' status do not
 * exist yet and we degrade to the old run-then-log behaviour. A
 * TRANSIENT claim failure is different: executing unclaimed would
 * double-run on outbox retry, so with opts.throwOnError (the outbox
 * consumer) it throws and the delivery retries instead. Likewise a
 * failed workflows lookup throws under throwOnError rather than
 * looking exactly like "no workflows" and marking the event done.
 * Direct callers keep the legacy never-throw behaviour.
 */
export async function fireWorkflows(
  svc: SupabaseClient,
  orgId: string,
  event: WorkflowEvent,
  record: Rec,
  opts: { eventId?: string | null; throwOnError?: boolean } = {}
): Promise<void> {
  const { data: workflows, error: lookupError } = await svc
    .from("workflows")
    .select("id, org_id, name, conditions, actions")
    .eq("org_id", orgId)
    .eq("trigger_event", event)
    .eq("is_active", true)
    .then((r) => r, () => ({ data: null, error: { message: "unavailable" } }));
  if (lookupError) {
    if (opts.throwOnError)
      throw new Error(`workflow lookup failed: ${lookupError.message}`);
    return;
  }
  if (!workflows?.length) return;
  const recordTable = tableForEvent(event) ??
    normalizeRecordTable(record._table ?? record.table ?? record.record_type);

  for (const wf of workflows as WorkflowRow[]) {
    let claimId: string | null = null;
    if (opts.eventId) {
      const { data: claim, error: claimError } = await svc
        .from("workflow_runs")
        .insert({
          workflow_id: wf.id,
          record_id: uuidOrNull(record.id),
          status: "processing",
          event_id: opts.eventId,
          detail: { event },
        })
        .select("id").maybeSingle()
        .then((r) => r, () => ({ data: null, error: { message: "unavailable" } }));
      if (claim?.id) claimId = claim.id as string;
      else if (claimError && /duplicate|unique/i.test(claimError.message))
        continue; // already handled for this event — never re-run
      else if (claimError && opts.throwOnError &&
               !/event_id|schema cache|column|workflow_runs_status_check/i
                 .test(claimError.message))
        // Transient claim failure: do not execute unclaimed (the
        // outbox retry would run this workflow a second time).
        // Workflows already finished above claim-skip on retry.
        throw new Error(`workflow claim failed: ${claimError.message}`);
    }
    const finishRun = async (
      status: string, detail: Rec,
    ): Promise<boolean> => {
      if (claimId) {
        const { error } = await svc.from("workflow_runs")
          .update({ status, detail }).eq("id", claimId)
          .then((r) => r, () => ({ error: { message: "unavailable" } }));
        return !error;
      }
      const { error } = await svc.from("workflow_runs").insert({
        workflow_id: wf.id,
        record_id: uuidOrNull(record.id),
        status, detail,
      }).then((r) => r, () => ({ error: { message: "unavailable" } }));
      return !error;
    };

    // One workflow throwing unexpectedly must neither block its
    // siblings nor leave its claim stuck in 'processing' (which
    // would make every outbox retry claim-skip it forever).
    try {
    const guard = workflowLoopGuard({
      workflowId: wf.id, event, record,
      conditions: wf.conditions, actions: wf.actions,
      selfWrite: isSelfTriggeredWrite(orgId, recordTable, record, wf.id),
    });
    if (guard.skip) {
      await finishRun("skipped", { event, reason: guard.reason });
      continue;
    }
    const evaluation = evaluateConditions(wf.conditions, record);
    if (!evaluation.matched) {
      await finishRun("skipped", {
        event, reason: "conditions not met",
        condition_detail: evaluation.detail,
      });
      continue;
    }
    const { results, waitingApprovalId } = await executeActions(
      svc, orgId, wf.actions ?? [], record,
      { workflowId: wf.id, workflowName: wf.name, event, recordTable });
    if (waitingApprovalId) {
      const detail = { event, results, waiting_approval: true,
                       approval_id: waitingApprovalId };
      // "waiting" needs a status-check widening migration; until then
      // the claim row stays "processing" with the honest detail —
      // a paused run is never logged as done.
      if (!(await finishRun("waiting", detail)))
        await finishRun("processing", detail);
      continue;
    }
    await finishRun(
      results.some((r) => r.startsWith("failed")) ? "failed" : "done",
      { event, results,
        ...(evaluation.enforced
          ? { condition_detail: evaluation.detail } : {}) });
    } catch (e) {
      await finishRun("failed", {
        event,
        results: [`failed: ${e instanceof Error ? e.message : "workflow failed"}`],
      }).catch(() => false);
    }
  }
}

/** Convenience: audit + workflow fire after a mutation. */
export async function afterMutation(
  svc: SupabaseClient,
  input: {
    orgId: string;
    actorId: string | null;
    action: string;
    targetType: string;
    targetId?: string | null;
    detail?: Rec;
    event?: WorkflowEvent;
    record?: Rec;
  }
): Promise<void> {
  await logAudit(svc, {
    orgId: input.orgId,
    actorId: input.actorId,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    detail: input.detail,
  });
  if (input.event && input.record) {
    await fireWorkflows(svc, input.orgId, input.event, input.record);
  }
}

/** Run a stored action list (delayed runs, webhook triggers).
 *  opts.dryRun simulates with zero writes/sends and returns the
 *  per-step dry-run lines; pass conditions/triggerEvent so the
 *  simulation matches a live fire. opts.workflowId lets delay /
 *  approval steps park their remainder instead of stopping. */
export async function runWorkflowActions(
  svc: SupabaseClient, orgId: string,
  actions: WorkflowAction[],
  record: Rec,
  opts: { dryRun?: boolean; conditions?: unknown;
          triggerEvent?: string; workflowId?: string;
          workflowName?: string } = {},
): Promise<string[]> {
  if (opts.dryRun)
    return dryRunWorkflow({ conditions: opts.conditions, actions, record,
                            triggerEvent: opts.triggerEvent }).results;
  const { results } = await executeActions(svc, orgId, actions, record, {
    workflowId: opts.workflowId, workflowName: opts.workflowName,
    event: opts.triggerEvent,
    recordTable: opts.triggerEvent ? tableForEvent(opts.triggerEvent) : null,
  });
  return results;
}

/**
 * Process due delayed workflow runs — the ONE implementation behind
 * the daily cron and the frequent /api/cron/tick pinger, so delay
 * granularity is the tick interval, not a day. Each run is claimed
 * atomically (pending→processing with a fresh claim stamp; stale
 * processing rows reclaimed after 10 min) so overlapping ticks
 * cannot double-execute. Approval-parked rows sit behind a
 * far-future run_at and are never due here.
 */
export async function processDueDelayedRuns(
  svc: SupabaseClient, limit = 100, now = new Date(),
): Promise<{ due: number; ran: number; failed: number }> {
  const summary = { due: 0, ran: 0, failed: 0 };
  const staleBefore = new Date(now.getTime() - 10 * 60 * 1000).toISOString();
  let { data: delayed } = await svc.from("workflow_delayed_runs")
    .select("*")
    .or(`and(status.eq.pending,run_at.lte.${now.toISOString()}),` +
        `and(status.eq.processing,claimed_at.lt.${staleBefore})`)
    .order("run_at", { ascending: true }).limit(limit)
    .then((r) => r, () => ({ data: null }));
  if (!delayed) {
    ({ data: delayed } = await svc.from("workflow_delayed_runs")
      .select("*").eq("status", "pending")
      .lte("run_at", now.toISOString()).limit(limit)
      .then((r) => r, () => ({ data: null })));
  }
  summary.due = delayed?.length ?? 0;
  for (const run of delayed ?? []) {
    const claimStamp = new Date().toISOString();
    let claimQuery = svc.from("workflow_delayed_runs")
      .update({ status: "processing", claimed_at: claimStamp })
      .eq("id", run.id).eq("status", run.status);
    claimQuery = run.claimed_at
      ? claimQuery.eq("claimed_at", run.claimed_at)
      : claimQuery.is("claimed_at", null);
    const { data: claimed, error: claimError } = await claimQuery
      .select("id").maybeSingle()
      .then((r) => r, () => ({ data: null, error: { message: "unavailable" } }));
    if (!claimed && !claimError) continue;
    let fallbackClaim = false;
    if (!claimed && claimError) {
      const { data: fallback } = await svc.from("workflow_delayed_runs")
        .update({ status: "done" })
        .eq("id", run.id).eq("status", "pending")
        .select("id").maybeSingle().then((r) => r, () => ({ data: null }));
      if (!fallback) continue;
      fallbackClaim = true;
    }
    let results: string[];
    try {
      results = await runWorkflowActions(
        svc, run.org_id,
        (Array.isArray(run.actions) ? run.actions : []) as WorkflowAction[],
        (run.record ?? {}) as Rec,
        { workflowId: run.workflow_id });
    } catch (e) {
      results = [`failed: ${e instanceof Error ? e.message : "workflow actions failed"}`];
    }
    const failed = results.some((r) => r.startsWith("failed"));
    let finishQuery = svc.from("workflow_delayed_runs")
      .update({ status: failed ? "failed" : "done" }).eq("id", run.id);
    finishQuery = fallbackClaim
      ? finishQuery.eq("status", "done")
      : finishQuery.eq("status", "processing").eq("claimed_at", claimStamp);
    const { data: finished } = await finishQuery
      .select("id").maybeSingle().then((r) => r, () => ({ data: null }));
    if (!finished) continue;
    summary.ran++;
    if (failed) summary.failed++;
    await svc.from("workflow_runs").insert({
      workflow_id: run.workflow_id,
      status: failed ? "failed" : "done",
      detail: { delayed: true, results },
    }).then(() => undefined, () => undefined);
  }
  return summary;
}
