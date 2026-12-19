"use server";

/**
 * Urbis AI execution layer. Preview never writes (except the proposed
 * log row, best-effort); execute only runs after the user's Confirm tap,
 * re-parses server-side, checks role permissions, and records undo data.
 */
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canDelete } from "@/lib/org";
import type { ParsedAction } from "@/lib/urbis/parser";
import { routePrompt } from "@/lib/urbis/route";
import { buildUrbisChips, type UrbisChip, type UrbisChipContext } from "@/lib/urbis/suggestions";
import { cache } from "react";
import * as generate from "@/lib/urbis/generate";
import { generateGuidedPage, inferFormFields, inferModuleFields, inferWorkflow, type GuidedAnswers } from "@/lib/urbis/generate";
import { workspacePageContext, insertPageDraft } from "@/app/dashboard/pages/actions";
import { ensureDefaultPipeline } from "@/lib/pipeline-heal";
import { enrichPageDraftImages, enrichFormDraftImage } from "@/lib/urbis/images";

export interface UrbisPreview {
  parsed: ParsedAction;
  matches?: { id: string; label: string; detail?: string; href: string }[];
  warning?: string;
  answer?: string;
  answerLinks?: { label: string; href: string }[];
  plan?: string[];
  error?: string;
}
export interface UrbisResult { ok: boolean; message: string; href?: string; actionId?: string }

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
  if (r.price_paise != null) bits.push(money(r.price_paise)!);
  if (r.number) bits.push(String(r.number));
  if (r.status) bits.push(String(r.status).replace(/_/g, " "));
  if (r.priority) bits.push(`${r.priority} priority`);
  const when = day(r.expected_close_date ?? r.due_date ?? r.due_at ?? r.starts_at);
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
/** Builder/public form render by field.id; older inference used key. */
function normalizeFormFields(fields: Record<string, unknown>[]): Record<string, unknown>[] {
  return fields.map((f, i) => ({
    ...f,
    id: String(f.id ?? f.key ?? slugify(String(f.label ?? `field-${i + 1}`))),
  }));
}
/**
 * A page/form prompt whose only gap is the name is not a clarify: the
 * workspace name (page) or the generated draft name (form) fills it, and
 * the confirm card shows it as an editable field. Clarify only when the
 * name is truly unknowable.
 */
