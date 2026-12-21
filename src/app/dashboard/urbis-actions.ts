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
import { isValidEmail } from "@/lib/security";
import { titleValidationError } from "@/lib/title-validation";
import type { ParsedAction } from "@/lib/urbis/parser";
import { routePrompt, destinationFor, destinationLabel } from "@/lib/urbis/route";
import type { UrbisEntity } from "@/lib/urbis/parser";
import { buildUrbisChips, type UrbisChip, type UrbisChipContext } from "@/lib/urbis/suggestions";
import { cache } from "react";
import * as generate from "@/lib/urbis/generate";
import { generateGuidedPage, inferModuleFields, inferWorkflow, type GuidedAnswers } from "@/lib/urbis/generate";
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
  awaiting: "name" | "amount" | "target" | "choice";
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
  workflow?: { trigger: string; actions: Record<string, unknown>[] };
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
};
/** Distinguishing detail shown in the duplicate picker, per entity. */
const DETAIL_COLS: Record<string, string[]> = {
  lead: ["last_name", "phone", "company", "status", "created_at"],
  contact: ["last_name", "phone", "email", "created_at"],
  account: ["phone", "billing_city", "created_at"],
  deal: ["stage", "amount_paise", "expected_close_date", "created_at"],
  task: ["status", "priority", "due_at", "created_at"],
  invoice: ["number", "total_paise", "status", "due_date"],
  ticket: ["status", "priority", "created_at"],
  product: ["price_paise", "created_at"],
  employee: ["phone", "department", "status", "created_at"],
  appointment: ["phone", "starts_at", "created_at"],
  campaign: ["status", "created_at"],
  project: ["status", "due_date", "created_at"],
  quote: ["status", "valid_until", "created_at"],
  expense: ["category", "amount_paise", "spent_on"],
  order: ["status", "total_paise", "created_at"],
  supplier: ["phone", "email", "created_at"],
  sequence: ["status", "created_at"],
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
}
function formDraftFor(prompt: string): FormDraftLike | null {
  const fn = (generate as Record<string, unknown>).generateFormDraft;
  if (typeof fn !== "function") return null;
  try { return (fn as (p: string) => FormDraftLike)(prompt) ?? null; }
  catch { return null; }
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
    // "500" / "₹500" / "500 rupees" completes the expense; anything
    // else re-clarifies with the same pending intent (not a loop —
    // the amount genuinely was not given).
    const amount = answer.replace(/,/g, "").match(/\d+(?:\.\d+)?/)?.[0];
    return { prompt: amount
      ? `${pending.prompt} ${amount}`
      : `${pending.prompt} ${answer}` };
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
    options.length > 0 ? "choice"
    : parsed.entity === "expense" && parsed.fields.name ? "amount"
    : parsed.entity ? "name" : "choice";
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
  // App-access permission at preview AND execute (execute rechecks
  // below — a confirm card must never be a way around a custom
  // role, e.g. Books=none creating/marking-paid an invoice).
  if (parsed.entity &&
      ["create", "update", "delete", "generate"].includes(parsed.kind)) {
    const denied = entityPermissionError(org, parsed.entity, "edit");
    if (denied) return { parsed, error: denied };
  }
  if (parsed.entity &&
      ["report", "search"].includes(parsed.kind)) {
    const denied = entityPermissionError(org, parsed.entity, "view");
    if (denied) return { parsed, answer: denied };
  }
  // Never offer a workflow whose trigger nothing emits.
  if (parsed.kind === "generate" && parsed.entity === "workflow") {
    const dead = deadWorkflowTriggerError(inferWorkflow(prompt).trigger);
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
    const financeAsk = /overdue|outstanding|pending.*invoice|invoice|deal|pipeline|sales|revenue|expense|quote|quotation|order/i
      .test(parsed.prompt);
    if (financeAsk && !canManage(org.role))
      return { parsed, answer: "Invoice and pipeline figures are restricted to managers and above — your role cannot see them. Ask a manager, or open Books/Deals if you have access." };
    const answer = await answerQuery(org.orgId, parsed);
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
      const direction = Object.entries(guided)
        .filter(([k, v]) => k !== "seed" && v != null && String(v).trim())
        .map(([k, v]) => `${k}: ${String(v).replace(/_/g, " ")}`);
      plan = [
        `Create page "${name}" (draft, not published)`,
        `Sections: ${sections.join(", ")}`,
        `Theme: ${draft.theme}${draft.design ? " with generated design" : ""}`,
        ...(direction.length ? [`Your direction — ${direction.join(" · ")}`] : []),
        `Photos searched live for "${draft.meta.imageQuery}" (CC-licensed, credited in footer)`,
        "Confirm builds exactly this previewed draft — you review in the Pages builder, then publish",
      ];
    } else if (parsed.entity === "form") {
      const draft = formDraftFor(prompt);
      if (draft?.name && !parsed.fields.name) { name = draft.name; parsed.fields.name = name; }
      const aiDraft = buildAiFormDraft(prompt);
      pinned = {
        formDraft: aiDraft as unknown as Record<string, unknown>,
        formSlug: `${slugify(name)}-${Math.random().toString(36).slice(2, 6)}`,
      };
      plan = [
        `Create form DRAFT "${name}"${draft?.purpose ? ` — ${draft.purpose}` : ""} (not published)`,
        ...(aiDraft.headline ? [`Headline: ${aiDraft.headline}`] : []),
        `Fields: ${aiDraft.fields.map((f) => f.label).join(", ")}`,
        ...aiDraft.assumptions.slice(1),
        ...mappingSummary(aiDraft.fields, aiDraft.settings.crmMapping),
        "Confirm builds exactly this previewed draft — you preview in the Forms builder, then Approve & publish to go live",
      ];
    } else if (parsed.entity === "module") {
      const fields = inferModuleFields(prompt);
      pinned = { moduleFields: fields as unknown as Record<string, unknown>[] };
      plan = [`Create custom module draft "${name}"`, `Fields: ${fields.map((f) => f.label).join(", ")}`, "Opens in Custom modules with its build project — publish when ready"];
    } else {
      const w = inferWorkflow(prompt);
      pinned = { workflow: w as { trigger: string; actions: Record<string, unknown>[] } };
      plan = [`Create workflow on "${w.trigger}"`, `Actions: ${w.actions.map((a) => String(a.type).replace(/_/g, " ")).join(", ")}`, "Opens in the Automation builder"];
    }
    plan.push(`Confirm opens it directly in ${destinationLabel(parsed.entity)}`);
    return { parsed, plan, pinned };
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
        return { r, full, score: Math.min(matchScore(full, q), matchScore(String(r[meta.nameCol] ?? ""), q)) };
      })
      .filter((x) => x.score < 9)
      .sort((a, b) => a.score - b.score)
      .slice(0, 8);
    const matches = rows.map(({ r, full }) => ({
      id: String(r.id), label: full || "Record", detail: detailText(entity, r),
      href: destinationFor(entity as UrbisEntity, String(r.id), { name: full }),
    }));
    if (!matches.length) return { parsed, matches, error: `I could not find a ${entity} matching "${q}". Check the name and try again.` };
    const warning = matches.length > 1
      ? `${matches.length} ${entity}s look like "${q}" — pick the exact one below. I will not ${parsed.kind} anything until you choose.`
      : undefined;
    return { parsed, matches, warning };
  }
  // Duplicate-create guard: warn (still confirmable) if same phone/name exists.
  if (parsed.kind === "create" && parsed.entity && ["lead", "contact"].includes(parsed.entity)) {
    const meta = TABLES[parsed.entity];
    const phone = parsed.fields.phone ? String(parsed.fields.phone) : null;
    const name = String(parsed.fields.name ?? "").split(/\s+/)[0];
    let query = supabase.from(meta.table).select(`id, ${meta.nameCol}, last_name, phone, created_at`)
      .eq("org_id", org.orgId).limit(5);
    query = phone ? query.eq("phone", phone) : query.ilike(meta.nameCol, name);
    const { data } = await query;
    const dupes = (data ?? []) as unknown as Record<string, unknown>[];
    if (dupes.length) {
      const who = dupes.map((r) => `${r[meta.nameCol]}${r.last_name && r.last_name !== "-" ? " " + r.last_name : ""}${r.phone ? " · " + r.phone : ""}`).join("; ");
      return { parsed, plan: [`Confirm creates it and opens it in ${destinationLabel(parsed.entity)}`], warning: `Possible duplicate: ${dupes.length} existing ${parsed.entity}(s) match (${who}). Confirm only if this is a different person.` };
    }
  }
  if ((parsed.kind === "create" || parsed.kind === "update" || parsed.kind === "delete") && parsed.entity)
    return { parsed, plan: [parsed.kind === "delete"
      ? `Confirm deletes it and opens ${destinationLabel(parsed.entity)}`
      : `Confirm ${parsed.kind === "create" ? "creates it and opens" : "saves and opens"} it in ${destinationLabel(parsed.entity)}`] };
  return { parsed };
}

