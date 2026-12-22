/**
 * Custom App builder — pure core (Phase 5, spec §10 + §18.10).
 *
 * A custom app is a PLAN over the EXISTING custom modules/records
 * store (no duplicate schema engine): entities become custom_modules
 * rows, records stay in custom_records. This module is pure so plan
 * generation, validation, schema diffing (destructive-change gate),
 * permissions, sample data and analytics are unit-tested without a DB.
 * The DB shell is ./service.ts; Studio actions drive the lifecycle:
 * describe → plan (review) → draft modules → preview/test with sample
 * records in the isolated test environment → publish → rollback.
 * Nothing here ever publishes by itself, and destructive schema
 * changes (remove entity/field, change type, drop an option, tighten
 * required, widen permissions) always need explicit approval.
 *
 * Phase 2 (Power Apps depth): declarative expression AST for field
 * visibility + record validation rules (./expressions.ts, allowlisted
 * ops, no eval), computed fields (safe arithmetic formula over sibling
 * numeric fields), multi-select / datetime / user (assignee) field
 * types, defaults, unique flag, min/max/length/pattern validation
 * spec, and a screens spec (list/detail/form/dashboard) in config.
 * All additions are optional keys inside the existing fields/config
 * JSONB, so old stored schemas keep working unchanged. A file field
 * type is deliberately NOT added: there is no storage/upload wiring
 * for custom records yet, and a name-only field would fake it.
 */

import {
  cmp, evaluateExpression, evaluateFormula, fieldEq, fieldRef, isBlank,
  or, parseFormula, validateExpression, validateFormula,
  type Expr, type ExprContext,
} from "./expressions.ts";

export type { Expr, ExprContext } from "./expressions.ts";

export const CUSTOM_APPS_MIGRATION_FILE = "20261219170000_custom_apps.sql";

export const FIELD_TYPES = [
  "text", "textarea", "number", "currency", "date",
  "select", "checkbox", "email", "phone", "lookup",
  // Phase 2: computed (formula), multi-select, datetime, user/assignee.
  "computed", "multi-select", "datetime", "user",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/** Per-field validation spec (all optional; enforced in validateRecordValues). */
export interface FieldValidation {
  /** Numeric bounds for number/currency/computed. */
  min?: number;
  max?: number;
  /** String length bounds for text-ish fields. */
  minLength?: number;
  maxLength?: number;
  /** Regex source the value must match (length-capped, plan-validated). */
  pattern?: string;
  /** Custom error message replacing the generated one. */
  message?: string;
}

export interface AppField {
  key: string;
  label: string;
  type: FieldType;
  options?: string[];
  required?: boolean;
  /** For lookup fields: slug of the entity it points at. */
  lookupEntity?: string;
  /** Computed only: arithmetic over sibling numeric fields, e.g. "quantity * unit_price". Read-only; user input is ignored. */
  formula?: string;
  /** Show this field only when the expression holds (Power Apps Visible). Hidden fields are not required and submitted values are dropped. */
  visibleIf?: Expr;
  /** Value applied when the record leaves the field blank (array for multi-select). */
  defaultValue?: string | boolean | string[];
  /** No two live records of the entity may share this value (checked when existing values are supplied). */
  unique?: boolean;
  validation?: FieldValidation;
}

export interface EntityPermissions {
  view: string[];
  edit: string[];
  delete: string[];
}

export interface DashboardWidget {
  kind: "count" | "group_by" | "sum";
  field?: string;
  label: string;
}

/**
 * One screen of the generated app (Power Apps screen-as-data). The
 * renderer walks this list; field keys must exist on the entity.
 * `mode` is for form screens (new/edit/view). Optional in stored
 * config so pre-Phase-2 JSONB stays valid — configFor always sets it.
 */
export interface ScreenSpec {
  kind: "list" | "detail" | "form" | "dashboard";
  title: string;
  fields: string[];
  mode?: "new" | "edit" | "view";
  widgets?: DashboardWidget[];
}

/** Record-level rule: saving is rejected unless `mustHold` evaluates true. */
export interface ValidationRule {
  id: string;
  message: string;
  mustHold: Expr;
}

export interface EntityConfig {
  relationships: { field: string; toEntity: string; kind: "lookup" }[];
  views: { listColumns: string[]; detailFields: string[]; searchable: string[] };
  form: { fields: string[] };
  dashboard: { widgets: DashboardWidget[] };
  permissions: EntityPermissions;
  workflows: { name: string; trigger: string; action: string }[];
  screens?: ScreenSpec[];
  validationRules?: ValidationRule[];
}

export interface AppEntity {
  name: string;
  slug: string;
  icon: string;
  fields: AppField[];
  config: EntityConfig;
}

export interface CustomAppPlan {
  appName: string;
  appKey: string;
  purpose: string;
  entities: AppEntity[];
  assumptions: string[];
  questions: string[];
}

export const ALL_ROLES = ["owner", "admin", "manager", "rep", "viewer"] as const;

export const DEFAULT_PERMISSIONS: EntityPermissions = {
  view: [...ALL_ROLES],
  edit: ["owner", "admin", "manager", "rep"],
  delete: ["owner", "admin", "manager"],
};

export const slugify = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50);
export const fieldKey = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 50);

const F = (
  label: string, type: FieldType = "text",
  extra: Partial<AppField> = {}
): AppField => ({ key: fieldKey(label), label, type, ...extra });
const SEL = (label: string, options: string[], required = false) =>
  F(label, "select", { options, required });

/** Date-order rules the schema itself implies (end ≥ start, due ≥ issued). */
function impliedRules(fields: AppField[]): ValidationRule[] {
  const rules: ValidationRule[] = [];
  const has = (key: string) => fields.some((f) => f.key === key);
  const label = (key: string) => fields.find((f) => f.key === key)?.label ?? key;
  const order = (later: string, earlier: string) => {
    if (!has(later) || !has(earlier) || later === earlier) return;
    rules.push({
      id: `${later}_after_${earlier}`,
      message: `“${label(later)}” cannot be before “${label(earlier)}”.`,
      mustHold: or(
        isBlank(fieldRef(later)), isBlank(fieldRef(earlier)),
        cmp("gte", fieldRef(later), fieldRef(earlier))
      ),
    });
  };
  for (const f of fields)
    if (f.key.endsWith("_end")) order(f.key, f.key.replace(/_end$/, "_start"));
  order("due_date", "issued_date");
  order("returned_date", "issued_date");
  order("due_date", "start_date");
  return rules;
}

