/**
 * Typed tool registry — pure definitions (Phase 4, spec §4B/§5/§11).
 *
 * Every cross-app operation Urbis (or the journey UI) may run is an
 * allowlisted tool here: app + permission, risk, approval policy and
 * an argument validator. Handlers live in tool-service.ts and call
 * real domain logic — never arbitrary tables. There is deliberately
 * no tool for placeholder features, payment collection, payroll runs
 * or deletes; Phase 6 sends are consent-gated and approval-bound,
 * and payroll is aggregate read-only for owner/admin.
 *
 * Tenant rule (§18.13): arguments NEVER carry workspace/user identity.
 * Validators strip org/user keys, so a prompt-injected org_id cannot
 * redirect a tool at another workspace; the session context decides.
 */
import {
  minRoleError, permissionError, type MinRole, type PermissionContext,
} from "./permissions.ts";

export type ToolRisk = "read" | "write" | "external" | "destructive";

export interface ToolDef {
  name: string;
  app: string;
  /** Additional apps the handler touches (permission-checked too). */
  alsoApps?: string[];
  risk: ToolRisk;
  /** Write tools always need a previewed, approval-bound proposal. */
  requiresApproval: boolean;
  /**
   * Extra-strict role gate on top of app access (Phase 6): payroll is
   * owner/admin only; finance figures need manager+. Custom roles
   * never widen this.
   */
  minRole?: MinRole;
  description: string;
  validate: (args: Record<string, unknown>) => Record<string, unknown>;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Identity keys an argument payload may never smuggle in. */
const FORBIDDEN_KEYS = new Set([
  "org_id", "orgId", "organization_id", "workspace_id", "workspaceId",
  "user_id", "userId", "actor_id", "owner_id", "role", "customPermissions",
]);

export function stripIdentityKeys(
  args: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args ?? {}))
    if (!FORBIDDEN_KEYS.has(k)) out[k] = v;
  return out;
}

function reqUuid(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== "string" || !UUID_RE.test(v))
    throw new Error(`${key} must be a record id`);
  return v;
}
function optText(args: Record<string, unknown>, key: string, max: number) {
  const v = args[key];
  if (v == null || v === "") return undefined;
  if (typeof v !== "string") throw new Error(`${key} must be text`);
  return v.trim().slice(0, max) || undefined;
}
function reqText(args: Record<string, unknown>, key: string, max: number) {
  const v = optText(args, key, max);
  if (!v) throw new Error(`${key} is required`);
  return v;
}
function optUuid(args: Record<string, unknown>, key: string) {
  return args[key] == null || args[key] === "" ? undefined : reqUuid(args, key);
}
function enumArg(
  args: Record<string, unknown>, key: string,
  allowed: string[], fallback?: string
) {
  const v = args[key] == null || args[key] === "" ? fallback : String(args[key]);
  if (v == null) return undefined;
  if (!allowed.includes(v))
    throw new Error(`${key} must be one of: ${allowed.join(", ")}`);
  return v;
}
function optInt(
  args: Record<string, unknown>, key: string, min: number, max: number
) {
  if (args[key] == null || args[key] === "") return undefined;
  const n = Number(args[key]);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new Error(`${key} must be a whole number ${min}–${max}`);
  return n;
}
function optDate(args: Record<string, unknown>, key: string) {
  const v = optText(args, key, 10);
  if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v))
    throw new Error(`${key} must be a date (YYYY-MM-DD)`);
  return v;
}
function optPaise(args: Record<string, unknown>, key: string) {
  const v = args[key];
  if (v == null) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100_000_000_00)
    throw new Error(`${key} must be a non-negative amount`);
  return Math.round(n);
}

export interface QuoteItemArg {
  description: string;
  qty: number;
  unit_price_paise: number;
}

function quoteItems(args: Record<string, unknown>): QuoteItemArg[] {
  const raw = args.items;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50)
    throw new Error("items must list 1–50 quote lines");
  return raw.map((row, i) => {
    const r = (row ?? {}) as Record<string, unknown>;
    const qty = Number(r.qty ?? 1);
    if (!Number.isInteger(qty) || qty < 1 || qty > 100000)
      throw new Error(`items[${i}].qty must be a whole number ≥ 1`);
    return {
      description: reqText(r, "description", 200),
      qty,
      unit_price_paise: optPaise(r, "unit_price_paise") ?? 0,
    };
  });
}

