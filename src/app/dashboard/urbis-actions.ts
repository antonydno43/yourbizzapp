"use server";

/**
 * Urbis AI execution layer. Preview never writes (except the proposed
 * log row, best-effort); execute only runs after the user's Confirm tap,
 * re-parses server-side, checks role permissions, and records undo data.
 */
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getOrgContext, canDelete, canManage } from "@/lib/org";
import { rateLimitActor } from "@/lib/rate-limit";
import { RATE_BUDGETS, RATE_LIMIT_MESSAGE } from "@/lib/hardening";
import { checkUrbisQuota } from "@/lib/urbis-quota";
import { checkRecordLimit, checkWorkflowLimit } from "@/lib/plan-limits";
import { writeFailure } from "@/lib/write-check";
import { escapeHtml, isValidEmail } from "@/lib/security";
import { emailShell, isEmailConfigured, sendEmail } from "@/lib/email";
import { loadSenderIdentity } from "@/lib/email-identity";
import { titleValidationError } from "@/lib/title-validation";
import { describeUpdatePatch, honestRedirect, isAggregateFinanceAsk, isJunkName, parseReportFilter, AMOUNT_REQUIRED, extractDate, type ParsedAction } from "@/lib/urbis/parser";
import { routePrompt, destinationFor, destinationLabel } from "@/lib/urbis/route";
import type { UrbisEntity } from "@/lib/urbis/parser";
import { buildUrbisChips, type UrbisChip, type UrbisChipContext } from "@/lib/urbis/suggestions";
import { cache } from "react";
import * as generate from "@/lib/urbis/generate";
import {
  generateGuidedPage, inferModuleFields, inferWorkflow,
  resolveGuidedAnswers, mergeGuidedAnswers, guidedSummaryLines,
  moduleGuidedConfig, parseAppUsers, parseAppRecords, parseAppStatus,
  guidedCampaign, parseSequenceSteps, parseGstRate, parseDueDate,
  parseAppRecordFields, workflowTriggerKey,
  parseInvoiceItems, parsePriority, type GuidedAnswers,
} from "@/lib/urbis/generate";
import { workspacePageContext, insertPageDraft } from "@/app/dashboard/pages/actions";
import { ensureDefaultPipeline } from "@/lib/pipeline-heal";
import { enrichPageDraftImages, enrichFormDraftImage } from "@/lib/urbis/images";
import { buildAiFormDraft } from "@/lib/forms/generate-draft";
import { insertDraftForm } from "@/lib/forms/publish";
import { mappingSummary } from "@/lib/forms/schema";
import { routeDoPrompt, unavailableCapability, type DoRoute } from "@/lib/urbis/do-route";
import { executeTool, planTool } from "@/lib/integration/tool-service";
import { emitSafe } from "@/lib/integration/emit";
import { deadWorkflowTriggerError } from "@/lib/integration/events-core";
import {
  TABLE_ENTITY, createEvent, deleteEvent, entityPermissionError,
  leadCompany, markPaidEvents, markPaidPlan, updateEvents,
} from "@/lib/integration/urbis-events";
import type { OrgContext } from "@/lib/org";

/**
 * Conversational memory for a clarify question: the client carries
 * this back with the user's next message, so a bare answer ("Wifi
 * not working" after "Create a ticket" → "What name…?") completes
 * the pending intent instead of being parsed cold and clarifying
 * again in a loop. It only ever reconstructs a prompt string, which
 * is then re-parsed and permission-checked server-side as usual.
 */
export interface UrbisPendingClarify {
  /** The prompt that produced the clarify (the pending intent). */
  prompt: string;
  entity: string | null;
  question: string;
  options: string[];
  /** What the answer supplies: a name, an amount, a target record
   *  name for update/delete, or a choice among the options. */
  awaiting: "name" | "amount" | "date" | "target" | "choice";
  /** Verb for target clarifies ("delete" / "update"). */
  verb?: string;
  fields?: Record<string, string | number | null>;
}
/**
 * The exact draft the confirm card previewed. Preview generates it
 * once (guided answers + seed included); Confirm sends it back and
 * execute builds THAT artefact — never a fresh regeneration with a
 * different seed/design than the plan the user approved.
 */
export interface UrbisPinnedDraft {
  seed?: number | string;
  guided?: GuidedAnswers;
  pageDraft?: Record<string, unknown>;
  formDraft?: Record<string, unknown>;
  formSlug?: string;
  moduleFields?: Record<string, unknown>[];
  workflow?: { trigger: string; actions: Record<string, unknown>[];
    conditions?: Record<string, unknown>; summary?: string[] };
}
export interface UrbisPreviewContext {
  pending?: UrbisPendingClarify | null;
  guided?: GuidedAnswers;
  seed?: number | string;
  /** Confirm-card name edit, re-previewed so the pinned draft and
   *  plan carry the edited name before Confirm. */
  nameOverride?: string;
}
export interface UrbisPreview {
  parsed: ParsedAction;
  matches?: { id: string; label: string; detail?: string; href: string }[];
  warning?: string;
  answer?: string;
  answerLinks?: { label: string; href: string }[];
  plan?: string[];
  error?: string;
  /** Phase 6: approval-bound tool proposal awaiting Confirm. */
  toolRunId?: string;
  /** Phase 6: a tool prompt waiting on the duplicate picker. */
  toolPending?: boolean;
  /** Set when this preview is a clarify question: carry it back
   *  with the next message so the bare answer completes it. */
  pending?: UrbisPendingClarify;
  /** The prompt Confirm must execute — the merged prompt when this
   *  turn answered a clarify, otherwise the prompt as typed. */
  effectivePrompt?: string;
  /** Exact previewed draft for generate confirms (see above). */
  pinned?: UrbisPinnedDraft;
}
export interface UrbisResult {
  ok: boolean; message: string; href?: string; actionId?: string;
  links?: { label: string; href: string }[];
}

const TABLES: Record<string, { table: string; nameCol: string; href: string }> = {
  lead: { table: "leads", nameCol: "first_name", href: "/dashboard/leads" },
  deal: { table: "deals", nameCol: "title", href: "/dashboard/deals" },
  contact: { table: "contacts", nameCol: "first_name", href: "/dashboard/contacts" },
  account: { table: "accounts", nameCol: "name", href: "/dashboard/accounts" },
  task: { table: "tasks", nameCol: "title", href: "/dashboard/tasks" },
  invoice: { table: "invoices", nameCol: "customer_name", href: "/dashboard/books" },
  ticket: { table: "cases", nameCol: "subject", href: "/dashboard/cases" },
  product: { table: "products", nameCol: "name", href: "/dashboard/inventory" },
  employee: { table: "employees", nameCol: "full_name", href: "/dashboard/people" },
  appointment: { table: "appointments", nameCol: "customer_name", href: "/dashboard/calendar" },
  campaign: { table: "campaigns", nameCol: "name", href: "/dashboard/campaigns" },
  project: { table: "projects", nameCol: "name", href: "/dashboard/projects" },
  quote: { table: "quotes", nameCol: "notes", href: "/dashboard/quotes" },
  expense: { table: "expenses", nameCol: "description", href: "/dashboard/books" },
  order: { table: "sales_orders", nameCol: "customer_name", href: "/dashboard/inventory" },
  supplier: { table: "suppliers", nameCol: "name", href: "/dashboard/inventory" },
  sequence: { table: "sequences", nameCol: "name", href: "/dashboard/sequences" },
  // Build artefacts are records too: update/delete page/form/module/
  // workflow used to render a dead confirm card (no picker, Confirm
  // disabled forever). They now picker + execute like everything else.
  page: { table: "pages", nameCol: "title", href: "/dashboard/pages" },
  form: { table: "web_forms", nameCol: "name", href: "/dashboard/forms" },
  module: { table: "custom_modules", nameCol: "name", href: "/dashboard/modules" },
  workflow: { table: "workflows", nameCol: "name", href: "/dashboard/automation" },
  wiki: { table: "wiki_pages", nameCol: "title", href: "/dashboard/help-internal" },
  pos: { table: "pos_sales", nameCol: "customer_name", href: "/dashboard/pos" },
};
/** Custom-role app governing an entity (urbis-events ENTITY_APP);
 *  leave/attendance ride People, POS rides Inventory. Wiki has no
 *  stored permission key — role + RLS govern it, like the screen. */
const permissionEntity = (entity: string) =>
  entity === "leave" || entity === "attendance" ? "employee"
  : entity === "pos" ? "order" : entity;
/** Distinguishing detail shown in the duplicate picker, per entity. */
const DETAIL_COLS: Record<string, string[]> = {
  lead: ["last_name", "phone", "company", "status", "created_at"],
  contact: ["last_name", "phone", "email", "created_at"],
  account: ["phone", "billing_city", "created_at"],
  deal: ["stage", "amount_paise", "expected_close_date", "created_at"],
  task: ["status", "priority", "due_at", "created_at"],
  invoice: ["number", "customer_email", "total_paise", "amount_paid_paise", "status", "due_date"],
  ticket: ["status", "priority", "created_at"],
  product: ["price_paise", "stock_quantity", "created_at"],
  employee: ["phone", "department", "status", "created_at"],
  appointment: ["phone", "starts_at", "created_at"],
  campaign: ["status", "created_at"],
  project: ["status", "due_date", "created_at"],
  quote: ["status", "valid_until", "created_at"],
  expense: ["category", "amount_paise", "spent_on"],
  order: ["status", "total_paise", "created_at"],
  supplier: ["phone", "email", "created_at"],
  sequence: ["status", "created_at"],
  page: ["slug", "is_published", "created_at"],
  form: ["slug", "is_active", "created_at"],
  module: ["slug", "created_at"],
  workflow: ["trigger_event", "is_active", "created_at"],
  wiki: ["created_at"],
  pos: ["total_paise", "payment_mode", "created_at"],
};
function detailText(entity: string, r: Record<string, unknown>): string {
  const bits: string[] = [];
  const money = (v: unknown) => v != null ? `₹${Math.round(Number(v) / 100).toLocaleString("en-IN")}` : null;
  const day = (v: unknown) => v ? String(v).slice(0, 10) : null;
  if (r.last_name && r.last_name !== "-") bits.push(String(r.last_name));
  if (r.phone) bits.push(String(r.phone));
  if (r.email) bits.push(String(r.email));
  if (r.company) bits.push(String(r.company));
  if (r.billing_city) bits.push(String(r.billing_city));
  if (r.department) bits.push(String(r.department));
  if (r.stage) bits.push(`stage ${r.stage}`);
  if (r.amount_paise != null) bits.push(money(r.amount_paise)!);
  if (r.total_paise != null) bits.push(money(r.total_paise)!);
  if (r.amount_paise != null && r.total_paise == null && r.stage == null) bits.push(money(r.amount_paise)!);
  if (r.category) bits.push(String(r.category));
  if (r.price_paise != null) bits.push(money(r.price_paise)!);
  if (r.number) bits.push(String(r.number));
  if (r.status) bits.push(String(r.status).replace(/_/g, " "));
  if (r.slug) bits.push(`/${r.slug}`);
  if (r.is_published != null) bits.push(r.is_published ? "published" : "draft");
  if (r.is_active != null) bits.push(r.is_active ? "active" : "inactive");
  if (r.trigger_event) bits.push(`on ${String(r.trigger_event).replace(/_/g, " ")}`);
  if (r.stock_quantity != null) bits.push(`${r.stock_quantity} in stock`);
  if (r.payment_mode) bits.push(String(r.payment_mode));
  if (r.customer_email) bits.push(String(r.customer_email));
  if (r.priority) bits.push(`${r.priority} priority`);
  const when = day(r.expected_close_date ?? r.due_date ?? r.due_at ?? r.starts_at ?? r.spent_on ?? r.valid_until);
  if (when) bits.push(when);
  if (r.created_at) bits.push(`added ${day(r.created_at)}`);
  return bits.filter(Boolean).join(" · ");
}
/** Levenshtein distance for typo tolerance (Sneha vs Snehha). */
function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    dp[i][j] = Math.min(dp[i-1][j] + 1, dp[i][j-1] + 1, dp[i-1][j-1] + (a[i-1] === b[j-1] ? 0 : 1));
  return dp[a.length][b.length];
}
/** Rank: exact > starts-with > contains > fuzzy(<=2). Lower is better. */
function matchScore(name: string, q: string): number {
  const n = name.toLowerCase(), s = q.toLowerCase().trim();
  if (!s) return 9;
  if (n === s) return 0;
  if (n.startsWith(s)) return 1;
  if (n.includes(s)) return 2;
  const first = n.split(/\s+/)[0], qFirst = s.split(/\s+/)[0];
  if (first.startsWith(qFirst) || qFirst.startsWith(first)) return 3;
  const d = editDistance(first, qFirst);
  return d <= 2 ? 4 + d : 9;
}
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "page";

/**
 * Custom-app plan derived from the module a quick prompt just
 * created — the SAME entity slug, fields and app_key the module
 * row carries. Stored as builder_projects.plan.customAppPlan with
 * artifact_ref.module_ids { [slug]: moduleId }, so opening the
 * build project in Studio shows this plan (not a blank/regenerated
 * one) and Studio's buildDraftModules finds the existing module
 * by slug + app_key and reuses it instead of duplicating it.
 * Shape mirrors CustomAppPlan (src/lib/custom-apps/plan.ts) and
 * must pass planErrors there: whitelisted field types, select
 * options present, lookup/computed without a valid target/formula
 * downgraded to text/number, screens referencing real fields.
 */
const MODULE_PLAN_FIELD_TYPES = [
  "text", "textarea", "number", "currency", "date", "select",
  "checkbox", "email", "phone", "multi-select", "datetime", "user",
];
function customAppPlanFromModule(input: {
  name: string; slug: string; prompt: string;
  fields: Record<string, unknown>[];
  guidedConfig: Record<string, unknown> | null;
}) {
  const seen = new Set<string>();
  const fields = input.fields.slice(0, 30).flatMap((raw) => {
    const label = String(raw.label ?? raw.key ?? "Field").slice(0, 80);
    const key = (String(raw.key ?? "")
      .toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")
      .slice(0, 50)) ||
      label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    if (!key || seen.has(key)) return [];
    seen.add(key);
    const rawType = String(raw.type ?? "text");
    const type = MODULE_PLAN_FIELD_TYPES.includes(rawType) ? rawType
      : rawType === "computed" ? "number" : "text";
    const options = Array.isArray(raw.options)
      ? raw.options.map((o) => String(o).slice(0, 80)).filter(Boolean).slice(0, 30)
      : [];
    return [{
      key, label, type,
      ...(type === "select" || type === "multi-select"
        ? { options: options.length ? options : ["New", "In progress", "Done"] }
        : {}),
      ...(raw.required === true ? { required: true } : {}),
    }];
  });
  if (!fields.length)
    fields.push({ key: "name", label: "Name", type: "text", required: true });
  const roles = ["owner", "admin", "manager", "rep", "viewer"];
  const guidedPerms = input.guidedConfig?.permissions as
    Record<string, unknown> | undefined;
  const perm = (action: string, fallback: string[]) => {
    const list = Array.isArray(guidedPerms?.[action])
      ? (guidedPerms[action] as unknown[])
          .map(String).filter((r) => roles.includes(r))
      : [];
    return list.length ? [...new Set(list)] : fallback;
  };
  const keys = fields.map((f) => f.key);
  const listColumns = fields
    .filter((f) => !["textarea", "multi-select"].includes(f.type))
    .slice(0, 4).map((f) => f.key);
  const singular = input.name.replace(/s$/, "");
  const firstSelect = fields.find((f) => f.type === "select");
  const firstMoney = fields.find((f) =>
    ["currency", "number"].includes(f.type));
  const entity = {
    name: input.name, slug: input.slug, icon: "🧩", fields,
    config: {
      relationships: [] as { field: string; toEntity: string; kind: "lookup" }[],
      views: {
        listColumns, detailFields: keys,
        searchable: fields
          .filter((f) => ["text", "email", "phone", "select", "multi-select", "user"].includes(f.type))
          .map((f) => f.key),
      },
      form: { fields: keys },
      dashboard: {
        widgets: [
          { kind: "count", label: `Total ${input.name}` },
          ...(firstSelect
            ? [{ kind: "group_by", field: firstSelect.key, label: `${input.name} by ${firstSelect.label}` }]
            : []),
          ...(firstMoney
            ? [{ kind: "sum", field: firstMoney.key, label: `Total ${firstMoney.label}` }]
            : []),
        ],
      },
      permissions: {
        view: perm("view", roles),
        edit: perm("edit", ["owner", "admin", "manager", "rep"]),
        delete: perm("delete", ["owner", "admin", "manager"]),
      },
      workflows: [{
        name: `New ${singular} → follow-up task`,
        trigger: "custom_record.created", action: "create_task",
      }],
      screens: [
        { kind: "list", title: input.name, fields: listColumns },
        { kind: "detail", title: singular, fields: keys },
        { kind: "form", title: `New ${singular}`, fields: keys, mode: "new" },
        { kind: "form", title: `Edit ${singular}`, fields: keys, mode: "edit" },
        { kind: "dashboard", title: `${input.name} dashboard`, fields: [] as string[] },
      ],
      validationRules: [] as Record<string, unknown>[],
    },
  };
  return {
    appName: input.name,
    appKey: input.slug,
    purpose: input.prompt.slice(0, 300),
    entities: [entity],
    assumptions: [
      "Plan derived from the module your Urbis prompt created — Studio builds on that same module, never a duplicate.",
      "Nothing is live until you Publish in Studio or Custom modules.",
    ],
    questions: [
      "Who should see this app — whole team, or only managers?",
      "Any field that must always be filled (required)?",
    ],
  };
}

/**
 * Form draft from the Urbis brain (generate.ts). Accessed defensively so
 * this layer keeps working — with inferFormFields() — until
 * generateFormDraft lands, and uses it automatically once it does.
 * Contract: generateFormDraft(prompt) -> { name, headline, description,
 * fields, theme, successMessage, purpose }.
 */
interface FormDraftLike {
  name?: string; headline?: string; description?: string;
  fields?: Record<string, unknown>[]; theme?: unknown;
  successMessage?: string; purpose?: string;
  destination?: { target: string; label: string; mappable: boolean } | null;
  notify?: { mode: string; email?: string; raw: string } | null;
}
function formDraftFor(prompt: string, guided?: GuidedAnswers): FormDraftLike | null {
  const fn = (generate as Record<string, unknown>).generateFormDraft;
  if (typeof fn !== "function") return null;
  try {
    return (fn as (p: string, g?: GuidedAnswers) => FormDraftLike)(prompt, guided) ?? null;
  } catch { return null; }
}
/**
 * Apply guided form answers onto the AI form draft (the draft
 * builder itself is prompt-only): purpose replaces the field set /
 * title / copy, destination sets the stored CRM mapping target,
 * notify is stored on theme+settings (notify_email column is set
 * after insert when an address is known). Returns honest notes for
 * anything the schema cannot fully store (store destination,
 * WhatsApp/team notify).
 */
function applyGuidedFormDraft(
  aiDraft: ReturnType<typeof buildAiFormDraft>,
  prompt: string, guided?: GuidedAnswers,
): { draft: ReturnType<typeof buildAiFormDraft>; notes: string[] } {
  const ans = resolveGuidedAnswers(guided);
  const notes: string[] = [];
  if (!Object.keys(ans).length) return { draft: aiDraft, notes };
  const guidedDraft = formDraftFor(prompt, guided);
  let draft = aiDraft;
  if (ans.formPurpose && guidedDraft?.fields?.length) {
    draft = {
      ...draft,
      name: guidedDraft.name ?? draft.name,
      headline: guidedDraft.headline ?? draft.headline,
      description: guidedDraft.description ?? draft.description,
      purpose: guidedDraft.purpose ?? draft.purpose,
      successMessage: guidedDraft.successMessage ?? draft.successMessage,
      fields: guidedDraft.fields as unknown as typeof draft.fields,
      theme: { ...draft.theme,
        ...((guidedDraft.theme as Record<string, unknown>) ?? {}),
        purpose: guidedDraft.purpose ?? draft.purpose },
      assumptions: [...draft.assumptions,
        `Purpose from your answer: ${ans.formPurpose} — fields and title follow it`],
    };
  } else if (ans.businessName || ans.city) {
    // Name/city copy even when the purpose came from the prompt.
    if (guidedDraft?.headline) draft = { ...draft, headline: guidedDraft.headline };
    if (guidedDraft?.description)
      draft = { ...draft, description: guidedDraft.description };
  }
  const destination = guidedDraft?.destination;
  if (destination) {
    const settings = { ...draft.settings } as Record<string, unknown>;
    // "Just store the responses in Forms" is its own mapping target,
    // not onDuplicate:"review" (that still created a lead whenever
    // there was no duplicate). The submission path checks
    // target store_only first and creates no lead/ticket at all;
    // theme.formDestination carries the marker through publish,
    // which normalises settings (see isStoreOnlyForm).
    const storeOnly = !destination.mappable &&
      /responses in Forms/.test(destination.label);
    const effectiveTarget = storeOnly ? "store_only" : destination.target;
    if (destination.mappable) {
      settings.crmMapping = {
        ...draft.settings.crmMapping,
        target: destination.target,
      };
      notes.push(`Submissions will create: ${destination.label} (stored in the form's CRM mapping)`);
    } else if (storeOnly) {
      settings.crmMapping = {
        ...draft.settings.crmMapping,
        target: "store_only", onDuplicate: "review",
      };
      notes.push("Responses are stored in Forms only — no CRM lead or ticket is created (mapping target: store_only).");
    } else {
      notes.push(
        `Destination “${destination.label}” is stored on the form, but form submissions cannot create store orders yet — they will land as CRM leads until that mapping exists. Review in Forms before publishing.`);
    }
    settings.guidedDestination = effectiveTarget;
    draft = { ...draft, settings: settings as unknown as typeof draft.settings,
      theme: { ...draft.theme, formDestination: effectiveTarget } };
  }
  const notify = guidedDraft?.notify;
  if (notify) {
    const settings = { ...draft.settings } as Record<string, unknown>;
    settings.guidedNotify = notify;
    draft = { ...draft, settings: settings as unknown as typeof draft.settings,
      theme: { ...draft.theme, notify: notify.raw } };
    if (notify.mode === "email" && notify.email)
      notes.push(`New submissions will email ${notify.email} (notify_email on the form)`);
    else if (notify.mode === "email")
      notes.push("Notify by email is stored on the form — add the exact notify email in Forms settings, since no address was given.");
    else if (notify.mode === "whatsapp" || notify.mode === "team" || notify.mode === "other")
      notes.push(`Notify “${notify.raw}” is stored on the form; submission alerts today go by email (notify_email) — WhatsApp/team alerts are not wired yet.`);
    else if (notify.mode === "none")
      notes.push("No submission notifications — stored on the form.");
  }
  return { draft, notes };
}
/**
 * A page/form prompt whose only gap is the name is not a clarify: the
 * workspace name (page) or the generated draft name (form) fills it, and
 * the confirm card shows it as an editable field. Clarify only when the
 * name is truly unknowable.
 */
