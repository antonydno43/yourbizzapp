/**
 * Automation flow model — pure logic shared by the builder UI
 * (client), the Automation pages (server) and the workflow server
 * actions (server-side re-validation). No I/O here.
 *
 * Action catalog mirrors the engine (src/lib/workflows.ts,
 * WORKFLOW_ACTION_TYPES) including the Phase-3 actions
 * (assign_owner, create_deal, create_invoice_draft, create_project,
 * update_field, approval), merge-tag substitution and conditions v2.
 * normalizeStep() writes the exact keys the engine reads, plus
 * aliases where the engine accepts several.
 *
 * Conditions are stored in the engine's v2 group shape
 * { op: "and"|"or", conditions: [rules] } (with match/rules aliases
 * for older readers). Operators are the engine's canonical set.
 */

export interface WorkflowStep {
  type: string;
  [key: string]: unknown;
}

/** Engine canonical operators (src/lib/workflows.ts ConditionOperator). */
export type ConditionOperator =
  | "eq" | "neq" | "contains" | "gt" | "gte" | "lt" | "lte"
  | "in" | "notIn" | "isBlank" | "isNotBlank";

export interface ConditionRule {
  field: string;
  operator: ConditionOperator;
  value: string;
}

export interface FlowConditions {
  match: "all" | "any";
  rules: ConditionRule[];
}

export const OPERATORS: { value: ConditionOperator; label: string; needsValue: boolean }[] = [
  { value: "eq", label: "equals", needsValue: true },
  { value: "neq", label: "does not equal", needsValue: true },
  { value: "contains", label: "contains", needsValue: true },
  { value: "gt", label: "is greater than", needsValue: true },
  { value: "gte", label: "is at least", needsValue: true },
  { value: "lt", label: "is less than", needsValue: true },
  { value: "lte", label: "is at most", needsValue: true },
  { value: "in", label: "is one of (comma list)", needsValue: true },
  { value: "notIn", label: "is none of (comma list)", needsValue: true },
  { value: "isBlank", label: "is empty", needsValue: false },
  { value: "isNotBlank", label: "is not empty", needsValue: false },
];

/** Older stored operator spellings -> engine canonical. */
const OPERATOR_ALIASES: Record<string, ConditionOperator> = {
  equals: "eq", equal: "eq", is: "eq", not_equals: "neq", is_not: "neq",
  greater_than: "gt", greater_or_equal: "gte", less_than: "lt",
  less_or_equal: "lte", includes: "contains", is_empty: "isBlank",
  is_blank: "isBlank", empty: "isBlank", is_not_empty: "isNotBlank",
  is_not_blank: "isNotBlank", not_in: "notIn", one_of: "in",
};

/** Fields commonly present on trigger records — condition + merge suggestions. */
export const RECORD_FIELDS = [
  "name", "email", "phone", "company", "status", "stage", "source",
  "amount", "total", "subject", "form_name", "priority", "city",
  "customer_name", "customer_email", "customer_phone", "number",
  "booking_date", "service_name", "product_name", "owner_id",
] as const;

/* ============================ action catalog ============================ */

export type FieldKind = "text" | "textarea" | "number" | "select" | "member";

export interface ActionField {
  key: string;
  label: string;
  kind: FieldKind;
  required?: boolean;
  placeholder?: string;
  options?: { value: string; label: string }[];
  /** Text fields that accept {{merge}} tags. */
  merge?: boolean;
  hint?: string;
}

export interface ActionDef {
  type: string;
  label: string;
  icon: string;
  group: "Communicate" | "CRM & records" | "Team" | "Flow control";
  /** live = engine runs it today; pending = authored ahead of the engine. */
  engine: "live" | "pending";
  blurb: string;
  fields: ActionField[];
}

