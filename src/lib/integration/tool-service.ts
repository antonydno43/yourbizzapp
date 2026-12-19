/**
 * Tool execution service (Phase 4, spec §5 + §18.11-13). Server-only.
 *
 * planTool(): permission-check → validate → preview affected records
 * (org-scoped reads) → for writes, persist an approval-bound proposal
 * (tool_runs: exact payload + SHA-256 hash + expiry + single use).
 * executeTool(): reload proposal in THIS workspace → approvalDecision
 * → permission re-check → claim (proposed→executing) → handler →
 * verify persisted row → store result → emit domain event.
 *
 * Workspace/user always come from the session context. Tool arguments
 * cannot carry identity (validators strip it), and every query is
 * .eq("org_id", ctx.orgId), so a record id from another workspace is
 * simply "not found" — prompt injection cannot cross tenants.
 */
import crypto from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { OrgContext } from "@/lib/org";
import {
  TOOLS, approvalDecision, canonicalJson, toolPermissionError,
  validateToolArgs, type ToolDef,
} from "./tools";
import { appAccess, canAccess } from "./permissions";
import {
  canModuleAccess, isLiveRecord, recordMatchesQuery,
} from "@/lib/custom-apps/plan";
import {
  createCustomRecordChecked, loadModuleBySlug, modulePermissions,
  moduleStatus, type ModuleRow,
} from "@/lib/custom-apps/service";
import { assembleCustomer360, type Customer360 } from "./customer360";
import { createInvoiceFromQuote } from "./quote-invoice";
import { emitAndProcess, emitEvent } from "./events";
import { CROSS_APP_MIGRATION_FILE, type DomainEventInput } from "./events-core";
import {
  many, one, type HandlerResult, type Query, type Row, type ToolPreview,
} from "./db-helpers";
import { inr } from "./insights";
import { logAudit } from "@/lib/audit";
import {
  PHASE6_READ_TOOLS, phase6Preview, phase6Read, runPhase6Handler,
} from "./tool-service-phase6";

export type { ToolPreview };
export type PlanResult =
  | { kind: "read"; preview: ToolPreview; result: unknown }
  | { kind: "proposal"; preview: ToolPreview; runId: string; expiresAt: string };
export interface ExecuteResult {
  ok: boolean;
  summary: string;
  links: { label: string; href: string }[];
  alreadyExecuted?: boolean;
  correlationId?: string | null;
}

const hashPayload = (payload: Record<string, unknown>) =>
  crypto.createHash("sha256").update(canonicalJson(payload)).digest("hex");

/* ---------------- Customer 360 / search (read tools) ---------------- */

