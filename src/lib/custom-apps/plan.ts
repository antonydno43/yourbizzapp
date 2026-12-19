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
 */

export const CUSTOM_APPS_MIGRATION_FILE = "20261219170000_custom_apps.sql";

export const FIELD_TYPES = [
  "text", "textarea", "number", "currency", "date",
  "select", "checkbox", "email", "phone", "lookup",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export interface AppField {
  key: string;
  label: string;
  type: FieldType;
  options?: string[];
  required?: boolean;
  /** For lookup fields: slug of the entity it points at. */
  lookupEntity?: string;
}

export interface EntityPermissions {
  view: string[];
  edit: string[];
  delete: string[];
}

export interface EntityConfig {
  relationships: { field: string; toEntity: string; kind: "lookup" }[];
  views: { listColumns: string[]; detailFields: string[]; searchable: string[] };
  form: { fields: string[] };
  dashboard: { widgets: { kind: "count" | "group_by" | "sum"; field?: string; label: string }[] };
  permissions: EntityPermissions;
  workflows: { name: string; trigger: string; action: string }[];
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

function configFor(name: string, slug: string, fields: AppField[]): EntityConfig {
  const firstSelect = fields.find((f) => f.type === "select");
  const firstMoney = fields.find((f) => f.type === "currency" || f.type === "number");
  return {
    relationships: fields
      .filter((f) => f.type === "lookup" && f.lookupEntity)
      .map((f) => ({ field: f.key, toEntity: f.lookupEntity!, kind: "lookup" as const })),
    views: {
      listColumns: fields.filter((f) => f.type !== "textarea").slice(0, 4).map((f) => f.key),
      detailFields: fields.map((f) => f.key),
      searchable: fields.filter((f) => ["text", "email", "phone", "select"].includes(f.type)).map((f) => f.key),
    },
    form: { fields: fields.map((f) => f.key) },
    dashboard: {
      widgets: [
        { kind: "count", label: `Total ${name}` },
        ...(firstSelect
          ? [{ kind: "group_by" as const, field: firstSelect.key, label: `${name} by ${firstSelect.label}` }]
          : []),
        ...(firstMoney
          ? [{ kind: "sum" as const, field: firstMoney.key, label: `Total ${firstMoney.label}` }]
          : []),
      ],
    },
    permissions: structuredClone(DEFAULT_PERMISSIONS),
    workflows: [{
      name: `New ${name.replace(/s$/, "")} → follow-up task`,
      trigger: "custom_record.created",
      action: "create_task",
    }],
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
        F("Author", "text", { required: true }), F("ISBN", "text"),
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
        F("Reg number", "text", { required: true }), F("Model", "text"),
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
        F("Phone", "phone", { required: true }), F("Licence number", "text"),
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
        F("Serial number", "text"), F("Location", "text"),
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
      if (f.type === "select" && !(f.options?.length))
        issues.push({ severity: "error", message: `${e.name}.${f.label}: select needs options.` });
      if (f.type === "lookup" && (!f.lookupEntity || !plan.entities.some((x) => x.slug === f.lookupEntity)))
        issues.push({ severity: "error", message: `${e.name}.${f.label}: lookup target “${f.lookupEntity}” is not an entity in this app.` });
      if (f.type === "lookup" && f.lookupEntity === e.slug)
        issues.push({ severity: "warning", message: `${e.name}.${f.label}: self-lookup (parent record).` });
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

export function validateRecordValues(
  fields: AppField[], values: Record<string, unknown>
): { ok: boolean; errors: string[]; clean: Record<string, string | boolean> } {
  const errors: string[] = [];
  const clean: Record<string, string | boolean> = {};
  for (const f of fields) {
    const raw = values[f.key];
    if (f.type === "checkbox") { clean[f.key] = raw === true || raw === "on" || raw === "true"; continue; }
    const v = raw == null ? "" : String(raw).trim();
    if (!v) {
      if (f.required) errors.push(`“${f.label}” is required.`);
      continue;
    }
    if (f.type === "select" && !(f.options ?? []).includes(v))
      errors.push(`“${f.label}” must be one of: ${(f.options ?? []).join(", ")}.`);
    if ((f.type === "number" || f.type === "currency") && !Number.isFinite(Number(v)))
      errors.push(`“${f.label}” must be a number.`);
    if (f.type === "email" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v))
      errors.push(`“${f.label}” must be a valid email.`);
    if (f.type === "date" && Number.isNaN(Date.parse(v)))
      errors.push(`“${f.label}” must be a valid date.`);
    clean[f.key] = v.slice(0, 1000);
  }
  return { ok: errors.length === 0, errors, clean };
}

const SAMPLE_WORDS = ["Alpha", "Beta", "Gamma"];
/** Clearly-marked sample records — test environment only, never live. */
export function sampleRecordsFor(e: AppEntity, count = 3) {
  return SAMPLE_WORDS.slice(0, count).map((word, i) => {
    const values: Record<string, string | boolean> = {};
    for (const f of e.fields) {
      switch (f.type) {
        case "select": values[f.key] = f.options?.[i % (f.options?.length || 1)] ?? ""; break;
        case "number": values[f.key] = String((i + 1) * 2); break;
        case "currency": values[f.key] = String((i + 1) * 5000); break;
        case "date": values[f.key] = `2027-01-${String(10 + i)}`; break;
        case "email": values[f.key] = `sample${i + 1}@example.invalid`; break;
        case "phone": values[f.key] = `900000000${i}`; break;
        case "checkbox": values[f.key] = i % 2 === 0; break;
        case "lookup": break; // linked by the seeder when a target sample exists
        default: values[f.key] = `Sample ${f.label} ${word}`;
      }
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
    if (f.type === "select") {
      groupBy[f.key] = {};
      for (const r of live) {
        const v = String(r.values?.[f.key] ?? "—");
        groupBy[f.key][v] = (groupBy[f.key][v] ?? 0) + 1;
      }
    }
    if (f.type === "currency" || f.type === "number")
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

  const addField = text.match(/add (?:a |an )?(.+?) field(?: to (.+?))?$/i);
  if (addField) {
    const label = titleCase(addField[1].replace(/\b(date|number|amount|phone|email)\b/i, "").trim() || addField[1]);
    const target = findEntity(addField[2]);
    if (!target) return { clarification: `Which entity should get the ${label} field? Entities: ${next.entities.map((e) => e.name).join(", ")}.` };
    const type: FieldType = /date/i.test(addField[1]) ? "date"
      : /amount|price|cost|fee/i.test(addField[1]) ? "currency"
      : /phone/i.test(addField[1]) ? "phone"
      : /email/i.test(addField[1]) ? "email"
      : /number|count|qty/i.test(addField[1]) ? "number" : "text";
    if (target.fields.some((f) => f.key === fieldKey(label)))
      return { clarification: `${target.name} already has a ${label} field.` };
    target.fields.push(F(label, type));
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