const CONSENT_FIELD: ActionField = {
  key: "consent_basis", label: "Consent basis", kind: "select",
  hint: "Why this recipient may be messaged. Sends are still consent-gated by the engine.",
  options: [
    { value: "", label: "— not stated —" },
    { value: "opted_in", label: "Recipient opted in" },
    { value: "transactional", label: "Transactional (order / booking / ticket)" },
    { value: "existing_customer", label: "Existing customer relationship" },
    { value: "enquiry_reply", label: "Replying to their enquiry" },
  ],
};

const RECIPIENT_FIELD: ActionField = {
  key: "recipient", label: "Send to", kind: "select",
  hint: "The engine only sends to the record's contact — use Notify team to alert teammates.",
  options: [{ value: "record", label: "The record's contact" }],
};

const TABLE_FIELD: ActionField = {
  key: "table", label: "Record type", kind: "select",
  hint: "Which record this acts on. “Auto” uses the trigger's record — pick explicitly for form/POS/booking triggers.",
  options: [
    { value: "", label: "Auto (from trigger)" },
    { value: "leads", label: "Lead" }, { value: "contacts", label: "Contact" },
    { value: "accounts", label: "Account" }, { value: "deals", label: "Deal" },
    { value: "cases", label: "Ticket" }, { value: "tasks", label: "Task" },
    { value: "projects", label: "Project" }, { value: "invoices", label: "Invoice" },
    { value: "quotes", label: "Quote" },
  ],
};