export async function fetchCustomer360(
  ctx: OrgContext, client: SupabaseClient,
  kind: "lead" | "contact" | "account", id: string
): Promise<Customer360> {
  const table = kind === "lead" ? "leads" : kind === "contact" ? "contacts" : "accounts";
  const identity = await one(client, table, ctx.orgId, id);
  if (!identity) throw new Error(`${kind} not found in this workspace.`);
  const email = typeof identity.email === "string" ? identity.email : null;
  const contactId =
    kind === "contact" ? id
    : kind === "lead" ? (identity.converted_contact_id as string | null)
    : null;
  const accountId =
    kind === "account" ? id
    : kind === "contact" ? (identity.account_id as string | null)
    : (identity.converted_account_id as string | null);

  const byContactOrAccount = (q: Query): Query => {
    let query = q;
    if (contactId && accountId)
      query = query.or(`contact_id.eq.${contactId},account_id.eq.${accountId}`);
    else if (contactId) query = query.eq("contact_id", contactId);
    else if (accountId) query = query.eq("account_id", accountId);
    return query.order("created_at", { ascending: false }).limit(20);
  };
  const linked = contactId || accountId;

  const [deals, quotes, invoices, tickets, tasks, submissions, activities, notes] =
    await Promise.all([
      kind === "lead"
        ? many(client, "deals", ctx.orgId, (q) =>
            (q as never as { eq: (c: string, v: string) => { limit: (n: number) => unknown } })
              .eq("source", `lead:${id}`).limit(20))
        : linked ? many(client, "deals", ctx.orgId, byContactOrAccount) : [],
      canAccess(ctx, "quotes", "view") && linked
        ? many(client, "quotes", ctx.orgId, byContactOrAccount) : [],
      canAccess(ctx, "books", "view") && (linked || email)
        ? many(client, "invoices", ctx.orgId, (q) =>
            linked ? byContactOrAccount(q)
            : (q as never as { ilike: (c: string, v: string) => { limit: (n: number) => unknown } })
                .ilike("customer_email", email!).limit(20))
        : [],
      canAccess(ctx, "desk", "view") && (linked || email)
        ? many(client, "cases", ctx.orgId, (q) =>
            linked ? byContactOrAccount(q)
            : (q as never as { ilike: (c: string, v: string) => { limit: (n: number) => unknown } })
                .ilike("customer_email", email!).limit(20))
        : [],
      many(client, "tasks", ctx.orgId, (q) =>
        (q as never as { eq: (c: string, v: string) => { eq: (c: string, v: string) => { limit: (n: number) => unknown } } })
          .eq("related_type", kind).eq("related_id", id).limit(20)),
      canAccess(ctx, "forms", "view")
        ? many(client, "form_submissions", ctx.orgId, (q) =>
            kind === "lead"
              ? (q as never as { eq: (c: string, v: string) => { limit: (n: number) => unknown } })
                  .eq("lead_id", id).limit(20)
              : email
                ? (q as never as { ilike: (c: string, v: string) => { limit: (n: number) => unknown } })
                    .ilike("email", email).limit(20)
                : (q as never as { limit: (n: number) => unknown }).limit(0))
        : [],
      many(client, "activities", ctx.orgId, (q) =>
        (q as never as { eq: (c: string, v: string) => { eq: (c: string, v: string) => { order: (c: string, o: object) => { limit: (n: number) => unknown } } } })
          .eq("related_type", kind).eq("related_id", id)
          .order("created_at", { ascending: false }).limit(30)),
      many(client, "notes", ctx.orgId, (q) =>
        (q as never as { eq: (c: string, v: string) => { eq: (c: string, v: string) => { limit: (n: number) => unknown } } })
          .eq("related_type", kind).eq("related_id", id).limit(20)),
    ]);

  return assembleCustomer360({
    kind, identity, deals, quotes, invoices, tickets, tasks,
    submissions, activities, notes,
  });
}

async function searchCustomers(
  ctx: OrgContext, client: SupabaseClient, query: string
) {
  const q = query.replace(/[%_,()]/g, " ").trim();
  const like = `%${q}%`;
  const [leads, contacts, accounts] = await Promise.all([
    client.from("leads").select("id, first_name, last_name, company, email")
      .eq("org_id", ctx.orgId)
      .or(`first_name.ilike.${like},last_name.ilike.${like},company.ilike.${like},email.ilike.${like},phone.ilike.${like}`)
      .limit(5).then((r) => r.data ?? [], () => []),
    client.from("contacts").select("id, first_name, last_name, email")
      .eq("org_id", ctx.orgId)
      .or(`first_name.ilike.${like},last_name.ilike.${like},email.ilike.${like},phone.ilike.${like}`)
      .limit(5).then((r) => r.data ?? [], () => []),
    client.from("accounts").select("id, name")
      .eq("org_id", ctx.orgId).ilike("name", like)
      .limit(5).then((r) => r.data ?? [], () => []),
  ]);
  return [
    ...(leads as Row[]).map((l) => ({
      kind: "lead", id: l.id,
      label: `${l.first_name} ${l.last_name}${l.company ? ` · ${l.company}` : ""}`,
      href: `/dashboard/leads/${l.id}`,
    })),
    ...(contacts as Row[]).map((c) => ({
      kind: "contact", id: c.id,
      label: `${c.first_name} ${c.last_name}${c.email ? ` · ${c.email}` : ""}`,
      href: `/dashboard/contacts/${c.id}`,
    })),
    ...(accounts as Row[]).map((a) => ({
      kind: "account", id: a.id, label: String(a.name),
      href: `/dashboard/accounts/${a.id}`,
    })),
  ];
}