function configFor(name: string, slug: string, fields: AppField[]): EntityConfig {
  const firstSelect = fields.find((f) => f.type === "select");
  const firstMoney = fields.find((f) =>
    ["currency", "number", "computed"].includes(f.type));
  const widgets: DashboardWidget[] = [
    { kind: "count", label: `Total ${name}` },
    ...(firstSelect
      ? [{ kind: "group_by" as const, field: firstSelect.key, label: `${name} by ${firstSelect.label}` }]
      : []),
    ...(firstMoney
      ? [{ kind: "sum" as const, field: firstMoney.key, label: `Total ${firstMoney.label}` }]
      : []),
  ];
  const listColumns = fields
    .filter((f) => !["textarea", "multi-select"].includes(f.type))
    .slice(0, 4).map((f) => f.key);
  const detailFields = fields.map((f) => f.key);
  // Computed fields are read-only: shown on list/detail, never on the form.
  const formFields = fields.filter((f) => f.type !== "computed").map((f) => f.key);
  const singular = name.replace(/s$/, "");
  return {
    relationships: fields
      .filter((f) => f.type === "lookup" && f.lookupEntity)
      .map((f) => ({ field: f.key, toEntity: f.lookupEntity!, kind: "lookup" as const })),
    views: {
      listColumns,
      detailFields,
      searchable: fields
        .filter((f) => ["text", "email", "phone", "select", "multi-select", "user"].includes(f.type))
        .map((f) => f.key),
    },
    form: { fields: formFields },
    dashboard: { widgets },
    permissions: structuredClone(DEFAULT_PERMISSIONS),
    workflows: [{
      name: `New ${singular} → follow-up task`,
      trigger: "custom_record.created",
      action: "create_task",
    }],
    screens: [
      { kind: "list", title: name, fields: listColumns },
      { kind: "detail", title: singular, fields: detailFields },
      { kind: "form", title: `New ${singular}`, fields: formFields, mode: "new" },
      { kind: "form", title: `Edit ${singular}`, fields: formFields, mode: "edit" },
      { kind: "dashboard", title: `${name} dashboard`, fields: [], widgets },
    ],
    validationRules: impliedRules(fields),
  };
}

function entity(name: string, icon: string, fields: AppField[]): AppEntity {
  const slug = slugify(name);
  return { name, slug, icon, fields, config: configFor(name, slug, fields) };
}

/* ---------------- plan generation (deterministic, own engine) ---------------- */

interface Pack { match: RegExp; appName: string; entities: () => AppEntity[] }

const PACKS: Pack[] = [
  {
    match: /\b(rental|rent|tenant|landlord|property management|pg|hostel)\b/i,
    appName: "Rental Manager",
    entities: () => [
      entity("Properties", "🏠", [
        F("City", "text", { required: true }), F("Monthly rent", "currency"),
        SEL("Status", ["Available", "Occupied", "Maintenance"], true),
        SEL("Type", ["1BHK", "2BHK", "3BHK", "Studio", "Commercial"]),
        F("Address", "textarea"),
      ]),
      entity("Tenants", "🧑", [
        F("Phone", "phone", { required: true }), F("Email", "email"),
        F("Property", "lookup", { lookupEntity: "properties" }),
        F("Lease start", "date"), F("Lease end", "date"),
        F("Deposit", "currency"), SEL("Status", ["Active", "Notice given", "Moved out"]),
      ]),
      entity("Rent Payments", "💸", [
        F("Tenant", "lookup", { lookupEntity: "tenants" }),
        F("Amount", "currency", { required: true }), F("Due date", "date"),
        F("Paid date", "date"), SEL("Status", ["Due", "Paid", "Overdue", "Partial"]),
      ]),
      entity("Maintenance Requests", "🛠", [
        F("Property", "lookup", { lookupEntity: "properties" }),
        SEL("Priority", ["Low", "Medium", "High", "Urgent"]),
        SEL("Status", ["Open", "In progress", "Resolved"]),
        F("Reported date", "date"), F("Notes", "textarea"),
      ]),
    ],
  },
  {
    match: /\b(library|books? lending|book club)\b/i,
    appName: "Library Manager",
    entities: () => [
      entity("Books", "📚", [
        F("Author", "text", { required: true }), F("ISBN", "text", { unique: true }),
        SEL("Genre", ["Fiction", "Non-fiction", "Children", "Reference", "Comics"]),
        F("Copies", "number"), SEL("Status", ["Available", "Issued", "Lost"]),
      ]),
      entity("Members", "🧑", [
        F("Phone", "phone", { required: true }), F("Email", "email"),
        F("Joined date", "date"), SEL("Plan", ["Monthly", "Quarterly", "Annual"]),
      ]),
      entity("Loans", "🔖", [
        F("Book", "lookup", { lookupEntity: "books" }),
        F("Member", "lookup", { lookupEntity: "members" }),
        F("Issued date", "date"), F("Due date", "date"), F("Returned date", "date"),
        SEL("Status", ["Issued", "Returned", "Overdue"]),
      ]),
    ],
  },
  {
    match: /\b(fleet|vehicle|garage|car service|workshop|transport)\b/i,
    appName: "Fleet & Service Manager",
    entities: () => [
      entity("Vehicles", "🚗", [
        F("Reg number", "text", { required: true, unique: true }), F("Model", "text"),
        F("Owner phone", "phone"), F("Service due", "date"),
        SEL("Status", ["In service", "Ready", "Delivered", "On road"]),
      ]),
      entity("Service Jobs", "🔧", [
        F("Vehicle", "lookup", { lookupEntity: "vehicles" }),
        SEL("Job type", ["General service", "Repair", "Inspection", "Wash"]),
        F("Estimate", "currency"), F("Promised date", "date"),
        SEL("Status", ["Booked", "In progress", "Ready", "Delivered"]),
      ]),
      entity("Drivers", "🧑", [
        F("Phone", "phone", { required: true }), F("Licence number", "text", { unique: true }),
        F("Licence expiry", "date"), SEL("Status", ["Active", "On leave", "Inactive"]),
      ]),
    ],
  },
  {
    match: /\b(clinic|patient|doctor|dental|hospital|appointment)\b/i,
    appName: "Clinic Manager",
    entities: () => [
      entity("Patients", "🧑", [
        F("Phone", "phone", { required: true }), F("Email", "email"),
        F("Date of birth", "date"), SEL("Blood group", ["A+", "A-", "B+", "B-", "O+", "O-", "AB+", "AB-"]),
        F("Notes", "textarea"),
      ]),
      entity("Appointments", "🗓", [
        F("Patient", "lookup", { lookupEntity: "patients" }),
        F("Date", "date", { required: true }), F("Doctor", "text"),
        SEL("Status", ["Booked", "Checked in", "Completed", "No-show", "Cancelled"]),
        F("Fee", "currency"),
      ]),
      entity("Treatments", "🩺", [
        F("Patient", "lookup", { lookupEntity: "patients" }),
        F("Treatment", "text", { required: true }), F("Cost", "currency"),
        F("Next visit", "date"), SEL("Status", ["Planned", "Ongoing", "Completed"]),
      ]),
    ],
  },
  {
    match: /\b(school|admission|student|course|coaching|institute|training)\b/i,
    appName: "Admissions Manager",
    entities: () => [
      entity("Applications", "🎓", [
        F("Phone", "phone", { required: true }), F("Email", "email"),
        F("Course", "text"), F("Fee", "currency"),
        SEL("Stage", ["Enquiry", "Applied", "Interview", "Enrolled", "Rejected"], true),
        F("Start date", "date"),
      ]),
      entity("Batches", "👥", [
        F("Course", "text", { required: true }), F("Trainer", "text"),
        F("Start date", "date"), F("Seats", "number"),
        SEL("Status", ["Open", "Filling", "Full", "Running", "Completed"]),
      ]),
      entity("Fee Payments", "💸", [
        F("Application", "lookup", { lookupEntity: "applications" }),
        F("Amount", "currency", { required: true }), F("Due date", "date"),
        SEL("Status", ["Due", "Paid", "Overdue", "Partial"]),
      ]),
    ],
  },
  {
    match: /\b(asset|equipment|maintenance|inventory tracker|machines?)\b/i,
    appName: "Asset & Maintenance Manager",
    entities: () => [
      entity("Assets", "🏭", [
        F("Serial number", "text", { unique: true }), F("Location", "text"),
        F("Purchase date", "date"), F("Value", "currency"),
        SEL("Status", ["Working", "Under repair", "Retired"]),
      ]),
      entity("Maintenance Jobs", "🛠", [
        F("Asset", "lookup", { lookupEntity: "assets" }),
        SEL("Priority", ["Low", "Medium", "High", "Urgent"]),
        F("Scheduled date", "date"), F("Cost", "currency"),
        SEL("Status", ["Scheduled", "In progress", "Done"]),
      ]),
    ],
  },
  {
    match: /\b(event|wedding|venue|banquet|party)\b/i,
    appName: "Event Manager",
    entities: () => [
      entity("Events", "🎉", [
        F("Date", "date", { required: true }), F("Venue", "text"),
        F("Guests", "number"), F("Budget", "currency"),
        SEL("Status", ["Enquiry", "Booked", "In preparation", "Completed", "Cancelled"]),
      ]),
      entity("Vendors", "🤝", [
        F("Phone", "phone"), SEL("Category", ["Catering", "Decor", "Music", "Photo/Video", "Other"]),
        F("Event", "lookup", { lookupEntity: "events" }),
        F("Amount", "currency"), SEL("Status", ["Shortlisted", "Booked", "Paid"]),
      ]),
    ],
  },
  {
    match: /\b(recruit|hiring|candidate|job opening|hr tracker)\b/i,
    appName: "Hiring Manager",
    entities: () => [
      entity("Openings", "💼", [
        F("Department", "text"), F("Positions", "number"),
        SEL("Status", ["Open", "On hold", "Filled", "Closed"]),
      ]),
      entity("Candidates", "🧑", [
        F("Phone", "phone"), F("Email", "email"),
        F("Opening", "lookup", { lookupEntity: "openings" }),
        SEL("Stage", ["Applied", "Screening", "Interview", "Offer", "Hired", "Rejected"], true),
        F("Expected salary", "currency"),
      ]),
    ],
  },
];