export const ACTION_CATALOG: ActionDef[] = [
  {
    type: "send_email", label: "Send email", icon: "✉️", group: "Communicate", engine: "live",
    blurb: "Email the record's contact via Resend (unsubscribe + do-not-contact checked).",
    fields: [
      { key: "subject", label: "Subject", kind: "text", required: true, merge: true, placeholder: "Thanks for your enquiry, {{name}}" },
      { key: "body", label: "Message", kind: "textarea", required: true, merge: true, placeholder: "Hi {{name}}, …" },
      RECIPIENT_FIELD,
      CONSENT_FIELD,
    ],
  },
  {
    type: "send_whatsapp", label: "Send WhatsApp", icon: "💬", group: "Communicate", engine: "live",
    blurb: "WhatsApp the record's phone (opt-in + do-not-contact checked).",
    fields: [
      { key: "body", label: "Message", kind: "textarea", required: true, merge: true, placeholder: "Hi {{name}}, thanks for reaching out!" },
      { key: "template", label: "Template name (optional)", kind: "text" },
      RECIPIENT_FIELD,
      CONSENT_FIELD,
    ],
  },
  {
    type: "notify_team", label: "Notify team", icon: "🔔", group: "Team", engine: "live",
    blurb: "In-app notification to every workspace member.",
    fields: [
      { key: "title", label: "Title", kind: "text", required: true, merge: true },
      { key: "body", label: "Message", kind: "textarea", merge: true },
    ],
  },
  {
    type: "create_task", label: "Create task", icon: "✅", group: "Team", engine: "live",
    blurb: "Follow-up task for the record owner.",
    fields: [
      { key: "title", label: "Task title", kind: "text", required: true, merge: true },
      { key: "due_days", label: "Due in days", kind: "number" },
      { key: "priority", label: "Priority", kind: "select", options: [
        { value: "low", label: "Low" }, { value: "medium", label: "Medium" },
        { value: "high", label: "High" }, { value: "urgent", label: "Urgent" }] },
      { key: "description", label: "Notes", kind: "textarea", merge: true },
    ],
  },
  {
    type: "assign_owner", label: "Assign owner", icon: "👤", group: "Team", engine: "live",
    blurb: "Assign the record to a teammate.",
    fields: [
      { key: "owner_id", label: "Assign to", kind: "member", required: true },
      TABLE_FIELD,
    ],
  },
  {
    type: "approval", label: "Request approval", icon: "🛂", group: "Flow control", engine: "live",
    blurb: "Pause the flow until the approver approves or rejects.",
    fields: [
      { key: "approver_id", label: "Approver", kind: "member", required: true },
      { key: "title", label: "What needs approval?", kind: "text", required: true, merge: true },
      { key: "body", label: "Details for the approver", kind: "textarea", merge: true },
    ],
  },
  {
    type: "create_case", label: "Create ticket", icon: "🎫", group: "CRM & records", engine: "live",
    blurb: "Open a Desk ticket from this record.",
    fields: [
      { key: "subject", label: "Ticket subject", kind: "text", required: true, merge: true },
      { key: "priority", label: "Priority", kind: "select", options: [
        { value: "low", label: "Low" }, { value: "medium", label: "Medium" },
        { value: "high", label: "High" }, { value: "urgent", label: "Urgent" }] },
      { key: "description", label: "Description", kind: "textarea", merge: true },
    ],
  },
  {
    type: "create_deal", label: "Create deal", icon: "🤝", group: "CRM & records", engine: "live",
    blurb: "Open a CRM deal linked to this record.",
    fields: [
      { key: "title", label: "Deal title", kind: "text", required: true, merge: true },
      { key: "amount", label: "Amount (₹, optional)", kind: "number" },
      { key: "stage", label: "Stage (optional)", kind: "text", placeholder: "New" },
    ],
  },
  {
    type: "create_invoice_draft", label: "Create invoice draft", icon: "🧾", group: "CRM & records", engine: "live",
    blurb: "Draft invoice in Books for review — never sent automatically.",
    fields: [
      { key: "title", label: "Invoice title / line", kind: "text", required: true, merge: true },
      { key: "amount", label: "Amount (₹, optional)", kind: "number" },
      { key: "due_days", label: "Due in days", kind: "number" },
    ],
  },
  {
    type: "create_project", label: "Create project", icon: "🗂️", group: "CRM & records", engine: "live",
    blurb: "Start a Projects workspace item from this record.",
    fields: [
      { key: "name", label: "Project name", kind: "text", required: true, merge: true },
      { key: "description", label: "Description", kind: "textarea", merge: true },
    ],
  },
  {
    type: "set_lead_status", label: "Set lead status", icon: "🎯", group: "CRM & records", engine: "live",
    blurb: "Move the triggering lead to a status.",
    fields: [
      { key: "status", label: "Status", kind: "select", required: true, options: [
        { value: "new", label: "New" }, { value: "contacted", label: "Contacted" },
        { value: "qualified", label: "Qualified" }, { value: "unqualified", label: "Unqualified" }] },
    ],
  },
  {
    type: "update_deal_stage", label: "Move deal stage", icon: "📈", group: "CRM & records", engine: "live",
    blurb: "Move the triggering deal to a pipeline stage.",
    fields: [{ key: "stage", label: "Stage name", kind: "text", required: true }],
  },
  {
    type: "update_field", label: "Update a field", icon: "✏️", group: "CRM & records", engine: "live",
    blurb: "Set one allowlisted field on the triggering record (never owner/money-paid states).",
    fields: [
      TABLE_FIELD,
      { key: "field", label: "Field name", kind: "text", required: true, placeholder: "status",
        hint: "Automation-editable fields only, e.g. leads.status/rating, deals.stage, cases.status. Use Assign owner for owner_id." },
      { key: "value", label: "New value", kind: "text", required: true, merge: true },
    ],
  },
  {
    type: "log_activity", label: "Log activity", icon: "📝", group: "CRM & records", engine: "live",
    blurb: "Note on the record timeline.",
    fields: [
      { key: "subject", label: "Subject", kind: "text", required: true, merge: true },
      { key: "body", label: "Note", kind: "textarea", merge: true },
    ],
  },
  {
    type: "webhook_post", label: "POST webhook", icon: "🪝", group: "Flow control", engine: "live",
    blurb: "POST minimal record facts to an https URL.",
    fields: [{ key: "url", label: "https://…", kind: "text", required: true }],
  },
  {
    type: "delay", label: "Wait (delay)", icon: "⏳", group: "Flow control", engine: "live",
    blurb: "Pause, then run the remaining steps later. Minutes, hours, or until a time of day (IST).",
    fields: [
      { key: "minutes", label: "Minutes to wait (optional)", kind: "number" },
      { key: "hours", label: "Hours to wait (optional)", kind: "number" },
      { key: "until_time", label: "…or wait until time (HH:MM, IST)", kind: "text", placeholder: "09:00" },
    ],
  },
  {
    type: "branch", label: "If / else branch", icon: "🔀", group: "Flow control", engine: "live",
    blurb: "Steps after this run only when the condition matches; steps after an Else step run when it does not. End the branch with End branch.",
    fields: [
      { key: "field", label: "Record field", kind: "text", required: true, placeholder: "status" },
      { key: "operator", label: "Operator", kind: "select", required: true,
        options: OPERATORS.map((o) => ({ value: o.value, label: o.label })) },
      { key: "value", label: "Value", kind: "text" },
    ],
  },
  {
    type: "else", label: "Else", icon: "↩️", group: "Flow control", engine: "live",
    blurb: "Steps after this run when the branch condition did not match.",
    fields: [],
  },
  {
    type: "end_branch", label: "End branch", icon: "⏹️", group: "Flow control", engine: "live",
    blurb: "Steps after this always run, whichever side of the branch ran.",
    fields: [],
  },
];