/** Phase 5: live records of published custom modules, permission-filtered. */
async function searchCustomRecords(
  ctx: OrgContext, client: SupabaseClient, query: string, moduleSlug?: string
) {
  const { data: modules } = await client.from("custom_modules").select("*")
    .eq("org_id", ctx.orgId)
    .then((r) => r, () => ({ data: null }));
  const visible = ((modules ?? []) as ModuleRow[]).filter((m) =>
    moduleStatus(m) === "published" &&
    (!moduleSlug || m.slug === moduleSlug) &&
    canModuleAccess({
      permissions: modulePermissions(m), role: ctx.role, action: "view",
      crmAccess: appAccess(ctx, "crm"),
    }));
  if (!visible.length) return [];
  const { data: records } = await client.from("custom_records")
    .select("id, module_id, title, values, environment, is_sample")
    .eq("org_id", ctx.orgId)
    .in("module_id", visible.map((m) => m.id))
    .order("created_at", { ascending: false }).limit(300)
    .then((r) => r, () => ({ data: null }));
  const byId = new Map(visible.map((m) => [m.id, m]));
  return ((records ?? []) as Row[])
    .filter((r) => isLiveRecord(r as never) && recordMatchesQuery(r as never, query))
    .slice(0, 10)
    .map((r) => {
      const mod = byId.get(String(r.module_id))!;
      return {
        kind: "custom_record", id: r.id,
        label: `${r.title} · ${mod.name}`,
        href: `/dashboard/modules/${mod.slug}`,
      };
    });
}

async function publishedModuleOrThrow(
  ctx: OrgContext, client: SupabaseClient, slug: string, action: "view" | "edit"
): Promise<ModuleRow> {
  const mod = await loadModuleBySlug(client, ctx.orgId, slug);
  if (!mod) throw new Error(`Custom module “${slug}” not found in this workspace.`);
  if (moduleStatus(mod) !== "published")
    throw new Error(`“${mod.name}” is still a draft — publish the app from its Urbis AI build project before Urbis can use it.`);
  if (!canModuleAccess({
    permissions: modulePermissions(mod), role: ctx.role, action,
    crmAccess: appAccess(ctx, "crm"),
  })) throw new Error(`Your role cannot ${action} ${mod.name} records.`);
  return mod;
}

/* ---------------- Preview (plan) ---------------- */