function resolveGenerate(parsed: ParsedAction, orgName: string): ParsedAction {
  if (parsed.kind !== "clarify") return parsed;
  if (parsed.entity === "page") {
    const name = String(parsed.fields.name ?? "").trim() || orgName;
    return { ...parsed, kind: "generate", clarify: undefined,
      fields: { ...parsed.fields, name }, summary: `Generate page: ${name}` };
  }
  if (parsed.entity === "form") {
    const name = String(parsed.fields.name ?? "").trim() || formDraftFor(parsed.prompt)?.name?.trim();
    if (name) return { ...parsed, kind: "generate", clarify: undefined,
      fields: { ...parsed.fields, name }, summary: `Generate form: ${name}` };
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

export async function previewUrbis(prompt: string): Promise<UrbisPreview> {
  const org = await getOrgContext();
  // Universal routing: intent from the prompt only, never the surface
  // the user typed on (Pages/Forms/Desk/floating all behave the same).
  if (!org) return { parsed: routePrompt(prompt).parsed, error: "No workspace selected." };
  const supabase = await createClient();
  const parsed = resolveGenerate(routePrompt(prompt).parsed, org.orgName);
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
    const answer = await answerQuery(org.orgId, parsed);
    await logAction(org.orgId, org.userId, parsed, "done", { answer: answer.answer });
    return { parsed, ...answer };
  }
  if (parsed.kind === "generate" && parsed.entity) {
    // Plan text reflects the ACTUAL generated draft (sections/fields),
    // never a hardcoded list.
    let name = String(parsed.fields.name ?? org.orgName);
    let plan: string[];
    if (parsed.entity === "page") {
      const context = await workspacePageContext().catch(() => ({ orgName: org.orgName }));
      const draft = generateGuidedPage(prompt, name, {}, context) as
        ReturnType<typeof generateGuidedPage> & { design?: unknown; meta?: unknown };
      const sections = [...new Set(draft.blocks.map((b) =>
        b.type.charAt(0).toUpperCase() + b.type.slice(1)))];
      plan = [
        `Create page "${name}" (draft, not published)`,
        `Sections: ${sections.join(", ")}`,
        `Theme: ${draft.theme}${draft.design ? " with generated design" : ""}`,
        `Photos searched live for "${draft.meta.imageQuery}" (CC-licensed, credited in footer)`,
        "You review in the Pages builder, then publish",
      ];
    } else if (parsed.entity === "form") {
      const draft = formDraftFor(prompt);
      if (draft?.name && !parsed.fields.name) { name = draft.name; parsed.fields.name = name; }
      const fields = (draft?.fields?.length ? draft.fields : inferFormFields(prompt)) as Record<string, unknown>[];
      plan = [
        `Create form "${name}"${draft?.purpose ? ` — ${draft.purpose}` : ""}`,
        ...(draft?.headline ? [`Headline: ${draft.headline}`] : []),
        `Fields: ${fields.map((f) => String(f.label ?? f.key ?? f.id ?? "field")).join(", ")}`,
        draft?.successMessage
          ? `On submit: “${draft.successMessage}” — submissions become CRM leads`
          : "Submissions become CRM leads",
      ];
    } else if (parsed.entity === "module") {
      plan = [`Create custom module "${name}"`, `Fields: ${inferModuleFields(prompt).map((f) => f.label).join(", ")}`, "Appears under Custom modules"];
    } else {
      const w = inferWorkflow(prompt);
      plan = [`Create workflow on "${w.trigger}"`, `Actions: ${w.actions.map((a) => String(a.type).replace(/_/g, " ")).join(", ")}`, "Manage it in Automation"];
    }
    return { parsed, plan };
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
      href: entity === "deal" ? `/dashboard/deals/${r.id}` : meta.href,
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
      return { parsed, warning: `Possible duplicate: ${dupes.length} existing ${parsed.entity}(s) match (${who}). Confirm only if this is a different person.` };
    }
  }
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
    rows.slice(0, 5).forEach((r) => links.push({ label: `${r.number} · ${r.customer_name}`, href: "/dashboard/books" }));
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
  // Generic search across leads/deals/contacts.
  const q = (parsed.targetQuery ?? parsed.prompt).replace(/[,()]/g, " ").trim().split(/\s+/).slice(-2).join(" ");
  for (const e of ["lead", "deal", "contact", "account"]) {
    const meta = TABLES[e];
    const { data } = await supabase.from(meta.table).select(`id, ${meta.nameCol}`)
      .eq("org_id", orgId).ilike(meta.nameCol, `%${q.split(/\s+/)[0]}%`).limit(3);
    ((data ?? []) as unknown as Record<string, unknown>[]).forEach((r) =>
      links.push({ label: `${e}: ${String(r[meta.nameCol])}`, href: e === "deal" ? `/dashboard/deals/${r.id}` : meta.href }));
  }
  return { answer: links.length ? `Found ${links.length} matching record(s):` : `No records matching "${q}".`, answerLinks: links };
}

