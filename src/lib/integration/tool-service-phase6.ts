/**
 * Phase 6 Do/Insights tool handlers (spec §11-12). Extends the
 * Phase-4 registry/service — same plan → preview → approval-bound
 * confirm → execute → verify lifecycle, same org-scoped queries.
 * Sends reuse the existing campaign/WhatsApp/Desk cores; consent
 * is checked at preview AND rechecked at execute.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { OrgContext } from "@/lib/org";
import { campaignAudienceFor, loadCampaign, sendCampaignCore } from "@/lib/campaign-send";
import { createTicketCore, updateTicketStatusCore } from "@/lib/desk-ticket";
import { isDoNotContact } from "@/lib/do-not-contact";
import { isEmailConfigured } from "@/lib/email";
import { isWhatsAppConfigured, sendWhatsApp } from "@/lib/whatsapp";
import {
  many, one, type HandlerResult, type Query, type ReadResult,
  type Row, type ToolPreview,
} from "./db-helpers";
import type { DomainEventInput } from "./events-core";
import {
  campaignAudience, inr, invoiceReminderDraft, lowStockItems, summarizeHeadcount,
  summarizeInsights, summarizeInvoices, summarizePayroll,
  summarizePosDay, summarizeProject, whatsAppConsentDecision,
} from "./insights";
import type { ToolDef } from "./tools";

export const PHASE6_READ_TOOLS = new Set([
  "books.invoice_status", "inventory.stock_lookup", "inventory.low_stock",
  "pos.day_summary", "campaigns.audience_stats", "projects.summary",
  "people.headcount", "people.payroll_summary", "analytics.insights",
]);

export const PO_DRAFT_MIGRATION_FILE = "20261219180000_urbis_do_insights.sql";

type EventFactory = (
  eventType: string, aggregateType: string, aggregateId: string,
  payload: Record<string, unknown>, idempotencyKey?: string
) => DomainEventInput;

const todayIst = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const cleanQuery = (q: string) => q.replace(/[%_,()]/g, " ").trim();
const personName = (r: Row) =>
  [r.first_name, r.last_name && r.last_name !== "-" ? r.last_name : ""]
    .filter(Boolean).join(" ") || "Customer";

/* ---------------- shared loaders ---------------- */

async function loadInvoice(ctx: OrgContext, client: SupabaseClient, id: string) {
  const invoice = await one(client, "invoices", ctx.orgId, id);
  if (!invoice) throw new Error("Invoice not found in this workspace.");
  return invoice;
}
function invoiceOutstanding(invoice: Row) {
  return Math.max(0, Number(invoice.total_paise ?? 0) -
    Number(invoice.amount_paid_paise ?? 0));
}
async function loadCase(ctx: OrgContext, client: SupabaseClient, id: string) {
  const ticket = await one(client, "cases", ctx.orgId, id);
  if (!ticket) throw new Error("Ticket not found in this workspace.");
  return ticket;
}
async function loadProject(ctx: OrgContext, client: SupabaseClient, id: string) {
  const project = await one(client, "projects", ctx.orgId, id);
  if (!project) throw new Error("Project not found in this workspace.");
  return project;
}
async function loadWhatsAppRecord(
  ctx: OrgContext, client: SupabaseClient, args: Record<string, unknown>
) {
  const kind = args.contact_id ? "contact" : "lead";
  const table = kind === "contact" ? "contacts" : "leads";
  const id = String(args.contact_id ?? args.lead_id);
  const record = await one(client, table, ctx.orgId, id,
    "id, first_name, last_name, phone, whatsapp_opt_in, do_not_contact");
  if (!record) throw new Error(`${kind} not found in this workspace.`);
  return { kind, record };
}
async function whatsAppConsentOrThrow(
  ctx: OrgContext, client: SupabaseClient, args: Record<string, unknown>
) {
  const { kind, record } = await loadWhatsAppRecord(ctx, client, args);
  const decision = whatsAppConsentDecision({ record });
  if (!decision.ok) throw new Error(decision.error);
  // A different record for the same phone may carry do-not-contact.
  if (await isDoNotContact(client as never, ctx.orgId, {
    relatedId: String(record.id), phone: decision.phone,
  })) throw new Error("This person is marked Do not contact — message not sent.");
  return { kind, record, phone: decision.phone };
}
async function poDraftItems(
  ctx: OrgContext, client: SupabaseClient, args: Record<string, unknown>
) {
  if (args.product_id) {
    const product = await one(client, "products", ctx.orgId, String(args.product_id));
    if (!product) throw new Error("Product not found in this workspace.");
    const qty = Number(args.qty ?? Math.max(10,
      Number(product.reorder_level ?? 5) * 2 - Number(product.stock_quantity ?? 0)));
    return [{
      name: String(product.name), qty,
      price_paise: Number(product.price_paise ?? 0),
      product_id: String(product.id),
    }];
  }
  const products = await many(client, "products", ctx.orgId,
    (q: Query) => q.limit(500),
    "id, name, stock_quantity, reorder_level, price_paise, active");
  const low = lowStockItems(products);
  if (!low.length)
    throw new Error("Nothing is at or below reorder level — no purchase order needed.");
  return low.map((p) => ({
    name: p.name, qty: p.suggestedQty,
    price_paise: p.pricePaise, product_id: p.id,
  }));
}