/**
 * Junk-name guard for generated pages/forms: the FINAL name (parsed,
 * workspace/draft-filled, or edited on the confirm card — "s", "123",
 * "!!!") must be a real title before anything is created.
 */
function generateNameError(parsed: ParsedAction): string | null {
  if (parsed.kind !== "generate") return null;
  if (parsed.entity !== "page" && parsed.entity !== "form") return null;
  return titleValidationError(
    String(parsed.fields.name ?? ""),
    parsed.entity === "page" ? "page title" : "form name"
  );
}
/**
 * Does a page prompt say anything about the business beyond "page"?
 * "Create a website for my salon with services and prices" may use
 * the workspace name (shown, editable, on the confirm card); a bare
 * "Create page" may not silently become a workspace-named page —
 * Urbis asks what it should be called, and the bare answer
 * completes it via clarify memory.
 */
function pagePromptHasContext(prompt: string): boolean {
  const rest = prompt.toLowerCase()
    .replace(/\b(create|add|new|make|build|generate|design|draft|prepare|launch|start|set up|setup|please|a|an|the|my|for|me|landing|page|website|webpage|homepage|site|web)\b/g, " ")
    .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  if (!rest) return false;
  if (/\b(business|company|shop|store|salon|spa|clinic|dental|doctor|hospital|gym|yoga|fitness|restaurant|cafe|bakery|school|coaching|tuition|academy|agency|marketing|software|grocery|trader|wholesale|wedding|photograph\w*|repair|hotel|travel|jewellery|boutique|fashion|construction|interior|finance|property|real estate|services?|prices?|pricing|menu|booking|enquir\w*|contact|about|gallery|hero|sections?|theme|colou?rs?|design|portfolio|products?|customers?|clients?)\b/.test(rest))
    return true;
  // A longer descriptive brief is context even without those words.
  return rest.split(" ").length >= 4;
}
function resolveGenerate(parsed: ParsedAction, orgName: string): ParsedAction {
  if (parsed.kind !== "clarify") return parsed;
  if (parsed.entity === "page") {
    const explicit = String(parsed.fields.name ?? "").trim();
    if (!explicit && !pagePromptHasContext(parsed.prompt)) {
      return { ...parsed, summary: "Page name needed",
        clarify: { options: [],
          question: "What should the page be called? Reply with just the name — for example, your business name. I will not name it after the workspace without asking." } };
    }
    const name = explicit || orgName;
    // A junk explicit name ("s") is not promoted to a generate card —
    // clarify with the friendly reason instead of creating a junk page.
    const invalid = titleValidationError(name, "page title");
    if (invalid) return { ...parsed, fields: { ...parsed.fields, name },
      summary: "Page name needed",
      clarify: { question: invalid, options: [] } };
    return { ...parsed, kind: "generate", clarify: undefined,
      fields: { ...parsed.fields, name }, summary: `Generate page: ${name}` };
  }
  if (parsed.entity === "form") {
    const name = String(parsed.fields.name ?? "").trim() || formDraftFor(parsed.prompt)?.name?.trim();
    if (name) {
      const invalid = titleValidationError(name, "form name");
      if (invalid) return { ...parsed, fields: { ...parsed.fields, name },
        summary: "Form name needed",
        clarify: { question: invalid, options: [] } };
      return { ...parsed, kind: "generate", clarify: undefined,
        fields: { ...parsed.fields, name }, summary: `Generate form: ${name}` };
    }
  }
  return parsed;
}
const splitName = (n: string) => { const p = n.trim().split(/\s+/); return { first: p[0] ?? n, last: p.slice(1).join(" ") || "-" }; };

async function logAction(orgId: string, userId: string, parsed: ParsedAction, status: string,
  result: Record<string, unknown> = {}, undo: Record<string, unknown> | null = null) {
  try {
    const supabase = await createClient();
    const { data } = await supabase.from("ai_actions").insert({
      org_id: orgId, user_id: userId, prompt: parsed.prompt, intent: parsed.kind,
      entity: parsed.entity, payload: parsed.fields, status, result, undo_payload: undo,
    }).select("id").single();
    return data?.id as string | undefined;
  } catch { return undefined; }
}


/** Preview lines showing how guided answers will land on a create
 *  (invoice/ticket/campaign/sequence + any other slot answered). */
function guidedCreatePlanLines(
  entity: string, guided?: GuidedAnswers,
): string[] {
  const ans = resolveGuidedAnswers(guided);
  if (!Object.keys(ans).length) return [];
  const lines: string[] = [];
  if (entity === "invoice") {
    const items = parseInvoiceItems(ans.items);
    if (items.length) {
      const total = items.reduce((s, i) => s + i.qty * i.unitPrice, 0);
      lines.push(`Items: ${items.map((i) =>
        `${i.qty} × ${i.description}${i.unitPrice ? ` @ ₹${i.unitPrice.toLocaleString("en-IN")}` : " (no price given — set it in Books)"}`).join(", ")}${total ? ` — subtotal ₹${total.toLocaleString("en-IN")}` : ""}`);
    }
    const gst = parseGstRate(ans.gst);
    if (ans.gst) lines.push(gst
      ? `GST: ${gst.rate}%${gst.inclusive ? " (amount already includes GST — tax is backed out)" : ""}`
      : `GST answer “${ans.gst}” could not be read as a rate — the default applies; check in Books.`);
    if (ans.dueDate) {
      const due = parseDueDate(ans.dueDate);
      lines.push(due ? `Due date: ${due}`
        : `Due date “${ans.dueDate}” could not be read — set it in Books.`);
    }
  } else if (entity === "ticket") {
    const priority = parsePriority(ans.priority);
    if (ans.priority) lines.push(priority
      ? `Priority: ${priority}`
      : `Priority “${ans.priority}” is not a Desk priority — medium applies.`);
    if (ans.assignee)
      lines.push(`Assignee: ${ans.assignee} (matched to a workspace member on Confirm; nothing is created if they are not in this workspace)`);
  } else if (entity === "campaign") {
    const c = guidedCampaign(ans.channel, ans.audience);
    if (ans.channel) lines.push(`Channel: ${ans.channel} → campaign type ${c.type}`);
    if (ans.audience) lines.push(`Audience: ${ans.audience} (saved as the campaign segment)`);
    lines.push(...c.notes);
  } else if (entity === "sequence") {
    const steps = parseSequenceSteps(ans.steps, ans.channel);
    if (ans.steps || ans.channel) lines.push(steps.length
      ? `Steps: ${steps.length} ${steps[0].step_kind} step(s) created with the sequence (paused — review before activating)`
      : "Steps answer could not be read as a count or list — the sequence is created empty, paused.");
  }
  const covered = new Set(["items", "gst", "dueDate", "priority",
    "assignee", "channel", "audience", "steps", "location"]);
  const rest = guidedSummaryLines(guided,
    Object.keys(ans).filter((k) => !covered.has(k)));
  if (rest.length && !["invoice", "ticket", "campaign", "sequence"].includes(entity))
    lines.push(`Your answers — ${rest.join(" · ")}`);
  else if (rest.length)
    lines.push(`Also noted — ${rest.join(" · ")}`);
  return lines;
}

/* ---------- Phase 6: Do/Insights tool routing ---------- */

type Db = Awaited<ReturnType<typeof createClient>>;
interface ResolveMatch { id: string; label: string; detail?: string; href: string; score: number }
type ResolveOutcome =
  | { patch: Record<string, unknown> }
  | { matches: ResolveMatch[] }
  | { error: string };

function patchFor(argKey: string, pickedId: string): Record<string, unknown> {
  if (argKey === "related") {
    const [kind, id] = pickedId.split(/:(.+)/).filter(Boolean);
    return id ? { related_type: kind, related_id: id } : {};
  }
  if (argKey === "person") {
    const [kind, id] = pickedId.split(/:(.+)/).filter(Boolean);
    return kind === "lead" ? { lead_id: id } : { contact_id: id };
  }
  if (argKey === "person360") {
    const [kind, id] = pickedId.split(/:(.+)/).filter(Boolean);
    return { kind: kind === "lead" ? "lead" : "contact", id };
  }
  // Picker ids for people/deals/quotes carry a kind prefix
  // ("lead:<uuid>"); tool args want the bare record id. (Qualify
  // lead used to pass "lead:<uuid>" as lead_id and always fail
  // validation.)
  const prefixed = pickedId.match(
    /^(?:lead|contact|deal|account|case|quote):(.+)$/);
  return { [argKey]: prefixed ? prefixed[1] : pickedId };
}

async function resolveNamed(
  org: OrgContext, supabase: Db,
  resolve: NonNullable<DoRoute["resolve"]>, targetId?: string
): Promise<ResolveOutcome> {
  if (targetId) return { patch: patchFor(resolve.argKey, targetId) };
  const q = resolve.query.replace(/[,()%_]/g, " ").trim();
  if (!q) return { error: "Tell me which record — a name or number I can look up." };
  const like = `%${q}%`;
  const rows = async (
    table: string, select: string, orFilter: string
  ): Promise<Record<string, unknown>[]> => {
    const { data } = await supabase.from(table).select(select)
      .eq("org_id", org.orgId).or(orFilter)
      .order("created_at", { ascending: false }).limit(20)
      .then((r) => r, () => ({ data: null }));
    return (data ?? []) as unknown as Record<string, unknown>[];
  };
  let candidates: ResolveMatch[] = [];
  switch (resolve.kind) {
    case "invoice": {
      const data = await rows("invoices",
        "id, number, customer_name, status, total_paise, amount_paid_paise, due_date, created_at",
        `number.ilike.${like},customer_name.ilike.${like},customer_email.ilike.${like}`);
      candidates = data.map((r) => ({
        id: String(r.id), href: `/dashboard/books/${r.id}`,
        label: `${r.customer_name} · ${r.number}`,
        detail: detailText("invoice", r),
        score: Math.min(matchScore(String(r.number), q), matchScore(String(r.customer_name), q)),
      }));
      break;
    }
    case "product": {
      const data = await rows("products",
        "id, name, sku, price_paise, stock_quantity, created_at",
        `name.ilike.${like},sku.ilike.${like}`);
      candidates = data.map((r) => ({
        id: String(r.id), href: destinationFor("product", String(r.id), { name: String(r.name) }),
        label: String(r.name),
        detail: `${r.stock_quantity} in stock${r.sku ? ` · SKU ${r.sku}` : ""}`,
        score: matchScore(String(r.name), q),
      }));
      break;
    }
    case "case": {
      const data = await rows("cases",
        "id, subject, status, priority, created_at", `subject.ilike.${like}`);
      candidates = data.map((r) => ({
        id: resolve.argKey === "related" ? `case:${r.id}` : String(r.id),
        href: `/dashboard/cases/${r.id}`,
        label: String(r.subject), detail: detailText("ticket", r),
        score: matchScore(String(r.subject), q),
      }));
      break;
    }
    case "campaign": {
      const data = await rows("campaigns",
        "id, name, status, sent_at, created_at", `name.ilike.${like}`);
      candidates = data.map((r) => ({
        id: String(r.id), href: `/dashboard/campaigns/${r.id}`,
        label: String(r.name),
        detail: r.sent_at ? "already sent" : String(r.status),
        score: matchScore(String(r.name), q),
      }));
      break;
    }
    case "project": {
      const data = await rows("projects",
        "id, name, status, created_at", `name.ilike.${like}`);
      candidates = data.map((r) => ({
        id: String(r.id), href: destinationFor("project", String(r.id)),
        label: String(r.name), detail: String(r.status),
        score: matchScore(String(r.name), q),
      }));
      break;
    }
    case "lead":
    case "person": {
      const leadRows = await rows("leads",
        "id, first_name, last_name, company, email, phone, status, created_at",
        `first_name.ilike.${like},last_name.ilike.${like},company.ilike.${like},email.ilike.${like},phone.ilike.${like}`);
      const contactRows = resolve.kind === "person"
        ? await rows("contacts",
            "id, first_name, last_name, email, phone, created_at",
            `first_name.ilike.${like},last_name.ilike.${like},email.ilike.${like},phone.ilike.${like}`)
        : [];
      const toMatch = (r: Record<string, unknown>, kind: string): ResolveMatch => {
        const full = [r.first_name, r.last_name && r.last_name !== "-" ? r.last_name : ""]
          .filter(Boolean).join(" ");
        return {
          id: `${kind}:${r.id}`,
          href: kind === "lead" ? `/dashboard/leads/${r.id}` : `/dashboard/contacts/${r.id}`,
          label: `${full} (${kind})`,
          detail: detailText(kind, r),
          score: Math.min(matchScore(full, q),
            matchScore(String(r.company ?? ""), q),
            matchScore(String(r.email ?? ""), q)),
        };
      };
      candidates = [
        ...contactRows.map((r) => toMatch(r, "contact")),
        ...leadRows.map((r) => toMatch(r, "lead")),
      ];
      break;
    }
    case "deal": {
      const data = await rows("deals",
        "id, title, stage, amount_paise, expected_close_date, created_at",
        `title.ilike.${like}`);
      candidates = data.map((r) => ({
        id: resolve.argKey === "related" ? `deal:${r.id}` : String(r.id),
        href: `/dashboard/deals/${r.id}`,
        label: String(r.title), detail: detailText("deal", r),
        score: matchScore(String(r.title), q),
      }));
      break;
    }
    case "account": {
      const data = await rows("accounts",
        "id, name, phone, billing_city, created_at",
        `name.ilike.${like},phone.ilike.${like}`);
      candidates = data.map((r) => ({
        id: resolve.argKey === "related" ? `account:${r.id}` : String(r.id),
        href: `/dashboard/accounts/${r.id}`,
        label: String(r.name), detail: detailText("account", r),
        score: matchScore(String(r.name), q),
      }));
      break;
    }
    case "quote": {
      // Quotes are named by their deal/account/contact, not a title
      // column — fetch recent quotes with joins and rank locally.
      const { data } = await supabase.from("quotes")
        .select("id, status, notes, valid_until, created_at, deals(title), accounts(name), contacts(first_name, last_name)")
        .eq("org_id", org.orgId)
        .order("created_at", { ascending: false }).limit(100)
        .then((r) => r, () => ({ data: null }));
      candidates = ((data ?? []) as unknown as Record<string, unknown>[])
        .map((r) => {
          const deal = r.deals as { title?: string } | null;
          const account = r.accounts as { name?: string } | null;
          const contact = r.contacts as
            { first_name?: string; last_name?: string } | null;
          const contactName = [contact?.first_name,
            contact?.last_name && contact.last_name !== "-"
              ? contact.last_name : ""].filter(Boolean).join(" ");
          const label = deal?.title ?? account?.name ??
            (contactName || String(r.notes ?? "Quote").slice(0, 60));
          return {
            id: String(r.id), href: `/dashboard/quotes/${r.id}`,
            label: `Quote: ${label}`,
            detail: detailText("quote", r),
            score: Math.min(
              matchScore(String(deal?.title ?? ""), q),
              matchScore(String(account?.name ?? ""), q),
              matchScore(contactName, q),
              matchScore(String(r.notes ?? ""), q)),
          };
        });
      break;
    }
    case "member": {
      const { data: members } = await supabase.from("organization_members")
        .select("profile_id, role, profiles(full_name, email)")
        .eq("org_id", org.orgId).limit(100)
        .then((r) => r, () => ({ data: null }));
      const all = ((members ?? []) as unknown as Record<string, unknown>[])
        .map((m) => {
          const profile = m.profiles as { full_name?: string; email?: string } | null;
          const label = profile?.full_name ?? profile?.email ?? String(m.profile_id);
          return {
            id: String(m.profile_id), href: "/dashboard/team", label,
            detail: `${m.role}${profile?.email ? ` · ${profile.email}` : ""}`,
            score: Math.min(matchScore(label, q),
              matchScore(profile?.email ?? "", q)),
          };
        })
        .filter((c) => c.score < 9)
        .sort((a, b) => a.score - b.score);
      if (!all.length)
        return { error: `No workspace member matching “${q}” — use their name or email.` };
      if (all.length > 1 && all[0].score !== 0)
        return { error: `Several members match “${q}” (${all.map((c) => c.label).join(", ")}) — use the exact email.` };
      return { patch: patchFor(resolve.argKey, all[0].id) };
    }
  }
  candidates = candidates.filter((c) => c.score < 9)
    .sort((a, b) => a.score - b.score).slice(0, 8);
  if (!candidates.length)
    return { error: `I could not find a ${resolve.kind} matching “${q}” in this workspace. Check the name and try again.` };
  // One exact match wins; anything else plausible goes to the picker —
  // Urbis never guesses between records before a write/send.
  const exact = candidates.filter((c) => c.score === 0);
  if (candidates.length === 1 || exact.length === 1)
    return { patch: patchFor(resolve.argKey, (exact[0] ?? candidates[0]).id) };
  return { matches: candidates };
}

async function previewToolPrompt(
  org: OrgContext, supabase: Db, prompt: string,
  route: DoRoute, targetId?: string
): Promise<UrbisPreview> {
  const { TOOLS } = await import("@/lib/integration/tools");
  const tool = TOOLS[route.tool];
  const parsed: ParsedAction = {
    kind: tool?.requiresApproval ? "update" : "report",
    entity: null, prompt, fields: {}, targetQuery: null,
    summary: route.summary, confidence: 0.95,
  };
  if (route.tool === "whatsapp.send_message" && !String(route.args.body ?? "").trim())
    return {
      parsed,
      answer: "Tell me who and what to say, like: “WhatsApp Priya: your order is ready”. I only message people who opted in.",
      answerLinks: [{ label: "WhatsApp inbox", href: "/dashboard/whatsapp" }],
    };
  try {
    const args: Record<string, unknown> = { ...route.args };
    if (route.resolve) {
      const outcome = await resolveNamed(org, supabase, route.resolve, targetId);
      if ("error" in outcome) return { parsed, error: outcome.error };
      if ("matches" in outcome)
        return {
          parsed, toolPending: true,
          matches: outcome.matches.map(({ score: _s, ...rest }) => rest),
          warning: `${outcome.matches.length} records look like “${route.resolve.query}” — pick the exact one. Nothing runs until you choose and confirm the preview.`,
        };
      Object.assign(args, outcome.patch);
    }
    if (route.resolveSecond) {
      const outcome = await resolveNamed(org, supabase, route.resolveSecond);
      if ("error" in outcome) return { parsed, error: outcome.error };
      if ("matches" in outcome)
        return { parsed, error: "Several matches — be more specific." };
      Object.assign(args, outcome.patch);
    }
    const plan = await planTool(org, supabase, route.tool, args);
    if (plan.kind === "read") {
      const result = plan.result as
        | { summary?: string; links?: { label: string; href: string }[] }
        | { label: string; href: string }[]
        | Record<string, unknown>;
      if (Array.isArray(result))
        return {
          parsed,
          answer: result.length
            ? `Found ${result.length} matching record(s):`
            : "No matching records in this workspace.",
          answerLinks: result.map((r) => ({ label: r.label, href: r.href })),
        };
      if (result && typeof result === "object" && "summary" in result) {
        const read = result as {
          summary?: string; links?: { label: string; href: string }[];
        };
        return {
          parsed, answer: String(read.summary),
          answerLinks: read.links ?? plan.preview.affected,
        };
      }
      // Customer 360 structured profile (Phase 4 assembler).
      const profile = result as {
        name?: string;
        source?: { label: string; href: string };
        sections?: Record<string, { href: string }[]>;
        totals?: Record<string, number>;
      };
      const totals = profile.totals ?? {};
      const sectionLinks = Object.entries(profile.sections ?? {})
        .filter(([, rows]) => rows.length)
        .map(([app, rows]) => ({
          label: `${app} (${rows.length})`, href: rows[0].href,
        }));
      return {
        parsed,
        answer: `${profile.name ?? "Customer"}: ` +
          `₹${Math.round((totals.openDealPaise ?? 0) / 100).toLocaleString("en-IN")} open pipeline, ` +
          `₹${Math.round((totals.outstandingPaise ?? 0) / 100).toLocaleString("en-IN")} outstanding, ` +
          `${totals.openTickets ?? 0} open ticket(s), ${totals.openTasks ?? 0} open task(s).`,
        answerLinks: [
          ...(profile.source ? [profile.source] : []),
          ...sectionLinks,
        ],
      };
    }
    return {
      parsed, plan: plan.preview.summary,
      answerLinks: plan.preview.affected,
      toolRunId: plan.runId,
    };
  } catch (e) {
    return { parsed, error: e instanceof Error ? e.message : "Could not prepare that." };
  }
}

/* ---------- clarify memory: a bare answer completes the intent ---------- */

const ENTITY_SYNONYMS: [string, RegExp][] = [
  ["ticket", /\b(tickets?|cases?|complaints?|grievances?|issues?)\b/i],
  ["lead", /\b(leads?|enquir(?:y|ies)|prospects?)\b/i],
  ["deal", /\b(deals?|opportunit(?:y|ies))\b/i],
  ["contact", /\bcontacts?\b/i],
  ["account", /\b(accounts?|compan(?:y|ies)|clients?|customers?)\b/i],
  ["task", /\b(tasks?|to-?dos?|reminders?)\b/i],
  ["invoice", /\b(invoices?|bills?)\b/i],
  ["product", /\b(products?|items?)\b/i],
  ["employee", /\b(employees?|staff|team members?)\b/i],
  ["appointment", /\b(appointments?|bookings?|meetings?)\b/i],
  ["page", /\b(pages?|websites?|landing pages?|sites?)\b/i],
  ["form", /\bforms?\b/i],
  ["module", /\b(modules?|apps?|trackers?)\b/i],
  ["workflow", /\b(workflows?|automations?|rules?)\b/i],
  ["campaign", /\b(campaigns?)\b/i],
  ["project", /\b(projects?)\b/i],
  ["quote", /\b(quotes?|quotations?|estimates?)\b/i],
  ["expense", /\b(expenses?|spends?)\b/i],
  ["order", /\b(orders?)\b/i],
  ["supplier", /\b(suppliers?|vendors?)\b/i],
  ["sequence", /\b(sequences?|drip)\b/i],
];
/** Content words left in a prompt once verbs/articles/entity nouns go. */
function promptLeftover(prompt: string): string {
  let rest = ` ${prompt.toLowerCase()} `;
  rest = rest.replace(/\b(create|add|new|make|build|generate|design|draft|prepare|launch|start|raise|book|schedule|open|set up|setup|please|a|an|the|my|me|for|something|anything|thing|one|it|this|that)\b/g, " ");
  for (const [, re] of ENTITY_SYNONYMS) rest = rest.replace(new RegExp(re.source, "gi"), " ");
  return rest.replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}