async function previewTool(
  ctx: OrgContext, client: SupabaseClient, tool: ToolDef,
  args: Record<string, unknown>
): Promise<ToolPreview> {
  switch (tool.name) {
    case "crm.customer_360": {
      const table = args.kind === "lead" ? "leads" : args.kind === "contact" ? "contacts" : "accounts";
      const row = await one(client, table, ctx.orgId, String(args.id), "id");
      if (!row) throw new Error(`${args.kind} not found in this workspace.`);
      return {
        tool: tool.name,
        summary: [`Read this ${args.kind}'s cross-app profile + timeline (no changes).`],
        affected: [],
      };
    }
    case "crm.search_customers":
      return {
        tool: tool.name,
        summary: [`Search this workspace for “${args.query}” (no changes).`],
        affected: [],
      };
    case "crm.qualify_lead": {
      const lead = await one(client, "leads", ctx.orgId, String(args.lead_id));
      if (!lead) throw new Error("Lead not found in this workspace.");
      const name = `${lead.first_name} ${lead.last_name}`.trim();
      const existing = await many(client, "deals", ctx.orgId, (q) =>
        (q as never as { eq: (c: string, v: string) => { limit: (n: number) => unknown } })
          .eq("source", `lead:${args.lead_id}`).limit(1), "id, title");
      return {
        tool: tool.name,
        summary: existing.length
          ? [`${name} already has a deal from qualification — confirming reuses it, no duplicate.`]
          : [
              `Create deal “${args.deal_title ?? `${lead.company ?? name} — New deal`}”${args.amount_paise ? ` worth ${inr(Number(args.amount_paise))}` : ""} in Qualification.`,
              `Create follow-up task “${args.task_title ?? `Follow up with ${name}`}” due in ${args.due_days ?? 2} day(s).`,
              `Mark lead ${name} as qualified. Nothing is sent to the customer.`,
            ],
        affected: [{ label: `Lead: ${name}`, href: `/dashboard/leads/${lead.id}` }],
      };
    }
    case "quotes.create_draft": {
      const deal = await one(client, "deals", ctx.orgId, String(args.deal_id));
      if (!deal) throw new Error("Deal not found in this workspace.");
      const items = args.items as { description: string; qty: number; unit_price_paise: number }[];
      const total = items.reduce((sum, i) => sum + i.qty * i.unit_price_paise, 0);
      return {
        tool: tool.name,
        summary: [
          `Create a DRAFT quote for deal “${deal.title}” with ${items.length} line(s) totalling ${inr(total)} before GST.`,
          "The quote is not sent to anyone — you review and send it yourself.",
        ],
        affected: [{ label: `Deal: ${deal.title}`, href: `/dashboard/deals/${deal.id}` }],
      };
    }
    case "quotes.mark_accepted": {
      const quote = await one(client, "quotes", ctx.orgId, String(args.quote_id));
      if (!quote) throw new Error("Quote not found in this workspace.");
      return {
        tool: tool.name,
        summary: [
          quote.status === "accepted"
            ? "This quote is already accepted — confirming changes nothing."
            : `Mark this quote accepted (currently “${quote.status}”). Only do this if the customer actually said yes.`,
        ],
        affected: [{ label: "Quote", href: `/dashboard/quotes/${quote.id}` }],
      };
    }
    case "books.invoice_draft_from_quote": {
      const quote = await one(client, "quotes", ctx.orgId, String(args.quote_id));
      if (!quote) throw new Error("Quote not found in this workspace.");
      if (quote.status !== "accepted")
        throw new Error(
          `Quote is “${quote.status}” — mark it accepted first (only when the customer said yes).`
        );
      const existing = await many(client, "invoices", ctx.orgId, (q) =>
        (q as never as { eq: (c: string, v: string) => { limit: (n: number) => unknown } })
          .eq("quote_id", String(args.quote_id)).limit(1), "id, number, status");
      return {
        tool: tool.name,
        summary: existing.length
          ? [`Invoice ${existing[0].number} already exists for this quote — confirming reuses it.`]
          : [
              "Create a Books invoice DRAFT from this accepted quote (existing discount + 18% GST logic).",
              "It stays a draft: not sent, not charged, no payment link.",
            ],
        affected: [{ label: "Quote", href: `/dashboard/quotes/${quote.id}` }],
      };
    }
    case "crm.create_task":
      return {
        tool: tool.name,
        summary: [`Create task “${args.title}”${args.due_days != null ? ` due in ${args.due_days} day(s)` : ""}.`],
        affected: [],
      };
    case "custom.search_records":
      return {
        tool: tool.name,
        summary: [`Search published custom modules for “${args.query}” (no changes; drafts and test records are excluded).`],
        affected: [],
      };
    case "custom.create_record": {
      const mod = await publishedModuleOrThrow(ctx, client, String(args.module_slug), "edit");
      const values = args.values as Record<string, string | boolean>;
      return {
        tool: tool.name,
        summary: [
          `Create ${mod.name} record “${args.title}”${Object.keys(values).length ? ` with ${Object.entries(values).map(([k, v]) => `${k}=${v}`).join(", ")}` : ""}.`,
          "Values are validated against the published fields; Automation triggers for custom_record.created will fire.",
        ],
        affected: [{ label: mod.name, href: `/dashboard/modules/${mod.slug}` }],
      };
    }
    default: {
      const preview = await phase6Preview(ctx, client, tool, args);
      if (preview) return preview;
      throw new Error(`No preview for tool ${tool.name}`);
    }
  }
}

/* ---------------- Handlers (execute) ---------------- */