export const TOOLS: Record<string, ToolDef> = {
  "crm.customer_360": {
    name: "crm.customer_360",
    app: "crm",
    risk: "read",
    requiresApproval: false,
    description:
      "Retrieve one customer's authorised profile + cross-app timeline with source links (CRM, Quotes, Books, Desk, Forms as permitted).",
    validate: (a) => ({
      kind: ["lead", "contact", "account"].includes(String(a.kind))
        ? String(a.kind)
        : (() => { throw new Error("kind must be lead, contact or account"); })(),
      id: reqUuid(a, "id"),
    }),
  },
  "crm.search_customers": {
    name: "crm.search_customers",
    app: "crm",
    risk: "read",
    requiresApproval: false,
    description: "Search leads/contacts/accounts in this workspace by name, company, email or phone.",
    validate: (a) => ({ query: reqText(a, "query", 80) }),
  },
  "crm.qualify_lead": {
    name: "crm.qualify_lead",
    app: "crm",
    risk: "write",
    requiresApproval: true,
    description:
      "Qualify a lead: create its Deal + follow-up Task and mark the lead qualified (idempotent per lead).",
    validate: (a) => ({
      lead_id: reqUuid(a, "lead_id"),
      deal_title: optText(a, "deal_title", 160),
      amount_paise: optPaise(a, "amount_paise"),
      task_title: optText(a, "task_title", 160),
      due_days: (() => {
        const n = a.due_days == null ? undefined : Number(a.due_days);
        if (n != null && (!Number.isInteger(n) || n < 0 || n > 365))
          throw new Error("due_days must be 0–365");
        return n;
      })(),
    }),
  },
  "quotes.create_draft": {
    name: "quotes.create_draft",
    app: "quotes",
    alsoApps: ["crm"],
    risk: "write",
    requiresApproval: true,
    description:
      "Create a draft Quote (never sent) linked to a Deal, with priced line items.",
    validate: (a) => ({
      deal_id: reqUuid(a, "deal_id"),
      items: quoteItems(a),
      notes: optText(a, "notes", 500),
    }),
  },
  "quotes.mark_accepted": {
    name: "quotes.mark_accepted",
    app: "quotes",
    risk: "write",
    requiresApproval: true,
    description:
      "Mark a quote accepted (the customer said yes — a human confirms this, Urbis never assumes it).",
    validate: (a) => ({ quote_id: reqUuid(a, "quote_id") }),
  },
  "books.invoice_draft_from_quote": {
    name: "books.invoice_draft_from_quote",
    app: "books",
    alsoApps: ["quotes"],
    risk: "write",
    requiresApproval: true,
    description:
      "Create a Books invoice DRAFT from an accepted quote using existing GST/discount logic. Never sent, never charged.",
    validate: (a) => ({ quote_id: reqUuid(a, "quote_id") }),
  },
  "crm.create_task": {
    name: "crm.create_task",
    app: "crm",
    risk: "write",
    requiresApproval: true,
    description: "Create a follow-up task, optionally linked to a lead/contact/account/deal/case.",
    validate: (a) => ({
      title: reqText(a, "title", 160),
      due_days: (() => {
        const n = a.due_days == null ? undefined : Number(a.due_days);
        if (n != null && (!Number.isInteger(n) || n < 0 || n > 365))
          throw new Error("due_days must be 0–365");
        return n;
      })(),
      related_type: ["lead", "contact", "account", "deal", "case"].includes(
        String(a.related_type)
      )
        ? String(a.related_type)
        : undefined,
      related_id: a.related_id == null ? undefined : reqUuid(a, "related_id"),
    }),
  },
  // Phase 5 custom apps: published custom modules only, per-entity
  // permissions re-checked in the handler; drafts/test records are
  // never exposed to Urbis.
  "custom.search_records": {
    name: "custom.search_records",
    app: "crm",
    risk: "read",
    requiresApproval: false,
    description:
      "Search live records of published custom modules/apps in this workspace by title or field value.",
    validate: (a) => ({
      query: reqText(a, "query", 80),
      module_slug: optText(a, "module_slug", 60),
    }),
  },
  "custom.create_record": {
    name: "custom.create_record",
    app: "crm",
    risk: "write",
    requiresApproval: true,
    description:
      "Create a live record in a published custom module (values validated against the module's fields). Draft modules are refused.",
    validate: (a) => {
      const slug = reqText(a, "module_slug", 60);
      if (!/^[a-z0-9][a-z0-9-]{0,49}$/.test(slug))
        throw new Error("module_slug must be a module slug");
      const rawValues = (a.values ?? {}) as Record<string, unknown>;
      if (typeof rawValues !== "object" || Array.isArray(rawValues))
        throw new Error("values must be an object of field values");
      const values: Record<string, string | boolean> = {};
      for (const [k, v] of Object.entries(rawValues).slice(0, 30)) {
        if (!/^[a-z0-9_]{1,50}$/.test(k)) throw new Error(`values.${k} is not a field key`);
        values[k] = typeof v === "boolean" ? v : String(v).slice(0, 1000);
      }
      return { module_slug: slug, title: reqText(a, "title", 200), values };
    },
  },

  /* ---------- Phase 6: Do/Insights breadth (spec §11-12) ----------
   * Only integration-tested capabilities are enabled here. Anything
   * not listed (payments, deletes, payroll runs, broadcasts to
   * unconsented numbers, …) is honestly unavailable — see
   * UNAVAILABLE_CAPABILITIES below. Sends are external-risk,
   * approval-bound and consent-rechecked at execute time. */
  "books.invoice_status": {
    name: "books.invoice_status",
    app: "books",
    risk: "read",
    requiresApproval: false,
    minRole: "manager",
    description:
      "Invoice status/outstanding summary from Books (open, overdue, paid), optionally filtered by customer or invoice number.",
    validate: (a) => ({
      filter: enumArg(a, "filter", ["open", "overdue", "paid", "all"], "open"),
      query: optText(a, "query", 80),
    }),
  },
  "books.reminder_draft": {
    name: "books.reminder_draft",
    app: "books",
    risk: "write",
    requiresApproval: true,
    minRole: "manager",
    description:
      "Draft a payment-reminder follow-up task for an unpaid invoice. Nothing is emailed — a human reviews and sends from Books.",
    validate: (a) => ({ invoice_id: reqUuid(a, "invoice_id") }),
  },
  "inventory.stock_lookup": {
    name: "inventory.stock_lookup",
    app: "inventory",
    risk: "read",
    requiresApproval: false,
    description: "Look up stock quantity, reorder level and price for products matching a name/SKU.",
    validate: (a) => ({ query: reqText(a, "query", 80) }),
  },
  "inventory.low_stock": {
    name: "inventory.low_stock",
    app: "inventory",
    risk: "read",
    requiresApproval: false,
    description: "Low-stock alert list: active products at or below their reorder level.",
    validate: () => ({}),
  },
  "inventory.po_draft": {
    name: "inventory.po_draft",
    app: "inventory",
    risk: "write",
    requiresApproval: true,
    minRole: "manager",
    description:
      "Create a purchase-order DRAFT (status draft, never ordered) for one product or all low-stock items.",
    validate: (a) => ({
      product_id: optUuid(a, "product_id"),
      qty: optInt(a, "qty", 1, 100000),
      supplier_name: optText(a, "supplier_name", 120),
    }),
  },
  "pos.day_summary": {
    name: "pos.day_summary",
    app: "pos",
    risk: "read",
    requiresApproval: false,
    minRole: "manager",
    description:
      "POS day summary (sales count, total, payment-mode split, open orders) for today or a given date, from pos_sales + pos_orders.",
    validate: (a) => ({ date: optDate(a, "date") }),
  },
  "desk.create_ticket": {
    name: "desk.create_ticket",
    app: "desk",
    risk: "write",
    requiresApproval: true,
    description: "Create a Desk ticket with the workspace SLA policy applied.",
    validate: (a) => ({
      subject: reqText(a, "subject", 200),
      description: optText(a, "description", 2000),
      priority: enumArg(a, "priority", ["low", "medium", "high", "urgent"], "medium"),
      contact_id: optUuid(a, "contact_id"),
    }),
  },
  "desk.assign_ticket": {
    name: "desk.assign_ticket",
    app: "desk",
    risk: "write",
    requiresApproval: true,
    description: "Assign a Desk ticket to a workspace member.",
    validate: (a) => ({
      case_id: reqUuid(a, "case_id"),
      assignee_id: reqUuid(a, "assignee_id"),
    }),
  },
  "desk.update_ticket_status": {
    name: "desk.update_ticket_status",
    app: "desk",
    risk: "write",
    requiresApproval: true,
    description:
      "Change a Desk ticket status. Resolving/closing may WhatsApp the linked contact if they opted in (disclosed in preview).",
    validate: (a) => ({
      case_id: reqUuid(a, "case_id"),
      status: enumArg(a, "status",
        ["open", "in_progress", "waiting", "resolved", "closed"]),
    }),
  },
  "whatsapp.send_message": {
    name: "whatsapp.send_message",
    app: "whatsapp",
    risk: "external",
    requiresApproval: true,
    description:
      "Send one WhatsApp message to a lead/contact who explicitly opted in and is not do-not-contact. Consent is rechecked at execute time; unconfigured WhatsApp queues honestly instead of pretending delivery.",
    validate: (a) => {
      const contactId = optUuid(a, "contact_id");
      const leadId = optUuid(a, "lead_id");
      if (!contactId === !leadId)
        throw new Error("exactly one of contact_id or lead_id is required");
      return {
        contact_id: contactId, lead_id: leadId,
        body: reqText(a, "body", 4000),
      };
    },
  },
  "campaigns.audience_stats": {
    name: "campaigns.audience_stats",
    app: "campaigns",
    risk: "read",
    requiresApproval: false,
    description:
      "Subscriber/segment statistics: emailable leads, suppressed + do-not-contact exclusions, segments, and per-campaign sent/bounced when a campaign is named.",
    validate: (a) => ({ campaign_id: optUuid(a, "campaign_id") }),
  },
  "campaigns.send": {
    name: "campaigns.send",
    app: "campaigns",
    risk: "external",
    requiresApproval: true,
    minRole: "manager",
    description:
      "Send an existing campaign to its segment via the existing A/B send path. Suppressed and do-not-contact addresses are excluded; already-sent campaigns are refused; approval is bound to the exact campaign.",
    validate: (a) => ({ campaign_id: reqUuid(a, "campaign_id") }),
  },
  "projects.create_task": {
    name: "projects.create_task",
    app: "projects",
    risk: "write",
    requiresApproval: true,
    description: "Add a task to an existing project.",
    validate: (a) => ({
      project_id: reqUuid(a, "project_id"),
      title: reqText(a, "title", 200),
      priority: enumArg(a, "priority", ["low", "medium", "high", "urgent"], "medium"),
      due_date: optDate(a, "due_date"),
    }),
  },
  "projects.create_milestone": {
    name: "projects.create_milestone",
    app: "projects",
    risk: "write",
    requiresApproval: true,
    description: "Add a milestone to an existing project.",
    validate: (a) => ({
      project_id: reqUuid(a, "project_id"),
      name: reqText(a, "name", 120),
      due_date: optDate(a, "due_date"),
    }),
  },
  "projects.summary": {
    name: "projects.summary",
    app: "projects",
    risk: "read",
    requiresApproval: false,
    description: "Project status summary: open tasks, milestones done/total, overdue items, with source links.",
    validate: (a) => ({ project_id: optUuid(a, "project_id") }),
  },
  "people.headcount": {
    name: "people.headcount",
    app: "people",
    risk: "read",
    requiresApproval: false,
    minRole: "manager",
    description:
      "Headcount by status/department and pending/upcoming leave. No salary or payroll figures.",
    validate: () => ({}),
  },
  "people.payroll_summary": {
    name: "people.payroll_summary",
    app: "people",
    risk: "read",
    requiresApproval: false,
    minRole: "owner_admin",
    description:
      "Aggregate payroll totals (latest run + payslip count) — owner/admin only, never individual salaries, never exposed to lower roles.",
    validate: (a) => ({
      month: (() => {
        const v = optText(a, "month", 7);
        if (v && !/^\d{4}-\d{2}$/.test(v)) throw new Error("month must be YYYY-MM");
        return v;
      })(),
    }),
  },
  "analytics.insights": {
    name: "analytics.insights",
    app: "analytics",
    alsoApps: ["crm", "books"],
    risk: "read",
    requiresApproval: false,
    minRole: "manager",
    description:
      "Revenue / pipeline / funnel insight summary computed from real workspace rows, with source links to each app.",
    validate: (a) => ({
      focus: enumArg(a, "focus", ["revenue", "pipeline", "funnel", "all"], "all"),
    }),
  },
};