export async function executeUrbis(prompt: string, edited: Record<string, string>, targetId?: string, guided?: GuidedAnswers): Promise<UrbisResult> {
  const org = await getOrgContext();
  if (!org) return { ok: false, message: "No workspace selected." };
  if (org.role === "viewer") return { ok: false, message: "Viewers cannot make changes. Ask an admin for edit access." };
  const supabase = await createClient();
  // Same universal routing as preview — confirm executes what was shown,
  // whatever surface the prompt was typed on.
  const routed = routePrompt(prompt).parsed;
  for (const [k, v] of Object.entries(edited)) if (v.trim()) routed.fields[k] = isNaN(Number(v)) || k === "phone" ? v.trim() : Number(v);
  const parsed = resolveGenerate(routed, org.orgName);
  const f = parsed.fields;
  const name = String(f.name ?? "").trim();
  const fail = async (message: string) => { await logAction(org.orgId, org.userId, parsed, "failed", { message }); return { ok: false, message }; };
  const done = async (message: string, href: string, undo: Record<string, unknown> | null) => {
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
    return { ok: true, message, href, actionId };
  };

  try {
    if (parsed.kind === "delete") {
      if (!canDelete(org.role)) return fail("Your role cannot delete records.");
      if (!parsed.entity || !TABLES[parsed.entity] || !targetId) return fail("Pick the exact record to delete first.");
      const meta = TABLES[parsed.entity];
      const { data: before } = await supabase.from(meta.table).select("*").eq("id", targetId).eq("org_id", org.orgId).maybeSingle();
      const { error } = await supabase.from(meta.table).delete().eq("id", targetId).eq("org_id", org.orgId);
      if (error) return fail(error.message);
      return done(`Deleted ${parsed.entity} "${String((before as Record<string, unknown>)?.[meta.nameCol] ?? "")}".`, meta.href,
        before ? { type: "restore", table: meta.table, row: before } : null);
    }
    if (parsed.kind === "update") {
      if (!parsed.entity || !TABLES[parsed.entity] || !targetId) return fail("Pick the exact record to update first.");
      const meta = TABLES[parsed.entity];
      const { data: before } = await supabase.from(meta.table).select("*").eq("id", targetId).eq("org_id", org.orgId).maybeSingle();
      const patch: Record<string, unknown> = {};
      if (parsed.entity === "deal" && f.stage) { patch.stage = f.stage; }
      if (f.amount && parsed.entity === "deal") patch.amount_paise = Number(f.amount) * 100;
      if (f.amount && parsed.entity === "product") patch.price_paise = Number(f.amount) * 100;
      if (f.phone && ["lead", "contact", "account", "employee"].includes(parsed.entity)) patch.phone = f.phone;
      if (f.email && ["lead", "contact", "employee"].includes(parsed.entity)) patch.email = f.email;
      if (parsed.entity === "task" && /complete|finish|done|close/i.test(prompt)) patch.status = "done";
      if (parsed.entity === "invoice" && /paid/i.test(prompt)) { patch.status = "paid"; patch.paid_at = new Date().toISOString(); }
      if (parsed.entity === "ticket" && /close|resolve/i.test(prompt)) patch.status = "resolved";
      if (f.priority && ["task", "ticket"].includes(parsed.entity)) patch.priority = f.priority;
      if (f.date && parsed.entity === "task") patch.due_at = `${f.date}T10:00:00+05:30`;
      if (f.date && parsed.entity === "deal") patch.expected_close_date = f.date;
      if (!Object.keys(patch).length) return fail("I could not tell what to change. Try: move <deal> to Proposal, or mark <task> complete.");
      const { error } = await supabase.from(meta.table).update(patch).eq("id", targetId).eq("org_id", org.orgId);
      if (error) return fail(error.message);
      const prior: Record<string, unknown> = {};
      for (const k of Object.keys(patch)) prior[k] = (before as Record<string, unknown> | null)?.[k] ?? null;
      return done(`Updated ${parsed.entity}.`, parsed.entity === "deal" ? `/dashboard/deals/${targetId}` : meta.href,
        { type: "update", table: meta.table, id: targetId, prior });
    }
    if (parsed.kind === "generate") {
      if (parsed.entity === "page") {
        const context = await workspacePageContext().catch(() => ({ orgName: org.orgName }));
        const draft = await enrichPageDraftImages(
          generateGuidedPage(prompt, name || org.orgName, guided ?? {}, context));
        const r = await insertPageDraft(org.orgId, draft, draft.title);
        if ("error" in r) return fail(r.error.includes("pages")
          ? "Pages need the Urbis migration applied first (20261218180000)." : r.error);
        return done(`Page draft "${draft.title}" created — review and publish it.`, `/dashboard/pages/${r.id}`,
          { type: "delete", table: "pages", id: r.id });
      }
      if (parsed.entity === "form") {
        // Purpose-built draft (headline/fields/theme/success) stored
        // where the schema allows, degrading column-by-column:
        // web_forms has fields+theme jsonb, success_message and
        // landing_benefits (shown under the headline); purpose rides
        // inside theme jsonb — there is no purpose column.
        const rawDraft = formDraftFor(prompt);
        const draft = rawDraft && rawDraft.theme && typeof rawDraft.theme === "object"
          ? await enrichFormDraftImage(rawDraft as never).catch(() => rawDraft)
          : rawDraft;
        const formName = name || draft?.name || "Enquiry form";
        const slug = `${slugify(formName)}-${Math.random().toString(36).slice(2, 6)}`;
        const fields = normalizeFormFields(
          (draft?.fields?.length ? draft.fields : inferFormFields(prompt)) as Record<string, unknown>[]);
        const theme: Record<string, unknown> = {
          ...(draft?.theme && typeof draft.theme === "object" ? draft.theme as Record<string, unknown>
            : draft?.theme ? { key: String(draft.theme) } : {}),
          ...(draft?.purpose ? { purpose: draft.purpose } : {}),
        };
        const attempts: Record<string, unknown>[] = [
          { org_id: org.orgId, name: formName, slug,
            headline: draft?.headline || formName, fields, theme,
            success_message: draft?.successMessage || null,
            landing_benefits: draft?.description || null },
          { org_id: org.orgId, name: formName, slug,
            headline: draft?.headline || formName, fields },
          { org_id: org.orgId, name: formName, slug, headline: formName },
        ];
        let lastError = "";
        for (const row of attempts) {
          const { data, error } = await supabase.from("web_forms").insert(row)
            .select("id").single().then((r) => r, () => ({ data: null, error: { message: "fields" } }));
          if (!error && data) return done(
            `Form "${formName}" created with ${fields.length} fields.`, "/dashboard/forms",
            { type: "delete", table: "web_forms", id: data.id });
          lastError = error?.message ?? "Could not create the form.";
          // Only missing-column errors degrade; real errors surface.
          if (!/column|schema cache|PGRST204|fields|theme|success_message|landing_benefits/i.test(lastError)) break;
        }
        return fail(lastError);
      }
      if (parsed.entity === "module") {
        const { data, error } = await supabase.from("custom_modules").insert({
          org_id: org.orgId, name: name || "Tracker", slug: slugify(name || "tracker"), fields: inferModuleFields(prompt),
        }).select("id").single();
        if (error) return fail(error.message);
        return done(`Module "${name}" created.`, "/dashboard/modules", { type: "delete", table: "custom_modules", id: data.id });
      }
      if (parsed.entity === "workflow") {
        const w = inferWorkflow(prompt);
        const { data, error } = await supabase.from("workflows").insert({
          org_id: org.orgId, name: `Urbis: ${prompt.slice(0, 60)}`, trigger_event: w.trigger, actions: w.actions,
        }).select("id").single();
        if (error) return fail(error.message);
        return done("Workflow created — review it in Automation.", "/dashboard/automation", { type: "delete", table: "workflows", id: data.id });
      }
    }
    if (parsed.kind === "create" && parsed.entity) {
      const amountPaise = f.amount ? Number(f.amount) * 100 : 0;
      switch (parsed.entity) {
        case "lead": {
          const { first, last } = splitName(name);
          const { data, error } = await supabase.from("leads").insert({
            org_id: org.orgId, owner_id: org.userId, first_name: first, last_name: last,
            phone: f.phone ?? null, email: f.email ?? null, company: f.city ? String(f.city) : null,
            source: (f.source as string) ?? "other", rating: "warm",
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Lead ${name} created.`, "/dashboard/leads", { type: "delete", table: "leads", id: data.id });
        }
        case "contact": {
          const { first, last } = splitName(name);
          const { data, error } = await supabase.from("contacts").insert({
            org_id: org.orgId, owner_id: org.userId, first_name: first, last_name: last,
            phone: f.phone ?? null, email: f.email ?? null,
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Contact ${name} created.`, "/dashboard/contacts", { type: "delete", table: "contacts", id: data.id });
        }
        case "account": {
          const { data, error } = await supabase.from("accounts").insert({
            org_id: org.orgId, owner_id: org.userId, name, phone: f.phone ?? null, billing_city: f.city ?? null,
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Account ${name} created.`, "/dashboard/accounts", { type: "delete", table: "accounts", id: data.id });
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
            return done(`Deal ${name} created.`, `/dashboard/deals/${retry.data.id}`, { type: "delete", table: "deals", id: retry.data.id });
          }
          return done(`Deal ${name} created in ${String(f.stage ?? "Qualification")}.`, `/dashboard/deals/${data.id}`, { type: "delete", table: "deals", id: data.id });
        }
        case "task": {
          const title = name || prompt.replace(/remind me to/i, "").trim();
          const { data, error } = await supabase.from("tasks").insert({
            org_id: org.orgId, owner_id: org.userId, title: title.slice(0, 200),
            priority: (f.priority as string) ?? "medium",
            due_at: f.date ? `${f.date}T10:00:00+05:30` : null,
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Task "${title}" created.`, "/dashboard/tasks", { type: "delete", table: "tasks", id: data.id });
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
            "/dashboard/books", { type: "delete", table: "invoices", id: data.id });
        }
        case "ticket": {
          const { data, error } = await supabase.from("cases").insert({
            org_id: org.orgId, owner_id: org.userId, subject: name,
            priority: (f.priority as string) ?? "medium",
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Ticket "${name}" created.`, "/dashboard/cases", { type: "delete", table: "cases", id: data.id });
        }
        case "product": {
          const { data, error } = await supabase.from("products").insert({
            org_id: org.orgId, name, price_paise: amountPaise,
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Product ${name} created.`, "/dashboard/inventory", { type: "delete", table: "products", id: data.id });
        }
        case "employee": {
          const { data, error } = await supabase.from("employees").insert({
            org_id: org.orgId, full_name: name, phone: f.phone ?? null, email: f.email ?? null,
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Employee ${name} added.`, "/dashboard/people", { type: "delete", table: "employees", id: data.id });
        }
        case "appointment": {
          const { data, error } = await supabase.from("appointments").insert({
            org_id: org.orgId, customer_name: name, phone: f.phone ?? null, email: f.email ?? null,
            starts_at: f.date ? `${f.date}T10:00:00+05:30` : new Date(Date.now() + 86400000).toISOString(),
          }).select("id").single();
          if (error) return fail(error.message);
          return done(`Appointment for ${name} booked.`, "/dashboard/calendar", { type: "delete", table: "appointments", id: data.id });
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
  let error: { message: string } | null = null;
  if (undo.type === "delete") ({ error } = await supabase.from(String(undo.table)).delete().eq("id", String(undo.id)).eq("org_id", org.orgId));
  else if (undo.type === "update") ({ error } = await supabase.from(String(undo.table)).update(undo.prior as object).eq("id", String(undo.id)).eq("org_id", org.orgId));
  else if (undo.type === "restore") ({ error } = await supabase.from(String(undo.table)).insert(undo.row as object));
  if (error) return { ok: false, message: error.message };
  await supabase.from("ai_actions").update({ status: "undone" }).eq("id", actionId);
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