async function runHandler(
  ctx: OrgContext, client: SupabaseClient, tool: ToolDef,
  args: Record<string, unknown>, correlationId: string
): Promise<HandlerResult> {
  const ev = (
    eventType: string, aggregateType: string, aggregateId: string,
    payload: Record<string, unknown>, idempotencyKey?: string
  ): DomainEventInput => ({
    orgId: ctx.orgId, eventType, aggregateType, aggregateId,
    actorId: ctx.userId, correlationId, payload, idempotencyKey,
  });

  switch (tool.name) {
    case "crm.qualify_lead": {
      const lead = await one(client, "leads", ctx.orgId, String(args.lead_id));
      if (!lead) throw new Error("Lead not found in this workspace.");
      const name = `${lead.first_name} ${lead.last_name}`.trim();
      const marker = `lead:${lead.id}`;
      let deal = (await many(client, "deals", ctx.orgId, (q) =>
        (q as never as { eq: (c: string, v: string) => { limit: (n: number) => unknown } })
          .eq("source", marker).limit(1)))[0];
      let dealCreated = false;
      if (!deal) {
        const { data, error } = await client.from("deals").insert({
          org_id: ctx.orgId, owner_id: ctx.userId,
          account_id: lead.converted_account_id ?? null,
          contact_id: lead.converted_contact_id ?? null,
          title: String(args.deal_title ?? `${lead.company ?? name} — New deal`),
          stage: "Qualification",
          amount_paise: Number(args.amount_paise ?? 0),
          source: marker,
        }).select("*").single()
          .then((r) => r, () => ({ data: null, error: { message: "deal insert failed" } }));
        if (error || !data) throw new Error(error?.message ?? "Could not create deal.");
        deal = data as Row;
        dealCreated = true;
      }
      const taskMarker = `[journey:${marker}]`;
      const existingTask = (await many(client, "tasks", ctx.orgId, (q) =>
        (q as never as { eq: (c: string, v: string) => { ilike: (c: string, v: string) => { limit: (n: number) => unknown } } })
          .eq("related_id", String(lead.id))
          .ilike("description", `%${taskMarker}%`).limit(1), "id"))[0];
      let taskId = existingTask?.id as string | undefined;
      if (!taskId) {
        const { data } = await client.from("tasks").insert({
          org_id: ctx.orgId, owner_id: ctx.userId,
          title: String(args.task_title ?? `Follow up with ${name}`),
          description: `Qualification follow-up for ${name} ${taskMarker}`,
          due_at: new Date(Date.now() + Number(args.due_days ?? 2) * 86400000).toISOString(),
          priority: "high", related_type: "lead", related_id: lead.id,
        }).select("id").single()
          .then((r) => r, () => ({ data: null }));
        taskId = (data as Row | null)?.id as string | undefined;
      }
      if (["new", "contacted"].includes(String(lead.status))) {
        await client.from("leads").update({ status: "qualified" })
          .eq("id", lead.id).eq("org_id", ctx.orgId)
          .then(() => undefined, () => undefined);
      }
      return {
        summary: dealCreated
          ? `Deal “${deal.title}” + follow-up task created; ${name} marked qualified.`
          : `Already qualified — existing deal “${deal.title}” reused, no duplicate.`,
        links: [
          { label: `Deal: ${deal.title}`, href: `/dashboard/deals/${deal.id}` },
          { label: `Lead: ${name}`, href: `/dashboard/leads/${lead.id}` },
          ...(taskId ? [{ label: "Follow-up task", href: "/dashboard/tasks" }] : []),
        ],
        verifyTable: "deals", verifyId: String(deal.id),
        events: [
          ev("deal.created", "deal", String(deal.id),
            { title: deal.title, lead_id: lead.id }, `deal-from-${marker}`),
          ev("lead.qualified", "lead", String(lead.id),
            { deal_id: deal.id }, `qualified-${marker}`),
        ],
      };
    }
    case "quotes.create_draft": {
      const deal = await one(client, "deals", ctx.orgId, String(args.deal_id));
      if (!deal) throw new Error("Deal not found in this workspace.");
      const marker = `[journey:deal:${deal.id}]`;
      let quote = (await many(client, "quotes", ctx.orgId, (q) =>
        (q as never as { eq: (c: string, v: string) => { ilike: (c: string, v: string) => { limit: (n: number) => unknown } } })
          .eq("deal_id", String(deal.id)).ilike("notes", `%${marker}%`).limit(1)))[0];
      let created = false;
      if (!quote) {
        const { data, error } = await client.from("quotes").insert({
          org_id: ctx.orgId, owner_id: ctx.userId, deal_id: deal.id,
          account_id: deal.account_id ?? null,
          contact_id: deal.contact_id ?? null,
          status: "draft",
          notes: `${args.notes ? `${args.notes} ` : ""}${marker}`,
        }).select("*").single()
          .then((r) => r, () => ({ data: null, error: { message: "quote insert failed" } }));
        if (error || !data) throw new Error(error?.message ?? "Could not create quote.");
        quote = data as Row;
        created = true;
        const items = args.items as { description: string; qty: number; unit_price_paise: number }[];
        const { error: itemError } = await client.from("quote_items").insert(
          items.map((i) => ({ quote_id: quote.id, ...i }))
        ).then((r) => r, () => ({ error: { message: "quote items failed" } }));
        if (itemError) throw new Error(itemError.message);
      }
      return {
        summary: created
          ? "Draft quote created (not sent). Review it, then send it yourself."
          : "A journey draft quote already exists for this deal — reused, no duplicate.",
        links: [
          { label: "Draft quote", href: `/dashboard/quotes/${quote.id}` },
          { label: `Deal: ${deal.title}`, href: `/dashboard/deals/${deal.id}` },
        ],
        verifyTable: "quotes", verifyId: String(quote.id),
        events: [ev("quote.created", "quote", String(quote.id),
          { deal_id: deal.id }, `quote-from-deal:${deal.id}`)],
      };
    }
    case "quotes.mark_accepted": {
      const quote = await one(client, "quotes", ctx.orgId, String(args.quote_id));
      if (!quote) throw new Error("Quote not found in this workspace.");
      if (quote.status !== "accepted") {
        const { error } = await client.from("quotes")
          .update({ status: "accepted" })
          .eq("id", quote.id).eq("org_id", ctx.orgId)
          .then((r) => r, () => ({ error: { message: "update failed" } }));
        if (error) throw new Error(error.message);
      }
      return {
        summary: "Quote marked accepted.",
        links: [{ label: "Quote", href: `/dashboard/quotes/${quote.id}` }],
        verifyTable: "quotes", verifyId: String(quote.id),
        events: [ev("quote.accepted", "quote", String(quote.id),
          { deal_id: quote.deal_id ?? null }, `quote-accepted:${quote.id}`)],
      };
    }
    case "books.invoice_draft_from_quote": {
      const result = await createInvoiceFromQuote(client, {
        orgId: ctx.orgId, userId: ctx.userId,
        quoteId: String(args.quote_id), status: "draft",
        requireAccepted: true,
      });
      return {
        summary: result.alreadyExisted
          ? `Invoice ${result.number} already exists for this quote — reused.`
          : `Books invoice draft ${result.number} created (${inr(result.totalPaise)} incl. GST). It is a draft — not sent.`,
        links: [
          { label: `Invoice ${result.number}`, href: `/dashboard/books/${result.invoiceId}` },
          { label: "Quote", href: `/dashboard/quotes/${args.quote_id}` },
        ],
        verifyTable: "invoices", verifyId: result.invoiceId,
        events: [ev("invoice.created", "invoice", result.invoiceId,
          { number: result.number, quote_id: args.quote_id, status: result.status },
          `invoice-from-quote:${args.quote_id}`)],
      };
    }
    case "crm.create_task": {
      const { data, error } = await client.from("tasks").insert({
        org_id: ctx.orgId, owner_id: ctx.userId,
        title: String(args.title),
        due_at: args.due_days != null
          ? new Date(Date.now() + Number(args.due_days) * 86400000).toISOString()
          : null,
        priority: "medium",
        related_type: (args.related_type as string) ?? null,
        related_id: (args.related_id as string) ?? null,
      }).select("id").single()
        .then((r) => r, () => ({ data: null, error: { message: "task insert failed" } }));
      if (error || !data) throw new Error(error?.message ?? "Could not create task.");
      const taskId = String((data as Row).id);
      return {
        summary: `Task “${args.title}” created.`,
        links: [{ label: "Tasks", href: "/dashboard/tasks" }],
        verifyTable: "tasks", verifyId: taskId,
        events: [ev("task.created", "task", taskId, { title: args.title })],
      };
    }
    case "custom.create_record": {
      const mod = await publishedModuleOrThrow(ctx, client, String(args.module_slug), "edit");
      const created = await createCustomRecordChecked(client, null, {
        orgId: ctx.orgId, userId: ctx.userId, role: ctx.role,
        crmAccess: appAccess(ctx, "crm"),
      }, mod, {
        title: String(args.title),
        values: args.values as Record<string, unknown>,
      });
      if (!created.ok) throw new Error(created.error);
      return {
        summary: `${mod.name} record “${args.title}” created.`,
        links: [{ label: mod.name, href: `/dashboard/modules/${mod.slug}` }],
        verifyTable: "custom_records", verifyId: created.id,
        events: [ev("custom_record.created", "custom_record", created.id,
          { module_slug: mod.slug, module_name: mod.name, title: args.title },
          `custom-record-created:${created.id}`)],
      };
    }
    default: {
      const result = await runPhase6Handler(ctx, client, tool, args, ev);
      if (result) return result;
      throw new Error(`No handler for tool ${tool.name}`);
    }
  }
}