/** A plain name/subject answer, safe to use verbatim as the name. */
function plainNameAnswer(answer: string): string | null {
  const a = answer.trim().replace(/\s+/g, " ");
  if (!a || a.length > 80 || a.split(" ").length > 10) return null;
  if (/\d|@|https?:/i.test(a)) return null;
  if (/\b(phone|email|tomorrow|today|yesterday|next week|priority|urgent|high|low|medium|budget|amount|rupees?|lakh|crore)\b/i.test(a))
    return null;
  return a;
}
/** A fresh, self-contained command overrides the pending question. */
function isFreshCommand(answer: string): boolean {
  const a = answer.trim();
  if (/^(show|list|find|search|display|get)\b/i.test(a)) return true;
  if (/^how (many|much)\b/i.test(a)) return true;
  if (/^(create|add|new|make|build|generate|raise|book|schedule|delete|remove|update|change|edit|move|mark)\b/i.test(a)) {
    // …only when it names its own entity ("create ticket wifi");
    // a bare verb phrase can still be a name/subject answer.
    return ENTITY_SYNONYMS.some(([, re]) => re.test(a));
  }
  return false;
}
interface MergedAnswer { prompt: string; nameOverride?: string }
/**
 * Merge the user's reply into the pending clarify intent. Returns
 * null when the reply is not an answer to it (a fresh command, or
 * unusable) — the caller then previews the reply on its own.
 */