/** Fields inferred from an entity name the user named explicitly. */
function inferredFields(name: string): AppField[] {
  const n = name.toLowerCase();
  const fields: AppField[] = [];
  if (/payment|invoice|fee|rent|bill|expense|order/.test(n))
    fields.push(F("Amount", "currency", { required: true }), F("Due date", "date"),
      SEL("Status", ["Due", "Paid", "Overdue"]));
  else if (/booking|appointment|visit|session/.test(n))
    fields.push(F("Date", "date", { required: true }), F("Phone", "phone"),
      SEL("Status", ["Booked", "Completed", "Cancelled", "No-show"]));
  else if (/customer|client|member|student|patient|tenant|employee|vendor|supplier|contact/.test(n))
    fields.push(F("Phone", "phone", { required: true }), F("Email", "email"),
      F("City", "text"), SEL("Status", ["Active", "Inactive"]));
  else if (/task|ticket|request|job|complaint/.test(n))
    fields.push(SEL("Priority", ["Low", "Medium", "High"]),
      SEL("Status", ["Open", "In progress", "Done"]), F("Due date", "date"));
  else if (/product|item|stock|asset|vehicle|property|book/.test(n))
    fields.push(F("Code", "text"), F("Price", "currency"),
      SEL("Status", ["Available", "Unavailable"]));
  else
    fields.push(F("Phone", "phone"), F("Date", "date"),
      SEL("Status", ["New", "In progress", "Done"]), F("Notes", "textarea"));
  return fields;
}