/* ---------------- Plan / execute ---------------- */

export async function planTool(
  ctx: OrgContext, client: SupabaseClient,
  toolName: string, rawArgs: Record<string, unknown>,
  idempotencyKey?: string
): Promise<PlanResult> {
  const { tool, clean } = validateToolArgs(toolName, rawArgs);
  const denied = toolPermissionError(ctx, tool);
  if (denied) throw new Error(denied);
  const preview = await previewTool(ctx, client, tool, clean);

  if (!tool.requiresApproval) {
    const result =
      tool.name === "crm.customer_360"
        ? await fetchCustomer360(ctx, client, clean.kind as never, String(clean.id))
        : tool.name === "custom.search_records"
          ? await searchCustomRecords(ctx, client, String(clean.query),
              clean.module_slug ? String(clean.module_slug) : undefined)
          : PHASE6_READ_TOOLS.has(tool.name)
            ? await phase6Read(ctx, client, tool, clean)
            : await searchCustomers(ctx, client, String(clean.query));
    return { kind: "read", preview, result };
  }

  const { data, error } = await client.from("tool_runs").insert({
    org_id: ctx.orgId, user_id: ctx.userId, tool_name: tool.name,
    payload: clean, payload_hash: hashPayload(clean),
    idempotency_key: idempotencyKey?.slice(0, 200) ?? null,
  }).select("id, expires_at").single()
    .then((r) => r, () => ({ data: null, error: { message: "unavailable" } }));
  if (!data) {
    // Same idempotency key previewed twice → return the live proposal.
    if (error && /duplicate|unique/i.test(error.message) && idempotencyKey) {
      const { data: existing } = await client.from("tool_runs")
        .select("id, expires_at, status")
        .eq("org_id", ctx.orgId).eq("idempotency_key", idempotencyKey.slice(0, 200))
        .maybeSingle().then((r) => r, () => ({ data: null }));
      if (existing && (existing as Row).status === "proposed")
        return {
          kind: "proposal", preview,
          runId: String((existing as Row).id),
          expiresAt: String((existing as Row).expires_at),
        };
    }
    throw new Error(
      `Cross-app approvals need migration ${CROSS_APP_MIGRATION_FILE} applied in Supabase first — nothing was changed.`
    );
  }
  return {
    kind: "proposal", preview,
    runId: String((data as Row).id),
    expiresAt: String((data as Row).expires_at),
  };
}