/**
 * Capabilities Urbis must honestly say are unavailable (Phase 6):
 * not allowlisted, no handler, no pretending. The NL router answers
 * these with the reason + where to do it manually.
 */
export const UNAVAILABLE_CAPABILITIES: { match: RegExp; reason: string }[] = [
  {
    match: /\b(run|process|pay|finali[sz]e)\b[^.]*\bpayroll\b|\bpayroll\b[^.]*\b(run|process|pay)\b/i,
    reason: "Urbis cannot run or pay payroll. Payroll figures are read-only for owner/admin; run payroll in People.",
  },
  {
    match: /\b(charge|collect|take|process)\b[^.]*\bpayment\b|\brefund\b/i,
    reason: "Urbis cannot charge, collect or refund payments. Use Books payment links / record a payment in Books.",
  },
  {
    match: /\bdelete\b[^.]*\b(invoices?|products?|campaigns?|employees?|projects?|payroll|payments?)\b/i,
    reason: "Urbis tools do not delete Books/Inventory/Campaigns/People/Projects records — delete from the app itself so it stays deliberate.",
  },
  {
    match: /\bbroadcast\b[^.]*\bwhatsapp\b|\bwhatsapp\b[^.]*\b(all|everyone|broadcast|bulk)\b/i,
    reason: "Urbis cannot bulk/broadcast WhatsApp. It can send one consent-checked message at a time; broadcasts stay in WhatsApp templates.",
  },
  {
    match: /\b(send|email)\b[^.]*\b(all|everyone|every)\b[^.]*\b(lead|customer|contact)/i,
    reason: "Urbis cannot bulk-email everyone directly. Create/choose a campaign and Urbis can propose sending that campaign to its consented segment.",
  },
  {
    match: /\b(adjust|change|set|update)\b[^.]*\bstock\b/i,
    reason: "Urbis cannot adjust stock quantities (that stays a deliberate Inventory action). It can look up stock, list low stock and draft a purchase order.",
  },
];