const titleCase = (s: string) =>
  s.trim().replace(/\s+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/** "track properties, tenants and rent payments" → explicit entity names. */
function explicitEntities(brief: string): string[] {
  const m = brief.match(
    /\b(?:track|manage|record|handle|with|for)\s+([a-z][a-z, ]{2,80}?)(?:\.|$|\bso that\b|\bwhere\b)/i
  );
  if (!m) return [];
  const parts = m[1].split(/,|\band\b/).map((p) => p.trim())
    .filter((p) => p.length >= 3 && p.length <= 30 && !/\b(my|the|a|an|app|system|tracker)\b/.test(p));
  return parts.length >= 2 ? parts.slice(0, 6).map(titleCase) : [];
}

/**
 * Phase 2 enrichment: when the brief implies it, add the Power Apps
 * pieces a hand-built app would have — a computed Total
 * (quantity × unit price), a show-only-when visibility rule, an
 * assignee (user) field, tags (multi-select), a datetime field — plus
 * a sensible default on status/stage selects. Mutates the freshly
 * built entities, then rebuilds each touched entity's config so
 * screens/rules always match its fields.
 */
function enrichFromPrompt(entities: AppEntity[], brief: string, assumptions: string[]): void {
  const text = brief.toLowerCase();
  const touched = new Set<AppEntity>();
  const addField = (e: AppEntity, f: AppField) => {
    if (e.fields.some((x) => x.key === f.key)) return;
    e.fields.push(f);
    touched.add(e);
  };

  for (const e of entities)
    for (const f of e.fields)
      if (f.type === "select" && /^(status|stage)$/.test(f.key) &&
          f.defaultValue === undefined && f.options?.length) {
        f.defaultValue = f.options[0];
        touched.add(e);
      }

  // Computed total: "total = quantity * price", "quantity and unit price
  // with a total", "amount calculated automatically", …
  const wantsTotal =
    /\btotal\b[^.]{0,40}\b(quantity|qty|price|rate|calculated|automatic)/.test(text) ||
    /\b(quantity|qty)\s*[*x×]\s*(unit\s*)?(price|rate)/.test(text) ||
    /\b(quantity|qty)\b[^.]{0,60}\b(price|rate)\b[^.]{0,60}\btotal\b/.test(text) ||
    /\bcalculat\w*\b[^.]{0,40}\b(total|amount)\b/.test(text);
  if (wantsTotal) {
    // Prefer an entity that already has a quantity/price-like field.
    const target = entities.find((e) => e.fields.some((f) =>
      /^(quantity|qty|units|unit_price|price|rate)$/.test(f.key))) ?? entities[0];
    if (target && !target.fields.some((f) => f.type === "computed")) {
      const qty = target.fields.find((f) => /^(quantity|qty|units)$/.test(f.key) &&
        ["number", "currency"].includes(f.type));
      const price = target.fields.find((f) => /^(unit_price|price|rate)$/.test(f.key) &&
        ["number", "currency"].includes(f.type));
      if (!qty) addField(target, F("Quantity", "number",
        { required: true, defaultValue: "1", validation: { min: 0 } }));
      if (!price) addField(target, F("Unit price", "currency",
        { required: true, validation: { min: 0 } }));
      const qKey = qty?.key ?? "quantity";
      const pKey = price?.key ?? "unit_price";
      addField(target, F("Total", "computed", { formula: `${qKey} * ${pKey}` }));
      assumptions.push(
        `${target.name}.Total is computed automatically (${qKey} × ${pKey}) — it is read-only on the form.`);
    }
  }

  // Visibility: "show discount only when status is approved".
  const showIf = brief.match(
    /\b(?:show|display)\s+(?:the\s+)?([a-z][a-z ]{1,30}?)\s+(?:only\s+)?(?:when|if)\s+(?:the\s+)?([a-z][a-z ]{1,30}?)\s+(?:is|=)\s+([a-z][a-z ]{1,30}?)(?:\.|,|;|$)/i);
  if (showIf) {
    const [, shownRaw, condRaw, valueRaw] = showIf;
    const condKey = fieldKey(condRaw);
    const host = entities.find((e) => e.fields.some((f) => f.key === condKey)) ??
      entities.find((e) => e.fields.some((f) => f.type === "select"));
    const cond = host?.fields.find((f) => f.key === condKey) ??
      host?.fields.find((f) => f.type === "select");
    if (host && cond) {
      const value = cond.options?.find(
        (o) => o.toLowerCase() === valueRaw.trim().toLowerCase()) ??
        titleCase(valueRaw);
      const shownKey = fieldKey(shownRaw);
      let shown = host.fields.find((f) => f.key === shownKey);
      if (!shown) {
        shown = F(titleCase(shownRaw),
          /discount|amount|price|cost|fee/.test(shownKey) ? "currency" : "text");
        addField(host, shown);
      }
      shown.visibleIf = fieldEq(cond.key, value);
      touched.add(host);
      assumptions.push(
        `${host.name}.${shown.label} is shown only when ${cond.label} is “${value}”.`);
    }
  } else if (/\b(show|visible|hide)\b[^.]{0,50}\b(only when|when|if|unless)\b/.test(text)) {
    // Implied but not parseable into field/value: demonstrate with an
    // approval note gated on the status select, and say so honestly.
    const host = entities.find((e) =>
      e.fields.some((f) => f.type === "select" && /^(status|stage)$/.test(f.key)));
    const status = host?.fields.find((f) => /^(status|stage)$/.test(f.key));
    if (host && status?.options?.length) {
      const gate = status.options.find((o) =>
        /approved|rejected|done|completed|resolved|paid/i.test(o)) ??
        status.options[status.options.length - 1];
      addField(host, F("Approval note", "textarea",
        { visibleIf: fieldEq(status.key, gate) }));
      assumptions.push(
        `You asked for conditional visibility; ${host.name}.Approval note shows only when ${status.label} is “${gate}” — adjust the rule in review if you meant another field.`);
    }
  }

  if (/\b(assignee|assigned to|assign(ed)? (to|owner)|owner field)\b/.test(text))
    addField(entities[0], F("Assigned to", "user"));
  if (/\b(tags?|multi-?select|multiple (categories|options|choices))\b/.test(text))
    addField(entities[0], F("Tags", "multi-select",
      { options: ["Urgent", "Follow-up", "VIP", "Internal"] }));
  if (/\b(date and time|datetime|starts? at|scheduled at|appointment time)\b/.test(text))
    addField(entities[0], F("Scheduled at", "datetime"));

  for (const e of touched) e.config = configFor(e.name, e.slug, e.fields);
}

/**
 * Describe → reviewable plan. Deterministic own engine (no paid API):
 * a domain pack when the brief matches one, else entities parsed from
 * the brief itself, else a single tracker entity named from the brief.
 * Different briefs produce genuinely different schemas.
 */
export function planCustomApp(brief: string): CustomAppPlan {
  const text = brief.trim();
  const explicit = explicitEntities(text);
  const pack = PACKS.find((p) => p.match.test(text));
  let entities: AppEntity[];
  let appName: string;
  const assumptions: string[] = [];
  if (explicit.length >= 2 && !pack) {
    appName = `${explicit[0].replace(/s$/, "")} App`;
    entities = explicit.map((name, i) => {
      const fields = inferredFields(name);
      if (i > 0)
        fields.unshift(F(explicit[0].replace(/s$/, ""), "lookup",
          { lookupEntity: slugify(explicit[0]) }));
      return entity(name, "🧩", fields);
    });
    assumptions.push(`Entities taken from your description: ${explicit.join(", ")}.`);
  } else if (pack) {
    appName = pack.appName;
    entities = pack.entities();
    assumptions.push(`Started from a ${pack.appName} blueprint matched to your description — rename or remove anything in review.`);
    if (explicit.length)
      assumptions.push(`You mentioned ${explicit.join(", ")}; the blueprint covers these as entities or fields.`);
  } else {
    const subject = titleCase(
      text.replace(/^(please\s+)?(create|build|make|design|set up)\s+(me\s+)?(a|an|the)?\s*/i, "")
        .replace(/\b(app|tracker|system|manager)\b.*$/i, "").trim()
    ) || "Records";
    const name = /s$/.test(subject) ? subject : `${subject}s`;
    appName = `${subject} App`;
    entities = [entity(name.slice(0, 60), "🧩", inferredFields(name))];
    assumptions.push("One starting entity — ask in chat to add more (e.g. “add a Payments entity”).");
  }
  enrichFromPrompt(entities, text, assumptions);
  assumptions.push(
    "Records link to CRM contacts/accounts as well as to each other (lookup fields).",
    "Everyone can view; reps can add/edit; only owner/admin/manager can delete. Change this in review.",
    "Nothing is live until you Publish. Sample records live only in test mode."
  );
  return {
    appName,
    appKey: slugify(appName) || "custom-app",
    purpose: text.slice(0, 300),
    entities,
    assumptions,
    questions: [
      "Who should see this app — whole team, or only managers?",
      "Any field that must always be filled (required)?",
    ],
  };
}

/* ---------------- validation ---------------- */

export interface PlanIssue { severity: "error" | "warning"; message: string }

export function validateAppPlan(plan: CustomAppPlan): PlanIssue[] {
  const issues: PlanIssue[] = [];
  if (!plan.entities.length) issues.push({ severity: "error", message: "Plan has no entities." });
  if (plan.entities.length > 12) issues.push({ severity: "error", message: "Too many entities (max 12)." });
  const slugs = new Set<string>();
  for (const e of plan.entities) {
    if (!e.slug || slugs.has(e.slug))
      issues.push({ severity: "error", message: `Duplicate or empty entity slug “${e.slug}”.` });
    slugs.add(e.slug);
    if (e.fields.length > 30)
      issues.push({ severity: "error", message: `${e.name}: too many fields (max 30).` });
    const keys = new Set<string>();
    for (const f of e.fields) {
      if (!f.key || keys.has(f.key))
        issues.push({ severity: "error", message: `${e.name}: duplicate field “${f.label}”.` });
      keys.add(f.key);
      if (!FIELD_TYPES.includes(f.type))
        issues.push({ severity: "error", message: `${e.name}.${f.label}: unknown type “${f.type}”.` });
      if ((f.type === "select" || f.type === "multi-select") && !(f.options?.length))
        issues.push({ severity: "error", message: `${e.name}.${f.label}: ${f.type} needs options.` });
      if (f.type === "computed") {
        if (!f.formula)
          issues.push({ severity: "error", message: `${e.name}.${f.label}: computed field needs a formula.` });
        else {
          for (const err of validateFormula(f.formula, e.fields))
            issues.push({ severity: "error", message: `${e.name}.${f.label}: ${err}` });
          const parsed = parseFormula(f.formula);
          if (!("error" in parsed) && parsed.refs.includes(f.key))
            issues.push({ severity: "error", message: `${e.name}.${f.label}: formula references itself.` });
        }
        if (f.required)
          issues.push({ severity: "warning", message: `${e.name}.${f.label}: computed fields are read-only; required has no effect.` });
      } else if (f.formula) {
        issues.push({ severity: "error", message: `${e.name}.${f.label}: only computed fields may carry a formula.` });
      }
      if (f.visibleIf)
        for (const err of validateExpression(f.visibleIf,
            { fieldKeys: e.fields.map((x) => x.key) }))
          issues.push({ severity: "error", message: `${e.name}.${f.label} visibleIf: ${err}` });
      if (f.unique && ["textarea", "multi-select", "checkbox", "computed"].includes(f.type))
        issues.push({ severity: "error", message: `${e.name}.${f.label}: unique does not apply to ${f.type} fields.` });
      if (f.defaultValue !== undefined) {
        if (f.type === "select" && typeof f.defaultValue === "string" &&
            !(f.options ?? []).includes(f.defaultValue))
          issues.push({ severity: "error", message: `${e.name}.${f.label}: default “${f.defaultValue}” is not one of its options.` });
        if (f.type === "multi-select") {
          const vals = Array.isArray(f.defaultValue) ? f.defaultValue : [f.defaultValue];
          for (const v of vals)
            if (!(f.options ?? []).includes(String(v)))
              issues.push({ severity: "error", message: `${e.name}.${f.label}: default “${v}” is not one of its options.` });
        }
        if (f.type === "computed")
          issues.push({ severity: "error", message: `${e.name}.${f.label}: computed fields cannot have a default (the formula decides).` });
      }
      const v = f.validation;
      if (v) {
        if (v.min !== undefined && v.max !== undefined && v.min > v.max)
          issues.push({ severity: "error", message: `${e.name}.${f.label}: validation min is greater than max.` });
        if ((v.min !== undefined || v.max !== undefined) &&
            !["number", "currency", "computed"].includes(f.type))
          issues.push({ severity: "error", message: `${e.name}.${f.label}: min/max validation needs a numeric field.` });
        if (v.minLength !== undefined && v.maxLength !== undefined && v.minLength > v.maxLength)
          issues.push({ severity: "error", message: `${e.name}.${f.label}: validation minLength is greater than maxLength.` });
        if (v.pattern !== undefined) {
          if (v.pattern.length > 200)
            issues.push({ severity: "error", message: `${e.name}.${f.label}: validation pattern is too long (max 200 chars).` });
          else {
            try { new RegExp(v.pattern); } catch {
              issues.push({ severity: "error", message: `${e.name}.${f.label}: validation pattern is not a valid regex.` });
            }
          }
        }
      }
      if (f.type === "lookup" && (!f.lookupEntity || !plan.entities.some((x) => x.slug === f.lookupEntity)))
        issues.push({ severity: "error", message: `${e.name}.${f.label}: lookup target “${f.lookupEntity}” is not an entity in this app.` });
      if (f.type === "lookup" && f.lookupEntity === e.slug)
        issues.push({ severity: "warning", message: `${e.name}.${f.label}: self-lookup (parent record).` });
    }
    // Computed fields may chain (total → tax) but never cycle.
    const computedRefs = new Map<string, string[]>();
    for (const f of e.fields)
      if (f.type === "computed" && f.formula) {
        const parsed = parseFormula(f.formula);
        if (!("error" in parsed))
          computedRefs.set(f.key, parsed.refs.filter((r) => computedRefs.has(r) ||
            e.fields.some((x) => x.key === r && x.type === "computed")));
      }
    const visiting = new Set<string>();
    const done = new Set<string>();
    const hasCycle = (key: string): boolean => {
      if (done.has(key)) return false;
      if (visiting.has(key)) return true;
      visiting.add(key);
      for (const r of computedRefs.get(key) ?? [])
        if (hasCycle(r)) return true;
      visiting.delete(key);
      done.add(key);
      return false;
    };
    for (const key of computedRefs.keys())
      if (hasCycle(key))
        issues.push({ severity: "error", message: `${e.name}: computed fields form a cycle at “${key}”.` });

    const fieldKeys = e.fields.map((f) => f.key);
    for (const screen of e.config.screens ?? []) {
      if (!["list", "detail", "form", "dashboard"].includes(screen.kind))
        issues.push({ severity: "error", message: `${e.name}: unknown screen kind “${screen.kind}”.` });
      for (const key of screen.fields ?? [])
        if (!fieldKeys.includes(key))
          issues.push({ severity: "error", message: `${e.name}: ${screen.kind} screen references unknown field “${key}”.` });
      if (screen.kind === "form")
        for (const key of screen.fields ?? [])
          if (e.fields.find((f) => f.key === key)?.type === "computed")
            issues.push({ severity: "error", message: `${e.name}: form screen includes computed field “${key}” (read-only).` });
    }
    const ruleIds = new Set<string>();
    for (const rule of e.config.validationRules ?? []) {
      if (!rule.id || ruleIds.has(rule.id))
        issues.push({ severity: "error", message: `${e.name}: duplicate or empty validation rule id “${rule.id}”.` });
      ruleIds.add(rule.id);
      if (!rule.message?.trim())
        issues.push({ severity: "error", message: `${e.name}: validation rule “${rule.id}” needs a message.` });
      for (const err of validateExpression(rule.mustHold, { fieldKeys }))
        issues.push({ severity: "error", message: `${e.name} rule “${rule.id}”: ${err}` });
    }
    for (const action of ["view", "edit", "delete"] as const)
      for (const role of e.config.permissions[action])
        if (!ALL_ROLES.includes(role as typeof ALL_ROLES[number]))
          issues.push({ severity: "error", message: `${e.name}: unknown role “${role}” in ${action} permissions.` });
    if (!e.config.permissions.view.length)
      issues.push({ severity: "warning", message: `${e.name}: nobody can view (owner/admin still can).` });
  }
  return issues;
}
export const planErrors = (plan: CustomAppPlan) =>
  validateAppPlan(plan).filter((i) => i.severity === "error");

/* ---------------- schema diff + destructive gate ---------------- */

export interface PublishedEntity {
  slug: string;
  fields: AppField[];
  config?: Partial<EntityConfig> | null;
}
export interface SchemaChange {
  kind: "additive" | "destructive";
  entity: string;
  detail: string;
}

export function diffSchema(
  published: PublishedEntity[], draft: AppEntity[]
): SchemaChange[] {
  const changes: SchemaChange[] = [];
  const draftBySlug = new Map(draft.map((e) => [e.slug, e]));
  for (const old of published) {
    const next = draftBySlug.get(old.slug);
    if (!next) {
      changes.push({ kind: "destructive", entity: old.slug,
        detail: `Remove entity “${old.slug}” (its live records would be archived, not deleted)` });
      continue;
    }
    const nextFields = new Map(next.fields.map((f) => [f.key, f]));
    for (const of_ of old.fields) {
      const nf = nextFields.get(of_.key);
      if (!nf) {
        changes.push({ kind: "destructive", entity: old.slug,
          detail: `Remove field “${of_.label}” from ${next.name} (existing values stay stored but hidden)` });
        continue;
      }
      if (nf.type !== of_.type)
        changes.push({ kind: "destructive", entity: old.slug,
          detail: `Change ${next.name}.${of_.label} type ${of_.type} → ${nf.type}` });
      if (!of_.required && nf.required)
        changes.push({ kind: "destructive", entity: old.slug,
          detail: `Make ${next.name}.${of_.label} required (existing records may not have it)` });
      if (!of_.unique && nf.unique)
        changes.push({ kind: "destructive", entity: old.slug,
          detail: `Make ${next.name}.${of_.label} unique (existing records may already duplicate it)` });
      if (of_.type === "computed" && nf.type === "computed" && of_.formula !== nf.formula)
        changes.push({ kind: "destructive", entity: old.slug,
          detail: `Change ${next.name}.${of_.label} formula “${of_.formula}” → “${nf.formula}” (stored values are recomputed on next save)` });
      for (const opt of of_.options ?? [])
        if (!(nf.options ?? []).includes(opt))
          changes.push({ kind: "destructive", entity: old.slug,
            detail: `Remove option “${opt}” from ${next.name}.${of_.label}` });
    }
    for (const nf of next.fields)
      if (!old.fields.some((f) => f.key === nf.key))
        changes.push({ kind: "additive", entity: old.slug,
          detail: `Add field “${nf.label}” (${nf.type}) to ${next.name}` });
    const oldPerms = old.config?.permissions;
    if (oldPerms) {
      for (const action of ["view", "edit", "delete"] as const)
        for (const role of next.config.permissions[action])
          if (!oldPerms[action].includes(role))
            changes.push({ kind: "destructive", entity: old.slug,
              detail: `Widen ${next.name} ${action} permission to role “${role}”` });
    }
  }
  for (const e of draft)
    if (!published.some((p) => p.slug === e.slug))
      changes.push({ kind: "additive", entity: e.slug, detail: `Add entity “${e.name}”` });
  return changes;
}

/** Publish gate: destructive changes NEVER auto-apply. */
export function publishDecision(
  changes: SchemaChange[], approvedDestructive: boolean
): { ok: boolean; destructive: SchemaChange[]; reason?: string } {
  const destructive = changes.filter((c) => c.kind === "destructive");
  if (destructive.length && !approvedDestructive)
    return {
      ok: false, destructive,
      reason: `Publish blocked: ${destructive.length} destructive change(s) need your explicit approval — ${destructive.map((c) => c.detail).join("; ")}. Tick “I approve these destructive changes” and publish again. Nothing was changed.`,
    };
  return { ok: true, destructive };
}

/* ---------------- permissions ---------------- */

/**
 * Per-entity permission check, layered on workspace RLS + the custom
 * role's CRM app access (custom modules live under CRM). Owner/admin
 * are never locked out; viewer can never edit/delete; a custom role
 * can only narrow.
 */
export function canModuleAccess(input: {
  permissions?: Partial<EntityPermissions> | null;
  role: string;
  action: "view" | "edit" | "delete";
  /** Custom-role CRM access: none|view|edit (undefined = unrestricted). */
  crmAccess?: "none" | "view" | "edit";
}): boolean {
  if (input.role === "owner" || input.role === "admin") return true;
  if (input.crmAccess === "none") return false;
  if (input.action !== "view" && (input.role === "viewer" || input.crmAccess === "view"))
    return false;
  const perms = { ...DEFAULT_PERMISSIONS, ...(input.permissions ?? {}) };
  return perms[input.action].includes(input.role);
}

/* ---------------- records: validation, samples, analytics, search ---------------- */

/** Is this field shown for these values / this user? No rule = shown. */
export function isFieldVisible(
  field: AppField, values: Record<string, unknown>,
  user?: ExprContext["user"]
): boolean {
  if (!field.visibleIf) return true;
  return evaluateExpression(field.visibleIf, { field: values, this: values, user });
}

export const visibleFields = (
  fields: AppField[], values: Record<string, unknown>, user?: ExprContext["user"]
): AppField[] => fields.filter((f) => isFieldVisible(f, values, user));

export interface ValidateRecordOptions {
  user?: ExprContext["user"];
  /** Entity validation rules (config.validationRules). */
  rules?: ValidationRule[];
  /**
   * Values of the OTHER live records, for unique checks. Without this
   * a unique flag cannot be enforced here — callers that persist must
   * pass it (the flag alone is not a database constraint).
   */
  existingValues?: Record<string, unknown>[];
}

export type CleanValues = Record<string, string | boolean | string[]>;

export function validateRecordValues(
  fields: AppField[], values: Record<string, unknown>,
  opts: ValidateRecordOptions = {}
): { ok: boolean; errors: string[]; clean: CleanValues } {
  const errors: string[] = [];
  const clean: CleanValues = {};

  // Defaults first, so visibility/required see the effective record.
  const effective: Record<string, unknown> = { ...values };
  for (const f of fields)
    if (f.type === "computed") delete effective[f.key]; // never trust submitted computed values
  for (const f of fields) {
    const raw = effective[f.key];
    const blank = raw == null || (typeof raw === "string" && raw.trim() === "") ||
      (Array.isArray(raw) && raw.length === 0);
    if (blank && f.defaultValue !== undefined && f.type !== "computed")
      effective[f.key] = f.defaultValue;
  }

  for (const f of fields) {
    if (f.type === "computed") continue; // filled below, input ignored
    if (!isFieldVisible(f, effective, opts.user)) continue; // hidden: not required, value dropped
    const raw = effective[f.key];
    if (f.type === "checkbox") {
      clean[f.key] = raw === true || raw === "on" || raw === "true";
      continue;
    }
    if (f.type === "multi-select") {
      const list = (Array.isArray(raw) ? raw
        : typeof raw === "string" && raw.trim() ? raw.split(",") : [])
        .map((x) => String(x).trim()).filter(Boolean);
      const deduped = [...new Set(list)].slice(0, 20);
      if (!deduped.length) {
        if (f.required) errors.push(`“${f.label}” is required.`);
        continue;
      }
      for (const v of deduped)
        if (!(f.options ?? []).includes(v))
          errors.push(`“${f.label}” must be chosen from: ${(f.options ?? []).join(", ")}.`);
      clean[f.key] = deduped;
      continue;
    }
    const v = raw == null ? "" : String(raw).trim();
    if (!v) {
      if (f.required) errors.push(`“${f.label}” is required.`);
      continue;
    }
    const spec = f.validation;
    const fail = (msg: string) => errors.push(spec?.message ?? msg);
    if (f.type === "select" && !(f.options ?? []).includes(v))
      errors.push(`“${f.label}” must be one of: ${(f.options ?? []).join(", ")}.`);
    if ((f.type === "number" || f.type === "currency")) {
      const n = Number(v);
      if (!Number.isFinite(n)) errors.push(`“${f.label}” must be a number.`);
      else {
        if (spec?.min !== undefined && n < spec.min)
          fail(`“${f.label}” must be at least ${spec.min}.`);
        if (spec?.max !== undefined && n > spec.max)
          fail(`“${f.label}” must be at most ${spec.max}.`);
      }
    }
    if (f.type === "email" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v))
      errors.push(`“${f.label}” must be a valid email.`);
    if ((f.type === "date" || f.type === "datetime") && Number.isNaN(Date.parse(v)))
      errors.push(`“${f.label}” must be a valid ${f.type === "datetime" ? "date and time" : "date"}.`);
    if (f.type === "user" && v.length > 100)
      errors.push(`“${f.label}” must be a team member.`);
    if (spec?.minLength !== undefined && v.length < spec.minLength)
      fail(`“${f.label}” must be at least ${spec.minLength} characters.`);
    if (spec?.maxLength !== undefined && v.length > spec.maxLength)
      fail(`“${f.label}” must be at most ${spec.maxLength} characters.`);
    if (spec?.pattern) {
      let re: RegExp | null = null;
      try { re = new RegExp(spec.pattern); } catch { /* fail closed below */ }
      if (!re) errors.push(`“${f.label}” has an invalid validation pattern configured.`);
      else if (!re.test(v)) fail(`“${f.label}” is not in the expected format.`);
    }
    clean[f.key] = v.slice(0, 1000);
  }

  // Computed fields, in dependency order (chains allowed, cycles were
  // rejected at plan validation; the loop cap keeps runtime safe too).
  const computed = fields.filter((f) => f.type === "computed" && f.formula);
  for (let pass = 0; pass <= computed.length; pass++) {
    let progressed = false;
    for (const f of computed) {
      if (f.key in clean) continue;
      const parsed = parseFormula(f.formula!);
      if ("error" in parsed) continue;
      if (!parsed.refs.every((r) => r in clean || !(r in effective))) continue;
      const result = evaluateFormula(parsed, { ...effective, ...clean });
      if (result != null) {
        if (isFieldVisible(f, { ...effective, ...clean }, opts.user))
          clean[f.key] = String(result);
        progressed = true;
      }
    }
    if (!progressed) break;
  }

  // Unique: only enforceable against the other records' values.
  if (opts.existingValues)
    for (const f of fields) {
      if (!f.unique || clean[f.key] === undefined) continue;
      const mine = String(clean[f.key]).trim().toLowerCase();
      const clash = opts.existingValues.some((other) => {
        const theirs = other[f.key];
        return theirs != null && String(theirs).trim().toLowerCase() === mine;
      });
      if (clash)
        errors.push(`“${f.label}” must be unique — another record already has “${String(clean[f.key])}”.`);
    }

  // Record-level rules see the cleaned record (computed included).
  const ruleCtx: ExprContext = {
    field: { ...effective, ...clean }, this: { ...effective, ...clean },
    user: opts.user,
  };
  for (const rule of opts.rules ?? [])
    if (!evaluateExpression(rule.mustHold, ruleCtx)) errors.push(rule.message);

  return { ok: errors.length === 0, errors, clean };
}