function mergeClarifyAnswer(
  pending: UrbisPendingClarify, rawAnswer: string,
): MergedAnswer | null {
  const answer = rawAnswer.trim();
  if (!answer) return null;
  const option = pending.options.find(
    (o) => o.trim().toLowerCase() === answer.toLowerCase());
  if (option) {
    const bare = option.trim().match(/^create\s+(\w+)$/i);
    if (bare) {
      // "Create ticket" chosen after an ambiguous prompt keeps the
      // original subject ("make something for wifi" → ticket wifi);
      // after "What should I create?" / junk input there is no
      // subject to keep, and the name clarify follows naturally.
      const leftover = promptLeftover(pending.prompt);
      const usable = leftover.length >= 3 ? leftover : "";
      return { prompt: usable ? `create ${bare[1]} ${usable}` : option.trim(),
        ...(usable ? { nameOverride: plainNameAnswer(usable) ?? undefined } : {}) };
    }
    return { prompt: option.trim() };
  }
  if (isFreshCommand(answer)) return null;
  if (pending.awaiting === "amount" && pending.entity) {
    // "500" / "₹500" / "500 rupees" / "2 lakh" completes the
    // amount-required create (invoice/deal/product/order/quote/
    // expense); anything else re-clarifies with the same pending
    // intent (not a loop — the amount genuinely was not given).
    const lakh = answer.match(/(\d+(?:\.\d+)?)\s*(lakh|lac|crore|cr|k)\b/i);
    if (lakh) return { prompt: `${pending.prompt} ${lakh[1]} ${lakh[2]}` };
    const amount = answer.replace(/,/g, "").match(/\d+(?:\.\d+)?/)?.[0];
    return { prompt: amount
      ? `${pending.prompt} ${amount}`
      : `${pending.prompt} ${answer}` };
  }
  if (pending.awaiting === "date" && pending.entity) {
    // "tomorrow" / "25 Dec 3pm" completes appointment/leave.
    return { prompt: `${pending.prompt} ${answer}` };
  }
  if (pending.awaiting === "target" && pending.entity && pending.verb) {
    return { prompt: `${pending.verb} ${pending.entity} ${answer}` };
  }
  if (pending.awaiting === "name" && pending.entity) {
    // "called Sunrise Salon" / "for wifi not working" / "subject: …"
    // are answers, not part of the name.
    const cleaned = answer
      .replace(/^(called|named|name is|title is|subject is|subject:|title:|it'?s|for)\s+/i, "")
      .trim() || answer;
    const name = plainNameAnswer(cleaned);
    if (pending.entity === "page" || pending.entity === "form") {
      // Keep a descriptive brief, put the answered name first so it
      // is the name the generator uses.
      const descriptive = promptLeftover(pending.prompt).split(" ").filter(Boolean).length >= 3;
      return { prompt: descriptive
        ? `create ${pending.entity} called ${cleaned}. ${pending.prompt}`
        : `create ${pending.entity} called ${cleaned}`,
        ...(name ? { nameOverride: name } : {}) };
    }
    // Append to the original prompt so fields already given
    // (priority, phone, amount…) survive; the exact answered name
    // overrides whatever the parser folds into the name slot.
    return { prompt: `${pending.prompt} ${cleaned}`,
      ...(name ? { nameOverride: name } : {}) };
  }
  if (pending.awaiting === "choice") {
    // Typed entity answer: "ticket", "a ticket for wifi",
    // "wifi ticket" — all complete a what-create / which-type ask.
    for (const [entity, re] of ENTITY_SYNONYMS) {
      const m = answer.match(re);
      if (!m) continue;
      const rest = answer.replace(re, " ")
        .replace(/\b(a|an|the|for|please)\b/gi, " ")
        .replace(/\s+/g, " ").trim();
      const leftover = rest.length >= 3 ? rest : promptLeftover(pending.prompt);
      const usable = leftover.length >= 3 ? leftover : "";
      return { prompt: usable ? `create ${entity} ${usable}` : `create ${entity}`,
        ...(usable ? { nameOverride: plainNameAnswer(usable) ?? undefined } : {}) };
    }
  }
  return null;
}
function pendingFromParsed(parsed: ParsedAction, prompt: string): UrbisPendingClarify | undefined {
  if (parsed.kind !== "clarify" || !parsed.clarify) return undefined;
  const options = parsed.clarify.options ?? [];
  const awaiting: UrbisPendingClarify["awaiting"] =
    parsed.awaiting ??
    (options.length > 0 ? "choice"
    : parsed.entity === "expense" && parsed.fields.name ? "amount"
    : parsed.entity ? "name" : "choice");
  return { prompt, entity: parsed.entity, question: parsed.clarify.question,
    options, awaiting, fields: parsed.fields };
}

export async function previewUrbis(
  prompt: string, targetId?: string, context?: UrbisPreviewContext,
): Promise<UrbisPreview> {
  const rawPrompt = String(prompt ?? "").slice(0, 4000);
  const pending = context?.pending ?? null;
  // "cancel" / "never mind" answers the pending question by dropping it.
  if (pending && /^(cancel|never ?mind|stop|forget it|no thanks?|nahi|vendam)[.! ]*$/i.test(rawPrompt.trim())) {
    return {
      parsed: { kind: "clarify", entity: null, prompt: rawPrompt, fields: {},
        targetQuery: null, summary: "Cancelled", confidence: 1 },
      answer: "Cancelled — nothing was changed. Ask me anything else.",
      effectivePrompt: rawPrompt,
    };
  }
  const merged = pending ? mergeClarifyAnswer(pending, rawPrompt) : null;
  const effectivePrompt = merged?.prompt ?? rawPrompt;
  const pv = await previewUrbisInner(effectivePrompt, targetId, {
    guided: context?.guided, seed: context?.seed,
    nameOverride: context?.nameOverride ?? merged?.nameOverride,
    mergedNameAnswer: Boolean(merged && pending?.awaiting === "name"),
  });
  const nextPending = pv.pending ?? pendingFromParsed(pv.parsed, effectivePrompt);
  return {
    ...pv,
    effectivePrompt,
    // Still clarifying for the same slot (junk name / no amount):
    // keep the ORIGINAL pending prompt so the next answer merges
    // cleanly instead of stacking onto the failed attempt.
    pending: nextPending && pending && merged &&
        nextPending.awaiting === pending.awaiting &&
        nextPending.entity === pending.entity
      ? { ...nextPending, prompt: pending.prompt }
      : nextPending,
  };
}

/** Duplicate-create guard across record types: warn (still
 *  confirmable) when a same-name record already exists, so the user
 *  picks instead of silently duplicating. Lead/contact also match
 *  by phone. Returns the warning text or null. */
async function duplicateWarning(
  org: OrgContext, supabase: Db, parsed: ParsedAction
): Promise<string | null> {
  const entity = parsed.entity;
  if (!entity || !TABLES[entity]) return null;
  const GUARDED = ["lead", "contact", "account", "product", "employee",
    "supplier", "campaign", "project", "page", "form", "module"];
  if (!GUARDED.includes(entity)) return null;
  const name = String(parsed.fields.name ?? "").trim();
  if (!name || isJunkName(name)) return null;
  const meta = TABLES[entity];
  const phone = parsed.fields.phone ? String(parsed.fields.phone) : null;
  try {
    let query = supabase.from(meta.table)
      .select(`id, ${meta.nameCol}${entity === "lead" || entity === "contact" ? ", last_name, phone" : ""}, created_at`)
      .eq("org_id", org.orgId).limit(5);
    query = phone && (entity === "lead" || entity === "contact")
      ? query.eq("phone", phone)
      : query.ilike(meta.nameCol,
          (entity === "lead" || entity === "contact"
            ? name.split(/\s+/)[0] : name).replace(/[%_]/g, " "));
    const { data, error } = await query.then(
      (r) => r, () => ({ data: null, error: { message: "x" } }));
    if (error || !data?.length) return null;
    const dupes = data as unknown as Record<string, unknown>[];
    const who = dupes.map((r) =>
      `${r[meta.nameCol]}${r.last_name && r.last_name !== "-" ? " " + r.last_name : ""}${r.phone ? " · " + r.phone : ""}`
    ).join("; ");
    return `Possible duplicate: ${dupes.length} existing ${entity}(s) match (${who}). Confirm only if this is a different ${entity}.`;
  } catch { return null; }
}

/** Read-only reports for apps with no parser entity (Approvals,
 *  Verticals, Templates, Pipelines): real rows + a link into the
 *  owning app. Writes for these stay honest redirects / in-app. */
async function previewReadIntercept(
  org: OrgContext, supabase: Db, prompt: string
): Promise<UrbisPreview | null> {
  const t = prompt.toLowerCase();
  const mk = (summary: string, answer: string,
    answerLinks: { label: string; href: string }[]): UrbisPreview => ({
    parsed: { kind: "report", entity: null, prompt, fields: {},
      targetQuery: null, summary, confidence: 0.9 },
    answer, answerLinks,
  });
  if (/\bapprovals?\b/.test(t) &&
      /\b(show|list|pending|how many|queue|waiting)\b/.test(t)) {
    const { data } = await supabase.from("approvals")
      .select("id, kind, title, amount_paise, status, created_at")
      .eq("org_id", org.orgId).eq("status", "pending")
      .order("created_at", { ascending: true }).limit(50)
      .then((r) => r, () => ({ data: null }));
    const rows = (data ?? []) as unknown as Record<string, unknown>[];
    return mk("Pending approvals",
      rows.length
        ? `${rows.length} pending approval(s) — decide them in Approvals:`
        : "No pending approvals — the queue is clear.",
      [...rows.slice(0, 8).map((r) => ({
        label: `${String(r.title)} · ${String(r.kind)}${r.amount_paise != null ? ` · ₹${Math.round(Number(r.amount_paise) / 100).toLocaleString("en-IN")}` : ""}`,
        href: "/dashboard/approvals",
      })), { label: "Open Approvals", href: "/dashboard/approvals" }]);
  }
  if (/\bverticals?\b/.test(t) &&
      /\b(show|list|how many|records?)\b/.test(t)) {
    const { data } = await supabase.from("vertical_records")
      .select("id, vertical, kind, title, status, created_at")
      .eq("org_id", org.orgId)
      .order("created_at", { ascending: false }).limit(50)
      .then((r) => r, () => ({ data: null }));
    const rows = (data ?? []) as unknown as Record<string, unknown>[];
    return mk("Vertical records",
      rows.length
        ? `${rows.length} vertical record(s) in Verticals:`
        : "No vertical records yet — add them in Verticals.",
      [...rows.slice(0, 8).map((r) => ({
        label: `${String(r.title)} · ${String(r.vertical).replace(/_/g, " ")} · ${String(r.kind)}`,
        href: "/dashboard/verticals",
      })), { label: "Open Verticals", href: "/dashboard/verticals" }]);
  }
  if (/\btemplates?\b/.test(t) &&
      /\b(show|list|how many)\b/.test(t)) {
    const count = async (table: string) => {
      const { count: c } = await supabase.from(table)
        .select("id", { count: "exact", head: true })
        .eq("org_id", org.orgId)
        .then((r) => r, () => ({ count: null }));
      return c ?? 0;
    };
    const [email, whatsapp] = await Promise.all([
      count("email_templates"), count("whatsapp_templates")]);
    return mk("Templates",
      `${email} email template(s) and ${whatsapp} WhatsApp template(s) in Templates.`,
      [{ label: "Open Templates", href: "/dashboard/templates" }]);
  }
  if (/\bpipelines?\b/.test(t) &&
      /\b(show|list|how many)\b/.test(t)) {
    const { data } = await supabase.from("pipelines")
      .select("id, name, is_default, created_at")
      .eq("org_id", org.orgId).limit(50)
      .then((r) => r, () => ({ data: null }));
    const rows = (data ?? []) as unknown as Record<string, unknown>[];
    return mk("Pipelines",
      rows.length
        ? `${rows.length} pipeline(s): ${rows.map((r) => `${String(r.name)}${r.is_default ? " (default)" : ""}`).join(", ")}. Stages are managed in CRM.`
        : "No pipelines found — CRM creates a default pipeline with your first deal.",
      [{ label: "Open Deals (CRM)", href: "/dashboard/deals" }]);
  }
  return null;
}

async function previewUrbisInner(
  prompt: string, targetId?: string,
  context?: { guided?: GuidedAnswers; seed?: number | string;
    nameOverride?: string; mergedNameAnswer?: boolean },
): Promise<UrbisPreview> {
  prompt = String(prompt ?? "").slice(0, 4000);
  const org = await getOrgContext();
  if (org && !rateLimitActor("urbis-preview", org.orgId, org.userId, RATE_BUDGETS.urbisPreview))
    return { parsed: routePrompt(prompt).parsed, error: RATE_LIMIT_MESSAGE };
  // Universal routing: intent from the prompt only, never the surface
  // the user typed on (Pages/Forms/Desk/floating all behave the same).
  if (!org) return { parsed: routePrompt(prompt).parsed, error: "No workspace selected." };
  const supabase = await createClient();
  // Phase 6: Do/Insights prompts route to the typed tool registry
  // (preview/confirm/execute/verify); untested capabilities answer
  // honestly unavailable instead of pretending.
  const unavailable = unavailableCapability(prompt);
  if (unavailable)
    return {
      parsed: {
        kind: "report", entity: null, prompt, fields: {},
        targetQuery: null, summary: "Not available via Urbis", confidence: 0.95,
      },
      answer: unavailable,
    };
  // Honest redirects (invite/pipeline/template/approval/vertical
  // writes) answer with the owning app + link, before any router
  // can keyword-match them into a tool or a fake create.
  const redirect = honestRedirect(prompt);
  if (redirect)
    return {
      parsed: { kind: "report", entity: null, prompt, fields: {},
        targetQuery: null, summary: `Done in ${redirect.app}`,
        confidence: 0.95 },
      answer: redirect.message,
      answerLinks: [{ label: `Open ${redirect.app}`, href: redirect.href }],
    };
  const readIntercept = await previewReadIntercept(org, supabase, prompt);
  if (readIntercept) return readIntercept;
  const doRoute = routeDoPrompt(prompt);
  if (doRoute) return previewToolPrompt(org, supabase, prompt, doRoute, targetId);
  let parsed = resolveGenerate(routePrompt(prompt).parsed, org.orgName);
  // Exact name from a clarify answer or a confirm-card name edit:
  // the artefact, plan and summary all carry THIS name, not whatever
  // the parser folded into the name slot ("Called S", truncated at
  // "and", priority words…).
  const nameOverride = context?.nameOverride?.trim();
  if (nameOverride && parsed.entity) {
    parsed.fields.name = nameOverride;
    if (parsed.kind === "clarify" &&
        (parsed.entity === "page" || parsed.entity === "form") &&
        !titleValidationError(nameOverride,
          parsed.entity === "page" ? "page title" : "form name")) {
      parsed = { ...parsed, kind: "generate", clarify: undefined,
        summary: `Generate ${parsed.entity}: ${nameOverride}` };
    } else if (parsed.kind !== "clarify") {
      const verb = ({ create: "Create", update: "Update", delete: "Delete",
        generate: "Generate", search: "Find", report: "Report" } as Record<string, string>)[parsed.kind] ?? "";
      if (verb) parsed.summary = `${verb} ${parsed.entity}: ${nameOverride}`;
    }
  }
  // A junk name ANSWER ("s" for a page) re-clarifies with memory
  // intact instead of dead-ending on an error card.
  if (context?.mergedNameAnswer && nameOverride &&
      (parsed.entity === "page" || parsed.entity === "form")) {
    const invalid = titleValidationError(nameOverride,
      parsed.entity === "page" ? "page title" : "form name");
    if (invalid)
      return { parsed: { ...parsed, kind: "clarify",
        summary: `${parsed.entity === "page" ? "Page" : "Form"} name needed`,
        clarify: { question: invalid, options: [] } } };
  }
  // Name-less task ("Create task" from the clarify options) asks
  // what the task is — never a task literally titled "create task".
  if (parsed.kind === "create" && parsed.entity === "task" &&
      !String(parsed.fields.name ?? "").trim()) {
    parsed = { ...parsed, kind: "clarify", summary: "Task name needed",
      clarify: { options: [],
        question: "What should the task be? Reply with just the task — for example, “Call the bank tomorrow”." } };
  }
  // Update/delete with no record named asks which record, and the
  // bare name answer completes it (then the duplicate picker runs).
  if ((parsed.kind === "update" || parsed.kind === "delete") && parsed.entity &&
      TABLES[parsed.entity] && !targetId) {
    const q = (parsed.targetQuery ?? String(parsed.fields.name ?? "")).trim().toLowerCase();
    if (!q || q === parsed.entity || q === `${parsed.entity}s`) {
      const verb = parsed.kind;
      return { parsed: { ...parsed, kind: "clarify",
          summary: `Which ${parsed.entity}?`,
          clarify: { options: [],
            question: `Which ${parsed.entity} should I ${verb}? Reply with its name and I will show the exact record before anything changes.` } },
        pending: { prompt, entity: parsed.entity, awaiting: "target", verb,
          question: `Which ${parsed.entity} should I ${verb}?`,
          options: [], fields: parsed.fields } };
    }
  }
  const junkName = generateNameError(parsed);
  if (junkName) return { parsed, error: junkName };
  // Junk names rejected for records too (confirm-card edit to "s"
  // included): clarify for a real name instead of creating junk.
  if (parsed.kind === "create" && parsed.entity &&
      parsed.fields.name && isJunkName(String(parsed.fields.name))) {
    return { parsed: { ...parsed, kind: "clarify", awaiting: "name",
      summary: `Real ${parsed.entity} name needed`,
      clarify: { options: [],
        question: `Please give a real ${parsed.entity} name — at least 3 characters with letters. Nothing was created.` } } };
  }
  // App-access permission at preview AND execute (execute rechecks
  // below — a confirm card must never be a way around a custom
  // role, e.g. Books=none creating/marking-paid an invoice).
  if (parsed.entity &&
      ["create", "update", "delete", "generate"].includes(parsed.kind)) {
    const denied = entityPermissionError(org,
      permissionEntity(parsed.entity), "edit");
    if (denied) return { parsed, error: denied };
  }
  if (parsed.entity &&
      ["report", "search"].includes(parsed.kind)) {
    const denied = entityPermissionError(
      org, permissionEntity(parsed.entity), "view");
    if (denied) return { parsed, answer: denied };
  }
  // Never offer a workflow whose trigger nothing emits. A guided
  // trigger answer overrides prompt inference for this check too.
  // Stock adjustment is manager-only in Inventory itself; Urbis
  // mirrors that gate instead of becoming a way around it.
  if ((parsed.fields.action === "stock_set" ||
       parsed.fields.action === "stock_delta") && !canManage(org.role))
    return { parsed, error: "Stock adjustments are manager-only (same rule as the Inventory screen) — ask a manager, or check stock with \"low stock\" / \"stock of <product>\"." };
  if (parsed.kind === "generate" && parsed.entity === "workflow") {
    const guidedTrigger = resolveGuidedAnswers(context?.guided).trigger;
    const dead = guidedTrigger
      ? deadWorkflowTriggerError(
          workflowTriggerKey(guidedTrigger) ?? inferWorkflow(prompt).trigger)
      : deadWorkflowTriggerError(inferWorkflow(prompt).trigger);
    if (dead) return { parsed, error: dead };
  }
  // Learning: apply stored patterns (e.g. preferred city/stage) when missing.
  try {
    const { data: patterns } = await supabase.from("ai_patterns")
      .select("pattern_key, pattern_value").eq("org_id", org.orgId).limit(50);
    for (const p of patterns ?? []) {
      const v = p.pattern_value as Record<string, string>;
      if (p.pattern_key === `default:${parsed.entity}`) {
        for (const [k, val] of Object.entries(v)) if (parsed.fields[k] == null) parsed.fields[k] = val;
      }
    }
  } catch { /* pre-migration */ }

  if (parsed.kind === "report" || parsed.kind === "search") {
    // Phase 7: legacy finance answers obey the same manager+ gate as
    // the Phase 6 tools — a rep/viewer cannot route around it by
    // phrasing ("total sales", "pending payments") past the router.
    // Aggregate workspace figures stay manager+; a named lookup or
    // an own-records list follows the app's view permission (checked
    // above) — a rep can find their invoice/order/deal, they just
    // cannot pull workspace totals. Own-scope reports are filtered
    // to the asker in answerQuery where ownership exists.
    const financeAsk = /overdue|outstanding|pending.*invoice|invoice|deal|pipeline|sales|revenue|expense|quote|quotation|order/i
      .test(parsed.prompt);
    if (financeAsk && isAggregateFinanceAsk(parsed.prompt) &&
        !canManage(org.role) &&
        !parseReportFilter(parsed.prompt).own)
      return { parsed, answer: "Workspace invoice/pipeline totals are restricted to managers and above. You can still ask for a named record (\"find invoice Acme\") or your own (\"my deals won\", \"my expenses this month\") if you have app access." };
    const answer = await answerQuery(org.orgId, parsed, org.userId, canManage(org.role));
    await logAction(org.orgId, org.userId, parsed, "done", { answer: answer.answer });
    return { parsed, ...answer };
  }
  if (parsed.kind === "generate" && parsed.entity) {
    // Plan text reflects the ACTUAL generated draft (sections/fields),
    // never a hardcoded list. The draft is generated HERE, once —
    // guided answers and seed included — and pinned into the
    // confirm payload, so Confirm builds exactly what this card
    // shows. Changing a guided answer or the name re-previews with
    // the same seed and re-pins; execute never regenerates.
    let name = String(parsed.fields.name ?? org.orgName);
    let plan: string[];
    let pinned: UrbisPinnedDraft | undefined;
    if (parsed.entity === "page") {
      const guided = context?.guided ?? {};
      const seed = context?.seed ?? guided.seed ??
        ((Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0);
      const ctx = await workspacePageContext().catch(() => ({ orgName: org.orgName }));
      const draft = generateGuidedPage(prompt, name, guided, ctx, { seed }) as
        ReturnType<typeof generateGuidedPage> & { design?: unknown; meta?: unknown };
      pinned = { seed, guided,
        pageDraft: draft as unknown as Record<string, unknown> };
      const sections = [...new Set(draft.blocks.map((b) =>
        b.type.charAt(0).toUpperCase() + b.type.slice(1)))];
      const direction = guidedSummaryLines(guided);
      plan = [
        `Create page "${name}" (draft, not published)`,
        `Sections: ${sections.join(", ")}`,
        `Theme: ${draft.theme}${draft.design ? " with generated design" : ""}`,
        ...(direction.length ? [`Your direction — ${direction.join(" · ")}`] : []),
        ...(draft.meta.assumptions ?? []),
        `Photos searched live for "${draft.meta.imageQuery}" (CC-licensed, credited in footer)`,
        "Confirm builds exactly this previewed draft — you review in the Pages builder, then publish",
      ];
    } else if (parsed.entity === "form") {
      const guided = context?.guided;
      const draft = formDraftFor(prompt, guided);
      if (draft?.name && !parsed.fields.name) { name = draft.name; parsed.fields.name = name; }
      const { draft: aiDraft, notes } =
        applyGuidedFormDraft(buildAiFormDraft(prompt), prompt, guided);
      pinned = {
        guided,
        formDraft: aiDraft as unknown as Record<string, unknown>,
        formSlug: `${slugify(name)}-${Math.random().toString(36).slice(2, 6)}`,
      };
      const direction = guidedSummaryLines(guided,
        ["formPurpose", "formDestination", "notify", "businessName", "city"]);
      plan = [
        `Create form DRAFT "${name}"${aiDraft.purpose ? ` — ${aiDraft.purpose}` : ""} (not published)`,
        ...(aiDraft.headline ? [`Headline: ${aiDraft.headline}`] : []),
        `Fields: ${aiDraft.fields.map((f) => f.label).join(", ")}`,
        ...(direction.length ? [`Your answers — ${direction.join(" · ")}`] : []),
        ...notes,
        ...aiDraft.assumptions.slice(1),
        // mappingSummary has no store_only label yet — say it plainly
        // instead of "Submissions create/update: undefined".
        ...((aiDraft.settings.crmMapping.target as string) === "store_only"
          ? ["Submissions are stored in Forms only — no CRM lead or ticket is created"]
          : mappingSummary(aiDraft.fields, aiDraft.settings.crmMapping)),
        "Confirm builds exactly this previewed draft — you preview in the Forms builder, then Approve & publish to go live",
      ];
    } else if (parsed.entity === "module") {
      const guided = context?.guided;
      const ans = resolveGuidedAnswers(guided);
      const fields = inferModuleFields(prompt, guided);
      pinned = { guided,
        moduleFields: fields as unknown as Record<string, unknown>[] };
      const users = parseAppUsers(ans.appUsers);
      const recordFields = parseAppRecordFields(ans.appRecords);
      const entities = recordFields ? [] : parseAppRecords(ans.appRecords);
      const statuses = parseAppStatus(ans.appStatus);
      plan = [
        `Create custom module draft "${name}"`,
        `Fields: ${fields.map((f) => f.label).join(", ")}`,
        ...(recordFields
          ? [`Record fields from your answer: ${recordFields.map((f) => f.label).join(", ")}`]
          : entities.length
          ? [`Records it tracks: ${entities.join(", ")}${entities.length > 1 ? " (first is this module; the rest are linked-record fields — build each as its own module in Custom apps for full screens)" : ""}`]
          : []),
        ...(statuses.length ? [`Status flow: ${statuses.join(" → ")}`] : []),
        ...(users ? [`Who can use it — ${users.summary}`] : []),
        "Opens in Custom modules with its build project — publish when ready",
      ];
    } else {
      const guided = context?.guided;
      const w = inferWorkflow(prompt, guided);
      pinned = { guided, workflow: w };
      const direction = guidedSummaryLines(guided,
        ["trigger", "condition", "action", "approver"]);
      plan = [
        `Create workflow on "${w.trigger}"`,
        `Actions: ${w.actions.map((a) => String(a.type).replace(/_/g, " ")).join(", ")}`,
        ...(direction.length ? [`Your answers — ${direction.join(" · ")}`] : []),
        ...w.summary,
        "Created PAUSED (inactive) — review it in Automation and enable it there; it will not run until you do",
        "Opens in the Automation builder",
      ];
    }
    plan.push(`Confirm opens it directly in ${destinationLabel(parsed.entity)}`);
    const dup = await duplicateWarning(org, supabase, parsed);
    return { parsed, plan, pinned, ...(dup ? { warning: dup } : {}) };
  }
  if ((parsed.kind === "update" || parsed.kind === "delete") && parsed.entity && TABLES[parsed.entity]) {
    const entity = parsed.entity;
    const meta = TABLES[entity];
    const q = (parsed.targetQuery ?? String(parsed.fields.name ?? "")).replace(/[,()]/g, " ").trim();
    const cols = ["id", meta.nameCol, ...(DETAIL_COLS[entity] ?? [])].join(", ");
    // Broad fetch then rank locally: catches duplicates, similar names
    // (Sneha vs Sneha R) and typos. Never auto-pick when >1 plausible.
    const { data } = await supabase.from(meta.table).select(cols)
      .eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(300);
    const rows = ((data ?? []) as unknown as Record<string, unknown>[])
      .map((r) => {
        const full = [r[meta.nameCol], r.last_name && r.last_name !== "-" ? r.last_name : ""]
          .filter(Boolean).join(" ");
        // Invoices are found by number too ("INV-123456"), not only
        // by customer name.
        const score = Math.min(matchScore(full, q),
          matchScore(String(r[meta.nameCol] ?? ""), q),
          r.number ? matchScore(String(r.number), q) : 9,
          r.slug ? matchScore(String(r.slug), q) : 9);
        return { r, full, score };
      })
      .filter((x) => x.score < 9)
      .sort((a, b) => a.score - b.score)
      .slice(0, 8);
    const matches = rows.map(({ r, full }) => ({
      id: String(r.id),
      label: entity === "invoice" && r.number
        ? `${full} · ${r.number}` : full || "Record",
      detail: detailText(entity, r),
      href: destinationFor(entity as UrbisEntity, String(r.id),
        { name: full, slug: r.slug ? String(r.slug) : null }),
    }));
    if (!matches.length) return { parsed, matches, error: `I could not find a ${entity} matching "${q}". Check the name and try again.` };
    // Preview-time patchability: never offer a confirm card for a
    // change execute cannot apply — answer honestly with a deep
    // link into the app where it CAN be done.
    if (parsed.kind === "update") {
      const patch = describeUpdatePatch(parsed);
      if (!patch.patchable) {
        const link = matches.length === 1
          ? { label: `Open ${matches[0].label} in ${destinationLabel(entity as UrbisEntity)}`, href: matches[0].href }
          : { label: `Open ${destinationLabel(entity as UrbisEntity)}`, href: meta.href };
        return { parsed: { ...parsed, kind: "clarify",
            summary: `Edit that ${entity} in ${destinationLabel(entity as UrbisEntity)}` },
          answer: patch.reason, answerLinks: [link] };
      }
      const warning = matches.length > 1
        ? `${matches.length} ${entity}s look like "${q}" — pick the exact one below. I will not update anything until you choose.`
        : undefined;
      return { parsed, matches, warning,
        plan: [`Change: ${patch.changes.join(", ")}`,
          `Confirm saves and opens it in ${destinationLabel(entity as UrbisEntity)}`] };
    }
    const cascade = ["form", "module", "workflow"].includes(entity)
      ? ` Deleting a ${entity} also removes its ${entity === "form" ? "submissions" : entity === "module" ? "records" : "run history"}.`
      : "";
    const warning = (matches.length > 1
      ? `${matches.length} ${entity}s look like "${q}" — pick the exact one below. I will not delete anything until you choose.`
      : `This deletes the ${entity} permanently (Undo is offered after).`) + cascade;
    return { parsed, matches, warning,
      plan: [`Confirm deletes it and opens ${destinationLabel(entity as UrbisEntity)}`] };
  }
  // Leave / attendance: resolve the employee by name (picker on
  // duplicates) — the record is created for that exact employee.
  if (parsed.kind === "create" &&
      (parsed.entity === "leave" || parsed.entity === "attendance")) {
    const q = String(parsed.fields.name ?? "").replace(/[,()]/g, " ").trim();
    const { data } = await supabase.from("employees")
      .select("id, full_name, phone, department, status, created_at")
      .eq("org_id", org.orgId).order("created_at", { ascending: false })
      .limit(300).then((r) => r, () => ({ data: null }));
    const rows = ((data ?? []) as unknown as Record<string, unknown>[])
      .map((r) => ({ r, score: matchScore(String(r.full_name ?? ""), q) }))
      .filter((x) => x.score < 9).sort((a, b) => a.score - b.score)
      .slice(0, 8);
    if (!rows.length)
      return { parsed, error: `I could not find an employee matching "${q}" in this workspace — add them in People first, then ask again.`,
        answerLinks: [{ label: "Open People", href: "/dashboard/people" }] };
    const matches = rows.map(({ r }) => ({
      id: String(r.id), label: String(r.full_name),
      detail: detailText("employee", r), href: "/dashboard/people",
    }));
    return { parsed, matches,
      warning: matches.length > 1
        ? `${matches.length} employees look like "${q}" — pick the exact one below.`
        : undefined,
      plan: parsed.entity === "attendance"
        ? [`Mark ${String(parsed.fields.status ?? "present").replace("_", " ")} on ${String(parsed.fields.date ?? "")} (re-marking the same day updates it)`,
           "Confirm saves it in People"]
        : [`Create ${String(parsed.fields.leaveType ?? "casual")} leave request starting ${String(parsed.fields.date ?? "")}`,
           "Confirm creates it in People (pending approval)"] };
  }
  // An invoice whose amount the parser could not find is answered
  // by the guided items list when it carries prices.
  if (parsed.kind === "clarify" && parsed.entity === "invoice" &&
      parsed.awaiting === "amount") {
    const items = parseInvoiceItems(
      resolveGuidedAnswers(context?.guided).items);
    const total = items.reduce((s, i) => s + i.qty * i.unitPrice, 0);
    if (total > 0 && String(parsed.fields.name ?? "").trim()) {
      parsed = { ...parsed, kind: "create", clarify: undefined,
        fields: { ...parsed.fields, amount: total },
        summary: `Create invoice: ${String(parsed.fields.name)}` };
    }
  }
  // Duplicate-create guard: warn (still confirmable) if a same-name
  // (or same-phone, for people) record already exists.
  if (parsed.kind === "create" && parsed.entity) {
    const dup = await duplicateWarning(org, supabase, parsed);
    const guidedLines = guidedCreatePlanLines(parsed.entity, context?.guided);
    if (dup)
      return { parsed, warning: dup,
        plan: [...guidedLines,
          `Confirm creates it and opens it in ${destinationLabel(parsed.entity)}`] };
    if (guidedLines.length)
      return { parsed, plan: [...guidedLines,
        `Confirm creates it and opens it in ${destinationLabel(parsed.entity)}`] };
  }
  if ((parsed.kind === "create" || parsed.kind === "update" || parsed.kind === "delete") && parsed.entity)
    return { parsed, plan: [parsed.kind === "delete"
      ? `Confirm deletes it and opens ${destinationLabel(parsed.entity)}`
      : `Confirm ${parsed.kind === "create" ? "creates it and opens" : "saves and opens"} it in ${destinationLabel(parsed.entity)}`] };
  return { parsed };
}

async function answerQuery(
  orgId: string, parsed: ParsedAction,
  userId: string, manager: boolean
) {
  const supabase = await createClient();
  const t = parsed.prompt.toLowerCase();
  const links: { label: string; href: string }[] = [];
  const filter = parseReportFilter(parsed.prompt);
  const inr = (paise: number) =>
    `₹${Math.round(paise / 100).toLocaleString("en-IN")}`;
  // IST day bounds as timestamptz strings for starts_at/due_at.
  const dayStart = (d: string) => `${d}T00:00:00+05:30`;
  const dayEnd = (d: string) => `${d}T23:59:59+05:30`;
  // Named search uses the named record: "find lead Sneha", "show
  // deal Acme Website", "search task call bank", "find ticket wifi
  // issue", "find page Salon", "search form Contact" return THAT
  // record, not a workspace count.
  if (parsed.kind === "search" && parsed.entity &&
      TABLES[parsed.entity] && parsed.targetQuery) {
    const entity = parsed.entity;
    const meta = TABLES[entity];
    const q = parsed.targetQuery.replace(/[,()]/g, " ").trim();
    const cols = ["id", meta.nameCol, ...(DETAIL_COLS[entity] ?? [])].join(", ");
    const { data } = await supabase.from(meta.table).select(cols)
      .eq("org_id", orgId).order("created_at", { ascending: false }).limit(300)
      .then((r) => r, () => ({ data: null }));
    const rows = ((data ?? []) as unknown as Record<string, unknown>[])
      .map((r) => {
        const full = [r[meta.nameCol],
          r.last_name && r.last_name !== "-" ? r.last_name : ""]
          .filter(Boolean).join(" ");
        return { r, full, score: Math.min(matchScore(full, q),
          matchScore(String(r[meta.nameCol] ?? ""), q),
          r.number ? matchScore(String(r.number), q) : 9,
          r.slug ? matchScore(String(r.slug), q) : 9,
          r.customer_email ? matchScore(String(r.customer_email), q) : 9) };
      })
      .filter((x) => x.score < 9)
      .sort((a, b) => a.score - b.score).slice(0, 8);
    if (!rows.length)
      return { answer: `No ${entity} matching "${q}" in this workspace.`,
        answerLinks: [{ label: `Open ${destinationLabel(entity)}`, href: meta.href }] };
    rows.forEach(({ r, full }) => links.push({
      label: `${entity === "invoice" && r.number ? `${full} · ${r.number}` : full || entity}${detailText(entity, r) ? " · " + detailText(entity, r) : ""}`,
      href: destinationFor(entity, String(r.id),
        { name: full, slug: r.slug ? String(r.slug) : null }),
    }));
    return { answer: rows.length === 1
        ? `Found that ${entity}:`
        : `${rows.length} ${entity}s matching "${q}":`,
      answerLinks: links };
  }
  // Attendance report (People): who is present/absent on a day.
  if (parsed.entity === "attendance") {
    const day = filter.from ?? new Date(Date.now() + 5.5 * 3600_000)
      .toISOString().slice(0, 10);
    const [{ data: att }, { data: emps }] = await Promise.all([
      supabase.from("attendance")
        .select("employee_id, status, work_date")
        .eq("org_id", orgId).eq("work_date", day).limit(500)
        .then((r) => r, () => ({ data: null })),
      supabase.from("employees").select("id, full_name")
        .eq("org_id", orgId).limit(500)
        .then((r) => r, () => ({ data: null })),
    ]);
    const names = new Map(((emps ?? []) as Record<string, unknown>[])
      .map((e) => [String(e.id), String(e.full_name)]));
    let rows = ((att ?? []) as unknown as Record<string, unknown>[]);
    if (filter.status === "present" || filter.status === "absent")
      rows = rows.filter((r) => r.status === filter.status);
    const count = (st: string) => rows.filter((r) => r.status === st).length;
    rows.slice(0, 8).forEach((r) => links.push({
      label: `${names.get(String(r.employee_id)) ?? "Employee"} · ${String(r.status).replace("_", " ")}`,
      href: "/dashboard/people",
    }));
    links.push({ label: "Open People", href: "/dashboard/people" });
    return { answer: rows.length
        ? `Attendance ${filter.label || day}: ${count("present")} present, ${count("absent")} absent, ${count("half_day")} half day (${rows.length} marked).`
        : `No attendance marked for ${filter.label || day} yet — mark it in People or ask "mark attendance for <name> today".`,
      answerLinks: links };
  }
  // Leave report (People): pending / on leave in a period.
  if (parsed.entity === "leave") {
    const { data } = await supabase.from("leave_requests")
      .select("id, employee_id, leave_type, start_date, end_date, status, created_at")
      .eq("org_id", orgId)
      .order("start_date", { ascending: true }).limit(200)
      .then((r) => r, () => ({ data: null }));
    const { data: emps } = await supabase.from("employees")
      .select("id, full_name").eq("org_id", orgId).limit(500)
      .then((r) => r, () => ({ data: null }));
    const names = new Map(((emps ?? []) as Record<string, unknown>[])
      .map((e) => [String(e.id), String(e.full_name)]));
    let rows = ((data ?? []) as unknown as Record<string, unknown>[]);
    if (filter.status === "pending" || /\bpending\b/.test(t))
      rows = rows.filter((r) => r.status === "pending");
    if (filter.from && filter.to)
      rows = rows.filter((r) =>
        String(r.start_date) <= filter.to! &&
        String(r.end_date ?? r.start_date) >= filter.from!);
    rows.slice(0, 8).forEach((r) => links.push({
      label: `${names.get(String(r.employee_id)) ?? "Employee"} · ${String(r.leave_type)} · ${String(r.start_date)} → ${String(r.end_date ?? r.start_date)} · ${String(r.status)}`,
      href: "/dashboard/people",
    }));
    links.push({ label: "Open People", href: "/dashboard/people" });
    return { answer: rows.length
        ? `${rows.length} leave request(s)${filter.label ? ` ${filter.label}` : ""}:`
        : `No leave requests${filter.label ? ` ${filter.label}` : ""} in this workspace.`,
      answerLinks: links };
  }
  // Appointments in a period: "appointments tomorrow".
  if (parsed.entity === "appointment" && filter.from && filter.to) {
    const { data } = await supabase.from("appointments")
      .select("id, customer_name, phone, starts_at, status")
      .eq("org_id", orgId)
      .gte("starts_at", dayStart(filter.from))
      .lte("starts_at", dayEnd(filter.to))
      .order("starts_at", { ascending: true }).limit(100)
      .then((r) => r, () => ({ data: null }));
    const rows = ((data ?? []) as unknown as Record<string, unknown>[])
      .filter((r) => r.status !== "cancelled");
    rows.slice(0, 8).forEach((r) => links.push({
      label: `${String(r.customer_name)} · ${String(r.starts_at).slice(0, 16).replace("T", " ")}${r.status ? ` · ${String(r.status).replace("_", " ")}` : ""}`,
      href: destinationFor("appointment", String(r.id)),
    }));
    links.push({ label: "Open Calendar", href: "/dashboard/calendar" });
    return { answer: rows.length
        ? `${rows.length} appointment(s) ${filter.label}:`
        : `No appointments ${filter.label}.`,
      answerLinks: links };
  }
  // Tasks: overdue / due in a period / open, own-scoped on "my".
  if (parsed.entity === "task") {
    let query = supabase.from("tasks")
      .select("id, title, status, priority, due_at, owner_id")
      .eq("org_id", orgId).in("status", ["open", "in_progress"]);
    if (filter.own) query = query.eq("owner_id", userId);
    if (/overdue/.test(t))
      query = query.lt("due_at", new Date().toISOString());
    else if (filter.from && filter.to)
      query = query.gte("due_at", dayStart(filter.from))
        .lte("due_at", dayEnd(filter.to));
    const { data } = await query
      .order("due_at", { ascending: true }).limit(100)
      .then((r) => r, () => ({ data: null }));
    const rows = (data ?? []) as unknown as Record<string, unknown>[];
    const what = /overdue/.test(t) ? "overdue"
      : filter.label ? `due ${filter.label}` : "open";
    rows.slice(0, 8).forEach((r) => links.push({
      label: `${String(r.title)}${r.due_at ? ` · due ${String(r.due_at).slice(0, 10)}` : ""} · ${String(r.priority)} priority`,
      href: destinationFor("task", String(r.id)),
    }));
    links.push({ label: "Open Tasks", href: "/dashboard/tasks" });
    return { answer: rows.length
        ? what === "overdue"
          ? `${rows.length} overdue task(s):`
          : `${rows.length} ${filter.own ? "of your " : ""}${what} task(s):`
        : `No ${filter.own ? "of your " : ""}${what} tasks.`,
      answerLinks: links };
  }
  // Deals: won/lost/open + period + own scope. A non-manager
  // asking workspace-wide gets their own deals, labelled as such —
  // never workspace totals, never a dead-end refusal.
  if (parsed.entity === "deal" ||
      (!parsed.entity && /deal|pipeline/.test(t))) {
    const ownScope = filter.own || !manager;
    let query = supabase.from("deals")
      .select("id, title, stage, amount_paise, owner_id, updated_at, expected_close_date")
      .eq("org_id", orgId);
    if (ownScope) query = query.eq("owner_id", userId);
    if (filter.from && filter.to &&
        (filter.status === "won" || filter.status === "lost"))
      query = query.gte("updated_at", dayStart(filter.from))
        .lte("updated_at", dayEnd(filter.to));
    const { data } = await query
      .order("amount_paise", { ascending: false }).limit(300)
      .then((r) => r, () => ({ data: null }));
    let rows = (data ?? []) as unknown as Record<string, unknown>[];
    const stageOf = (r: Record<string, unknown>) =>
      String(r.stage ?? "").toLowerCase();
    let what = "open";
    if (filter.status === "won") {
      rows = rows.filter((r) => /won/.test(stageOf(r))); what = "won";
    } else if (filter.status === "lost") {
      rows = rows.filter((r) => /lost/.test(stageOf(r))); what = "lost";
    } else rows = rows.filter((r) => !/closed|won|lost/.test(stageOf(r)));
    const value = rows.reduce(
      (sum, r) => sum + Number(r.amount_paise ?? 0), 0);
    rows.slice(0, 5).forEach((r) => links.push({
      label: `${String(r.title)} · ${String(r.stage)} · ${inr(Number(r.amount_paise ?? 0))}`,
      href: `/dashboard/deals/${r.id}`,
    }));
    links.push({ label: "Open Deals", href: "/dashboard/deals" });
    return { answer: `${rows.length} ${ownScope ? "of your " : ""}${what} deal(s)${filter.label && what !== "open" ? ` ${filter.label}` : ""} worth ${inr(value)}.${ownScope && !filter.own ? " (Your deals — workspace totals are manager-only.)" : ""}`,
      answerLinks: links };
  }
  // Expenses: sum + period, own-scoped for non-managers.
  if (parsed.entity === "expense") {
    const ownScope = filter.own || !manager;
    let query = supabase.from("expenses")
      .select("id, description, category, amount_paise, spent_on, owner_id")
      .eq("org_id", orgId);
    if (ownScope) query = query.eq("owner_id", userId);
    if (filter.from && filter.to)
      query = query.gte("spent_on", filter.from).lte("spent_on", filter.to);
    const { data } = await query
      .order("spent_on", { ascending: false }).limit(500)
      .then((r) => r, () => ({ data: null }));
    const rows = (data ?? []) as unknown as Record<string, unknown>[];
    const total = rows.reduce(
      (sum, r) => sum + Number(r.amount_paise ?? 0), 0);
    rows.slice(0, 8).forEach((r) => links.push({
      label: `${String(r.description)} · ${String(r.category)} · ${inr(Number(r.amount_paise ?? 0))} · ${String(r.spent_on)}`,
      href: "/dashboard/books",
    }));
    links.push({ label: "Open Books", href: "/dashboard/books" });
    return { answer: rows.length
        ? `${ownScope ? "Your expenses" : "Expenses"}${filter.label ? ` ${filter.label}` : ""}: ${rows.length} item(s), total ${inr(total)}.${ownScope && !filter.own ? " (Yours — workspace totals are manager-only.)" : ""}`
        : `No ${ownScope ? "of your " : ""}expenses${filter.label ? ` ${filter.label}` : ""} recorded.`,
      answerLinks: links };
  }
  if (parsed.entity === "invoice" ||
      /overdue|outstanding|pending.*invoice|invoice/.test(t)) {
    let query = supabase.from("invoices")
      .select("id, number, customer_name, total_paise, amount_paid_paise, due_date, status, owner_id")
      .eq("org_id", orgId);
    if (filter.own) query = query.eq("owner_id", userId);
    if (filter.status === "paid") query = query.eq("status", "paid");
    else query = query.in("status", ["sent", "partially_paid", "overdue"]);
    if (filter.from && filter.to)
      query = query.gte("due_date", filter.from).lte("due_date", filter.to);
    const { data } = await query.limit(200)
      .then((r) => r, () => ({ data: null }));
    const rows = (data ?? []) as unknown as Record<string, unknown>[];
    const owed = rows.reduce((sum, r) => sum + Math.max(0,
      Number(r.total_paise ?? 0) - Number(r.amount_paid_paise ?? 0)), 0);
    rows.slice(0, 5).forEach((r) => links.push({
      label: `${String(r.number)} · ${String(r.customer_name)} · ${String(r.status).replace("_", " ")}`,
      href: destinationFor("invoice", String(r.id)) }));
    links.push({ label: "Open Books", href: "/dashboard/books" });
    return { answer: filter.status === "paid"
        ? `${rows.length} paid invoice(s)${filter.label ? ` due ${filter.label}` : ""}.`
        : `${rows.length} open invoice(s)${filter.label ? ` due ${filter.label}` : ""}, ${inr(owed)} outstanding.`,
      answerLinks: links };
  }
  if (/hot lead|lead/.test(t) && parsed.entity !== "contact" &&
      parsed.entity !== "account") {
    const { count } = await supabase.from("leads").select("id", { count: "exact", head: true })
      .eq("org_id", orgId).eq("rating", "hot").neq("status", "converted");
    const { count: total } = await supabase.from("leads").select("id", { count: "exact", head: true }).eq("org_id", orgId);
    return { answer: `${count ?? 0} hot lead(s) out of ${total ?? 0} total.`, answerLinks: [{ label: "Open Leads", href: "/dashboard/leads" }] };
  }
  if (parsed.entity === "ticket" || /ticket|case|complaint/.test(t)) {
    const { count } = await supabase.from("cases").select("id", { count: "exact", head: true })
      .eq("org_id", orgId).neq("status", "closed");
    return { answer: `${count ?? 0} open ticket(s).`, answerLinks: [{ label: "Open Desk", href: "/dashboard/cases" }] };
  }
  // Entity search/report for every other app (page, form, module,
  // workflow, wiki, pos, campaign, project, quote, order, supplier,
  // sequence, product, employee, contact, account…): real rows,
  // status-filtered where the prompt named a status, each linking
  // straight to that record in its own app (module by slug).
  if (parsed.entity && TABLES[parsed.entity]) {
    const entity = parsed.entity;
    const meta = TABLES[entity];
    const cols = ["id", meta.nameCol, ...(DETAIL_COLS[entity] ?? [])].join(", ");
    const { data } = await supabase.from(meta.table).select(cols)
      .eq("org_id", orgId).order("created_at", { ascending: false }).limit(200)
      .then((r) => r, () => ({ data: null }));
    let rows = ((data ?? []) as unknown as Record<string, unknown>[]);
    if (entity === "page" && filter.status === "published")
      rows = rows.filter((r) => r.is_published === true);
    if (entity === "page" && filter.status === "draft")
      rows = rows.filter((r) => r.is_published !== true);
    if ((entity === "form" || entity === "workflow") &&
        filter.status === "active")
      rows = rows.filter((r) => r.is_active === true);
    if ((entity === "form" || entity === "workflow") &&
        filter.status === "inactive")
      rows = rows.filter((r) => r.is_active !== true);
    if (filter.status && ["campaign", "project", "quote", "order",
        "sequence", "employee"].includes(entity))
      rows = rows.filter((r) =>
        String(r.status ?? "").toLowerCase() === filter.status ||
        (filter.status === "open" &&
         !/closed|completed|cancelled|done/.test(
           String(r.status ?? "").toLowerCase())));
    const q = (parsed.targetQuery ?? "").replace(/[,()]/g, " ").trim().toLowerCase();
    const generic = !q || /^(show|list|find|search|how many|total|all|my|the|open|pending)/.test(q)
      || q.split(/\s+/).every((w) => ["show","list","find","search","how","many","total","all","my","the","open","pending",entity,entity+"s"].includes(w));
    const matched = generic ? rows : rows.filter((r) =>
      String(r[meta.nameCol] ?? "").toLowerCase().includes(q.split(/\s+/).slice(-1)[0]));
    const shown = matched.slice(0, 8);
    shown.forEach((r) => links.push({
      label: `${String(r[meta.nameCol] ?? entity)}${detailText(entity, r) ? " · " + detailText(entity, r) : ""}`,
      href: destinationFor(entity, String(r.id), {
        name: String(r[meta.nameCol] ?? ""),
        slug: r.slug ? String(r.slug) : null }),
    }));
    links.push({ label: `Open ${destinationLabel(entity)}`, href: meta.href });
    // Sales orders carry no owner column, so "my orders" cannot be
    // own-filtered — say so instead of pretending the list is theirs.
    const ownNote = entity === "order" && filter.own
      ? " Sales orders do not record an owner, so this is the workspace list your Inventory access shows — not only yours."
      : "";
    return {
      answer: matched.length
        ? `${matched.length} ${entity}(s) in ${destinationLabel(entity)}${filter.status ? ` (${filter.status})` : ""}${matched.length > shown.length ? ` (showing ${shown.length})` : ""}:${ownNote}`
        : `No ${entity}s matching that in this workspace yet.${ownNote}`,
      answerLinks: links,
    };
  }
  // Generic search across the main record types.
  const q = (parsed.targetQuery ?? parsed.prompt).replace(/[,()]/g, " ").trim().split(/\s+/).slice(-2).join(" ");
  for (const e of ["lead", "deal", "contact", "account", "ticket", "campaign", "project", "product", "supplier", "wiki"]) {
    const meta = TABLES[e];
    const { data } = await supabase.from(meta.table).select(`id, ${meta.nameCol}`)
      .eq("org_id", orgId).ilike(meta.nameCol, `%${q.split(/\s+/)[0]}%`).limit(3)
      .then((r) => r, () => ({ data: null }));
    ((data ?? []) as unknown as Record<string, unknown>[]).forEach((r) =>
      links.push({ label: `${e}: ${String(r[meta.nameCol])}`, href: destinationFor(e as UrbisEntity, String(r.id), { name: String(r[meta.nameCol]) }) }));
  }
  return { answer: links.length ? `Found ${links.length} matching record(s):` : `No records matching "${q}".`, answerLinks: links };
}

/** Shape/size guards for a client-carried pinned draft. A pinned
 *  draft that fails these is refused honestly — execute must never
 *  silently regenerate a different artefact than the one previewed. */
function pinnedPageDraft(pinned?: UrbisPinnedDraft): Record<string, unknown> | null {
  const d = pinned?.pageDraft;
  if (!d || typeof d !== "object") return null;
  if (!Array.isArray(d.blocks) || d.blocks.length === 0 || d.blocks.length > 80) return null;
  if (!d.blocks.every((b) => b && typeof b === "object" &&
      typeof (b as Record<string, unknown>).type === "string")) return null;
  try { if (JSON.stringify(d).length > 400_000) return null; } catch { return null; }
  return d;
}
function pinnedFormDraft(pinned?: UrbisPinnedDraft): Record<string, unknown> | null {
  const d = pinned?.formDraft;
  if (!d || typeof d !== "object") return null;
  if (!Array.isArray(d.fields) || d.fields.length === 0 || d.fields.length > 80) return null;
  if (!d.fields.every((f) => f && typeof f === "object" &&
      typeof (f as Record<string, unknown>).label === "string" &&
      typeof (f as Record<string, unknown>).type === "string")) return null;
  try { if (JSON.stringify(d).length > 200_000) return null; } catch { return null; }
  return d;
}

export async function executeUrbis(prompt: string, edited: Record<string, string>, targetId?: string, guided?: GuidedAnswers, toolRunId?: string, pinned?: UrbisPinnedDraft): Promise<UrbisResult> {
  prompt = String(prompt ?? "").slice(0, 4000);
  const org = await getOrgContext();
  if (!org) return { ok: false, message: "No workspace selected." };
  if (!rateLimitActor("urbis-execute", org.orgId, org.userId, RATE_BUDGETS.urbisExecute))
    return { ok: false, message: RATE_LIMIT_MESSAGE };
  {
    const quota = await checkUrbisQuota(await createClient(), org);
    if (!quota.allowed) return { ok: false, message: quota.message! };
  }
  // Phase 6: confirm executes the exact approval-bound proposal —
  // permissions and consent are rechecked inside executeTool.
  if (toolRunId) {
    try {
      const supabase = await createClient();
      const svc = await createServiceClient().catch(() => null);
      const result = await executeTool(org, supabase, svc, toolRunId);
      return {
        ok: true, message: result.summary,
        href: result.links[0]?.href, links: result.links,
      };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : "Execution failed." };
    }
  }
  if (org.role === "viewer") return { ok: false, message: "Viewers cannot make changes. Ask an admin for edit access." };
  // Unavailable capabilities are refused at execute too, not only
  // preview — calling execute directly must not bypass them.
  const unavailable = unavailableCapability(prompt);
  if (unavailable) return { ok: false, message: unavailable };
  const redirect = honestRedirect(prompt);
  if (redirect) return { ok: false, message: redirect.message,
    href: redirect.href,
    links: [{ label: `Open ${redirect.app}`, href: redirect.href }] };
  const supabase = await createClient();
  // Same universal routing as preview — confirm executes what was shown,
  // whatever surface the prompt was typed on.
  const routed = routePrompt(prompt).parsed;
  for (const [k, v] of Object.entries(edited)) if (v.trim()) routed.fields[k] = isNaN(Number(v)) || k === "phone" ? v.trim() : Number(v);
  // A date typed on the card may be "tomorrow" / "25 Dec", not ISO.
  if (routed.fields.date && !/^\d{4}-\d{2}-\d{2}$/.test(String(routed.fields.date)))
    routed.fields.date = extractDate(String(routed.fields.date));
  let parsed = resolveGenerate(routed, org.orgName);
  const f = parsed.fields;
  const name = String(f.name ?? "").trim();
  // Guided answers: pinned (preview) merged with execute-time
  // answers (execute wins per slot) — neither is silently dropped.
  const guidedAll = mergeGuidedAnswers(pinned?.guided, guided);
  const ans = resolveGuidedAnswers(guidedAll);
  const guidedItems = parseInvoiceItems(ans.items);
  const guidedItemsTotal = guidedItems.reduce(
    (s, i) => s + i.qty * i.unitPrice, 0);
  if (parsed.entity === "invoice" && guidedItemsTotal > 0 &&
      !(Number(f.amount) > 0))
    f.amount = guidedItemsTotal;
  // A bare "create page" clarify confirmed with a real edited name
  // is a generate; without one it stays a clarify and fails below
  // rather than silently taking the workspace name.
  if (parsed.kind === "clarify" && (parsed.entity === "page" || parsed.entity === "form") &&
      name && !titleValidationError(name,
        parsed.entity === "page" ? "page title" : "form name")) {
    parsed = { ...parsed, kind: "generate", clarify: undefined,
      summary: `Generate ${parsed.entity}: ${name}` };
  }
  // A required-field clarify confirmed with the missing amount/date
  // typed on the card is a create; without it, it stays a clarify
  // and fails below — never a ₹0 / tomorrow default.
  if (parsed.kind === "clarify" && parsed.entity &&
      (parsed.awaiting === "amount" || parsed.awaiting === "date") &&
      name && !isJunkName(name) &&
      (parsed.awaiting === "amount"
        ? Number(f.amount) > 0
        : Boolean(f.date))) {
    parsed = { ...parsed, kind: "create", clarify: undefined,
      summary: `Create ${parsed.entity}: ${name}` };
  }
  const fail = async (message: string) => { await logAction(org.orgId, org.userId, parsed, "failed", { message }); return { ok: false, message }; };
  // Confirm-card edits are re-validated server-side: editing the name
  // to "s" must create nothing, however the preview looked.
  const junkName = generateNameError(parsed);
  if (junkName) return fail(junkName);
  // Execute-time app access: the session's current custom role
  // decides, whatever the preview showed (Books=none cannot create
  // or mark-paid an invoice by prompt).
  if (parsed.entity &&
      ["create", "update", "delete", "generate"].includes(parsed.kind)) {
    const denied = entityPermissionError(org,
      parsed.entity === "leave" ? "employee" : parsed.entity, "edit") ??
      // attendance rides People, POS rides Inventory (permissionEntity)
      (parsed.entity === "attendance" || parsed.entity === "pos"
        ? entityPermissionError(org, permissionEntity(parsed.entity), "edit")
        : null);
    if (denied) return fail(denied);
  }
  if ((parsed.fields.action === "stock_set" ||
       parsed.fields.action === "stock_delta") && !canManage(org.role))
    return fail("Stock adjustments are manager-only (same rule as the Inventory screen) — nothing was changed.");
  if (parsed.kind === "generate" && parsed.entity === "workflow") {
    const dead = deadWorkflowTriggerError(
      pinned?.workflow?.trigger ?? inferWorkflow(prompt, guidedAll).trigger);
    if (dead) return fail(dead);
  }
  if (parsed.kind === "create" && parsed.entity === "task" && !name)
    return fail("Tell me what the task is first — nothing was created.");
  if (parsed.kind === "create" && parsed.entity && name && isJunkName(name))
    return fail(`Please give a real ${parsed.entity} name — at least 3 characters with letters. Nothing was created.`);
  if (parsed.kind === "create" && parsed.entity &&
      AMOUNT_REQUIRED.includes(parsed.entity) && !(Number(f.amount) > 0))
    return fail(`Tell me the ${parsed.entity} amount first — I will not create it at ₹0. Nothing was created.`);
  if (parsed.kind === "create" &&
      (parsed.entity === "appointment" || parsed.entity === "leave") && !f.date)
    return fail(`Tell me the ${parsed.entity} date first — I will not guess one. Nothing was created.`);
  if (parsed.kind === "clarify" && (parsed.entity === "page" || parsed.entity === "form")) {
    const invalid = titleValidationError(name, parsed.entity === "page" ? "page title" : "form name");
    if (invalid) return fail(invalid);
  }
  const done = async (message: string, href: string, undo: Record<string, unknown> | null,
    links?: { label: string; href: string }[]) => {
    // Domain event via outbox, same as the app doors: a record
    // created/generated by prompt fires workflows/webhooks/timeline.
    // Create paths identify the new row through their undo payload.
    if ((parsed.kind === "create" || parsed.kind === "generate") &&
        undo?.type === "delete" && undo.table && undo.id) {
      const entity = TABLE_ENTITY[String(undo.table)] ?? parsed.entity;
      const event = entity ? createEvent({
        orgId: org.orgId, actorId: org.userId, entity,
        id: String(undo.id),
        facts: {
          name: name || undefined,
          email: f.email ?? undefined,
          phone: f.phone ?? undefined,
          company: entity === "lead"
            ? leadCompany(f) ?? undefined : undefined,
          source: f.source ?? undefined,
          stage: f.stage ?? undefined,
          priority: f.priority ?? undefined,
          amount_paise: f.amount ? Number(f.amount) * 100 : undefined,
        },
      }) : null;
      if (event) await emitSafe(supabase, event);
    }
    const actionId = await logAction(org.orgId, org.userId, parsed, "done", { message, href }, undo);
    // Learning: remember edited defaults for this entity.
    try {
      const learned: Record<string, string> = {};
      if (f.city) learned.city = String(f.city);
      if (f.stage) learned.stage = String(f.stage);
      if (Object.keys(learned).length && parsed.entity) {
        await supabase.from("ai_patterns").upsert(
          { org_id: org.orgId, pattern_key: `default:${parsed.entity}`, pattern_value: learned, updated_at: new Date().toISOString() },
          { onConflict: "org_id,pattern_key" }).select("org_id");
      }
    } catch { /* pre-migration */ }
    return { ok: true, message, href, actionId, ...(links?.length ? { links } : {}) };
  };
  // Builds land in their editor AND get their Urbis build project
  // (history/versions), linked to the artifact. Best-effort: a
  // missing builder table or a non-manager role never blocks the
  // build itself — the editor href is the primary destination.
  const buildProjectLink = async (
    type: "website" | "form" | "custom_app" | "workflow",
    artifact: { pageId?: string; ref?: Record<string, unknown>;
      customAppPlan?: Record<string, unknown> },
    destinationHref: string
  ): Promise<{ label: string; href: string }[]> => {
    // BOTH links, always: the destination record AND its build
    // project. Returning only the project link suppressed the
    // destination on the result card (module/workflow especially).
    const destination = {
      label: `Open in ${destinationLabel(parsed.entity!)}`,
      href: destinationHref,
    };
    if (!canManage(org.role)) return [destination];
    try {
      const { data, error } = await supabase.from("builder_projects").insert({
        org_id: org.orgId, owner_id: org.userId,
        name: (name || org.orgName).slice(0, 160), type,
        goal: prompt.slice(0, 4000), status: "needs_review",
        brief: { prompt: prompt.slice(0, 4000), schema_version: "1.0", source: "urbis-quick-ask" },
        // Custom apps carry their plan so Studio shows/builds the
        // same app the quick prompt created (state draft = module
        // exists as a draft, matching Studio's savePlan states).
        plan: artifact.customAppPlan
          ? { state: "draft", schema_version: "1.0", steps: [],
              customAppPlan: artifact.customAppPlan }
          : { state: "built", schema_version: "1.0", steps: [] },
        summary: `Built from Urbis prompt; review the draft in ${destinationLabel(parsed.entity!)}.`,
        ...(artifact.pageId ? { page_id: artifact.pageId } : {}),
        artifact_ref: artifact.ref ?? {},
      }).select("id").single();
      if (error || !data) return [destination];
      return [destination,
        { label: "Open build project", href: `/dashboard/studio/${data.id}` }];
    } catch { return [destination]; }
  };

  try {
    if (parsed.kind === "delete") {
      if (!canDelete(org.role)) return fail("Your role cannot delete records.");
      if (!parsed.entity || !TABLES[parsed.entity] || !targetId) return fail("Pick the exact record to delete first.");
      const meta = TABLES[parsed.entity];
      const { data: before } = await supabase.from(meta.table).select("*").eq("id", targetId).eq("org_id", org.orgId).maybeSingle();
      if (!before) return fail(`That ${parsed.entity} was not found in this workspace — nothing was deleted.`);
      const deleted = await supabase.from(meta.table).delete()
        .eq("id", targetId).eq("org_id", org.orgId).select("id");
      const deleteFailure = writeFailure(deleted, `Could not delete the ${parsed.entity}`);
      if (deleteFailure) return fail(`${deleteFailure} Nothing was deleted.`);
      await emitSafe(supabase, deleteEvent({
        orgId: org.orgId, actorId: org.userId, entity: parsed.entity,
        id: targetId,
        name: String((before as Record<string, unknown>)?.[meta.nameCol] ?? ""),
      }));
      return done(`Deleted ${parsed.entity} "${String((before as Record<string, unknown>)?.[meta.nameCol] ?? "")}".`, meta.href,
        before ? { type: "restore", table: meta.table, row: before } : null);
    }
    if (parsed.kind === "update") {
      if (!parsed.entity || !TABLES[parsed.entity] || !targetId) return fail("Pick the exact record to update first.");
      const meta = TABLES[parsed.entity];
      const { data: before } = await supabase.from(meta.table).select("*").eq("id", targetId).eq("org_id", org.orgId).maybeSingle();
      if (!before) return fail(`That ${parsed.entity} was not found in this workspace — nothing was changed.`);
      const patch: Record<string, unknown> = {};
      // Preview already validated patchability; execute re-checks so
      // a direct call can never confirm-then-fail silently either.
      if (!describeUpdatePatch(parsed).patchable)
        return fail(describeUpdatePatch(parsed).reason ??
          "I could not tell what to change — nothing was changed.");
      const action = String(f.action ?? "");
      const beforeRow = before as Record<string, unknown>;
      const inrText = (paise: number) =>
        `₹${Math.round(paise / 100).toLocaleString("en-IN")}`;
      // Send invoice: real Resend email from Books data, status
      // draft → sent only after the email actually went out.
      if (action === "send_invoice" && parsed.entity === "invoice") {
        const email = String(beforeRow.customer_email ?? "");
        if (!email || !isValidEmail(email))
          return fail(`Invoice ${String(beforeRow.number ?? "")} has no valid customer email in Books — add one on the invoice, then ask again. Nothing was sent.`);
        if (!isEmailConfigured())
          return fail("Email is not configured (RESEND_API_KEY / RESEND_FROM_EMAIL in Vercel), so the invoice was not sent. Configure Resend, then ask again.");
        const total = Number(beforeRow.total_paise ?? 0);
        const due = Math.max(0, total -
          Number(beforeRow.amount_paid_paise ?? 0));
        const sender = await loadSenderIdentity(supabase, org.orgId);
        const business = sender.businessName;
        const subject = `Invoice ${String(beforeRow.number ?? "")} from ${business} — ${inrText(total)}`;
        const res = await sendEmail({
          to: email, subject, sender,
          html: emailShell(subject,
            `<p>Hello ${escapeHtml(String(beforeRow.customer_name ?? "customer"))},</p>
             <p>Here is invoice <b>${escapeHtml(String(beforeRow.number ?? ""))}</b> from <b>${escapeHtml(business)}</b>: total <b>${inrText(total)}</b> (incl. ${Number(beforeRow.tax_percent ?? 0)}% GST)${beforeRow.due_date ? `, due by ${escapeHtml(String(beforeRow.due_date))}` : ""}. Amount due: <b>${inrText(due)}</b>.</p>
             <p>Thank you for your business.</p>`, sender),
        });
        await supabase.from("email_logs").insert({
          org_id: org.orgId, to_email: email, subject,
          status: res.ok ? "sent" : "failed",
          provider_id: res.providerId ?? null,
          related_type: "invoice", related_id: targetId,
        }).then(() => undefined, () => undefined);
        if (!res.ok)
          return fail(`Email failed (${res.error ?? "unknown error"}) — the invoice was not sent and its status is unchanged.`);
        let statusNote = "";
        if (beforeRow.status === "draft") {
          const moved = await supabase.from("invoices")
            .update({ status: "sent" })
            .eq("id", targetId).eq("org_id", org.orgId).select("id");
          const moveFailure = writeFailure(moved, "status update");
          statusNote = moveFailure
            ? ` Email sent, but the status could not move draft → sent (${moveFailure}) — update it in Books.`
            : " Status moved draft → sent.";
        }
        return done(
          `Invoice ${String(beforeRow.number ?? "")} emailed to ${email} from Books.${statusNote}`,
          destinationFor("invoice", targetId),
          { type: "update", table: "invoices", id: targetId,
            prior: { status: beforeRow.status ?? null } });
      }
      // Record payment: mirrors Books recordInvoicePayment —
      // payment row + balance/status + payment events. Records
      // money received; never charges anything.
      if (action === "record_payment" && parsed.entity === "invoice") {
        const amountPaise = Math.round(Number(f.amount) * 100);
        if (!(amountPaise > 0))
          return fail("Tell me the payment amount first — nothing was recorded.");
        if (beforeRow.status === "cancelled")
          return fail("That invoice is cancelled — a payment cannot be recorded against it. Nothing was recorded.");
        const total = Number(beforeRow.total_paise ?? 0);
        const already = Number(beforeRow.amount_paid_paise ?? 0);
        const method = ["upi", "bank", "cash", "card", "razorpay", "other"]
          .includes(String(f.method ?? "")) ? String(f.method) : "other";
        const { data: payment, error: paymentError } = await supabase
          .from("invoice_payments").insert({
            org_id: org.orgId, invoice_id: targetId,
            amount_paise: amountPaise, method,
            reference: "Recorded via Urbis",
            paid_on: new Date().toISOString().slice(0, 10),
          }).select("id").single()
          .then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
        if (paymentError || !payment)
          return fail(`The payment could not be saved (${paymentError?.message ?? "unknown"}) — nothing was recorded.`);
        const paidTotal = already + amountPaise;
        const status = paidTotal >= total ? "paid" : "partially_paid";
        const balance = await supabase.from("invoices").update({
          status,
          amount_paid_paise: Math.min(paidTotal, total),
          paid_at: status === "paid" ? new Date().toISOString() : null,
          ...(status === "partially_paid"
            ? { payment_link_id: null, payment_link_url: null } : {}),
        }).eq("id", targetId).eq("org_id", org.orgId).select("id");
        const balanceFailure = writeFailure(balance, "Could not update the invoice balance");
        if (balanceFailure) {
          const rolledBack = await supabase.from("invoice_payments").delete()
            .eq("id", String(payment.id)).eq("org_id", org.orgId).select("id")
            .then((r) => r, () => ({ data: null, error: { message: "delete failed" } }));
          const rollbackFailure = writeFailure(rolledBack, "payment rollback");
          return fail(`Payment row saved but the invoice balance could not update (${balanceFailure}) — ${rollbackFailure ? `the payment row could NOT be removed either (${rollbackFailure}); fix it in Books before recording again` : "the payment row was removed; record it in Books"}.`);
        }
        await emitSafe(supabase, {
          orgId: org.orgId, eventType: "invoice.payment_recorded",
          aggregateType: "invoice", aggregateId: targetId,
          actorId: org.userId,
          payload: { source: "urbis", amount_paise: amountPaise, method, status },
        });
        if (status === "paid")
          await emitSafe(supabase, {
            orgId: org.orgId, eventType: "invoice.paid",
            aggregateType: "invoice", aggregateId: targetId,
            actorId: org.userId, idempotencyKey: `invoice-paid:${targetId}`,
            payload: { source: "urbis", total_paise: total },
          });
        const excess = paidTotal > total
          ? ` That is ${inrText(paidTotal - total)} more than the invoice total — the balance is capped at the total; check the excess in Books.` : "";
        return done(
          `Payment of ${inrText(amountPaise)} recorded against invoice ${String(beforeRow.number ?? "")} — ${status === "paid" ? "now paid in full" : `${inrText(Math.max(0, total - paidTotal))} still due`}.${excess}`,
          destinationFor("invoice", targetId),
          { type: "update", table: "invoices", id: targetId,
            prior: { status: beforeRow.status ?? null,
              amount_paid_paise: beforeRow.amount_paid_paise ?? null,
              paid_at: beforeRow.paid_at ?? null },
            paymentId: String(payment.id) });
      }
      // Credit note: real credit_notes row + balance reduction
      // capped at the invoice total, like Books createCreditNote.
      if (action === "credit_note" && parsed.entity === "invoice") {
        const amountPaise = Math.round(Number(f.amount) * 100);
        if (!(amountPaise > 0))
          return fail("Tell me the credit note amount first — nothing was issued.");
        if (beforeRow.status === "cancelled")
          return fail("That invoice is cancelled — a credit note cannot be issued against it. Nothing was issued.");
        const { count } = await supabase.from("credit_notes")
          .select("id", { count: "exact", head: true })
          .eq("org_id", org.orgId)
          .then((r) => r, () => ({ count: null }));
        let note: { id: string; number: string } | null = null;
        let noteError: { message: string } | null = null;
        for (let attempt = 0; attempt < 5 && !note; attempt++) {
          const number = `CN-${String((count ?? 0) + 1 + attempt).padStart(4, "0")}`;
          const inserted = await supabase.from("credit_notes").insert({
            org_id: org.orgId, invoice_id: targetId, number,
            amount_paise: amountPaise,
            reason: "Issued via Urbis",
          }).select("id, number").single()
            .then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
          if (inserted.data) note = inserted.data as { id: string; number: string };
          else {
            noteError = inserted.error;
            if (!/duplicate|unique/i.test(inserted.error?.message ?? "")) break;
          }
        }
        if (!note)
          return fail(`The credit note could not be saved (${noteError?.message ?? "unknown"}) — nothing was issued. Issue it in Books.`);
        const total = Number(beforeRow.total_paise ?? 0);
        const paid = Math.min(total,
          Number(beforeRow.amount_paid_paise ?? 0) + amountPaise);
        const balance = await supabase.from("invoices").update({
          amount_paid_paise: paid,
          ...(paid >= total
            ? { status: "paid", paid_at: new Date().toISOString() } : {}),
        }).eq("id", targetId).eq("org_id", org.orgId).select("id");
        const balanceFailure = writeFailure(balance, "Could not update the invoice balance");
        if (balanceFailure) {
          // Zero rows proves the balance did not move, so the note can
          // be rolled back; a DB error might have applied, so keep it.
          if (!balance.error) {
            const rolledBack = await supabase.from("credit_notes").delete()
              .eq("id", note.id).eq("org_id", org.orgId).select("id")
              .then((r) => r, () => ({ data: null, error: { message: "delete failed" } }));
            if (!writeFailure(rolledBack, "credit-note rollback"))
              return fail(`The invoice balance could not update (${balanceFailure}) — credit note ${note.number} was removed again; nothing was issued.`);
          }
          return fail(`Credit note ${note.number} was saved but the invoice balance could not update (${balanceFailure}) — check Books before re-issuing.`);
        }
        await emitSafe(supabase, {
          orgId: org.orgId, eventType: "invoice.updated",
          aggregateType: "invoice", aggregateId: targetId,
          actorId: org.userId,
          payload: { source: "urbis", credit_note: note.number,
            amount_paise: amountPaise },
        });
        if (paid >= total)
          await emitSafe(supabase, {
            orgId: org.orgId, eventType: "invoice.paid",
            aggregateType: "invoice", aggregateId: targetId,
            actorId: org.userId, idempotencyKey: `invoice-paid:${targetId}`,
            payload: { source: "urbis", total_paise: total },
          });
        return done(
          `Credit note ${note.number} for ${inrText(amountPaise)} issued against invoice ${String(beforeRow.number ?? "")} — balance now ${inrText(Math.max(0, total - paid))} due.`,
          destinationFor("invoice", targetId),
          { type: "update", table: "invoices", id: targetId,
            prior: { status: beforeRow.status ?? null,
              amount_paid_paise: beforeRow.amount_paid_paise ?? null,
              paid_at: beforeRow.paid_at ?? null },
            creditNoteId: note.id });
      }
      // Stock update: manager-only (checked above), adjustment
      // logged with the actual delta, never below zero.
      if ((action === "stock_set" || action === "stock_delta") &&
          parsed.entity === "product") {
        const current = Number(beforeRow.stock_quantity ?? 0);
        const wanted = action === "stock_set"
          ? Number(f.stockQty) : current + Number(f.stockDelta);
        if (!Number.isFinite(wanted))
          return fail("Tell me the stock quantity first — nothing was changed.");
        const next = Math.max(0, Math.trunc(wanted));
        const stocked = await supabase.from("products")
          .update({ stock_quantity: next })
          .eq("id", targetId).eq("org_id", org.orgId).select("id");
        const stockFailure = writeFailure(stocked, "Could not update stock");
        if (stockFailure) return fail(`${stockFailure} Stock was NOT changed.`);
        const delta = next - current;
        let logNote = "";
        if (delta !== 0) {
          const { error: logError } = await supabase
            .from("stock_adjustments").insert({
              org_id: org.orgId, product_id: targetId, delta,
              reason: "audit",
            }).then((r) => r, () => ({ error: { message: "insert failed" } }));
          if (logError)
            logNote = ` The adjustment history row could not be saved (${logError.message}).`;
        }
        await emitSafe(supabase, {
          orgId: org.orgId, eventType: "product.updated",
          aggregateType: "product", aggregateId: targetId,
          actorId: org.userId,
          payload: { source: "urbis", stock_quantity: next, delta },
        });
        const reorder = Number(beforeRow.reorder_level ?? 5);
        const lowNote = next <= reorder
          ? ` That is at/below the reorder level (${reorder}) — consider a purchase order.` : "";
        const clampNote = wanted < 0
          ? " Stock cannot go below 0, so it was set to 0." : "";
        return done(
          `Stock of ${String(beforeRow.name ?? name)} is now ${next} (was ${current}).${clampNote}${lowNote}${logNote}`,
          destinationFor("product", targetId,
            { name: String(beforeRow.name ?? name) }),
          { type: "update", table: "products", id: targetId,
            prior: { stock_quantity: beforeRow.stock_quantity ?? null } });
      }
      if (f.newName) {
        const newName = String(f.newName).trim();
        if (isJunkName(newName))
          return fail("Please give a real new name — at least 3 characters with letters. Nothing was changed.");
        if (parsed.entity === "lead" || parsed.entity === "contact") {
          const { first, last } = splitName(newName);
          patch.first_name = first; patch.last_name = last;
        } else patch[meta.nameCol] = newName.slice(0, 200);
      }
      if (parsed.entity === "deal" && f.stage) { patch.stage = f.stage; }
      if (f.amount && ["deal", "product", "campaign", "project"].includes(parsed.entity)) {
        const amount = Number(f.amount);
        if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000)
          return fail("That amount does not look right — nothing was changed.");
        if (parsed.entity === "deal") patch.amount_paise = Math.round(amount * 100);
        else if (parsed.entity === "product") patch.price_paise = Math.round(amount * 100);
        else patch.budget_paise = Math.round(amount * 100);
      }
      if (f.phone && ["lead", "contact", "account", "employee", "supplier"].includes(parsed.entity)) {
        if (String(f.phone).replace(/\D/g, "").length < 7)
          return fail("That phone number does not look right — nothing was changed.");
        patch.phone = String(f.phone).slice(0, 20);
      }
      if (f.email && ["lead", "contact", "employee", "supplier"].includes(parsed.entity)) {
        if (!isValidEmail(String(f.email)))
          return fail("That email address does not look right — nothing was changed.");
        patch.email = String(f.email).trim().toLowerCase();
      }
      if (parsed.entity === "task" && /complete|finish|done|close/i.test(prompt)) patch.status = "done";
      if (parsed.entity === "task" && /reopen/i.test(prompt)) patch.status = "open";
      // Mark-paid is not a bare status flip: it records the payment
      // for the remaining balance and emits the Books events, like
      // recordInvoicePayment in Books. Handled after patch checks.
      const markPaid = parsed.entity === "invoice" && /paid/i.test(prompt);
      if (parsed.entity === "ticket" && /close|resolve/i.test(prompt)) patch.status = "resolved";
      if (parsed.entity === "ticket" && /reopen/i.test(prompt)) patch.status = "open";
      if (f.priority && ["task", "ticket"].includes(parsed.entity)) patch.priority = f.priority;
      if (f.date && parsed.entity === "task") patch.due_at = `${f.date}T10:00:00+05:30`;
      if (f.date && parsed.entity === "deal") patch.expected_close_date = f.date;
      if (f.date && parsed.entity === "appointment")
        patch.starts_at = `${f.date}T${/^[0-2]\d:[0-5]\d$/.test(String(f.time ?? "")) ? f.time : "10:00"}:00+05:30`;
      if (f.date && parsed.entity === "project") patch.due_date = f.date;
      if (f.date && parsed.entity === "campaign") patch.start_date = f.date;
      // Status patches, validated against each table's check values.
      const STATUS_OK: Record<string, string[]> = {
        campaign: ["planned", "active", "paused", "completed"],
        project: ["planned", "active", "on_hold", "completed", "cancelled"],
        quote: ["draft", "sent", "accepted", "rejected", "expired"],
        order: ["confirmed", "fulfilled", "invoiced", "cancelled"],
        appointment: ["booked", "done", "no_show", "cancelled"],
        sequence: ["active", "paused"],
        task: ["open", "in_progress", "done"],
        ticket: ["open", "in_progress", "waiting", "resolved", "closed"],
      };
      if (f.status && STATUS_OK[parsed.entity]) {
        let status = String(f.status);
        if (parsed.entity === "project" && status === "done") status = "completed";
        if (parsed.entity === "campaign" && status === "done") status = "completed";
        if (!STATUS_OK[parsed.entity].includes(status))
          return fail(`"${status.replace(/_/g, " ")}" is not a valid ${parsed.entity} status (${STATUS_OK[parsed.entity].join(", ")}) — nothing was changed.`);
        patch.status = status;
      }
      if (parsed.entity === "workflow" && /\b(pause|deactivate|disable|stop)\b/i.test(prompt))
        patch.is_active = false;
      if (parsed.entity === "workflow" && /\b(resume|activate|enable|start)\b/i.test(prompt))
        patch.is_active = true;
      if (parsed.entity === "form" && /\b(deactivate|disable|pause|close|unpublish)\b/i.test(prompt))
        patch.is_active = false;
      if (parsed.entity === "form" && /\b(activate|enable|reopen|publish)\b/i.test(prompt) &&
          !/\bunpublish\b/i.test(prompt))
        patch.is_active = true;
      if (parsed.entity === "page" && /\bunpublish\b/i.test(prompt))
        patch.is_published = false;
      if (markPaid) {
        const invoice = before as Record<string, unknown>;
        const plan = markPaidPlan(invoice);
        if (plan.alreadyPaid || !plan.patch)
          return done(`Invoice ${String(invoice.number ?? "")} is already paid — nothing was changed.`,
            destinationFor("invoice", targetId), null);
        let paymentId: string | null = null;
        let paymentNote = "";
        if (plan.remainingPaise > 0) {
          const { data: payment, error: paymentError } = await supabase
            .from("invoice_payments").insert({
              org_id: org.orgId, invoice_id: targetId,
              amount_paise: plan.remainingPaise, method: "other",
              reference: "Marked paid via Urbis",
              paid_on: new Date().toISOString().slice(0, 10),
            }).select("id").single()
            .then((r) => r, () => ({ data: null, error: { message: "insert failed" } }));
          if (paymentError || !payment)
            paymentNote = ` The payment record could not be saved (${paymentError?.message ?? "unknown"}) — check Books.`;
          else paymentId = String(payment.id);
        }
        const marked = await supabase.from("invoices").update(plan.patch)
          .eq("id", targetId).eq("org_id", org.orgId).select("id");
        const markFailure = writeFailure(marked, "Could not mark the invoice paid");
        if (markFailure) {
          let rollbackNote = "";
          if (paymentId) {
            const rolledBack = await supabase.from("invoice_payments").delete()
              .eq("id", paymentId).eq("org_id", org.orgId).select("id")
              .then((r) => r, () => ({ data: null, error: { message: "delete failed" } }));
            rollbackNote = writeFailure(rolledBack, "payment rollback")
              ? " The payment record could not be removed — check Books before retrying."
              : " The payment record was removed again.";
          }
          return fail(`${markFailure} The invoice was NOT marked paid.${rollbackNote}`);
        }
        for (const event of markPaidEvents({
          orgId: org.orgId, actorId: org.userId, invoiceId: targetId,
          totalPaise: plan.patch.amount_paid_paise,
          remainingPaise: plan.remainingPaise,
        })) await emitSafe(supabase, event);
        return done(
          `Invoice ${String(invoice.number ?? "")} marked paid — ₹${Math.round(plan.patch.amount_paid_paise / 100).toLocaleString("en-IN")} recorded as paid in Books.${paymentNote}`,
          destinationFor("invoice", targetId),
          { type: "update", table: "invoices", id: targetId,
            prior: {
              status: invoice.status ?? null,
              amount_paid_paise: invoice.amount_paid_paise ?? null,
              paid_at: invoice.paid_at ?? null,
            },
            ...(paymentId ? { paymentId } : {}) });
      }
      // Quote amount lives on its line items: update the single
      // item, insert one if none, refuse honestly if several (the
      // split between items is a human decision in Quotes).
      if (parsed.entity === "quote" && f.amount) {
        const amount = Number(f.amount);
        if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000)
          return fail("That amount does not look right — nothing was changed.");
        const { data: items } = await supabase.from("quote_items")
          .select("id, qty, unit_price_paise").eq("quote_id", targetId)
          .then((r) => r, () => ({ data: null }));
        const rows = (items ?? []) as unknown as Record<string, unknown>[];
        if (rows.length > 1)
          return fail(`That quote has ${rows.length} line items — change the amount per item in Quotes so the split stays right. Nothing was changed.`);
        const priorItem = rows[0]
          ? { id: String(rows[0].id), qty: rows[0].qty,
              unit_price_paise: rows[0].unit_price_paise }
          : null;
        if (rows.length === 1) {
          const itemUpdated = await supabase.from("quote_items")
            .update({ qty: 1, unit_price_paise: Math.round(amount * 100) })
            .eq("id", String(rows[0].id)).select("id");
          const itemFailure = writeFailure(itemUpdated, "Could not update the quote amount");
          if (itemFailure) return fail(`${itemFailure} The quote was NOT changed.`);
        } else {
          const { error } = await supabase.from("quote_items").insert({
            quote_id: targetId, description: `Quote for ${name || "customer"}`,
            qty: 1, unit_price_paise: Math.round(amount * 100),
          });
          if (error) return fail(error.message);
        }
        if (Object.keys(patch).length) {
          const quoteUpdated = await supabase.from(meta.table).update(patch)
            .eq("id", targetId).eq("org_id", org.orgId).select("id");
          const quoteFailure = writeFailure(quoteUpdated, "Could not update the quote");
          if (quoteFailure)
            return fail(`Quote amount updated, but ${quoteFailure} — check the quote in Quotes.`);
        }
        return done(`Updated quote amount to ₹${amount.toLocaleString("en-IN")}.`,
          destinationFor("quote", targetId),
          { type: "update", table: meta.table, id: targetId,
            prior: {}, quoteItem: priorItem });
      }
      if (!Object.keys(patch).length) return fail("I could not tell what to change. Try: move <deal> to Proposal, or mark <task> complete.");
      const updated = await supabase.from(meta.table).update(patch)
        .eq("id", targetId).eq("org_id", org.orgId).select("id");
      const updateFailure = writeFailure(updated, `Could not update the ${parsed.entity}`);
      if (updateFailure) return fail(`${updateFailure} Nothing was changed.`);
      for (const event of updateEvents({
        orgId: org.orgId, actorId: org.userId, entity: parsed.entity,
        id: targetId, before: before as Record<string, unknown>, patch,
      })) await emitSafe(supabase, event);
      const prior: Record<string, unknown> = {};
      for (const k of Object.keys(patch)) prior[k] = (before as Record<string, unknown> | null)?.[k] ?? null;
      return done(`Updated ${parsed.entity}.`,
        destinationFor(parsed.entity, targetId,
          { name, slug: (before as Record<string, unknown>)?.slug
              ? String((before as Record<string, unknown>).slug) : null }),
        { type: "update", table: meta.table, id: targetId, prior });
    }
    if (parsed.kind === "generate") {
      if (parsed.entity === "page") {
        // Build EXACTLY the draft the confirm card previewed (seed +
        // guided answers were baked in at preview). Only a caller
        // with no pinned draft regenerates — with the pinned seed /
        // guided answers when it has them, so it still matches.
        let baseDraft: ReturnType<typeof generateGuidedPage>;
        if (pinned?.pageDraft) {
          const pinnedDraft = pinnedPageDraft(pinned);
          if (!pinnedDraft)
            return fail("That preview could not be verified, so nothing was created — ask again and confirm the fresh preview.");
          baseDraft = pinnedDraft as unknown as ReturnType<typeof generateGuidedPage>;
          if (name && baseDraft.title !== name) {
            baseDraft = { ...baseDraft, title: name,
              design: { ...baseDraft.design, brandName: name } };
          }
        } else {
          const context = await workspacePageContext().catch(() => ({ orgName: org.orgName }));
          baseDraft = generateGuidedPage(prompt, name || org.orgName,
            guidedAll, context,
            { seed: pinned?.seed ?? guided?.seed });
        }
        const draft = await enrichPageDraftImages(baseDraft);
        const r = await insertPageDraft(org.orgId, draft, draft.title);
        if ("error" in r) return fail(r.error.includes("pages")
          ? "Pages need the Urbis migration applied first (20261218180000)." : r.error);
        const dest = destinationFor("page", r.id);
        return done(`Page draft "${draft.title}" created — review and publish it.`,
          dest,
          { type: "delete", table: "pages", id: r.id },
          await buildProjectLink("website", { pageId: r.id, ref: { page_id: r.id } }, dest));
      }
      if (parsed.entity === "form") {
        // Phase 3: AI forms are DRAFTS for review, never auto-published
        // (previously this insert defaulted is_active=true = live).
        // buildAiFormDraft wraps the purpose engine with conditional
        // branches, consent, endings and the explicit CRM mapping.
        const rawDraft = formDraftFor(prompt, guidedAll);
        const enriched = rawDraft && rawDraft.theme && typeof rawDraft.theme === "object"
          ? await enrichFormDraftImage(rawDraft as never).catch(() => rawDraft)
          : rawDraft;
        // Exactly the previewed draft when pinned (fields, headline,
        // settings, slug); regeneration only for unpinned callers.
        // Guided answers are (re-)applied either way — idempotent on
        // a preview-applied draft, and execute-time answers that
        // arrived after preview still land.
        let baseDraft: ReturnType<typeof buildAiFormDraft>;
        if (pinned?.formDraft) {
          const pinnedDraft = pinnedFormDraft(pinned);
          if (!pinnedDraft)
            return fail("That preview could not be verified, so nothing was created — ask again and confirm the fresh preview.");
          baseDraft = pinnedDraft as unknown as ReturnType<typeof buildAiFormDraft>;
        } else {
          baseDraft = buildAiFormDraft(prompt);
        }
        const { draft: aiDraft, notes: formNotes } =
          applyGuidedFormDraft(baseDraft, prompt, guidedAll);
        const formName = name || aiDraft.name || "Enquiry form";
        const slug = pinned?.formSlug && /^[a-z0-9-]{3,80}$/.test(pinned.formSlug)
          ? pinned.formSlug
          : `${slugify(formName)}-${Math.random().toString(36).slice(2, 6)}`;
        const enrichedTheme =
          (enriched as { theme?: Record<string, unknown> } | null)?.theme ?? {};
        const theme: Record<string, unknown> = {
          ...aiDraft.theme,
          // Live photo only — the rest of the theme is the previewed one.
          ...(enrichedTheme.image ? { image: enrichedTheme.image,
            imageCredit: enrichedTheme.imageCredit } : {}),
          purpose: aiDraft.purpose,
        };
        const inserted = await insertDraftForm(supabase, org.orgId, {
          name: formName, slug, headline: aiDraft.headline,
          fields: aiDraft.fields, theme,
          successMessage: aiDraft.successMessage,
          description: aiDraft.description, settings: aiDraft.settings,
        });
        if (!inserted.ok) return fail(inserted.error);
        // Notify answer with a real address -> notify_email column
        // (the submission path mails it). Best-effort: pre-migration
        // column absence is reported, not hidden.
        let notifyNote = "";
        const notifyEmail = rawDraft?.notify?.mode === "email"
          ? rawDraft.notify.email : undefined;
        if (notifyEmail) {
          const notified = await supabase.from("web_forms")
            .update({ notify_email: notifyEmail })
            .eq("id", inserted.data.id).eq("org_id", org.orgId).select("id")
            .then((r) => r, () => ({ data: null, error: { message: "update failed" } }));
          const notifyFailure = writeFailure(notified, "notify email");
          if (notifyFailure)
            notifyNote = ` Notify email could not be saved (${notifyFailure}) — set it in Forms settings.`;
        }
        const dest = destinationFor("form", inserted.data.id);
        return done(
          `Form draft "${formName}" created with ${aiDraft.fields.length} fields — review the preview and Publish to go live. It is not public yet.${formNotes.length ? " " + formNotes.join(" ") : ""}${notifyNote}`,
          dest,
          { type: "delete", table: "web_forms", id: inserted.data.id },
          await buildProjectLink("form", { ref: { form_id: inserted.data.id, form_slug: slug } }, dest));
      }
      if (parsed.entity === "module") {
        // Phase 5: AI-created modules are DRAFTS — never auto-live.
        // A manager publishes from Custom modules (or builds the full
        // app in Studio). Pre-migration fallback keeps old behaviour.
        const fields = pinned?.moduleFields?.length &&
            pinned.moduleFields.length <= 40 &&
            pinned.moduleFields.every((x) => x && typeof x === "object" &&
              typeof x.label === "string")
          ? pinned.moduleFields
          : inferModuleFields(prompt, guidedAll);
        // Guided appUsers/appRecords/appStatus -> module config
        // (permissions in the shape modulePermissions() reads).
        const guidedConfig = moduleGuidedConfig(guidedAll);
        const users = parseAppUsers(ans.appUsers);
        const entities = parseAppRecordFields(ans.appRecords)
          ? [] : parseAppRecords(ans.appRecords);
        const moduleNotes = [
          ...(entities.length ? [`Tracks: ${entities.join(", ")}.`] : []),
          ...(users ? [`Access — ${users.summary}.`] : []),
        ].join(" ");
        // One app, two doors: the module row, the Studio plan and
        // artifact_ref.module_ids all carry the same slug/app_key,
        // so Studio shows this plan and its build reuses this
        // module instead of creating a second one.
        const moduleName = name || "Tracker";
        const moduleSlug = slugify(moduleName);
        const appPlan = customAppPlanFromModule({
          name: moduleName, slug: moduleSlug, prompt,
          fields: fields as Record<string, unknown>[], guidedConfig,
        });
        const storedConfig = {
          ...appPlan.entities[0].config,
          ...(guidedConfig ?? {}),
          // Guided permissions already folded into the plan config;
          // keep them winning over the raw guided blob shape.
          permissions: appPlan.entities[0].config.permissions,
          logicalSlug: moduleSlug,
          appName: appPlan.appName, appKey: appPlan.appKey,
        };
        const projectArtifact = (moduleId: string) => ({
          ref: {
            kind: "custom_app", app_key: appPlan.appKey,
            module_id: moduleId, module_slug: moduleSlug,
            module_ids: { [moduleSlug]: moduleId },
          },
          customAppPlan: appPlan as unknown as Record<string, unknown>,
        });
        let inserted = await supabase.from("custom_modules").insert({
          org_id: org.orgId, name: moduleName, slug: moduleSlug,
          fields, draft_fields: fields, status: "draft",
          app_key: appPlan.appKey,
          config: storedConfig, draft_config: storedConfig,
        }).select("id").single();
        if (inserted.error && /status|app_key|draft_|config|schema cache|column/i.test(inserted.error.message)) {
          inserted = await supabase.from("custom_modules").insert({
            org_id: org.orgId, name: moduleName, slug: moduleSlug, fields,
          }).select("id").single();
          if (inserted.error) return fail(inserted.error.message);
          const dest = destinationFor("module", inserted.data.id, { slug: canManage(org.role) ? moduleSlug : null });
          return done(`Module "${name}" created. Guided access/entities and Studio app linking could not be stored (custom-apps migration pending) — set permissions in Custom modules.`,
            dest,
            { type: "delete", table: "custom_modules", id: inserted.data.id },
            await buildProjectLink("custom_app", projectArtifact(inserted.data.id), dest));
        }
        if (inserted.error) return fail(inserted.error.message);
        const dest = destinationFor("module", inserted.data.id, { slug: canManage(org.role) ? moduleSlug : null });
        return done(
          `Module draft "${name}" created — it is NOT live yet. Review it in Custom modules and Publish, or open its build project in Studio (same app and plan — building there reuses this module).${moduleNotes ? " " + moduleNotes : ""}`,
          dest,
          { type: "delete", table: "custom_modules", id: inserted.data.id },
          await buildProjectLink("custom_app", projectArtifact(inserted.data.id), dest));
      }
      if (parsed.entity === "workflow") {
        const w = pinned?.workflow?.trigger &&
            Array.isArray(pinned.workflow.actions) &&
            pinned.workflow.actions.length <= 20
          ? pinned.workflow
          : inferWorkflow(prompt, guidedAll);
        // Plan workflow limit applies to Urbis creates too (P0 §2.11).
        const workflowGate = await checkWorkflowLimit(supabase, org.orgId, org.effectivePlan);
        if (!workflowGate.allowed) return fail(workflowGate.message!);
        // Paused draft, like AI forms/modules: an Urbis-created
        // workflow must never go live (fire on real records) before
        // a human reviews it — the column default is active.
        const { data, error } = await supabase.from("workflows").insert({
          org_id: org.orgId,
          name: name && !isJunkName(name) ? name.slice(0, 120)
            : `Urbis: ${prompt.slice(0, 60)}`,
          trigger_event: w.trigger, actions: w.actions,
          conditions: w.conditions ?? {},
          is_active: false,
        }).select("id").single();
        if (error) return fail(error.message);
        const dest = destinationFor("workflow", data.id);
        return done(
          `Workflow draft created on ${w.trigger} — it is PAUSED (inactive) and will not run yet. Review it in Automation and enable it there when it looks right.${w.summary?.length ? " " + w.summary.join(" ") : ""}`,
          dest,
          { type: "delete", table: "workflows", id: data.id },
          await buildProjectLink("workflow", { ref: { workflow_id: data.id } }, dest));
      }
    }
    if (parsed.kind === "create" && parsed.entity) {
      const amountPaise = f.amount ? Number(f.amount) * 100 : 0;
      switch (parsed.entity) {
        case "lead": {
          const recordGate = await checkRecordLimit(supabase, org.orgId, org.effectivePlan);
          if (!recordGate.allowed) return fail(recordGate.message!);
          const { first, last } = splitName(name);
          const { data, error } = await supabase.from("leads").insert({
            org_id: org.orgId, owner_id: org.userId, first_name: first, last_name: last,
            phone: f.phone ?? null, email: f.email ?? null, company: leadCompany(f),
            source: (f.source as string) ?? "other", rating: "warm",
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Lead ${name} created.`, destinationFor("lead", data.id), { type: "delete", table: "leads", id: data.id });
        }
        case "contact": {
          const recordGate = await checkRecordLimit(supabase, org.orgId, org.effectivePlan);
          if (!recordGate.allowed) return fail(recordGate.message!);
          const { first, last } = splitName(name);
          const { data, error } = await supabase.from("contacts").insert({
            org_id: org.orgId, owner_id: org.userId, first_name: first, last_name: last,
            phone: f.phone ?? null, email: f.email ?? null,
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Contact ${name} created.`, destinationFor("contact", data.id), { type: "delete", table: "contacts", id: data.id });
        }
        case "account": {
          const { data, error } = await supabase.from("accounts").insert({
            org_id: org.orgId, owner_id: org.userId, name, phone: f.phone ?? null, billing_city: f.city ?? null,
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Account ${name} created.`, destinationFor("account", data.id), { type: "delete", table: "accounts", id: data.id });
        }
        case "deal": {
          await ensureDefaultPipeline(org.orgId);
          const { data: pipe } = await supabase.from("pipelines").select("id").eq("org_id", org.orgId)
            .order("is_default", { ascending: false }).limit(1).maybeSingle()
            .then((r) => r, () => ({ data: null }));
          const { data, error } = await supabase.from("deals").insert({
            org_id: org.orgId, owner_id: org.userId, title: name, amount_paise: amountPaise,
            stage: (f.stage as string) ?? "Qualification", expected_close_date: f.date ?? null,
            ...(pipe?.id ? { pipeline_id: pipe.id } : {}),
          }).select("id").single().then((r) => r, () => ({ data: null, error: { message: "pipeline" } }));
          if (error || !data) {
            const retry = await supabase.from("deals").insert({
              org_id: org.orgId, owner_id: org.userId, title: name, amount_paise: amountPaise,
              stage: (f.stage as string) ?? "Qualification", expected_close_date: f.date ?? null,
            }).select("id").single();
            if (retry.error) return fail(retry.error.message);
            return done(`Deal ${name} created.`, destinationFor("deal", retry.data.id), { type: "delete", table: "deals", id: retry.data.id });
          }
          return done(`Deal ${name} created in ${String(f.stage ?? "Qualification")}.`, destinationFor("deal", data.id), { type: "delete", table: "deals", id: data.id });
        }
        case "task": {
          const title = name || prompt.replace(/remind me to/i, "").trim();
          const due = parseDueDate(ans.dueDate) ?? (f.date as string) ?? null;
          const { data, error } = await supabase.from("tasks").insert({
            org_id: org.orgId, owner_id: org.userId, title: title.slice(0, 200),
            priority: parsePriority(ans.priority) ??
              (f.priority as string) ?? "medium",
            due_at: due ? `${due}T10:00:00+05:30` : null,
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Task "${title}" created.`, destinationFor("task", data.id), { type: "delete", table: "tasks", id: data.id });
        }
        case "invoice": {
          // Guided gst/dueDate/items override prompt parsing.
          const gstAnswer = parseGstRate(ans.gst);
          const gst = gstAnswer?.rate ?? Number(f.gst ?? 18);
          const dueDate = parseDueDate(ans.dueDate) ?? (f.date as string) ?? null;
          // Priced items are the subtotal source when given.
          const grossPaise = guidedItemsTotal > 0
            ? Math.round(guidedItemsTotal * 100) : amountPaise;
          const subtotal = gstAnswer?.inclusive && gst > 0
            ? Math.round(grossPaise / (1 + gst / 100)) : grossPaise;
          const tax = gstAnswer?.inclusive && gst > 0
            ? grossPaise - subtotal
            : Math.round(subtotal * gst / 100);
          const number = `INV-${Date.now().toString().slice(-6)}`;
          const { data, error } = await supabase.from("invoices").insert({
            org_id: org.orgId, owner_id: org.userId, number, customer_name: name,
            customer_email: f.email ?? null, status: "draft", subtotal_paise: subtotal,
            tax_percent: gst, tax_paise: tax, total_paise: subtotal + tax,
            due_date: dueDate,
          }).select("id").single();
          if (error) return fail(error.message);
          let itemsNote = "";
          if (guidedItems.length) {
            const { error: itemsError } = await supabase
              .from("invoice_items").insert(guidedItems.map((i) => ({
                invoice_id: data.id, description: i.description,
                qty: i.qty, unit_price_paise: Math.round(i.unitPrice * 100),
              }))).then((r) => r, () => ({ error: { message: "insert failed" } }));
            itemsNote = itemsError
              ? ` Line items could not be saved (${itemsError.message}) — add them in Books.`
              : ` ${guidedItems.length} line item(s) added.`;
            if (guidedItems.some((i) => !i.unitPrice))
              itemsNote += " Items without a price are at ₹0 — set their prices in Books.";
          }
          const gstNote = ans.gst && !gstAnswer
            ? ` GST answer “${ans.gst}” could not be read as a rate, so ${gst}% applies — check in Books.` : "";
          const dueNote = ans.dueDate && !parseDueDate(ans.dueDate)
            ? ` Due date “${ans.dueDate}” could not be read — set it in Books.` : "";
          return done(`Draft invoice ${number} for ${name}: ₹${Math.round((subtotal + tax) / 100).toLocaleString("en-IN")} incl. ${gst}% GST${dueDate ? `, due ${dueDate}` : ""}. Review in Books before sending.${itemsNote}${gstNote}${dueNote}`,
            destinationFor("invoice", data.id), { type: "delete", table: "invoices", id: data.id });
        }
        case "ticket": {
          // Guided priority + assignee (matched to a workspace
          // member; an unmatched assignee creates nothing).
          const priority = parsePriority(ans.priority) ??
            (f.priority as string) ?? "medium";
          f.priority = priority;
          let ownerId: string | null = org.userId;
          let assigneeNote = "";
          if (ans.assignee) {
            const wanted = ans.assignee.trim();
            if (/^(me|myself|mine)$/i.test(wanted)) {
              ownerId = org.userId;
              assigneeNote = " Assigned to you.";
            } else if (/^(unassigned|nobody|none|no one)$/i.test(wanted)) {
              ownerId = null;
              assigneeNote = " Left unassigned.";
            } else {
              const { data: members } = await supabase
                .from("organization_members")
                .select("profile_id, profiles(full_name, email)")
                .eq("org_id", org.orgId).limit(200)
                .then((r) => r, () => ({ data: null }));
              const rows = ((members ?? []) as unknown as Record<string, unknown>[])
                .map((m) => {
                  const profile = m.profiles as
                    { full_name?: string; email?: string } | null;
                  const label = profile?.full_name ?? profile?.email ?? "";
                  return { id: String(m.profile_id), label,
                    score: Math.min(matchScore(label, wanted),
                      matchScore(profile?.email ?? "", wanted)) };
                })
                .filter((r) => r.score < 9)
                .sort((a, b) => a.score - b.score);
              const exact = rows.filter((r) => r.score === 0);
              if (!rows.length)
                return fail(`Assignee “${wanted}” is not a member of this workspace — nothing was created. Invite them in Team, or answer with a member's exact name/email.`);
              if (rows.length > 1 && exact.length !== 1)
                return fail(`Several members match “${wanted}” (${rows.map((r) => r.label).join(", ")}) — answer with the exact email. Nothing was created.`);
              ownerId = (exact[0] ?? rows[0]).id;
              assigneeNote = ` Assigned to ${(exact[0] ?? rows[0]).label}.`;
            }
          }
          const { data, error } = await supabase.from("cases").insert({
            org_id: org.orgId, owner_id: ownerId, subject: name, priority,
          }).select("id").single();
          if (error) return fail(error.message);
          const priorityNote = ans.priority && !parsePriority(ans.priority)
            ? ` Priority “${ans.priority}” is not a Desk priority, so ${priority} applies.` : "";
          return done(`Ticket "${name}" created (${priority} priority).${assigneeNote}${priorityNote}`, destinationFor("ticket", data.id), { type: "delete", table: "cases", id: data.id });
        }
        case "product": {
          const { data, error } = await supabase.from("products").insert({
            org_id: org.orgId, name, price_paise: amountPaise,
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Product ${name} created.`, destinationFor("product", data.id, { name }), { type: "delete", table: "products", id: data.id });
        }
        case "employee": {
          const { data, error } = await supabase.from("employees").insert({
            org_id: org.orgId, full_name: name, phone: f.phone ?? null, email: f.email ?? null,
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Employee ${name} added.`, destinationFor("employee", data.id), { type: "delete", table: "employees", id: data.id });
        }
        case "appointment": {
          const { data, error } = await supabase.from("appointments").insert({
            org_id: org.orgId, customer_name: name, phone: f.phone ?? null, email: f.email ?? null,
            starts_at: `${f.date}T${/^[0-2]\d:[0-5]\d$/.test(String(f.time ?? "")) ? f.time : "10:00"}:00+05:30`,
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Appointment for ${name} booked.`, destinationFor("appointment", data.id), { type: "delete", table: "appointments", id: data.id });
        }
        case "campaign": {
          // Guided channel/audience win over prompt guessing; the
          // audience is stored as the campaign segment.
          const guided = guidedCampaign(ans.channel, ans.audience);
          const type = ans.channel ? guided.type
            : /whatsapp/i.test(prompt) ? "whatsapp"
            : /social|instagram|facebook/i.test(prompt) ? "social"
            : /event/i.test(prompt) ? "event" : "email";
          const row = {
            org_id: org.orgId, name, type, status: "planned",
            budget_paise: amountPaise, start_date: f.date ?? null,
          };
          let inserted = await supabase.from("campaigns").insert(
            (Object.keys(guided.segment).length
              ? { ...row, segment: guided.segment } : row) as never,
          ).select("id").single();
          let segmentNote = "";
          if (inserted.error && /segment|column|schema cache/i.test(inserted.error.message)) {
            inserted = await supabase.from("campaigns").insert(row)
              .select("id").single();
            if (!inserted.error && Object.keys(guided.segment).length)
              segmentNote = " Audience could not be stored (campaign segment migration pending) — set the segment in Campaigns.";
          }
          if (inserted.error || !inserted.data) return fail(inserted.error?.message ?? "Campaign could not be created.");
          const notes = [...guided.notes].join(" ");
          return done(
            `Campaign "${name}" created (${type}, planned, not sent)${ans.audience ? ` for ${ans.audience}` : ""}.${notes ? " " + notes : ""}${segmentNote}`,
            destinationFor("campaign", inserted.data.id),
            { type: "delete", table: "campaigns", id: inserted.data.id });
        }
        case "project": {
          const { data, error } = await supabase.from("projects").insert({
            org_id: org.orgId, owner_id: org.userId, name, status: "active",
            budget_paise: amountPaise, due_date: f.date ?? null,
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Project "${name}" created.`, destinationFor("project", data.id),
            { type: "delete", table: "projects", id: data.id });
        }
        case "quote": {
          const { data, error } = await supabase.from("quotes").insert({
            org_id: org.orgId, owner_id: org.userId, status: "draft",
            notes: name, valid_until: f.date ?? null,
          }).select("id").single();
          if (error) return fail(error.message);
          if (amountPaise > 0) {
            const item = await supabase.from("quote_items").insert({
              quote_id: data.id, description: `Quote for ${name}`,
              qty: 1, unit_price_paise: amountPaise,
            });
            if (item.error) return fail(`Quote draft created but its line item failed: ${item.error.message} — open the quote to add items.`);
          }
          return done(`Draft quote for ${name} created — add items and send it from Quotes.`,
            destinationFor("quote", data.id),
            { type: "delete", table: "quotes", id: data.id });
        }
        case "expense": {
          if (!amountPaise) return fail("Tell me the expense amount, like: create expense office supplies 500.");
          const category = /rent/i.test(prompt) ? "rent"
            : /salary|payroll|wages/i.test(prompt) ? "salary"
            : /marketing|ads?\b|advertis/i.test(prompt) ? "marketing"
            : /software|subscription|saas/i.test(prompt) ? "software"
            : /travel|petrol|fuel|taxi|cab/i.test(prompt) ? "travel"
            : /electric|water|internet|phone bill|utilit/i.test(prompt) ? "utilities"
            : /stock|inventory|raw material/i.test(prompt) ? "inventory"
            : /tax|gst/i.test(prompt) ? "tax" : "other";
          const { data, error } = await supabase.from("expenses").insert({
            org_id: org.orgId, owner_id: org.userId, category,
            description: name, amount_paise: amountPaise,
            spent_on: f.date ?? new Date().toISOString().slice(0, 10),
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Expense "${name}" ₹${Number(f.amount).toLocaleString("en-IN")} recorded in Books.`,
            destinationFor("expense", data.id),
            { type: "delete", table: "expenses", id: data.id });
        }
        case "order": {
          const { data, error } = await supabase.from("sales_orders").insert({
            org_id: org.orgId, customer_name: name,
            customer_email: f.email ?? null, total_paise: amountPaise,
            status: "confirmed",
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Sales order for ${name} created.`, destinationFor("order", data.id),
            { type: "delete", table: "sales_orders", id: data.id });
        }
        case "supplier": {
          const { data, error } = await supabase.from("suppliers").insert({
            org_id: org.orgId, name, phone: f.phone ?? null, email: f.email ?? null,
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Supplier ${name} added to Inventory.`,
            destinationFor("supplier", data.id, { name }),
            { type: "delete", table: "suppliers", id: data.id });
        }
        case "sequence": {
          const { data, error } = await supabase.from("sequences").insert({
            org_id: org.orgId, name, status: "paused",
          }).select("id").single();
          if (error) return fail(error.message);
          // Guided steps/channel -> real sequence_steps rows.
          const steps = parseSequenceSteps(ans.steps, ans.channel, name);
          let stepsNote = " Add its steps in Sequences before activating.";
          if (steps.length) {
            const rows = steps.map((s) => ({ sequence_id: data.id, ...s }));
            let stepError = (await supabase.from("sequence_steps")
              .insert(rows).then((r) => r, () => ({ error: { message: "insert failed" } }))).error;
            if (stepError && /step_kind|column|schema cache/i.test(stepError.message)) {
              // Pre-migration: steps without step_kind (email-shaped).
              stepError = (await supabase.from("sequence_steps").insert(
                rows.map(({ step_kind: _kind, ...rest }) => rest),
              ).then((r) => r, () => ({ error: { message: "insert failed" } }))).error;
              if (!stepError && steps[0].step_kind !== "email")
                stepsNote = ` ${steps.length} step(s) added, but the ${steps[0].step_kind} step kind could not be stored (cadence migration pending) — they will send as email until fixed in Sequences. Review before activating.`;
            }
            if (stepError)
              stepsNote = ` Steps could not be saved (${stepError.message}) — add them in Sequences before activating.`;
            else if (stepsNote.startsWith(" Add"))
              stepsNote = ` ${steps.length} ${steps[0].step_kind} step(s) added — review the wording in Sequences before activating.`;
          } else if (ans.steps) {
            stepsNote = ` Steps answer “${ans.steps}” could not be read as a count or list — add steps in Sequences before activating.`;
          }
          return done(`Sequence "${name}" created (paused).${stepsNote}`,
            destinationFor("sequence", data.id),
            { type: "delete", table: "sequences", id: data.id });
        }
        case "leave": {
          if (!targetId)
            return fail("Pick the exact employee for this leave request first.");
          const { data: employee } = await supabase.from("employees")
            .select("id, full_name").eq("id", targetId)
            .eq("org_id", org.orgId).maybeSingle();
          if (!employee)
            return fail("That employee was not found in this workspace — nothing was created.");
          const leaveType = ["casual", "sick", "earned", "unpaid", "other"]
            .includes(String(f.leaveType ?? "")) ? String(f.leaveType) : "casual";
          const { data, error } = await supabase.from("leave_requests").insert({
            org_id: org.orgId, employee_id: targetId, leave_type: leaveType,
            start_date: f.date, end_date: f.endDate ?? f.date,
            reason: prompt.slice(0, 300), status: "pending",
          }).select("id").single();
          if (error) return fail(error.message);
          return done(
            `${leaveType} leave request for ${String(employee.full_name)} starting ${String(f.date)} created in People (pending approval).`,
            destinationFor("leave", data.id),
            { type: "delete", table: "leave_requests", id: data.id });
        }
        case "wiki": {
          const { data, error } = await supabase.from("wiki_pages").insert({
            org_id: org.orgId, title: name.slice(0, 160), body: null,
          }).select("id").single();
          if (error) return fail(error.message);
          return done(
            `Team Wiki page "${name}" created — add the SOP/playbook text in Team Wiki (this is internal, not a public Pages website).`,
            destinationFor("wiki", data.id),
            { type: "delete", table: "wiki_pages", id: data.id });
        }
        case "attendance": {
          if (!targetId)
            return fail("Pick the exact employee for this attendance mark first.");
          const { data: employee } = await supabase.from("employees")
            .select("id, full_name").eq("id", targetId)
            .eq("org_id", org.orgId).maybeSingle();
          if (!employee)
            return fail("That employee was not found in this workspace — nothing was marked.");
          const status = ["present", "absent", "half_day", "leave"]
            .includes(String(f.status ?? ""))
            ? String(f.status) : "present";
          const workDate = String(f.date ??
            new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10));
          const { data, error } = await supabase.from("attendance").upsert(
            { org_id: org.orgId, employee_id: targetId,
              work_date: workDate, status },
            { onConflict: "employee_id,work_date" })
            .select("id").single()
            .then((r) => r, () => ({ data: null, error: { message: "upsert failed" } }));
          if (error || !data) return fail(error?.message ?? "Attendance could not be marked.");
          return done(
            `${String(employee.full_name)} marked ${status.replace("_", " ")} on ${workDate} in People.`,
            destinationFor("attendance", data.id),
            { type: "delete", table: "attendance", id: data.id });
        }
        case "pos": {
          const qty = Math.max(1, Math.trunc(Number(f.qty ?? 1)) || 1);
          const itemName = String(f.item ?? "").trim() || "Counter sale";
          const mode = ["cash", "upi", "card", "khata"]
            .includes(String(f.paymentMode ?? ""))
            ? String(f.paymentMode) : "cash";
          const { data, error } = await supabase.from("pos_sales").insert({
            org_id: org.orgId,
            customer_name: name && name !== "Counter sale" ? name : null,
            items_json: [{ name: itemName, qty,
              price_paise: Math.round(amountPaise / qty) }],
            total_paise: amountPaise, payment_mode: mode,
          }).select("id").single()
            .then((r) => r, () => ({ data: null, error: { message: "sale failed" } }));
          if (error || !data) return fail(error?.message ?? "POS sale could not be recorded.");
          await emitSafe(supabase, {
            orgId: org.orgId, eventType: "pos.order_settled",
            aggregateType: "pos_sale", aggregateId: String(data.id),
            actorId: org.userId, idempotencyKey: `pos-sale:${data.id}`,
            payload: { source: "urbis", total_paise: amountPaise,
              payment_mode: mode },
          });
          return done(
            `POS counter sale recorded: ${qty} × ${itemName}, ₹${Number(f.amount).toLocaleString("en-IN")} by ${mode}${name && name !== "Counter sale" ? ` for ${name}` : ""}. This is a POS sale, not a sales order — table/KOT detail stays in POS.`,
            destinationFor("pos", data.id),
            { type: "delete", table: "pos_sales", id: data.id });
        }
        default:
          return fail(`Creating ${parsed.entity} by prompt is not supported yet — open the module instead.`);
      }
    }
    return fail("I could not turn that into an action. Try an example below.");
  } catch (e) {
    return fail(e instanceof Error ? e.message : "Something went wrong.");
  }
}

export async function undoUrbis(actionId: string): Promise<UrbisResult> {
  const org = await getOrgContext();
  if (!org) return { ok: false, message: "No workspace selected." };
  if (!rateLimitActor("urbis-undo", org.orgId, org.userId, RATE_BUDGETS.urbisExecute))
    return { ok: false, message: RATE_LIMIT_MESSAGE };
  if (org.role === "viewer")
    return { ok: false, message: "Viewers cannot make changes. Ask an admin for edit access." };
  const supabase = await createClient();
  const { data: action } = await supabase.from("ai_actions").select("*")
    .eq("id", actionId).eq("org_id", org.orgId).maybeSingle();
  if (!action?.undo_payload) return { ok: false, message: "Nothing to undo (or migration not applied)." };
  if (action.status === "undone")
    return { ok: false, message: "Already undone — nothing was changed again." };
  // Only the person who ran the action, or a manager+, may undo it.
  if (action.user_id && action.user_id !== org.userId && !canManage(org.role))
    return { ok: false, message: "Only the person who did this, or a manager, can undo it." };
  const undo = action.undo_payload as Record<string, unknown>;
  // Phase 7: undo may only touch the tables Urbis itself writes, and
  // a restored row is forced into THIS workspace — a crafted
  // undo_payload can never aim at another table or tenant.
  const UNDO_TABLES = new Set([...Object.values(TABLES).map((t) => t.table), "leave_requests", "attendance"]);
  if (!UNDO_TABLES.has(String(undo.table)) ||
      !["delete", "update", "restore"].includes(String(undo.type)))
    return { ok: false, message: "This action cannot be undone automatically." };
  // Role/app permission for the entity being touched, rechecked now
  // (not as it was when the action ran). Restoring a deleted record
  // additionally needs delete rights, like the original delete did.
  if (action.entity) {
    const denied = entityPermissionError(org,
      permissionEntity(String(action.entity)), "edit");
    if (denied) return { ok: false, message: denied };
  }
  if (undo.type === "restore" && !canDelete(org.role))
    return { ok: false, message: "Your role cannot restore deleted records." };

  // Atomic claim BEFORE any side effect: only the caller that flips
  // the exact prior status -> undone may undo, so a double-click or
  // retry can never replay a restore insert or a second delete.
  const priorStatus = String(action.status ?? "done");
  const claim = await supabase.from("ai_actions")
    .update({ status: "undone" })
    .eq("id", actionId).eq("org_id", org.orgId).eq("status", priorStatus)
    .select("id");
  if (writeFailure(claim, "claim"))
    return { ok: false, message: "Already undone (or changed since) — nothing was changed again." };
  const releaseClaim = async (): Promise<boolean> => {
    const released = await supabase.from("ai_actions")
      .update({ status: priorStatus })
      .eq("id", actionId).eq("org_id", org.orgId).eq("status", "undone")
      .select("id").then((r) => r, () => ({ data: null, error: { message: "update failed" } }));
    return !writeFailure(released, "release");
  };

  const notes: string[] = [];
  let failure: string | null = null;
  if (undo.type === "delete") {
    const deleted = await supabase.from(String(undo.table)).delete()
      .eq("id", String(undo.id)).eq("org_id", org.orgId).select("id");
    if (deleted.error) failure = deleted.error.message;
    else if (!deleted.data?.length) notes.push("the record was already gone");
  } else if (undo.type === "restore") {
    const restored = await supabase.from(String(undo.table))
      .insert({ ...(undo.row as Record<string, unknown>), org_id: org.orgId })
      .select("id");
    failure = writeFailure(restored, "Could not restore the record");
  } else {
    const prior = { ...(undo.prior as Record<string, unknown>) };
    delete prior.org_id; delete prior.id;
    if (Object.keys(prior).length) {
      const updated = await supabase.from(String(undo.table)).update(prior)
        .eq("id", String(undo.id)).eq("org_id", org.orgId).select("id");
      failure = writeFailure(updated, "Could not undo the change");
    }
    // Quote-amount undo restores/removes the line item it touched.
    if (!failure && "quoteItem" in undo) {
      const item = undo.quoteItem as
        { id: string; qty: unknown; unit_price_paise: unknown } | null;
      if (item) {
        const itemUpdated = await supabase.from("quote_items")
          .update({ qty: item.qty, unit_price_paise: item.unit_price_paise })
          .eq("id", item.id).select("id")
          .then((r) => r, () => ({ data: null, error: { message: "update failed" } }));
        const f = writeFailure(itemUpdated, "Could not restore the quote line item");
        if (f) notes.push(`${f} — fix the quote amount in Quotes`);
      } else {
        const itemsDeleted = await supabase.from("quote_items").delete()
          .eq("quote_id", String(undo.id)).select("id")
          .then((r) => r, () => ({ data: null, error: { message: "delete failed" } }));
        if (itemsDeleted.error)
          notes.push(`the added quote line item could not be removed (${itemsDeleted.error.message}) — remove it in Quotes`);
        else if (!itemsDeleted.data?.length)
          notes.push("the added quote line item was already gone");
      }
    }
    // Credit-note undo also removes the note it issued.
    if (!failure && undo.creditNoteId) {
      const noteDeleted = await supabase.from("credit_notes").delete()
        .eq("id", String(undo.creditNoteId)).eq("org_id", org.orgId).select("id")
        .then((r) => r, () => ({ data: null, error: { message: "delete failed" } }));
      if (noteDeleted.error)
        notes.push(`the credit note could not be removed (${noteDeleted.error.message}) — remove it in Books`);
      else if (!noteDeleted.data?.length)
        notes.push("the credit note was already gone");
    }
    // Mark-paid undo also removes the payment row it recorded.
    if (!failure && undo.paymentId) {
      const paymentDeleted = await supabase.from("invoice_payments").delete()
        .eq("id", String(undo.paymentId)).eq("org_id", org.orgId).select("id")
        .then((r) => r, () => ({ data: null, error: { message: "delete failed" } }));
      if (paymentDeleted.error)
        notes.push(`the payment record could not be removed (${paymentDeleted.error.message}) — remove it in Books`);
      else if (!paymentDeleted.data?.length)
        notes.push("the payment record was already gone");
    }
  }
  if (failure) {
    // Nothing (provably) changed: release the claim so it can retry.
    const released = await releaseClaim();
    return { ok: false, message: released
      ? `${failure} Nothing was undone.`
      : `${failure} The action is marked undone, so it cannot be retried automatically — check the record manually.` };
  }
  return { ok: true, message: notes.length ? `Undone (${notes.join("; ")}).` : "Undone." };
}

/**
 * Real-data context for dynamic Urbis chips/suggestions. Every query is
 * org-scoped and individually guarded: a missing table (pre-migration),
 * an empty workspace, or a failed query degrades that one signal to
 * null/0 instead of breaking the panel. Cached per request so a page
 * that renders both chips and suggestions queries once.
 */
interface UrbisSignalContext extends UrbisChipContext {
  newHotLeadCount: number;
  staleDealCount: number;
  staleDealTitle: string | null;
}

const fetchUrbisContext = cache(
  async (orgId: string, orgName: string): Promise<UrbisSignalContext> => {
    const supabase = await createClient();
    const today = new Date().toISOString().slice(0, 10);
    const staleBefore = new Date(Date.now() - 14 * 86400000).toISOString();
    // Run one query, swallowing both thrown errors and PostgREST errors.
    const safe = async <T,>(run: () => PromiseLike<{ data: T | null; error: unknown; count?: number | null }>) => {
      try {
        const r = await run();
        return r.error ? { data: null, count: null } : { data: r.data, count: r.count ?? null };
      } catch {
        return { data: null, count: null };
      }
    };

    const [
      topDealRes, stagesRes, overdueRes, invoiceCountRes, hotRes, newHotRes,
      recentLeadRes, productRes, pageRes, dealCountRes, staleRes, staleDealRes,
    ] = await Promise.all([
      safe(() => supabase.from("deals").select("title, stage, pipeline_id")
        .eq("org_id", orgId).not("stage", "ilike", "%closed%")
        .order("amount_paise", { ascending: false })
        .order("updated_at", { ascending: false }).limit(1)),
      safe(() => supabase.from("deal_stages").select("name, position, pipeline_id")
        .eq("org_id", orgId).order("position", { ascending: true }).limit(100)),
      safe(() => supabase.from("invoices").select("id", { count: "exact", head: true })
        .eq("org_id", orgId).in("status", ["sent", "partially_paid", "overdue"]).lt("due_date", today)),
      safe(() => supabase.from("invoices").select("id", { count: "exact", head: true }).eq("org_id", orgId)),
      safe(() => supabase.from("leads").select("id", { count: "exact", head: true })
        .eq("org_id", orgId).eq("rating", "hot").neq("status", "converted")),
      safe(() => supabase.from("leads").select("id", { count: "exact", head: true })
        .eq("org_id", orgId).eq("rating", "hot").eq("status", "new")),
      safe(() => supabase.from("leads").select("first_name, last_name")
        .eq("org_id", orgId).order("created_at", { ascending: false }).limit(1)),
      safe(() => supabase.from("products").select("name")
        .eq("org_id", orgId).order("created_at", { ascending: false }).limit(1)),
      safe(() => supabase.from("pages").select("title")
        .eq("org_id", orgId).order("created_at", { ascending: false }).limit(1)),
      safe(() => supabase.from("deals").select("id", { count: "exact", head: true }).eq("org_id", orgId)),
      safe(() => supabase.from("deals").select("id", { count: "exact", head: true }).eq("org_id", orgId)
        .lt("updated_at", staleBefore).not("stage", "ilike", "%closed%")),
      safe(() => supabase.from("deals").select("title")
        .eq("org_id", orgId).lt("updated_at", staleBefore).not("stage", "ilike", "%closed%")
        .order("updated_at", { ascending: true }).limit(1)),
    ]);

    const topDeal = topDealRes.data?.[0] ?? null;
    const stageRows = stagesRes.data ?? [];
    const pipelineStages = topDeal?.pipeline_id
      ? stageRows.filter((s) => s.pipeline_id === topDeal.pipeline_id)
      : [];
    const stageOrder = (pipelineStages.length >= 2 ? pipelineStages : stageRows)
      .map((s) => s.name)
      .filter(Boolean);
    const lead = recentLeadRes.data?.[0] ?? null;
    const recentLeadName = lead
      ? [lead.first_name, lead.last_name && lead.last_name !== "-" ? lead.last_name : ""]
          .filter(Boolean).join(" ") || null
      : null;
    const productName = productRes.data?.[0]?.name ?? null;
    const pageTitle = pageRes.data?.[0]?.title ?? null;

    return {
      orgName,
      topDeal: topDeal ? { title: topDeal.title, stage: topDeal.stage } : null,
      stageOrder: stageOrder.length >= 2 ? stageOrder : undefined,
      overdueInvoiceCount: overdueRes.count ?? 0,
      hotLeadCount: hotRes.count ?? 0,
      recentLeadName,
      productName,
      pageTitle,
      // Counts only distinguish an empty workspace; a found row is proof
      // of at least one record, so no extra count queries for those.
      counts: {
        leads: recentLeadName ? 1 : 0,
        deals: dealCountRes.count ?? (topDeal ? 1 : 0),
        invoices: invoiceCountRes.count ?? 0,
        products: productName ? 1 : 0,
        pages: pageTitle ? 1 : 0,
      },
      newHotLeadCount: newHotRes.count ?? 0,
      staleDealCount: staleRes.count ?? 0,
      staleDealTitle: staleDealRes.data?.[0]?.title ?? null,
    };
  },
);

/**
 * Dynamic suggestion chips for the Urbis panel, generated from this
 * workspace's real data. Empty workspaces get setup chips; no workspace
 * selected gets none.
 */
export async function urbisChips(): Promise<UrbisChip[]> {
  const org = await getOrgContext();
  if (!org) return [];
  try {
    return buildUrbisChips(await fetchUrbisContext(org.orgId, org.orgName));
  } catch {
    return buildUrbisChips({ orgName: org.orgName });
  }
}

/**
 * Proactive "Urbis noticed" suggestions: only real signals, named where
 * possible, nothing for a quiet/empty workspace.
 */
export async function urbisSuggestions(): Promise<{ label: string; prompt: string }[]> {
  const org = await getOrgContext();
  if (!org) return [];
  let ctx: UrbisSignalContext;
  try {
    ctx = await fetchUrbisContext(org.orgId, org.orgName);
  } catch {
    return [];
  }
  const out: { label: string; prompt: string }[] = [];
  const seen = new Set<string>();
  const push = (label: string, prompt: string) => {
    if (!seen.has(prompt.toLowerCase())) {
      seen.add(prompt.toLowerCase());
      out.push({ label, prompt });
    }
  };
  const overdue = ctx.overdueInvoiceCount ?? 0;
  if (overdue) push(`${overdue} overdue invoice(s) — review collections`, "Show overdue invoices");
  if (ctx.newHotLeadCount) push(`${ctx.newHotLeadCount} new hot lead(s) waiting`, "How many hot leads?");
  else if (ctx.hotLeadCount) push(`${ctx.hotLeadCount} hot lead(s) to follow up`, "How many hot leads?");
  if (ctx.staleDealCount) {
    push(
      ctx.staleDealTitle
        ? `${ctx.staleDealCount} deal(s) untouched 14+ days — oldest: ${ctx.staleDealTitle}`
        : `${ctx.staleDealCount} deal(s) untouched 14+ days`,
      ctx.staleDealTitle ? `Show deal ${ctx.staleDealTitle}` : "Show deals summary",
    );
  }
  // Named next actions from the same chip builder (deal move/show,
  // recent-lead follow-up) so the two surfaces never disagree.
  for (const chip of buildUrbisChips(ctx)) {
    if (/^(Move deal|Show deal|Remind me to call)/.test(chip.prompt)) {
      push(chip.label, chip.prompt);
    }
  }
  return out.slice(0, 6);
}