export async function executeTool(
  ctx: OrgContext, client: SupabaseClient,
  svc: SupabaseClient | null, runId: string
): Promise<ExecuteResult> {
  const run = await one(client, "tool_runs", ctx.orgId, runId);
  if (!run) throw new Error("Proposal not found in this workspace.");
  const tool = TOOLS[String(run.tool_name)];
  if (!tool) throw new Error("Proposal tool is no longer allowlisted.");
  const payload = (run.payload ?? {}) as Record<string, unknown>;
  const decision = approvalDecision({
    run: {
      org_id: String(run.org_id), user_id: String(run.user_id),
      tool_name: String(run.tool_name),
      payload_hash: String(run.payload_hash),
      status: String(run.status), expires_at: String(run.expires_at),
    },
    orgId: ctx.orgId, userId: ctx.userId,
    payloadHash: hashPayload(payload), now: new Date(),
  });
  if (!decision.ok) throw new Error(decision.error);
  if (decision.alreadyExecuted) {
    const stored = (run.result ?? {}) as { summary?: string; links?: ExecuteResult["links"] };
    return {
      ok: true, alreadyExecuted: true,
      summary: stored.summary ?? "Already done — no duplicate created.",
      links: stored.links ?? [],
      correlationId: String(run.correlation_id ?? "") || null,
    };
  }
  const denied = toolPermissionError(ctx, tool);
  if (denied) throw new Error(denied);
  // Re-validate the stored payload; execution uses the cleaned form,
  // which must hash identically or the approval is void.
  const { clean } = validateToolArgs(tool.name, payload);
  if (hashPayload(clean) !== String(run.payload_hash))
    throw new Error("The approved payload changed — preview again.");

  const { data: claimed } = await client.from("tool_runs")
    .update({ status: "executing" })
    .eq("id", runId).eq("org_id", ctx.orgId).eq("status", "proposed")
    .select("id").maybeSingle().then((r) => r, () => ({ data: null }));
  if (!claimed) throw new Error("This proposal was already confirmed or cancelled.");

  const correlationId = String(run.correlation_id);
  try {
    const result = await runHandler(ctx, client, tool, clean, correlationId);
    const verified = await one(client, result.verifyTable, ctx.orgId, result.verifyId, "id");
    if (!verified) throw new Error("Executed but the record could not be verified.");
    await client.from("tool_runs").update({
      status: "executed", executed_at: new Date().toISOString(),
      result: { summary: result.summary, links: result.links },
    }).eq("id", runId).eq("org_id", ctx.orgId)
      .then(() => undefined, () => undefined);
    // Audit completeness (Phase 7): tool_runs is the detailed trail;
    // audit_events gets the cross-cutting entry too (best-effort,
    // redacted by logAudit, never blocks the executed action).
    if (svc) await logAudit(svc, {
      orgId: ctx.orgId, actorId: ctx.userId,
      action: `urbis.tool.${tool.name}`, targetType: result.verifyTable,
      targetId: result.verifyId,
      detail: { tool: tool.name, correlation_id: correlationId, summary: result.summary },
    }).catch(() => undefined);
    for (const event of result.events) {
      if (svc) await emitAndProcess(svc, event).catch(() => undefined);
      else await emitEvent(client, event).catch(() => undefined);
    }
    return {
      ok: true, summary: result.summary, links: result.links,
      correlationId,
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : "Execution failed.";
    await client.from("tool_runs")
      .update({ status: "failed", error: message.slice(0, 500) })
      .eq("id", runId).eq("org_id", ctx.orgId)
      .then(() => undefined, () => undefined);
    if (svc) await logAudit(svc, {
      orgId: ctx.orgId, actorId: ctx.userId,
      action: `urbis.tool.${tool.name}.failed`, targetType: "tool_runs",
      targetId: runId, detail: { tool: tool.name, error: message.slice(0, 300) },
    }).catch(() => undefined);
    throw new Error(message);
  }
}