const SAMPLE_WORDS = ["Alpha", "Beta", "Gamma"];
/** Clearly-marked sample records — test environment only, never live. */
export function sampleRecordsFor(e: AppEntity, count = 3) {
  return SAMPLE_WORDS.slice(0, count).map((word, i) => {
    const values: Record<string, string | boolean | string[]> = {};
    for (const f of e.fields) {
      switch (f.type) {
        case "select": values[f.key] = f.options?.[i % (f.options?.length || 1)] ?? ""; break;
        case "multi-select": values[f.key] = f.options?.length ? [f.options[i % f.options.length]] : []; break;
        case "number": values[f.key] = String((i + 1) * 2); break;
        case "currency": values[f.key] = String((i + 1) * 5000); break;
        case "date": values[f.key] = `2027-01-${String(10 + i)}`; break;
        case "datetime": values[f.key] = `2027-01-${String(10 + i)}T10:00`; break;
        case "user": values[f.key] = "sample-user"; break;
        case "email": values[f.key] = `sample${i + 1}@example.invalid`; break;
        case "phone": values[f.key] = `900000000${i}`; break;
        case "checkbox": values[f.key] = i % 2 === 0; break;
        case "lookup": break; // linked by the seeder when a target sample exists
        case "computed": break; // derived below from the sample siblings
        default: values[f.key] = `Sample ${f.label} ${word}`;
      }
    }
    for (const f of e.fields)
      if (f.type === "computed" && f.formula) {
        const result = evaluateFormula(f.formula, values);
        if (result != null) values[f.key] = String(result);
      }
    return {
      title: `[Sample] ${e.name.replace(/s$/, "")} ${word}`,
      values, environment: "test" as const, is_sample: true,
    };
  });
}