export const toolNames = () => Object.keys(TOOLS);

/** Validate + clean arguments for a tool; unknown tools are refused. */
export function validateToolArgs(
  toolName: string,
  args: Record<string, unknown>
): { tool: ToolDef; clean: Record<string, unknown> } {
  const tool = TOOLS[toolName];
  if (!tool) throw new Error(`Tool not allowlisted: ${toolName}`);
  const clean = tool.validate(stripIdentityKeys(args ?? {}));
  // Drop undefined so the approved payload is exactly what executes.
  for (const k of Object.keys(clean)) if (clean[k] === undefined) delete clean[k];
  return { tool, clean };
}

/** Permission gate used identically at plan and execute time. */
export function toolPermissionError(
  ctx: PermissionContext,
  tool: ToolDef
): string | null {
  // Extra-strict role gate first: payroll/finance figures are denied
  // to lower roles even when a custom role grants app edit.
  if (tool.minRole) {
    const err = minRoleError(ctx, tool.minRole, tool.description.split(".")[0]);
    if (err) return err;
  }
  const need = tool.risk === "read" ? "view" : "edit";
  for (const app of [tool.app, ...(tool.alsoApps ?? [])]) {
    const err = permissionError(ctx, app, need);
    if (err) return err;
  }
  return null;
}