/* ---------------- Preview ---------------- */

export async function phase6Preview(
  ctx: OrgContext, client: SupabaseClient, tool: ToolDef,
  args: Record<string, unknown>
): Promise<ToolPreview | null> {
  switch (tool.name) {
    case "books.invoice_status":
      return { tool: tool.name, affected: [{ label: "Books", href: "/dashboard/books" }],
        summary: [`Read ${args.filter} invoices${args.query ? ` matching “${args.query}”` : ""} from Books (no changes).`] };
    case "books.reminder_draft": {
      const invoice = await loadInvoice(ctx, client, String(args.invoice_id));
      const outstanding = invoiceOutstanding(invoice);
      if (invoice.status === "paid" || outstanding <= 0)
        throw new Error(`Invoice ${invoice.number} has nothing outstanding — no reminder needed.`);
      if (invoice.status === "draft")
        throw new Error(`Invoice ${invoice.number} is still a draft — send it from Books before reminding.`);
      const draft = invoiceReminderDraft({
        orgName: ctx.orgName, customerName: String(invoice.customer_name),
        number: String(invoice.number), outstandingPaise: outstanding,
        dueDate: invoice.due_date ? String(invoice.due_date).slice(0, 10) : null,
      });
      return { tool: tool.name,
        affected: [{ label: `Invoice ${invoice.number}`, href: `/dashboard/books/${invoice.id}` }],
        summary: [
          `Draft a reminder follow-up for ${invoice.customer_name}: ${inr(outstanding)} outstanding on ${invoice.number}.`,
          `Draft subject: “${draft.subject}”`,
          "Nothing is emailed. The draft lands as a task; you review and send the reminder from Books.",
        ] };
    }
    case "inventory.stock_lookup":
      return { tool: tool.name, affected: [{ label: "Inventory", href: "/dashboard/inventory" }],
        summary: [`Look up stock for “${args.query}” (no changes).`] };
    case "inventory.low_stock":
      return { tool: tool.name, affected: [{ label: "Inventory", href: "/dashboard/inventory" }],
        summary: ["List products at or below reorder level (no changes)."] };
    case "inventory.po_draft": {
      const items = await poDraftItems(ctx, client, args);
      const total = items.reduce((s, i) => s + i.qty * i.price_paise, 0);
      return { tool: tool.name,
        affected: [{ label: "Inventory", href: "/dashboard/inventory" }],
        summary: [
          `Create a purchase-order DRAFT for ${items.length} item(s): ${items.slice(0, 5).map((i) => `${i.qty} × ${i.name}`).join(", ")}${items.length > 5 ? "…" : ""}.`,
          `Estimated total ${inr(total)} at current product prices. Supplier: ${args.supplier_name ?? "to assign"}.`,
          "Status stays draft — nothing is ordered. Review it in Inventory, assign a supplier, then order.",
        ] };
    }
    case "pos.day_summary":
      return { tool: tool.name, affected: [{ label: "POS", href: "/dashboard/pos" }],
        summary: [`Read the POS summary for ${args.date ?? todayIst()} (no changes).`] };
    case "desk.create_ticket": {
      let contactNote = "";
      if (args.contact_id) {
        const contact = await one(client, "contacts", ctx.orgId,
          String(args.contact_id), "id, first_name, last_name");
        if (!contact) throw new Error("Contact not found in this workspace.");
        contactNote = ` for ${personName(contact)}`;
      }
      return { tool: tool.name, affected: [{ label: "Desk", href: "/dashboard/cases" }],
        summary: [
          `Create ${args.priority}-priority ticket “${args.subject}”${contactNote} with the workspace SLA policy.`,
          "No message is sent to the customer.",
        ] };
    }
    case "desk.assign_ticket": {
      const ticket = await loadCase(ctx, client, String(args.case_id));
      const member = await many(client, "organization_members", ctx.orgId,
        (q: Query) => q.eq("profile_id", String(args.assignee_id)).limit(1),
        "profile_id, role");
      if (!member.length)
        throw new Error("That person is not a member of this workspace.");
      const profile = await client.from("profiles")
        .select("full_name, email").eq("id", String(args.assignee_id))
        .maybeSingle().then((r) => r.data, () => null);
      const who = profile?.full_name ?? profile?.email ?? "teammate";
      return { tool: tool.name,
        affected: [{ label: `Ticket: ${ticket.subject}`, href: `/dashboard/cases/${ticket.id}` }],
        summary: [`Assign ticket “${ticket.subject}” to ${who} (${member[0].role}).`] };
    }
    case "desk.update_ticket_status": {
      const ticket = await loadCase(ctx, client, String(args.case_id));
      const summary = [
        `Change ticket “${ticket.subject}” from ${String(ticket.status).replace(/_/g, " ")} to ${String(args.status).replace(/_/g, " ")}.`,
      ];
      if (ticket.contact_id &&
          ["resolved", "closed", "in_progress"].includes(String(args.status))) {
        const contact = await one(client, "contacts", ctx.orgId,
          String(ticket.contact_id), "id, phone, whatsapp_opt_in, do_not_contact");
        summary.push(contact?.phone && contact.whatsapp_opt_in === true &&
          contact.do_not_contact !== true
          ? "The linked contact opted in to WhatsApp, so they will get a status update message."
          : "The linked contact has not opted in to WhatsApp (or is do-not-contact), so no message will be sent.");
      }
      return { tool: tool.name,
        affected: [{ label: `Ticket: ${ticket.subject}`, href: `/dashboard/cases/${ticket.id}` }],
        summary };
    }
    case "whatsapp.send_message": {
      const { record, phone } = await whatsAppConsentOrThrow(ctx, client, args);
      return { tool: tool.name,
        affected: [{ label: personName(record), href: "/dashboard/whatsapp" }],
        summary: [
          `Send WhatsApp to ${personName(record)} (+${phone}) — opted in, not do-not-contact.`,
          `Message: “${String(args.body).slice(0, 300)}”`,
          isWhatsAppConfigured()
            ? "This sends for real via WhatsApp when you confirm."
            : "WhatsApp is not configured in Vercel yet — confirming queues the message honestly; it will not be delivered until keys are added.",
        ] };
    }
    case "campaigns.audience_stats":
      return { tool: tool.name, affected: [{ label: "Campaigns", href: "/dashboard/campaigns" }],
        summary: ["Read subscriber/segment statistics (no changes, nobody is emailed)."] };
    case "campaigns.send": {
      const campaign = await loadCampaign(client, ctx.orgId, String(args.campaign_id));
      if (!campaign) throw new Error("Campaign not found in this workspace.");
      if (campaign.sent_at)
        throw new Error("This campaign was already sent — duplicate it to send again, so nobody gets it twice.");
      const audience = await campaignAudienceFor(client, ctx.orgId, campaign);
      if (!audience.eligible.length)
        throw new Error("No consented recipients in this campaign's segment — nothing to send.");
      return { tool: tool.name,
        affected: [{ label: `Campaign: ${campaign.name}`, href: `/dashboard/campaigns/${campaign.id}` }],
        summary: [
          `Send campaign “${campaign.name}” to ${audience.eligible.length} consented lead(s)${campaign.subject_b ? ` with A/B subjects (${campaign.ab_split_percent ?? 50}/${100 - Number(campaign.ab_split_percent ?? 50)})` : ""}.`,
          `${audience.excluded} segment match(es) are excluded (suppressed or do-not-contact) and will not be emailed.`,
          isEmailConfigured()
            ? "This emails for real via Resend when you confirm. It cannot be unsent."
            : "Email is not configured (RESEND_API_KEY) — confirming will fail without sending; add the keys in Vercel first.",
        ] };
    }
    case "projects.create_task": {
      const project = await loadProject(ctx, client, String(args.project_id));
      return { tool: tool.name,
        affected: [{ label: `Project: ${project.name}`, href: `/dashboard/projects/${project.id}` }],
        summary: [`Add ${args.priority}-priority task “${args.title}” to project “${project.name}”${args.due_date ? ` due ${args.due_date}` : ""}.`] };
    }
    case "projects.create_milestone": {
      const project = await loadProject(ctx, client, String(args.project_id));
      return { tool: tool.name,
        affected: [{ label: `Project: ${project.name}`, href: `/dashboard/projects/${project.id}` }],
        summary: [`Add milestone “${args.name}” to project “${project.name}”${args.due_date ? ` due ${args.due_date}` : ""}.`] };
    }
    case "projects.summary":
      return { tool: tool.name, affected: [{ label: "Projects", href: "/dashboard/projects" }],
        summary: ["Read project status from real tasks/milestones (no changes)."] };
    case "people.headcount":
      return { tool: tool.name, affected: [{ label: "People", href: "/dashboard/people" }],
        summary: ["Read headcount + leave summary. No salary/payroll figures (no changes)."] };
    case "people.payroll_summary":
      return { tool: tool.name, affected: [{ label: "People", href: "/dashboard/people" }],
        summary: ["Read aggregate payroll totals (owner/admin only; no individual salaries, no changes)."] };
    case "analytics.insights":
      return { tool: tool.name, affected: [{ label: "Analytics", href: "/dashboard/reports" }],
        summary: [`Compute ${args.focus} insights from real Books/CRM rows (no changes).`] };
    default:
      return null;
  }
}