export const actionDef = (type: string) => ACTION_CATALOG.find((a) => a.type === type);

/** Defaults when a step is added from the catalog. */
export function blankStep(type: string): WorkflowStep {
  const step: WorkflowStep = { type };
  for (const f of actionDef(type)?.fields ?? []) {
    if (f.kind === "select" && f.options?.length) {
      step[f.key] = f.key === "priority" ? "medium"
        : f.key === "status" ? "contacted"
        : f.key === "recipient" ? "record" : f.options[0].value;
    }
  }
  if (type === "create_task") { step.title = "Follow up"; step.due_days = 1; }
  if (type === "delay") step.hours = 24;
  return step;
}

/**
 * Normalise a step before saving: numbers as numbers, plus defensive
 * aliases so whichever key the engine
 * reads (owner_id / assignee_id, name / title, amount / amount_paise)
 * is present.
 */
export function normalizeStep(step: WorkflowStep): WorkflowStep {
  const out: WorkflowStep = { ...step };
  for (const key of ["due_days", "hours", "minutes", "days", "amount"]) {
    if (out[key] !== undefined && out[key] !== "") out[key] = Number(out[key]);
    else if (out[key] === "") delete out[key];
  }
  if (typeof out.amount === "number" && Number.isFinite(out.amount))
    out.amount_paise = Math.round(out.amount * 100);
  if (out.type === "assign_owner" && out.owner_id) {
    out.assignee_id = out.owner_id;
    out.user_id = out.owner_id;
  }
  if (out.type === "approval" && out.approver_id)
    out.approver_user_id = out.approver_id;
  if (out.type === "create_project" && out.name && !out.title) out.title = out.name;
  if (out.type === "create_deal" && out.title && !out.name) out.name = out.title;
  if (out.type === "create_invoice_draft" && out.title && !out.item_description)
    out.item_description = out.title;
  if (out.type === "approval" && out.body && !out.description)
    out.description = out.body;
  if (out.table === "") delete out.table;
  return out;
}

/* ============================ conditions ============================ */

const OPERATOR_VALUES = new Set(OPERATORS.map((o) => o.value));

function toRule(raw: Record<string, unknown>): ConditionRule | null {
  const field = String(raw.field ?? "").trim();
  if (!field) return null;
  const opRaw = String(raw.operator ?? raw.op ?? "eq");
  const operator = (OPERATOR_VALUES.has(opRaw as ConditionOperator)
    ? opRaw : OPERATOR_ALIASES[opRaw.toLowerCase()] ?? "eq") as ConditionOperator;
  const value = raw.value ?? raw.equals ?? "";
  return { field, operator, value: Array.isArray(value) ? value.join(",") : String(value) };
}