export interface RecordLike {
  title: string;
  values?: Record<string, unknown> | null;
  environment?: string | null;
  is_sample?: boolean | null;
  created_at?: string;
}

export const isLiveRecord = (r: RecordLike) =>
  r.environment !== "test" && !r.is_sample;

/** Analytics over LIVE records only (samples/test excluded defensively). */
export function moduleAnalytics(fields: AppField[], records: RecordLike[]) {
  const live = records.filter(isLiveRecord);
  const groupBy: Record<string, Record<string, number>> = {};
  const sums: Record<string, number> = {};
  for (const f of fields) {
    if (f.type === "select" || f.type === "multi-select") {
      groupBy[f.key] = {};
      for (const r of live) {
        const raw = r.values?.[f.key];
        const vals = Array.isArray(raw) ? raw.map(String)
          : [String(raw ?? "—")];
        for (const v of vals.length ? vals : ["—"])
          groupBy[f.key][v] = (groupBy[f.key][v] ?? 0) + 1;
      }
    }
    if (["currency", "number", "computed"].includes(f.type))
      sums[f.key] = live.reduce((s, r) => s + (Number(r.values?.[f.key]) || 0), 0);
  }
  return { total: live.length, testCount: records.length - live.length, groupBy, sums };
}

export function recordMatchesQuery(r: RecordLike, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  return r.title.toLowerCase().includes(needle) ||
    JSON.stringify(r.values ?? {}).toLowerCase().includes(needle);
}