async function answerQuery(orgId: string, parsed: ParsedAction) {
  const supabase = await createClient();
  const t = parsed.prompt.toLowerCase();
  const links: { label: string; href: string }[] = [];
  if (/overdue|outstanding|pending.*invoice|invoice/.test(t)) {
    const { data } = await supabase.from("invoices")
      .select("id, number, customer_name, total_paise, amount_paid_paise, due_date, status")
      .eq("org_id", orgId).in("status", ["sent", "partially_paid", "overdue"]).limit(200);
    const rows = data ?? [];
    const owed = rows.reduce((s, r) => s + Math.max(0, r.total_paise - (r.amount_paid_paise ?? 0)), 0);
    rows.slice(0, 5).forEach((r) => links.push({ label: `${r.number} · ${r.customer_name}`, href: destinationFor("invoice", r.id) }));
    return { answer: `${rows.length} open invoice(s), ₹${Math.round(owed / 100).toLocaleString("en-IN")} outstanding.`, answerLinks: links };
  }
  if (/hot lead|lead/.test(t)) {
    const { count } = await supabase.from("leads").select("id", { count: "exact", head: true })
      .eq("org_id", orgId).eq("rating", "hot").neq("status", "converted");
    const { count: total } = await supabase.from("leads").select("id", { count: "exact", head: true }).eq("org_id", orgId);
    return { answer: `${count ?? 0} hot lead(s) out of ${total ?? 0} total.`, answerLinks: [{ label: "Open Leads", href: "/dashboard/leads" }] };
  }
  if (/deal|pipeline|sales|revenue/.test(t)) {
    const { data } = await supabase.from("deals").select("id, title, stage, amount_paise")
      .eq("org_id", orgId).order("amount_paise", { ascending: false }).limit(100);
    const rows = data ?? [];
    const open = rows.filter((r) => !/closed/i.test(r.stage));
    const value = open.reduce((s, r) => s + r.amount_paise, 0);
    open.slice(0, 5).forEach((r) => links.push({ label: `${r.title} · ${r.stage}`, href: `/dashboard/deals/${r.id}` }));
    return { answer: `${open.length} open deal(s) worth ₹${Math.round(value / 100).toLocaleString("en-IN")}.`, answerLinks: links };
  }
  if (/task/.test(t)) {
    const { count } = await supabase.from("tasks").select("id", { count: "exact", head: true })
      .eq("org_id", orgId).in("status", ["open", "in_progress"]);
    return { answer: `${count ?? 0} open task(s).`, answerLinks: [{ label: "Open Tasks", href: "/dashboard/tasks" }] };
  }
  if (/ticket|case|complaint/.test(t)) {
    const { count } = await supabase.from("cases").select("id", { count: "exact", head: true })
      .eq("org_id", orgId).neq("status", "closed");
    return { answer: `${count ?? 0} open ticket(s).`, answerLinks: [{ label: "Open Desk", href: "/dashboard/cases" }] };
  }
  // Entity search/report for every other app (campaign, project,
  // quote, expense, order, supplier, sequence, product, employee,
  // appointment, contact, account…): real rows, each linking
  // straight to that record in its own app.
  if (parsed.entity && TABLES[parsed.entity]) {
    const entity = parsed.entity;
    const meta = TABLES[entity];
    const cols = ["id", meta.nameCol, ...(DETAIL_COLS[entity] ?? [])].join(", ");
    const { data } = await supabase.from(meta.table).select(cols)
      .eq("org_id", orgId).order("created_at", { ascending: false }).limit(200)
      .then((r) => r, () => ({ data: null }));
    const rows = ((data ?? []) as unknown as Record<string, unknown>[]);
    const q = (parsed.targetQuery ?? "").replace(/[,()]/g, " ").trim().toLowerCase();
    const generic = !q || /^(show|list|find|search|how many|total|all|my|the|open|pending)/.test(q)
      || q.split(/\s+/).every((w) => ["show","list","find","search","how","many","total","all","my","the","open","pending",entity,entity+"s"].includes(w));
    const matched = generic ? rows : rows.filter((r) =>
      String(r[meta.nameCol] ?? "").toLowerCase().includes(q.split(/\s+/).slice(-1)[0]));
    const shown = matched.slice(0, 8);
    shown.forEach((r) => links.push({
      label: `${String(r[meta.nameCol] ?? entity)}${detailText(entity, r) ? " · " + detailText(entity, r) : ""}`,
      href: destinationFor(entity, String(r.id), { name: String(r[meta.nameCol] ?? "") }),
    }));
    links.push({ label: `Open ${destinationLabel(entity)}`, href: meta.href });
    return {
      answer: matched.length
        ? `${matched.length} ${entity}(s) in ${destinationLabel(entity)}${matched.length > shown.length ? ` (showing ${shown.length})` : ""}:`
        : `No ${entity}s matching that in this workspace yet.`,
      answerLinks: links,
    };
  }
  // Generic search across the main record types.
  const q = (parsed.targetQuery ?? parsed.prompt).replace(/[,()]/g, " ").trim().split(/\s+/).slice(-2).join(" ");
  for (const e of ["lead", "deal", "contact", "account", "ticket", "campaign", "project", "product", "supplier"]) {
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
  const supabase = await createClient();
  // Same universal routing as preview — confirm executes what was shown,
  // whatever surface the prompt was typed on.
  const routed = routePrompt(prompt).parsed;
  for (const [k, v] of Object.entries(edited)) if (v.trim()) routed.fields[k] = isNaN(Number(v)) || k === "phone" ? v.trim() : Number(v);
  let parsed = resolveGenerate(routed, org.orgName);
  const f = parsed.fields;
  const name = String(f.name ?? "").trim();
  // A bare "create page" clarify confirmed with a real edited name
  // is a generate; without one it stays a clarify and fails below
  // rather than silently taking the workspace name.
  if (parsed.kind === "clarify" && (parsed.entity === "page" || parsed.entity === "form") &&
      name && !titleValidationError(name,
        parsed.entity === "page" ? "page title" : "form name")) {
    parsed = { ...parsed, kind: "generate", clarify: undefined,
      summary: `Generate ${parsed.entity}: ${name}` };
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
    const denied = entityPermissionError(org, parsed.entity, "edit");
    if (denied) return fail(denied);
  }
  if (parsed.kind === "generate" && parsed.entity === "workflow") {
    const dead = deadWorkflowTriggerError(
      pinned?.workflow?.trigger ?? inferWorkflow(prompt).trigger);
    if (dead) return fail(dead);
  }
  if (parsed.kind === "create" && parsed.entity === "task" && !name)
    return fail("Tell me what the task is first — nothing was created.");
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
          { onConflict: "org_id,pattern_key" });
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
    artifact: { pageId?: string; ref?: Record<string, unknown> },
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
        plan: { state: "built", schema_version: "1.0", steps: [] },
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
      const { error } = await supabase.from(meta.table).delete().eq("id", targetId).eq("org_id", org.orgId);
      if (error) return fail(error.message);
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
      if (parsed.entity === "deal" && f.stage) { patch.stage = f.stage; }
      if (f.amount && ["deal", "product"].includes(parsed.entity)) {
        const amount = Number(f.amount);
        if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000)
          return fail("That amount does not look right — nothing was changed.");
        if (parsed.entity === "deal") patch.amount_paise = Math.round(amount * 100);
        else patch.price_paise = Math.round(amount * 100);
      }
      if (f.phone && ["lead", "contact", "account", "employee"].includes(parsed.entity)) {
        if (String(f.phone).replace(/\D/g, "").length < 7)
          return fail("That phone number does not look right — nothing was changed.");
        patch.phone = String(f.phone).slice(0, 20);
      }
      if (f.email && ["lead", "contact", "employee"].includes(parsed.entity)) {
        if (!isValidEmail(String(f.email)))
          return fail("That email address does not look right — nothing was changed.");
        patch.email = String(f.email).trim().toLowerCase();
      }
      if (parsed.entity === "task" && /complete|finish|done|close/i.test(prompt)) patch.status = "done";
      // Mark-paid is not a bare status flip: it records the payment
      // for the remaining balance and emits the Books events, like
      // recordInvoicePayment in Books. Handled after patch checks.
      const markPaid = parsed.entity === "invoice" && /paid/i.test(prompt);
      if (parsed.entity === "ticket" && /close|resolve/i.test(prompt)) patch.status = "resolved";
      if (f.priority && ["task", "ticket"].includes(parsed.entity)) patch.priority = f.priority;
      if (f.date && parsed.entity === "task") patch.due_at = `${f.date}T10:00:00+05:30`;
      if (f.date && parsed.entity === "deal") patch.expected_close_date = f.date;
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
        const { error } = await supabase.from("invoices").update(plan.patch)
          .eq("id", targetId).eq("org_id", org.orgId);
        if (error) return fail(error.message);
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
      if (!Object.keys(patch).length) return fail("I could not tell what to change. Try: move <deal> to Proposal, or mark <task> complete.");
      const { error } = await supabase.from(meta.table).update(patch).eq("id", targetId).eq("org_id", org.orgId);
      if (error) return fail(error.message);
      for (const event of updateEvents({
        orgId: org.orgId, actorId: org.userId, entity: parsed.entity,
        id: targetId, before: before as Record<string, unknown>, patch,
      })) await emitSafe(supabase, event);
      const prior: Record<string, unknown> = {};
      for (const k of Object.keys(patch)) prior[k] = (before as Record<string, unknown> | null)?.[k] ?? null;
      return done(`Updated ${parsed.entity}.`, destinationFor(parsed.entity, targetId, { name }),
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
            pinned?.guided ?? guided ?? {}, context,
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
        const rawDraft = formDraftFor(prompt);
        const enriched = rawDraft && rawDraft.theme && typeof rawDraft.theme === "object"
          ? await enrichFormDraftImage(rawDraft as never).catch(() => rawDraft)
          : rawDraft;
        // Exactly the previewed draft when pinned (fields, headline,
        // settings, slug); regeneration only for unpinned callers.
        let aiDraft: ReturnType<typeof buildAiFormDraft>;
        if (pinned?.formDraft) {
          const pinnedDraft = pinnedFormDraft(pinned);
          if (!pinnedDraft)
            return fail("That preview could not be verified, so nothing was created — ask again and confirm the fresh preview.");
          aiDraft = pinnedDraft as unknown as ReturnType<typeof buildAiFormDraft>;
        } else {
          aiDraft = buildAiFormDraft(prompt);
        }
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
        const dest = destinationFor("form", inserted.data.id);
        return done(
          `Form draft "${formName}" created with ${aiDraft.fields.length} fields — review the preview and Publish to go live. It is not public yet.`,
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
          : inferModuleFields(prompt);
        let inserted = await supabase.from("custom_modules").insert({
          org_id: org.orgId, name: name || "Tracker", slug: slugify(name || "tracker"),
          fields, draft_fields: fields, status: "draft",
        }).select("id").single();
        if (inserted.error && /status|draft_|schema cache|column/i.test(inserted.error.message)) {
          inserted = await supabase.from("custom_modules").insert({
            org_id: org.orgId, name: name || "Tracker", slug: slugify(name || "tracker"), fields,
          }).select("id").single();
          if (inserted.error) return fail(inserted.error.message);
          const dest = destinationFor("module", inserted.data.id, { slug: canManage(org.role) ? slugify(name || "tracker") : null });
          return done(`Module "${name}" created.`,
            dest,
            { type: "delete", table: "custom_modules", id: inserted.data.id },
            await buildProjectLink("custom_app", { ref: { module_id: inserted.data.id, module_slug: slugify(name || "tracker") } }, dest));
        }
        if (inserted.error) return fail(inserted.error.message);
        const dest = destinationFor("module", inserted.data.id, { slug: canManage(org.role) ? slugify(name || "tracker") : null });
        return done(
          `Module draft "${name}" created — it is NOT live yet. Review it in Custom modules and Publish, or build the full app as an Urbis AI build project.`,
          dest,
          { type: "delete", table: "custom_modules", id: inserted.data.id },
          await buildProjectLink("custom_app", { ref: { module_id: inserted.data.id, module_slug: slugify(name || "tracker") } }, dest));
      }
      if (parsed.entity === "workflow") {
        const w = pinned?.workflow?.trigger &&
            Array.isArray(pinned.workflow.actions) &&
            pinned.workflow.actions.length <= 20
          ? pinned.workflow
          : inferWorkflow(prompt);
        const { data, error } = await supabase.from("workflows").insert({
          org_id: org.orgId, name: `Urbis: ${prompt.slice(0, 60)}`, trigger_event: w.trigger, actions: w.actions,
        }).select("id").single();
        if (error) return fail(error.message);
        const dest = destinationFor("workflow", data.id);
        return done("Workflow created — review it in the Automation builder.",
          dest,
          { type: "delete", table: "workflows", id: data.id },
          await buildProjectLink("workflow", { ref: { workflow_id: data.id } }, dest));
      }
    }
    if (parsed.kind === "create" && parsed.entity) {
      const amountPaise = f.amount ? Number(f.amount) * 100 : 0;
      switch (parsed.entity) {
        case "lead": {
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
          const { data, error } = await supabase.from("tasks").insert({
            org_id: org.orgId, owner_id: org.userId, title: title.slice(0, 200),
            priority: (f.priority as string) ?? "medium",
            due_at: f.date ? `${f.date}T10:00:00+05:30` : null,
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Task "${title}" created.`, destinationFor("task", data.id), { type: "delete", table: "tasks", id: data.id });
        }
        case "invoice": {
          const gst = Number(f.gst ?? 18);
          const subtotal = amountPaise;
          const tax = Math.round(subtotal * gst / 100);
          const number = `INV-${Date.now().toString().slice(-6)}`;
          const { data, error } = await supabase.from("invoices").insert({
            org_id: org.orgId, owner_id: org.userId, number, customer_name: name,
            customer_email: f.email ?? null, status: "draft", subtotal_paise: subtotal,
            tax_percent: gst, tax_paise: tax, total_paise: subtotal + tax,
            due_date: f.date ?? null,
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Draft invoice ${number} for ${name}: ₹${Math.round((subtotal + tax) / 100).toLocaleString("en-IN")} incl. ${gst}% GST. Review in Books before sending.`,
            destinationFor("invoice", data.id), { type: "delete", table: "invoices", id: data.id });
        }
        case "ticket": {
          const { data, error } = await supabase.from("cases").insert({
            org_id: org.orgId, owner_id: org.userId, subject: name,
            priority: (f.priority as string) ?? "medium",
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Ticket "${name}" created.`, destinationFor("ticket", data.id), { type: "delete", table: "cases", id: data.id });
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
            starts_at: f.date ? `${f.date}T10:00:00+05:30` : new Date(Date.now() + 86400000).toISOString(),
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Appointment for ${name} booked.`, destinationFor("appointment", data.id), { type: "delete", table: "appointments", id: data.id });
        }
        case "campaign": {
          const type = /whatsapp/i.test(prompt) ? "whatsapp"
            : /social|instagram|facebook/i.test(prompt) ? "social"
            : /event/i.test(prompt) ? "event" : "email";
          const { data, error } = await supabase.from("campaigns").insert({
            org_id: org.orgId, name, type, status: "planned",
            budget_paise: amountPaise, start_date: f.date ?? null,
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Campaign "${name}" created (planned, not sent).`, destinationFor("campaign", data.id),
            { type: "delete", table: "campaigns", id: data.id });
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
          return done(`Sequence "${name}" created (paused) — add its steps in Sequences before activating.`,
            destinationFor("sequence", data.id),
            { type: "delete", table: "sequences", id: data.id });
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
  const supabase = await createClient();
  const { data: action } = await supabase.from("ai_actions").select("*")
    .eq("id", actionId).eq("org_id", org.orgId).maybeSingle();
  if (!action?.undo_payload) return { ok: false, message: "Nothing to undo (or migration not applied)." };
  const undo = action.undo_payload as Record<string, unknown>;
  // Phase 7: undo may only touch the tables Urbis itself writes, and
  // a restored row is forced into THIS workspace — a crafted
  // undo_payload can never aim at another table or tenant.
  const UNDO_TABLES = new Set([...Object.values(TABLES).map((t) => t.table), "pages", "web_forms", "custom_modules", "workflows"]);
  if (!UNDO_TABLES.has(String(undo.table)))
    return { ok: false, message: "This action cannot be undone automatically." };
  let error: { message: string } | null = null;
  if (undo.type === "delete") ({ error } = await supabase.from(String(undo.table)).delete().eq("id", String(undo.id)).eq("org_id", org.orgId));
  else if (undo.type === "update") {
    const prior = { ...(undo.prior as Record<string, unknown>) };
    delete prior.org_id; delete prior.id;
    ({ error } = await supabase.from(String(undo.table)).update(prior).eq("id", String(undo.id)).eq("org_id", org.orgId));
    // Mark-paid undo also removes the payment row it recorded.
    if (!error && undo.paymentId)
      await supabase.from("invoice_payments").delete()
        .eq("id", String(undo.paymentId)).eq("org_id", org.orgId)
        .then(() => undefined, () => undefined);
  }
  else if (undo.type === "restore") ({ error } = await supabase.from(String(undo.table)).insert({ ...(undo.row as Record<string, unknown>), org_id: org.orgId }));
  else return { ok: false, message: "This action cannot be undone automatically." };
  if (error) return { ok: false, message: error.message };
  await supabase.from("ai_actions").update({ status: "undone" }).eq("id", actionId).eq("org_id", org.orgId);
  return { ok: true, message: "Undone." };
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