/** Read every conditions shape ever stored, into { match, rules }. */
export function parseConditions(raw: unknown): FlowConditions {
  if (!raw || typeof raw !== "object") return { match: "all", rules: [] };
  const c = raw as Record<string, unknown>;
  const list = (v: unknown): ConditionRule[] =>
    Array.isArray(v)
      ? v.map((r) => toRule((r ?? {}) as Record<string, unknown>)).filter(Boolean) as ConditionRule[]
      : [];
  const isAny = c.match === "any" || c.logic === "or" || c.op === "or";
  if (Array.isArray(c.conditions))
    return { match: isAny ? "any" : "all", rules: list(c.conditions) };
  if (Array.isArray(c.rules))
    return { match: isAny ? "any" : "all", rules: list(c.rules) };
  if (Array.isArray(c.all)) return { match: "all", rules: list(c.all) };
  if (Array.isArray(c.any)) return { match: "any", rules: list(c.any) };
  if (typeof c.field === "string" && c.field) {
    if (Array.isArray(c.in))
      return { match: "all", rules: [{ field: c.field, operator: "in", value: c.in.join(",") }] };
    return { match: "all", rules: [{ field: c.field, operator: "eq", value: String(c.equals ?? "") }] };
  }
  return { match: "all", rules: [] };
}

/** Store the engine's v2 group shape (+ match/rules aliases). */
export function serializeConditions(c: FlowConditions): Record<string, unknown> {
  const rules = c.rules.filter((r) => r.field.trim()).map((r) => ({
    field: r.field.trim(),
    operator: r.operator,
    value: r.operator === "in" || r.operator === "notIn"
      ? r.value.split(",").map((v) => v.trim()).filter(Boolean)
      : r.value,
  }));
  if (!rules.length) return {};
  return {
    op: c.match === "any" ? "or" : "and",
    match: c.match,
    conditions: rules,
    rules,
  };
}

export function evaluateRule(rule: ConditionRule, record: Record<string, unknown>): boolean {
  const raw = record[rule.field];
  const text = raw === undefined || raw === null ? "" : String(raw);
  const value = rule.value.trim();
  switch (rule.operator) {
    case "eq": return text.toLowerCase() === value.toLowerCase();
    case "neq": return text.toLowerCase() !== value.toLowerCase();
    case "contains": return text.toLowerCase().includes(value.toLowerCase());
    case "in": return value.split(",").map((v) => v.trim().toLowerCase()).includes(text.toLowerCase());
    case "notIn": return !value.split(",").map((v) => v.trim().toLowerCase()).includes(text.toLowerCase());
    case "isBlank": return text.trim() === "";
    case "isNotBlank": return text.trim() !== "";
    case "gt": return Number(raw) > Number(value);
    case "gte": return Number(raw) >= Number(value);
    case "lt": return Number(raw) < Number(value);
    case "lte": return Number(raw) <= Number(value);
  }
}

export function evaluateConditions(
  c: FlowConditions, record: Record<string, unknown>,
): { pass: boolean; results: { rule: ConditionRule; pass: boolean }[] } {
  const results = c.rules.map((rule) => ({ rule, pass: evaluateRule(rule, record) }));
  if (!results.length) return { pass: true, results };
  return {
    pass: c.match === "any" ? results.some((r) => r.pass) : results.every((r) => r.pass),
    results,
  };
}

/* ============================ merge tags ============================ */

export function mergeFieldsFor(trigger: string): string[] {
  const byPrefix: Record<string, string[]> = {
    lead: ["name", "email", "phone", "company", "source", "status", "city"],
    deal: ["title", "name", "amount", "stage", "email", "phone", "company"],
    case: ["subject", "customer_name", "customer_email", "customer_phone", "priority", "status"],
    invoice: ["number", "customer_name", "customer_email", "total", "status"],
    form: ["name", "email", "phone", "form_name", "company", "city"],
    booking: ["name", "email", "phone", "booking_date", "service_name"],
    subscriber: ["name", "email"],
    pos: ["customer_name", "customer_phone", "total", "number"],
    campaign: ["name", "subject"],
    inventory: ["product_name", "name"],
    custom_record: ["name", "status", "email", "phone"],
  };
  const prefix = trigger.split(".")[0];
  return [...new Set([...(byPrefix[prefix] ?? []), "name", "email", "phone", "status"])];
}