/* ---------------- Read tools ---------------- */

export async function phase6Read(
  ctx: OrgContext, client: SupabaseClient, tool: ToolDef,
  args: Record<string, unknown>
): Promise<ReadResult> {
  switch (tool.name) {
    case "books.invoice_status": {
      const filter = String(args.filter ?? "open");
      const statuses = filter === "open"
        ? ["sent", "partially_paid", "overdue"]
        : filter === "overdue" ? ["sent", "partially_paid", "overdue"]
        : filter === "paid" ? ["paid"] : null;
      let rows = await many(client, "invoices", ctx.orgId, (q: Query) => {
        let query = q.order("due_date", { ascending: true }).limit(200);
        if (statuses) query = query.in("status", statuses);
        if (args.query) {
          const like = `%${cleanQuery(String(args.query))}%`;
          query = query.or(`number.ilike.${like},customer_name.ilike.${like},customer_email.ilike.${like}`);
        }
        return query;
      }, "id, number, customer_name, status, total_paise, amount_paid_paise, due_date");
      const today = todayIst();
      if (filter === "overdue")
        rows = rows.filter((r) => r.status === "overdue" ||
          (typeof r.due_date === "string" && r.due_date.slice(0, 10) < today));
      const s = summarizeInvoices(rows, today);
      return {
        summary: rows.length
          ? `${s.count} ${filter} invoice(s): ${inr(s.outstandingPaise)} outstanding` +
            (filter !== "paid" ? `, ${s.overdueCount} overdue (${inr(s.overduePaise)})` : `, ${inr(s.paidPaise)} collected`) + "."
          : `No ${filter} invoices${args.query ? ` matching “${args.query}”` : ""} in Books.`,
        links: rows.slice(0, 5).map((r) => ({
          label: `${r.number} · ${r.customer_name} · ${inr(invoiceOutstanding(r))} due`,
          href: `/dashboard/books/${r.id}`,
        })),
        data: { ...s, invoices: rows.slice(0, 20) },
      };
    }
    case "inventory.stock_lookup": {
      const like = `%${cleanQuery(String(args.query))}%`;
      const rows = await many(client, "products", ctx.orgId,
        (q: Query) => q.or(`name.ilike.${like},sku.ilike.${like}`).limit(10),
        "id, name, sku, stock_quantity, reorder_level, price_paise, unit, active");
      return {
        summary: rows.length
          ? rows.map((r) =>
              `${r.name}: ${r.stock_quantity} ${r.unit ?? "pcs"} in stock` +
              ` (reorder at ${r.reorder_level ?? 5}, ${inr(Number(r.price_paise ?? 0))})` +
              (Number(r.stock_quantity ?? 0) <= Number(r.reorder_level ?? 5) ? " — LOW" : "")
            ).join("; ") + "."
          : `No product matching “${args.query}” in Inventory.`,
        links: [{ label: "Open Inventory", href: "/dashboard/inventory" }],
        data: { products: rows },
      };
    }
    case "inventory.low_stock": {
      const products = await many(client, "products", ctx.orgId,
        (q: Query) => q.limit(500),
        "id, name, stock_quantity, reorder_level, price_paise, active");
      const low = lowStockItems(products);
      return {
        summary: low.length
          ? `⚠ ${low.length} low-stock item(s): ` +
            low.slice(0, 8).map((p) =>
              `${p.name} (${p.stock} left, reorder at ${p.reorderLevel})`).join("; ") +
            (low.length > 8 ? `; +${low.length - 8} more.` : ".") +
            " Ask me to draft a purchase order."
          : "No low-stock items — everything is above its reorder level.",
        links: [{ label: "Open Inventory", href: "/dashboard/inventory" }],
        data: { lowStock: low },
      };
    }
    case "pos.day_summary": {
      const date = String(args.date ?? todayIst());
      const from = `${date}T00:00:00+05:30`;
      const to = new Date(new Date(from).getTime() + 86400000).toISOString();
      const [sales, orders] = await Promise.all([
        many(client, "pos_sales", ctx.orgId,
          (q: Query) => q.gte("created_at", from).lt("created_at", to).limit(1000),
          "id, total_paise, payment_mode, created_at"),
        many(client, "pos_orders", ctx.orgId,
          (q: Query) => q.limit(200), "id, status, total_paise"),
      ]);
      const s = summarizePosDay({ date, sales, orders });
      const modes = Object.entries(s.byMode)
        .map(([m, v]) => `${m} ${inr(v.totalPaise)} (${v.count})`).join(", ");
      return {
        summary: `POS ${date}: ${s.salesCount} sale(s), ${inr(s.totalPaise)}` +
          (modes ? ` — ${modes}` : "") +
          `. ${s.openOrders} order(s) still open${s.openOrders ? ` (${inr(s.openTotalPaise)})` : ""}.`,
        links: [{ label: "Open POS", href: "/dashboard/pos" }],
        data: s,
      };
    }
    case "campaigns.audience_stats": {
      const [leads, suppressed, dnc, segments, campaigns] = await Promise.all([
        many(client, "leads", ctx.orgId,
          (q: Query) => q.not("email", "is", null).limit(1000),
          "id, email, score, source, status"),
        many(client, "email_suppressions", ctx.orgId,
          (q: Query) => q.limit(5000), "email"),
        many(client, "leads", ctx.orgId,
          (q: Query) => q.eq("do_not_contact", true).not("email", "is", null).limit(5000),
          "email"),
        many(client, "audience_segments", ctx.orgId,
          (q: Query) => q.limit(50), "id, name"),
        many(client, "campaigns", ctx.orgId,
          (q: Query) => q.order("created_at", { ascending: false }).limit(20),
          "id, name, status, sent_at, sent_count, segment"),
      ]);
      const overall = campaignAudienceForStats(leads, suppressed, dnc);
      let campaignStats: Record<string, unknown> | null = null;
      if (args.campaign_id) {
        const campaign = await loadCampaign(client, ctx.orgId, String(args.campaign_id));
        if (!campaign) throw new Error("Campaign not found in this workspace.");
        const audience = await campaignAudienceFor(client, ctx.orgId, campaign);
        const { data: members } = await client.from("campaign_members")
          .select("status").eq("campaign_id", campaign.id).limit(5000)
          .then((r) => r, () => ({ data: null }));
        const memberRows = (members ?? []) as Row[];
        campaignStats = {
          name: campaign.name, sentAt: campaign.sent_at ?? null,
          segmentMatched: audience.matched,
          eligible: audience.eligible.length, excluded: audience.excluded,
          membersSent: memberRows.filter((m) => m.status === "sent").length,
          membersBounced: memberRows.filter((m) => m.status === "bounced").length,
        };
      }
      return {
        summary:
          `${overall.eligible} consented emailable lead(s) ` +
          `(${overall.matched} with email, ${overall.excluded} excluded as suppressed/do-not-contact). ` +
          `${segments.length} saved segment(s), ${campaigns.length} campaign(s)` +
          (campaignStats
            ? `. “${campaignStats.name}”: ${campaignStats.eligible} eligible, ` +
              `${campaignStats.membersSent} sent, ${campaignStats.membersBounced} bounced.`
            : "."),
        links: [
          { label: "Open Campaigns", href: "/dashboard/campaigns" },
          ...campaigns.slice(0, 3).map((c) => ({
            label: String(c.name), href: `/dashboard/campaigns/${c.id}`,
          })),
        ],
        data: {
          ...overall, segments: segments.map((s) => s.name),
          campaigns: campaigns.map((c) => ({
            id: c.id, name: c.name, status: c.status,
            sentAt: c.sent_at ?? null, sentCount: c.sent_count ?? 0,
          })),
          campaign: campaignStats,
        },
      };
    }
    case "projects.summary": {
      const projects = args.project_id
        ? [await loadProject(ctx, client, String(args.project_id))]
        : await many(client, "projects", ctx.orgId,
            (q: Query) => q.order("created_at", { ascending: false }).limit(20),
            "id, name, status, due_date");
      if (!projects.length)
        return { summary: "No projects yet in this workspace.",
          links: [{ label: "Open Projects", href: "/dashboard/projects" }], data: { projects: [] } };
      const ids = projects.map((p) => String(p.id));
      const [tasks, milestones] = await Promise.all([
        many(client, "tasks", ctx.orgId,
          (q: Query) => q.in("project_id", ids).limit(1000),
          "id, project_id, status, due_at"),
        many(client, "project_milestones", ctx.orgId,
          (q: Query) => q.in("project_id", ids).limit(500),
          "id, project_id, name, done_at, due_date"),
      ]);
      const today = todayIst();
      const summaries = projects.map((p) => ({
        id: p.id,
        ...summarizeProject(p,
          tasks.filter((t) => t.project_id === p.id),
          milestones.filter((m) => m.project_id === p.id), today),
      }));
      return {
        summary: summaries.map((s) =>
          `${s.name} (${s.status}): ${s.openTasks} open task(s)` +
          (s.overdueTasks ? `, ${s.overdueTasks} overdue` : "") +
          `, milestones ${s.milestonesDone}/${s.milestonesTotal}`).join("; ") + ".",
        links: [projects.length === 1
          ? { label: `Project: ${projects[0].name}`, href: `/dashboard/projects/${projects[0].id}` }
          : { label: "Open Projects", href: "/dashboard/projects" }],
        data: { projects: summaries },
      };
    }
    case "people.headcount": {
      const [employees, leave] = await Promise.all([
        many(client, "employees", ctx.orgId, (q: Query) => q.limit(1000),
          "id, status, department"),
        many(client, "leave_requests", ctx.orgId, (q: Query) => q.limit(500),
          "id, status, start_date, end_date"),
      ]);
      const s = summarizeHeadcount(employees, leave, todayIst());
      const depts = Object.entries(s.byDepartment)
        .map(([d, n]) => `${d} ${n}`).join(", ");
      return {
        summary: `${s.active} active employee(s)` +
          (s.onLeave ? `, ${s.onLeave} on leave` : "") +
          (depts ? ` (${depts})` : "") +
          `. ${s.pendingLeave} leave request(s) pending approval, ` +
          `${s.upcomingApprovedLeave} approved leave(s) current/upcoming.`,
        links: [{ label: "Open People", href: "/dashboard/people" }],
        data: s,
      };
    }
    case "people.payroll_summary": {
      // minRole owner_admin is enforced by toolPermissionError before
      // this runs, at both plan and execute time.
      const runs = await many(client, "payroll_runs", ctx.orgId, (q: Query) => {
        let query = q.order("month", { ascending: false }).limit(1);
        if (args.month) query = query.eq("month", String(args.month));
        return query;
      }, "id, month, status, total_net_paise");
      if (!runs.length)
        return {
          summary: args.month
            ? `No payroll run for ${args.month} yet.`
            : "No payroll runs yet in this workspace.",
          links: [{ label: "Open People", href: "/dashboard/people" }],
          data: { payroll: null },
        };
      const payslips = await many(client, "payslips", ctx.orgId,
        (q: Query) => q.eq("run_id", String(runs[0].id)).limit(1000),
        "gross_paise, net_paise");
      const s = summarizePayroll(runs[0], payslips);
      return {
        summary: `Payroll ${s.month} (${s.status}): ${s.payslipCount} payslip(s), ` +
          `gross ${inr(s.totalGrossPaise)}, deductions ${inr(s.totalDeductionsPaise)}, ` +
          `net ${inr(s.totalNetPaise)}. Aggregate only — individual salaries stay in People.`,
        links: [{ label: "Open People", href: "/dashboard/people" }],
        data: { payroll: s },
      };
    }
    case "analytics.insights": {
      const [invoices, deals, leads] = await Promise.all([
        many(client, "invoices", ctx.orgId, (q: Query) => q.limit(1000),
          "status, total_paise, amount_paid_paise, due_date"),
        many(client, "deals", ctx.orgId, (q: Query) => q.limit(1000),
          "stage, amount_paise"),
        many(client, "leads", ctx.orgId, (q: Query) => q.limit(1000), "status"),
      ]);
      const s = summarizeInsights({ invoices, deals, leads });
      const focus = String(args.focus ?? "all");
      const parts: string[] = [];
      if (focus === "all" || focus === "revenue")
        parts.push(`Revenue: ${inr(s.revenue.invoicedPaise)} invoiced across ` +
          `${s.revenue.invoiceCount} invoice(s), ${inr(s.revenue.collectedPaise)} collected, ` +
          `${inr(s.revenue.outstandingPaise)} outstanding`);
      if (focus === "all" || focus === "pipeline") {
        const stages = Object.entries(s.pipeline.byStage)
          .map(([stage, v]) => `${stage} ${v.count} (${inr(v.valuePaise)})`).join(", ");
        parts.push(`Pipeline: ${s.pipeline.openDeals} open deal(s) worth ` +
          `${inr(s.pipeline.openValuePaise)}; ${s.pipeline.wonDeals} won ` +
          `(${inr(s.pipeline.wonValuePaise)}), ${s.pipeline.lostDeals} lost` +
          (stages ? `. By stage: ${stages}` : ""));
      }
      if (focus === "all" || focus === "funnel")
        parts.push(`Funnel: ${s.funnel.leads} lead(s) → ${s.funnel.qualifiedLeads} qualified → ` +
          `${s.funnel.deals} deal(s) → ${s.funnel.wonDeals} won` +
          (s.funnel.leadToDealPct != null
            ? ` (lead→deal ${s.funnel.leadToDealPct}%` +
              (s.funnel.dealWinPct != null ? `, win rate ${s.funnel.dealWinPct}%` : "") + ")"
            : ""));
      const capped = invoices.length >= 1000 || deals.length >= 1000 || leads.length >= 1000;
      return {
        summary: parts.join(". ") + "." +
          (capped ? " (Computed from the first 1,000 rows per app — open Analytics for full-range reports.)" : ""),
        links: [
          { label: "Analytics", href: "/dashboard/reports" },
          { label: "Books", href: "/dashboard/books" },
          { label: "Deals", href: "/dashboard/deals" },
          { label: "Leads", href: "/dashboard/leads" },
        ],
        data: s,
      };
    }
    default:
      throw new Error(`No read handler for tool ${tool.name}`);
  }
}