/* ---------------- chat edit intents on the plan ---------------- */

export function applyAppEditIntent(
  plan: CustomAppPlan, prompt: string
): { plan: CustomAppPlan; summary: string[] } | { clarification: string } {
  const text = prompt.trim();
  const next: CustomAppPlan = structuredClone(plan);
  const findEntity = (name?: string) =>
    name
      ? next.entities.find((e) =>
          e.slug === slugify(name) || e.name.toLowerCase() === name.toLowerCase() ||
          e.slug === slugify(`${name}s`))
      : next.entities[0];

  const addComputed = text.match(
    /add (?:a |an )?(.+?) (?:computed )?field (?:computed as|calculated as|=)\s*(.+?)(?: to (.+?))?$/i);
  if (addComputed) {
    const label = titleCase(addComputed[1].replace(/\bcomputed\b/i, "").trim() || addComputed[1]);
    const target = findEntity(addComputed[3]);
    if (!target) return { clarification: `Which entity should get the ${label} field? Entities: ${next.entities.map((e) => e.name).join(", ")}.` };
    if (target.fields.some((f) => f.key === fieldKey(label)))
      return { clarification: `${target.name} already has a ${label} field.` };
    // Formula words → sibling field keys ("quantity times unit price").
    const formula = addComputed[2].trim()
      .replace(/\b(times|multiplied by)\b/gi, "*")
      .replace(/\b(plus)\b/gi, "+").replace(/\b(minus)\b/gi, "-")
      .replace(/\b(divided by)\b/gi, "/")
      .replace(/[a-z][a-z ]*[a-z]|[a-z]/gi, (words) => {
        const key = fieldKey(words);
        return target.fields.some((f) => f.key === key) ? key : words;
      });
    const errs = validateFormula(formula, target.fields);
    if (errs.length)
      return { clarification: `I could not build that formula: ${errs.join(" ")} Numeric fields on ${target.name}: ${target.fields.filter((f) => ["number", "currency", "computed"].includes(f.type)).map((f) => f.key).join(", ") || "none yet"}.` };
    target.fields.push(F(label, "computed", { formula }));
    target.config = configFor(target.name, target.slug, target.fields);
    return { plan: next, summary: [`Add ${label} (computed: ${formula}) field to ${target.name}`] };
  }
  const addField = text.match(/add (?:a |an )?(.+?) field(?: to (.+?))?$/i);
  if (addField) {
    const label = titleCase(addField[1].replace(/\b(date|number|amount|phone|email)\b/i, "").trim() || addField[1]);
    const target = findEntity(addField[2]);
    if (!target) return { clarification: `Which entity should get the ${label} field? Entities: ${next.entities.map((e) => e.name).join(", ")}.` };
    if (/\bcomputed\b/i.test(addField[1]))
      return { clarification: `What should ${label} compute? Try “add a ${label.toLowerCase()} field computed as quantity * unit_price”.` };
    const type: FieldType = /date and time|datetime/i.test(addField[1]) ? "datetime"
      : /multi-?select|tags/i.test(addField[1]) ? "multi-select"
      : /assignee|assigned|owner/i.test(addField[1]) ? "user"
      : /date/i.test(addField[1]) ? "date"
      : /amount|price|cost|fee/i.test(addField[1]) ? "currency"
      : /phone/i.test(addField[1]) ? "phone"
      : /email/i.test(addField[1]) ? "email"
      : /number|count|qty/i.test(addField[1]) ? "number" : "text";
    if (target.fields.some((f) => f.key === fieldKey(label)))
      return { clarification: `${target.name} already has a ${label} field.` };
    target.fields.push(F(label, type,
      type === "multi-select" ? { options: ["Option 1", "Option 2"] } : {}));
    target.config = configFor(target.name, target.slug, target.fields);
    return { plan: next, summary: [`Add ${label} (${type}) field to ${target.name}`] };
  }
  const removeField = text.match(/remove (?:the )?(.+?) field(?: from (.+?))?$/i);
  if (removeField) {
    const target = findEntity(removeField[2]);
    const key = fieldKey(removeField[1]);
    if (!target || !target.fields.some((f) => f.key === key))
      return { clarification: `I could not find a “${removeField[1]}” field${target ? ` on ${target.name}` : ""}.` };
    target.fields = target.fields.filter((f) => f.key !== key);
    target.config = configFor(target.name, target.slug, target.fields);
    return { plan: next, summary: [`Remove ${removeField[1]} field from ${target.name} (destructive — needs explicit approval at Publish)`] };
  }
  const addEntity = text.match(/add (?:a |an )?(.+?) (?:entity|module|table)$/i);
  if (addEntity) {
    const name = titleCase(addEntity[1]);
    const plural = /s$/.test(name) ? name : `${name}s`;
    if (next.entities.some((e) => e.slug === slugify(plural)))
      return { clarification: `${plural} is already an entity in this app.` };
    const fields = inferredFields(plural);
    fields.unshift(F(next.entities[0].name.replace(/s$/, ""), "lookup",
      { lookupEntity: next.entities[0].slug }));
    next.entities.push(entity(plural, "🧩", fields));
    return { plan: next, summary: [`Add ${plural} entity linked to ${next.entities[0].name}`] };
  }
  const required = text.match(/make (?:the )?(.+?) (?:field )?required(?: on (.+?))?$/i);
  if (required) {
    const target = findEntity(required[2]);
    const field = target?.fields.find((f) => f.key === fieldKey(required[1]));
    if (!target || !field) return { clarification: `I could not find a “${required[1]}” field to make required.` };
    field.required = true;
    return { plan: next, summary: [`Make ${target.name}.${field.label} required (destructive — needs explicit approval at Publish)`] };
  }
  return { clarification: "Try “add a delivery date field to Orders”, “remove the notes field”, “add a Payments entity” or “make phone required”." };
}

/** Plan stored on the Studio project (project.plan.customAppPlan). */
export function planFromProject(plan: Record<string, unknown> | null | undefined): CustomAppPlan | null {
  const raw = plan?.customAppPlan as CustomAppPlan | undefined;
  return raw && Array.isArray(raw.entities) ? raw : null;
}