/** Stable JSON for payload hashing (sorted keys, recursive). */
export function canonicalJson(value: unknown): string {
  if (value == null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export interface ToolRunLike {
  org_id: string;
  user_id: string;
  tool_name: string;
  payload_hash: string;
  status: string;
  expires_at: string;
}

/**
 * May this stored proposal execute now, for this session? Approval is
 * bound to exact payload hash + user + workspace + expiry + single
 * use. A proposal from workspace B (or another user, or tampered
 * payload) can never execute in workspace A (§18.13).
 */
export function approvalDecision(input: {
  run: ToolRunLike;
  orgId: string;
  userId: string;
  payloadHash: string;
  now: Date;
}): { ok: true; alreadyExecuted?: boolean } | { ok: false; error: string } {
  const { run } = input;
  if (run.org_id !== input.orgId)
    return { ok: false, error: "This proposal belongs to a different workspace." };
  if (run.user_id !== input.userId)
    return { ok: false, error: "Only the person who previewed this can confirm it." };
  if (run.payload_hash !== input.payloadHash)
    return { ok: false, error: "The approved payload changed — preview again." };
  if (run.status === "executed") return { ok: true, alreadyExecuted: true };
  if (run.status !== "proposed")
    return { ok: false, error: `This proposal is ${run.status} and cannot run.` };
  // Fail closed: an unparseable/missing expiry is not "never expires"
  // (NaN comparisons are false, which used to wave it through).
  const expiresAt = new Date(run.expires_at).getTime();
  if (!Number.isFinite(expiresAt) || expiresAt <= input.now.getTime())
    return { ok: false, error: "This preview expired — preview again to confirm fresh details." };
  return { ok: true };
}