function campaignAudienceForStats(leads: Row[], suppressed: Row[], dnc: Row[]) {
  // Whole-list consent view (no segment filter) via the same shared
  // filter the send path uses — stats never overpromise the audience.
  const audience = campaignAudience({
    leads, segment: {},
    suppressedEmails: suppressed.map((s) => String(s.email ?? "")),
    doNotContactEmails: dnc.map((d) => String(d.email ?? "")),
  });
  return {
    matched: audience.matched, eligible: audience.eligible.length,
    excluded: audience.excluded,
    suppressed: suppressed.length, doNotContact: dnc.length,
  };
}

/* ---------------- Write / external handlers ---------------- */

export async function runPhase6Handler(
  ctx: OrgContext, client: SupabaseClient, tool: ToolDef,
  args: Record<string, unknown>, ev: EventFactory
): Promise<HandlerResult | null> {
  switch (tool.name) {
    case "books.reminder_draft": {
      const invoice = await loadInvoice(ctx, client, String(args.invoice_id));
      const outstanding = invoiceOutstanding(invoice);
      if (invoice.status === "paid" || outstanding <= 0)
        throw new Error(`Invoice ${invoice.number} has nothing outstanding — no reminder needed.`);
      if (invoice.status === "draft")
        throw new Error(`Invoice ${invoice.number} is still a draft — send it from Books before reminding.`);
      const marker = `[reminder:invoice:${invoice.id}:${outstanding}]`;
      const existing = (await many(client, "tasks", ctx.orgId,
        (q: Query) => q.ilike("description", `%${marker}%`).limit(1), "id"))[0];
      if (existing)
        return {
          summary: `A reminder draft for ${invoice.number} already exists — reused, no duplicate. Review it in Tasks, then send from Books.`,
          links: [
            { label: `Invoice ${invoice.number}`, href: `/dashboard/books/${invoice.id}` },
            { label: "Tasks", href: "/dashboard/tasks" },
          ],
          verifyTable: "tasks", verifyId: String(existing.id), events: [],
        };
      const draft = invoiceReminderDraft({
        orgName: ctx.orgName, customerName: String(invoice.customer_name),
        number: String(invoice.number), outstandingPaise: outstanding,
        dueDate: invoice.due_date ? String(invoice.due_date).slice(0, 10) : null,
      });
      const { data, error } = await client.from("tasks").insert({
        org_id: ctx.orgId, owner_id: ctx.userId,
        title: `Send payment reminder: ${invoice.number} (${invoice.customer_name})`,
        description:
          `Reminder DRAFT (not sent) — review, then use the reminder button in Books.\n` +
          `Subject: ${draft.subject}\n\n${draft.body}\n${marker}`,
        priority: "high",
        due_at: new Date(Date.now() + 86400000).toISOString(),
      }).select("id").single()
        .then((r) => r, () => ({ data: null, error: { message: "task insert failed" } }));
      if (error || !data) throw new Error(error?.message ?? "Could not draft reminder.");
      return {
        summary: `Reminder draft for ${invoice.number} saved as a task (${inr(outstanding)} outstanding). Nothing was emailed — review and send from Books.`,
        links: [
          { label: `Invoice ${invoice.number}`, href: `/dashboard/books/${invoice.id}` },
          { label: "Reminder draft task", href: "/dashboard/tasks" },
        ],
        verifyTable: "tasks", verifyId: String((data as Row).id),
        events: [ev("task.created", "task", String((data as Row).id),
          { title: `Payment reminder draft ${invoice.number}`, invoice_id: invoice.id })],
      };
    }
    case "inventory.po_draft": {
      const items = await poDraftItems(ctx, client, args);
      const total = items.reduce((s, i) => s + i.qty * i.price_paise, 0);
      const supplier = String(args.supplier_name ?? "Draft — assign supplier");
      const poRow = {
        org_id: ctx.orgId, supplier_name: supplier, status: "draft",
        total_paise: total, items, source: "urbis_po_draft",
      };
      let { data, error } = await client.from("purchase_orders").insert(poRow)
        .select("id").single()
        .then((r) => r, () => ({ data: null, error: { message: "po insert failed" } }));
      if (error && /source|column|schema cache/i.test(error.message)) {
        // Pre-migration: retry without provenance so the status check
        // produces the honest migration message below.
        const { source: _source, ...legacy } = poRow;
        ({ data, error } = await client.from("purchase_orders").insert(legacy)
          .select("id").single()
          .then((r) => r, () => ({ data: null, error: { message: "po insert failed" } })));
      }
      if (error || !data)
        throw new Error(
          /check|status/i.test(error?.message ?? "")
            ? `Purchase-order drafts need migration ${PO_DRAFT_MIGRATION_FILE} applied in Supabase first — nothing was created.`
            : error?.message ?? "Could not create purchase-order draft.");
      return {
        summary: `Purchase-order draft created for ${items.length} item(s), estimated ${inr(total)}. It is a draft — assign a supplier in Inventory before ordering.`,
        links: [{ label: "Inventory / purchase orders", href: "/dashboard/inventory" }],
        verifyTable: "purchase_orders", verifyId: String((data as Row).id),
        events: [ev("inventory.po_draft_created", "purchase_order",
          String((data as Row).id), { items: items.length, total_paise: total })],
      };
    }
    case "desk.create_ticket": {
      if (args.contact_id) {
        const contact = await one(client, "contacts", ctx.orgId,
          String(args.contact_id), "id");
        if (!contact) throw new Error("Contact not found in this workspace.");
      }
      const ticket = await createTicketCore(client, {
        orgId: ctx.orgId, userId: ctx.userId,
        subject: String(args.subject),
        description: args.description ? String(args.description) : null,
        priority: String(args.priority ?? "medium"),
        contactId: args.contact_id ? String(args.contact_id) : null,
        channel: "manual", category: "urbis",
      });
      return {
        summary: `Ticket “${ticket.subject}” created (${ticket.priority} priority, SLA applied).`,
        links: [{ label: `Ticket: ${ticket.subject}`, href: `/dashboard/cases/${ticket.id}` }],
        verifyTable: "cases", verifyId: String(ticket.id),
        events: [ev("case.created", "case", String(ticket.id),
          { subject: ticket.subject, priority: ticket.priority,
            contact_id: ticket.contact_id ?? null },
          `case-created:${ticket.id}`)],
      };
    }
    case "desk.assign_ticket": {
      const ticket = await loadCase(ctx, client, String(args.case_id));
      const member = await many(client, "organization_members", ctx.orgId,
        (q: Query) => q.eq("profile_id", String(args.assignee_id)).limit(1),
        "profile_id, role");
      if (!member.length)
        throw new Error("That person is not a member of this workspace.");
      const { error } = await client.from("cases")
        .update({ owner_id: String(args.assignee_id) })
        .eq("id", ticket.id).eq("org_id", ctx.orgId)
        .then((r) => r, () => ({ error: { message: "assign failed" } }));
      if (error) throw new Error(error.message);
      const profile = await client.from("profiles")
        .select("full_name, email").eq("id", String(args.assignee_id))
        .maybeSingle().then((r) => r.data, () => null);
      const who = profile?.full_name ?? profile?.email ?? "teammate";
      return {
        summary: `Ticket “${ticket.subject}” assigned to ${who}.`,
        links: [{ label: `Ticket: ${ticket.subject}`, href: `/dashboard/cases/${ticket.id}` }],
        verifyTable: "cases", verifyId: String(ticket.id),
        events: [ev("case.assigned", "case", String(ticket.id),
          { assignee_id: args.assignee_id, contact_id: ticket.contact_id ?? null })],
      };
    }
    case "desk.update_ticket_status": {
      const result = await updateTicketStatusCore(client, {
        orgId: ctx.orgId, orgName: ctx.orgName,
        caseId: String(args.case_id), status: String(args.status),
      });
      return {
        summary: `Ticket “${result.ticket.subject}” is now ${String(args.status).replace(/_/g, " ")}` +
          (result.whatsappNotified
            ? " — the opted-in contact got a WhatsApp update."
            : "."),
        links: [{ label: `Ticket: ${result.ticket.subject}`, href: `/dashboard/cases/${args.case_id}` }],
        verifyTable: "cases", verifyId: String(args.case_id),
        events: result.previousStatus !== String(args.status)
          ? [ev("case.status_changed", "case", String(args.case_id),
              { status: args.status, previous_status: result.previousStatus,
                contact_id: result.ticket.contact_id ?? null })]
          : [],
      };
    }
    case "whatsapp.send_message": {
      // Consent rechecked here, at execute time, not just preview.
      const { kind, record, phone } = await whatsAppConsentOrThrow(ctx, client, args);
      const body = String(args.body);
      const res = await sendWhatsApp({ to: phone, body });
      const { data, error } = await client.from("whatsapp_messages").insert({
        org_id: ctx.orgId, direction: "outbound", to_phone: phone, body,
        status: res.ok ? "sent" : "queued",
        provider_message_id: res.providerId ?? null,
        related_type: kind, related_id: record.id,
      }).select("id").single()
        .then((r) => r, () => ({ data: null, error: { message: "log failed" } }));
      if (error || !data)
        throw new Error(res.ok
          ? "WhatsApp sent but the log row could not be saved — check the WhatsApp inbox."
          : "Could not queue the WhatsApp message.");
      await client.from("whatsapp_conversations").upsert({
        org_id: ctx.orgId, phone, status: "open",
        assignee_id: ctx.userId, last_message_at: new Date().toISOString(),
        ...(kind === "contact" ? { contact_id: record.id } : {}),
      }, { onConflict: "org_id,phone" }).then(() => undefined, () => undefined);
      await client.from("activities").insert({
        org_id: ctx.orgId, owner_id: ctx.userId, kind: "whatsapp",
        subject: res.ok ? "WhatsApp sent" : "WhatsApp queued",
        body, direction: "outbound",
        related_type: kind, related_id: record.id,
        completed_at: new Date().toISOString(),
      }).then(() => undefined, () => undefined);
      return {
        summary: res.ok
          ? `WhatsApp sent to ${personName(record)} (+${phone}).`
          : `WhatsApp queued for ${personName(record)} — not delivered yet (WhatsApp keys not configured or provider error: ${res.error ?? "unknown"}).`,
        links: [{ label: "WhatsApp inbox", href: "/dashboard/whatsapp" }],
        verifyTable: "whatsapp_messages", verifyId: String((data as Row).id),
        events: res.ok
          ? [ev("whatsapp.message_sent", kind, String(record.id),
              { [`${kind}_id`]: record.id, status: "sent" })]
          : [],
      };
    }
    case "campaigns.send": {
      const result = await sendCampaignCore(client, {
        orgId: ctx.orgId, orgName: ctx.orgName,
        campaignId: String(args.campaign_id),
      });
      if (!result.ok) throw new Error(result.error);
      return {
        summary: `Campaign sent to ${result.sent} consented lead(s)` +
          (result.excluded
            ? `; ${result.excluded} suppressed/do-not-contact address(es) were excluded.`
            : "."),
        links: [{ label: "Campaign", href: `/dashboard/campaigns/${args.campaign_id}` }],
        verifyTable: "campaigns", verifyId: String(args.campaign_id),
        events: [ev("campaign.sent", "campaign", String(args.campaign_id),
          { sent: result.sent, audience: result.audience },
          `campaign-sent:${args.campaign_id}`)],
      };
    }
    case "projects.create_task": {
      const project = await loadProject(ctx, client, String(args.project_id));
      const { data, error } = await client.from("tasks").insert({
        org_id: ctx.orgId, owner_id: ctx.userId, project_id: project.id,
        title: String(args.title),
        priority: String(args.priority ?? "medium"),
        due_at: args.due_date ? `${args.due_date}T23:59:59+05:30` : null,
      }).select("id").single()
        .then((r) => r, () => ({ data: null, error: { message: "task insert failed" } }));
      if (error || !data) throw new Error(error?.message ?? "Could not create project task.");
      return {
        summary: `Task “${args.title}” added to project “${project.name}”.`,
        links: [{ label: `Project: ${project.name}`, href: `/dashboard/projects/${project.id}` }],
        verifyTable: "tasks", verifyId: String((data as Row).id),
        events: [ev("project.task_created", "project", String(project.id),
          { task_id: (data as Row).id, title: args.title })],
      };
    }
    case "projects.create_milestone": {
      const project = await loadProject(ctx, client, String(args.project_id));
      const { data, error } = await client.from("project_milestones").insert({
        org_id: ctx.orgId, project_id: project.id,
        name: String(args.name),
        due_date: args.due_date ? String(args.due_date) : null,
      }).select("id").single()
        .then((r) => r, () => ({ data: null, error: { message: "milestone insert failed" } }));
      if (error || !data) throw new Error(error?.message ?? "Could not create milestone.");
      return {
        summary: `Milestone “${args.name}” added to project “${project.name}”.`,
        links: [{ label: `Project: ${project.name}`, href: `/dashboard/projects/${project.id}` }],
        verifyTable: "project_milestones", verifyId: String((data as Row).id),
        events: [ev("project.milestone_created", "project", String(project.id),
          { milestone_id: (data as Row).id, name: args.name })],
      };
    }
    default:
      return null;
  }
}