export const MERGE_TAG_RE = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

export function substitute(text: string, record: Record<string, unknown>): string {
  return text.replace(MERGE_TAG_RE, (_, key: string) => {
    const v = record[key];
    return v === undefined || v === null || v === "" ? `{{${key}}}` : String(v);
  });
}

function stepMergeTags(step: WorkflowStep): string[] {
  const tags = new Set<string>();
  for (const v of Object.values(step)) {
    if (typeof v !== "string") continue;
    for (const m of v.matchAll(MERGE_TAG_RE)) tags.add(m[1]);
  }
  return [...tags];
}

/* ============================ flow checker ============================ */

export interface FlowIssue {
  level: "error" | "warning";
  step?: number; // 1-based
  message: string;
}

export function checkFlow(input: {
  name: string;
  trigger: string;
  conditions: FlowConditions;
  steps: WorkflowStep[];
  knownTriggers?: readonly string[];
}): FlowIssue[] {
  const issues: FlowIssue[] = [];
  const err = (message: string, step?: number) => issues.push({ level: "error", message, step });
  const warn = (message: string, step?: number) => issues.push({ level: "warning", message, step });

  if (!input.name.trim()) err("Give the workflow a name.");
  if (!input.trigger) err("Pick a trigger — without one the workflow can never fire.");
  else if (input.knownTriggers && !input.knownTriggers.includes(input.trigger))
    warn(`Trigger “${input.trigger}” is not a live event — this workflow may never fire.`);
  if (!input.steps.length) err("Add at least one action step.");

  input.conditions.rules.forEach((rule, i) => {
    if (!rule.field.trim()) err(`Condition ${i + 1}: pick a field.`);
    const op = OPERATORS.find((o) => o.value === rule.operator);
    if (op?.needsValue && !rule.value.trim())
      err(`Condition ${i + 1} (${rule.field || "field"}): enter a value to compare.`);
  });

  input.steps.forEach((step, i) => {
    const n = i + 1;
    const def = actionDef(step.type);
    if (!def) {
      warn(`Step ${n}: unknown action “${step.type}” — the engine will skip it.`, n);
      return;
    }
    if (def.engine === "pending")
      warn(`Step ${n} (${def.label}): engine support is landing in Phase 3 — ` +
        `until then this step reports “unknown action” at run time.`, n);
    for (const f of def.fields) {
      if (f.required && !String(step[f.key] ?? "").trim()) {
        if (step.type === "approval" && f.key === "approver_id")
          err(`Step ${n} (Request approval): choose an approver — nobody can approve it otherwise.`, n);
        else if (step.type === "assign_owner" && f.key === "owner_id")
          err(`Step ${n} (Assign owner): choose who the record is assigned to.`, n);
        else
          err(`Step ${n} (${def.label}): “${f.label}” is required.`, n);
      }
    }
    if ((step.type === "send_email" || step.type === "send_whatsapp")) {
      if (!String(step.consent_basis ?? "").trim())
        warn(`Step ${n} (${def.label}): no consent basis stated. The engine still ` +
          `checks opt-in / unsubscribe / do-not-contact and skips recipients without consent.`, n);
      if (step.recipient && step.recipient !== "record")
        err(`Step ${n} (${def.label}): sending to “${String(step.recipient)}” is not supported — ` +
          `the engine would skip this send. Send to the record's contact, and use Notify team for teammates.`, n);
    }
    if (step.type === "webhook_post") {
      const url = String(step.url ?? "");
      if (url && !/^https:\/\//i.test(url))
        err(`Step ${n} (POST webhook): URL must start with https:// on a public host.`, n);
    }
    if (step.type === "delay") {
      const totalMinutes = (Number(step.minutes) || 0) +
        (Number(step.hours) || 0) * 60 + (Number(step.days) || 0) * 1440;
      if (!totalMinutes && !String(step.until_time ?? "").trim() &&
          !String(step.until ?? "").trim())
        err(`Step ${n} (Wait): enter minutes/hours to wait, or an until time.`, n);
      else if (totalMinutes > 30 * 1440)
        warn(`Step ${n} (Wait): delays are capped at 30 days by the engine.`, n);
      if (i === input.steps.length - 1)
        warn(`Step ${n} (Wait): nothing runs after this delay — add a step after it.`, n);
    }
    if (step.type === "update_field" && String(step.field ?? "") === "owner_id")
      err(`Step ${n} (Update a field): owner_id can't be set this way — use Assign owner (membership is checked).`, n);
    if ((step.type === "create_invoice_draft" || step.type === "create_deal") &&
        !String(step.amount ?? "").trim())
      warn(`Step ${n} (${def.label}): no amount — the engine uses the record's total if it has one, otherwise ₹0.`, n);
    const knownTags = new Set([...mergeFieldsFor(input.trigger), ...RECORD_FIELDS, "first_name", "title"]);
    const unknownTags = stepMergeTags(step).filter((t) => !knownTags.has(t) && !t.startsWith("record."));
    if (unknownTags.length)
      warn(`Step ${n} (${def.label}): merge tag(s) ${unknownTags.map((t) => `{{${t}}}`).join(", ")} ` +
        `aren't known fields for ${input.trigger} — they render empty if the record has no such field.`, n);
  });

  let branchDepth = 0;
  input.steps.forEach((step, i) => {
    if (step.type === "branch") branchDepth++;
    else if (step.type === "else" && branchDepth === 0)
      err(`Step ${i + 1} (Else): no If branch above it.`, i + 1);
    else if (step.type === "end_branch") {
      if (branchDepth === 0)
        err(`Step ${i + 1} (End branch): no If branch above it.`, i + 1);
      else branchDepth--;
    }
  });
  if (branchDepth > 0)
    warn("A branch is not closed with End branch — it runs to the end of the flow.");

  return issues;
}

export const flowErrors = (issues: FlowIssue[]) => issues.filter((i) => i.level === "error");
export const flowWarnings = (issues: FlowIssue[]) => issues.filter((i) => i.level === "warning");

/* ============================ dry-run simulation ============================ */

export interface SimulatedStep {
  n: number;
  label: string;
  status: "would_run" | "blocked" | "paused" | "skipped";
  detail: string;
}

export function simulateFlow(input: {
  conditions: FlowConditions;
  steps: WorkflowStep[];
  record: Record<string, unknown>;
  memberLabel?: (id: string) => string;
}): { conditionPass: boolean; conditionLines: string[]; steps: SimulatedStep[] } {
  const { pass, results } = evaluateConditions(input.conditions, input.record);
  const conditionLines = results.map(({ rule, pass: p }) =>
    `${p ? "✓" : "✗"} ${rule.field} ${OPERATORS.find((o) => o.value === rule.operator)?.label ?? rule.operator}` +
    `${rule.value ? ` “${rule.value}”` : ""} (sample: “${String(input.record[rule.field] ?? "—")}”)`);
  const member = input.memberLabel ?? ((id: string) => id);
  const sub = (v: unknown) => substitute(String(v ?? ""), input.record);

  const steps: SimulatedStep[] = input.steps.map((step, i) => {
    const n = i + 1;
    const def = actionDef(step.type);
    const label = def?.label ?? step.type;
    if (!pass)
      return { n, label, status: "skipped" as const, detail: "Conditions not met for the sample record — the whole flow would be skipped." };
    if (!def)
      return { n, label, status: "blocked" as const, detail: `Unknown action “${step.type}” — engine would report it and continue.` };
    const pending = def.engine === "pending"
      ? " (Engine support pending — would report “unknown action” until it ships.)" : "";
    switch (step.type) {
      case "send_email":
        return { n, label, status: "would_run" as const, detail:
          `Would email ${String(input.record.email ?? input.record.customer_email ?? "(no email on record — skipped)")} — “${sub(step.subject)}”: ${sub(step.body)} Consent (unsubscribe/do-not-contact) checked at send time.` };
      case "send_whatsapp":
        return { n, label, status: "would_run" as const, detail:
          `Would WhatsApp ${String(input.record.phone ?? input.record.customer_phone ?? "(no phone on record — skipped)")} — “${sub(step.body)}” Opt-in checked at send time.` };
      case "create_task":
        return { n, label, status: "would_run" as const, detail:
          `Would create task “${sub(step.title)}” due in ${step.due_days ?? "—"} day(s), priority ${step.priority ?? "medium"}.` };
      case "assign_owner":
        return { n, label, status: "would_run" as const, detail:
          `Would assign the record to ${step.owner_id ? member(String(step.owner_id)) : "(nobody chosen — blocked by checker)"}.${pending}` };
      case "approval":
        return { n, label, status: "paused" as const, detail:
          `Flow would pause here until ${step.approver_id ? member(String(step.approver_id)) : "(no approver — blocked by checker)"} approves “${sub(step.title)}”.${pending}` };
      case "create_deal":
        return { n, label, status: "would_run" as const, detail:
          `Would create deal “${sub(step.title)}”${step.amount ? ` worth ₹${step.amount}` : ""}.${pending}` };
      case "create_invoice_draft":
        return { n, label, status: "would_run" as const, detail:
          `Would create invoice draft “${sub(step.title)}”${step.amount ? ` for ₹${step.amount}` : " at ₹0"} — draft only, not sent.${pending}` };
      case "create_project":
        return { n, label, status: "would_run" as const, detail:
          `Would create project “${sub(step.name ?? step.title)}”.${pending}` };
      case "create_case":
        return { n, label, status: "would_run" as const, detail:
          `Would open ticket “${sub(step.subject)}” (${step.priority ?? "medium"}).` };
      case "set_lead_status":
        return { n, label, status: "would_run" as const, detail: `Would set lead status → ${step.status}.` };
      case "update_deal_stage":
        return { n, label, status: "would_run" as const, detail: `Would move deal stage → ${step.stage}.` };
      case "update_field":
        return { n, label, status: "would_run" as const, detail:
          `Would set ${step.field} = “${sub(step.value)}” on the record.${pending}` };
      case "notify_team":
        return { n, label, status: "would_run" as const, detail: `Would notify the team: “${sub(step.title)}” ${sub(step.body)}` };
      case "log_activity":
        return { n, label, status: "would_run" as const, detail: `Would log activity “${sub(step.subject)}”.` };
      case "webhook_post":
        return { n, label, status: "would_run" as const, detail: `Would POST minimal record facts to ${step.url}.` };
      case "delay":
        return { n, label, status: "paused" as const, detail:
          `Would wait ${step.until_time ? `until ${step.until_time} IST` : `${step.minutes ?? 0} minute(s) + ${step.hours ?? 0} hour(s)`}, then run the remaining ${input.steps.length - n} step(s).` };
      case "branch": {
        const actual = input.record[String(step.field ?? "")];
        return { n, label, status: "would_run" as const, detail:
          `If ${step.field} ${step.operator ?? "eq"} “${step.value ?? ""}” (sample: “${String(actual ?? "—")}”) — then-steps run on match, else-steps otherwise.` };
      }
      case "else":
        return { n, label, status: "would_run" as const, detail: "Else side starts." };
      case "end_branch":
        return { n, label, status: "would_run" as const, detail: "Branch ends; following steps always run." };
      default:
        return { n, label, status: "would_run" as const, detail: `Would run ${label}.${pending}` };
    }
  });

  return { conditionPass: pass, conditionLines, steps };
}
