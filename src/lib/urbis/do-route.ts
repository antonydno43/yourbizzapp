/**
 * Urbis Do/Insights natural-language routing (Phase 6, spec §11-12).
 *
 * Pure: prompt → allowlisted tool + arguments (+ a record-resolution
 * request when the prompt names a record instead of an id). The
 * server resolves names org-scoped, asks the user to pick on
 * duplicates, then runs the Phase-4 plan → preview → approval-bound
 * confirm → execute → verify lifecycle. Prompts that match nothing
 * here fall through to the existing parser (pages/forms/CRUD), and
 * capabilities with no tested tool answer honestly unavailable.
 */
import { UNAVAILABLE_CAPABILITIES } from "../integration/tools.ts";
import { honestRedirect, isBuildBrief, parsePrompt } from "./parser.ts";

export type ResolveKind =
  | "invoice" | "product" | "case" | "campaign" | "project"
  | "person" | "lead" | "member" | "deal" | "quote" | "account";

export interface DoRoute {
  tool: string;
  args: Record<string, unknown>;
  /** Named record to resolve to an id before planning. */
  resolve?: { kind: ResolveKind; query: string; argKey: string };
  /** Second named record (ticket assignment: case + assignee). */
  resolveSecond?: { kind: ResolveKind; query: string; argKey: string };
  /** Human summary for the confirm card. */
  summary: string;
}

export function unavailableCapability(prompt: string): string | null {
  // A build brief mentioning an unavailable capability as one flow
  // among many still builds; the gap is reported in the plan/QA.
  if (isBuildBrief(prompt)) return null;
  // Parse first: a create/generate whose object is a workflow, page
  // or form merely MENTIONS delete/refund/payroll inside its flows.
  const parsed = parsePrompt(prompt);
  if ((parsed.kind === "generate" || parsed.kind === "create") &&
      parsed.entity &&
      ["workflow", "page", "form", "module"].includes(parsed.entity))
    return null;
  // Stock updates are real now (manager-gated + adjustment-logged
  // in urbis-actions, same gate as the Inventory screen) — the
  // registry's blanket "cannot adjust stock" no longer applies to
  // a named product + quantity. Vague stock asks still clarify.
  if (parsed.fields.action ||
      (parsed.entity &&
       ["wiki", "attendance"].includes(parsed.entity)) ||
      (parsed.entity === "pos" && parsed.kind === "create"))
    return null;
  for (const cap of UNAVAILABLE_CAPABILITIES)
    if (cap.match.test(prompt)) return cap.reason;
  return null;
}

const clean = (s: string) =>
  s.replace(/[?.!]+$/g, "").replace(/\s+/g, " ").trim();
const stripArticles = (s: string) =>
  clean(s.replace(/^(the|a|an|my|our)\s+/i, ""));

function priorityOf(t: string): string {
  if (/\burgent\b/.test(t)) return "urgent";
  if (/\bhigh priority\b/.test(t)) return "high";
  if (/\blow priority\b/.test(t)) return "low";
  return "medium";
}

const slugify = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50);

/** Rupee amount in a prompt: ₹50,000 / rs 5000 / 50k / 2 lakh. */
function amountRupees(t: string): number | null {
  const m = t.match(/(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d+)?)\s*(k|lakh|lac)?/i)
    || t.match(/\b([\d,]+(?:\.\d+)?)\s*(k|lakh|lac)\b/i)
    || t.match(/\b(?:for|worth|of|at)\s+([\d,]{3,}(?:\.\d+)?)\b/i);
  if (!m) return null;
  let n = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(n) || n <= 0) return null;
  if (/^k$/i.test(m[2] ?? "")) n *= 1_000;
  if (/lakh|lac/i.test(m[2] ?? "")) n *= 100_000;
  return Math.round(n);
}

const MONTHS: Record<string, string> = {
  january: "01", february: "02", march: "03", april: "04", may: "05",
  june: "06", july: "07", august: "08", september: "09", october: "10",
  november: "11", december: "12",
};

export function routeDoPrompt(
  prompt: string, now: Date = new Date()
): DoRoute | null {
  const raw = prompt.trim();
  const t = raw.toLowerCase();
  if (!raw) return null;
  // Build intent wins: a long website/form/app brief falls through to
  // the generation parser even when it contains funnel/campaign/
  // ticket/whatsapp keywords as flows (Dec 21 funnel-report bug).
  if (isBuildBrief(raw)) return null;
  /* Parse FIRST. The Do-router used to run before the parser and
   * hijack creates whose prompt merely contained a tool keyword:
   * "create workflow when invoice paid send whatsapp" sent a
   * WhatsApp, "create website with enquiry form and ticket support"
   * created a ticket, "create automation for invoice reminder"
   * drafted a reminder, "delete workflow invoice reminder" too.
   * A create/generate/update/delete parse now only reaches a tool
   * through an allowlisted EXACT tool phrase (the tool's own verb +
   * object up front), never a keyword later in the prompt. */
  const parsed = parsePrompt(raw);
  // Named app actions + honest redirects are owned by the generic
  // parser/preview, never by a keyword tool: "record payment…"
  // is not invoice_status, "set stock…" is not stock_lookup,
  // "create pipeline…" is not an insights report.
  if (parsed.fields.action || honestRedirect(raw) ||
      (parsed.entity &&
       ["wiki", "attendance"].includes(parsed.entity)) ||
      (parsed.entity === "pos" && parsed.kind === "create"))
    return null;
  const exactToolPhrase =
    // desk.create_ticket: ticket is the direct object
    /^\s*(please\s+)?(create|open|raise|new|add)\s+(a\s+|an\s+|the\s+)?(support\s+)?(ticket|case|complaint)\b/i.test(raw) ||
    // desk assign/close, quotes accept/convert, invoice-from-quote
    /^\s*(assign|close|resolve|reopen|mark)\b[^.]*\b(ticket|case|quote)\b/i.test(raw) ||
    /^\s*accept\s+(the\s+)?quote\b/i.test(raw) ||
    /^\s*(convert\b[^.]*\bquote\b|(?:create|draft|make|generate)\s+(an?\s+)?invoice\s+(draft\s+)?from\b|invoice\s+(draft\s+)?from\b)/i.test(raw) ||
    // quotes.create_draft for a named deal
    /^\s*(create|draft|make|new|prepare)\s+(a\s+)?(quote|quotation|estimate)\s+for\s+(the\s+)?deal\b/i.test(raw) ||
    // books.reminder_draft: reminder is the direct object
    /^\s*(please\s+)?(draft|create|send|prepare)\s+(a\s+|an\s+|the\s+)?(payment\s+)?reminder\b/i.test(raw) ||
    /^\s*(remind|chase)\b[^.]*\b(invoice|payment|bill)\b/i.test(raw) ||
    // inventory PO draft
    /^\s*(draft|create|prepare|make|raise)\b[^.]{0,30}\b(purchase order|po draft|reorder)\b/i.test(raw) ||
    // whatsapp send: the prompt STARTS with the send instruction
    /^\s*(send\s+(a\s+)?whatsapp\b|whatsapp\s+\S)/i.test(raw) ||
    /\bwhatsapp\s+(bhejo|bhej do|anuppu|anuppunga)\b/i.test(raw) ||
    /\bstock\s+check\s+(karo|pannu|pannunga)\b/i.test(raw) ||
    // campaigns.send: send/blast, never launch (= create)
    /^\s*(send|blast)\s+(the\s+|a\s+)?campaign\b/i.test(raw) ||
    // linked follow-up / project tasks + milestones
    /^\s*(create|add|new)\s+(a\s+)?(follow[ -]?up\s+)?task\b/i.test(raw) ||
    /^\s*follow[ -]?up\b/i.test(raw) ||
    /^\s*add\s+task\b/i.test(raw) ||
    /^\s*(add|create)\s+(a\s+)?milestone\b/i.test(raw) ||
    // custom-module records
    /^\s*(add|create|new)\s+(a\s+)?record\b/i.test(raw) ||
    /^\s*(add|create)\s+(a\s+)?.+\b(module|app)\s+record\b/i.test(raw) ||
    /^\s*search\s+(custom\s+)?records?\b/i.test(raw) ||
    /^\s*search\s+.+\b(module|app)\s+records?\b/i.test(raw) ||
    // CRM tools with their own verbs
    /^\s*qualify\b[^.]*\blead\b/i.test(raw) ||
    /^\s*(customer 360|360|full profile|profile)\s+(of|for)\b/i.test(raw) ||
    /^\s*search\s+customers?\b/i.test(raw) ||
    // Report phrasing the parser can mis-kind ("Project Website
    // Launch status" — launch is a create verb, status the request)
    (/\b(stats|statistics|status|summary|progress|performance)\s*\??$/i.test(raw) &&
      !/^\s*(create|add|new|make|build|generate|launch|update|delete|remove)\b/i.test(raw));
  if (["create", "generate", "update", "delete"].includes(parsed.kind) &&
      !exactToolPhrase)
    return null;
  // Negative guards: a workflow/automation build (or a website/page
  // build) that mentions whatsapp/ticket/reminder as a flow never
  // runs those tools, whatever the parse confidence.
  const buildContext =
    /\b(workflows?|automations?)\b/i.test(raw) ||
    /^\s*(please\s+)?(create|build|make|design|generate|launch)\s+(a\s+|an\s+|the\s+)?(website|web\s?site|landing page|web\s?page|homepage|site|page)\b/i.test(raw);
  let m: RegExpMatchArray | null;

  /* ---- People / payroll (extra-strict tools) ---- */
  if (/\bpayroll\b/.test(t) &&
      /\b(summary|total|how much|show|report|net|gross|cost)\b/.test(t)) {
    const iso = t.match(/\b(\d{4})-(\d{2})\b/);
    const named = Object.keys(MONTHS).find((name) => t.includes(name));
    const year = t.match(/\b(20\d{2})\b/)?.[1] ?? String(now.getFullYear());
    const month = iso ? `${iso[1]}-${iso[2]}`
      : named ? `${year}-${MONTHS[named]}` : undefined;
    return {
      tool: "people.payroll_summary",
      args: month ? { month } : {},
      summary: "Payroll summary (aggregate, owner/admin only)",
    };
  }
  if (/\b(headcount|how many (employees|staff|people)|who is on leave|pending leave|leave requests|team size)\b/.test(t) &&
      !/\b(create|add|new|apply|request)\b[^.]*\bleave\b/.test(t))
    return {
      tool: "people.headcount", args: {},
      summary: "Headcount and leave summary",
    };

  /* ---- Analytics insights ---- */
  if (!/\bhot leads?\b/.test(t) &&
      /\b(revenue|pipeline|funnel|insights?|business summary|sales summary|deals? summary|how is (the )?business|conversion)\b/.test(t)) {
    const focus = /\bfunnel|conversion\b/.test(t) ? "funnel"
      : /\bpipeline|deals?\b/.test(t) && !/\brevenue\b/.test(t) ? "pipeline"
      : /\brevenue\b/.test(t) && !/\bpipeline\b/.test(t) ? "revenue" : "all";
    return {
      tool: "analytics.insights", args: { focus },
      summary: `${focus === "all" ? "Business" : focus} insights from real data`,
    };
  }

  /* ---- POS ---- */
  if (/\b(pos|z[ -]?report|day summary|counter sales|today'?s sales|sales today|today sales|billing summary)\b/.test(t) &&
      !/\b(create|add|new|record|start|begin|open)\b.*\b(order|table|sale|bill)\b/.test(t)) {
    const iso = t.match(/\b(\d{4}-\d{2}-\d{2})\b/)?.[1];
    const yesterday = /\byesterday\b/.test(t)
      ? new Date(now.getTime() - 86400000).toISOString().slice(0, 10)
      : undefined;
    return {
      tool: "pos.day_summary",
      args: iso || yesterday ? { date: iso ?? yesterday } : {},
      summary: "POS day summary",
    };
  }

  /* ---- Campaigns ---- */
  // "launch campaign Diwali offer" CREATES a campaign (parser);
  // only send/blast sends an existing one.
  if (/\b(send|blast)\b[^.]*\bcampaign\b/.test(t) ||
      /\bcampaign\b[^.]*\b(send|blast)\b/.test(t)) {
    const name = stripArticles(clean(
      raw.replace(/\b(send|blast|please|now)\b/gi, " ")
        .replace(/\bcampaign\b/i, " ")));
    if (!name) return null; // generic parser clarifies
    return {
      tool: "campaigns.send", args: {},
      resolve: { kind: "campaign", query: name, argKey: "campaign_id" },
      summary: `Send campaign “${name}” (consent-checked, approval required)`,
    };
  }
  if (!/\b(create|add|new|launch|make)\b[^.]*\bcampaign\b/.test(t) &&
      /\b(campaign\b[^.]*\b(stats|statistics|audience|performance)|subscribers?|segment stats|audience stats|how many subscribers)\b/.test(t)) {
    const named = raw.match(/\bcampaign\s+(.+?)\s+(?:stats|statistics|audience|performance)\b/i);
    return {
      tool: "campaigns.audience_stats", args: {},
      ...(named ? {
        resolve: {
          kind: "campaign" as const,
          query: stripArticles(named[1]), argKey: "campaign_id",
        },
      } : {}),
      summary: "Campaign subscriber/segment statistics",
    };
  }

  /* ---- WhatsApp (one consent-checked message) ---- */
  if (buildContext && !/^\s*(send\s+(a\s+)?whatsapp\b|whatsapp\s+\S)/i.test(raw)) {
    // fall through: the build parser owns this prompt
  } else {
  m = raw.match(/\b(?:send\s+)?whatsapp\s+(?:message\s+)?(?:to\s+)?(.+?)(?::|\bsaying\b|\bthat\b|\bmessage\b)\s*(.+)$/i)
    || raw.match(/\bsend\s+(?:a\s+)?whatsapp\s+to\s+(.+?)\s*:\s*(.+)$/i)
    // Hinglish/Tanglish: "Priya ko whatsapp bhejo order ready hai",
    // "Priya ku whatsapp anuppunga order ready"
    || raw.match(/^(.+?)\s+(?:ko|ku)\s+whatsapp\s+(?:bhejo|bhej do|anuppu|anuppunga|send pannu)\s+(.+)$/i)
    || raw.match(/\bwhatsapp\s+(?:bhejo|bhej do|anuppu|anuppunga)\s+(.+?)\s+(?:ko|ku)\s*[:\-]?\s*(.+)$/i);
  if (m && clean(m[2])) {
    return {
      tool: "whatsapp.send_message",
      args: { body: clean(m[2]) },
      resolve: { kind: "person", query: stripArticles(m[1]), argKey: "person" },
      summary: `WhatsApp ${stripArticles(m[1])} (consent-checked)`,
    };
  }
  if (/\bwhatsapp\b/.test(t) && /\b(send|message)\b/.test(t))
    return {
      tool: "whatsapp.send_message", args: { body: "" },
      resolve: { kind: "person", query: "", argKey: "person" },
      summary: "WhatsApp message — say who and what: “WhatsApp Priya: your order is ready”",
    };

  }
  /* ---- Desk ---- */
  m = raw.match(/\bassign\s+(?:ticket|case)\s+(.+?)\s+to\s+(.+)$/i);
  if (m) return {
    tool: "desk.assign_ticket", args: {},
    resolve: { kind: "case", query: stripArticles(m[1]), argKey: "case_id" },
    resolveSecond: { kind: "member", query: stripArticles(m[2]), argKey: "assignee_id" },
    summary: `Assign ticket “${stripArticles(m[1])}” to ${stripArticles(m[2])}`,
  };
  m = raw.match(/\b(close|resolve|reopen)\s+(?:ticket|case)\s+(.+)$/i)
    || raw.match(/\bmark\s+(?:ticket|case)\s+(.+?)\s+(?:as\s+)?(resolved|closed|open|in progress|waiting)\b/i);
  if (m) {
    const verb = m[1].toLowerCase();
    const isMark = verb !== "close" && verb !== "resolve" && verb !== "reopen";
    const status = isMark
      ? m[2].toLowerCase().replace(" ", "_")
      : verb === "close" ? "closed" : verb === "resolve" ? "resolved" : "open";
    const query = stripArticles(isMark ? m[1] : m[2]);
    return {
      tool: "desk.update_ticket_status", args: { status },
      resolve: { kind: "case", query, argKey: "case_id" },
      summary: `Mark ticket “${query}” ${status.replace("_", " ")}`,
    };
  }
  if (!buildContext &&
      /^\s*(please\s+)?(create|open|raise|new|add)\s+(a\s+|an\s+|the\s+)?(support\s+)?(ticket|case|complaint)\b/i.test(raw)) {
    const subject = stripArticles(clean(raw
      .replace(/\b(create|open|raise|new|add|please)\b/gi, " ")
      .replace(/\b(ticket|case|complaint)\b/i, " ")
      .replace(/^(for|about|regarding|:)\s+/i, "")
      .replace(/\b(urgent|high priority|low priority)\b/gi, " ")));
    if (subject.length >= 3) return {
      tool: "desk.create_ticket",
      args: { subject, priority: priorityOf(t) },
      summary: `Create ticket “${subject}”`,
    };
    return null;
  }

  /* ---- Books ---- */
  if (!buildContext && /\b(reminder|remind|chase)\b/.test(t) &&
      /\b(invoice|payment|bill)\b/.test(t) && !/\bremind me\b/.test(t)) {
    const query = stripArticles(clean(raw
      .replace(/\b(draft|create|send|prepare|please)\b/gi, " ")
      .replace(/\b(payment\s+)?reminder\b/gi, " ")
      .replace(/\b(remind|chase)\b/gi, " ")
      .replace(/\b(for|about|on)\b/gi, " ")
      .replace(/\binvoice\b/i, " ")));
    if (query) return {
      tool: "books.reminder_draft", args: {},
      resolve: { kind: "invoice", query, argKey: "invoice_id" },
      summary: `Draft payment reminder for “${query}” (nothing emailed)`,
    };
    return null;
  }
  // Invoice branch requires an invoice noun (or outstanding/owed/
  // receivables): bare "overdue tasks" is a task report, not Books.
  if (/\b(invoices?|bills?|outstanding|owed|receivables?)\b/.test(t) &&
      /\b(show|list|status|overdue|outstanding|how much|pending|summary|owed|receivables?)\b/.test(t) &&
      !/\b(create|new|add|draft|make)\b/.test(t)) {
    const filter = /\boverdue\b/.test(t) ? "overdue"
      : /\bpaid\b/.test(t) ? "paid" : "open";
    const named = raw.match(/\binvoice\s+(?:for\s+)?([A-Za-z0-9][\w -]{1,40})$/i);
    const query = named && !/^(status|summary|list)$/i.test(named[1].trim())
      ? stripArticles(named[1]) : undefined;
    return {
      tool: "books.invoice_status",
      args: { filter, ...(query ? { query } : {}) },
      summary: `${filter} invoice status from Books`,
    };
  }

  /* ---- Inventory ---- */
  if (/\b(purchase order|po draft|reorder)\b/.test(t) &&
      /\b(draft|create|prepare|make|raise)\b/.test(t)) {
    const forMatch = raw.match(/\bfor\s+(.+)$/i);
    const query = forMatch && !/\blow[ -]?stock\b/i.test(forMatch[1])
      ? stripArticles(forMatch[1].replace(/\b(low[ -]?stock|items?|products?)\b/gi, " "))
      : "";
    const qty = t.match(/\b(\d{1,6})\s*(units?|pcs|pieces)?\b/)?.[1];
    return {
      tool: "inventory.po_draft",
      args: query && qty ? { qty: Number(qty) } : {},
      ...(query ? {
        resolve: { kind: "product" as const, query, argKey: "product_id" },
      } : {}),
      summary: query
        ? `Draft purchase order for “${query}”`
        : "Draft purchase order for all low-stock items",
    };
  }
  if (/\b(low[ -]?stock|running low|reorder (alert|list|level)|stock alert)\b/.test(t))
    return {
      tool: "inventory.low_stock", args: {},
      summary: "Low-stock alert list",
    };
  m = raw.match(/\b(?:stock|inventory)\s+(?:of|for)\s+(.+)$/i)
    || raw.match(/\bhow many\s+(.+?)\s+(?:in stock|left|available)\b/i)
    || raw.match(/\bcheck stock\s+(?:of\s+)?(.+)$/i)
    // "stock check karo coconut oil ka" / "coconut oil ka stock" /
    // "coconut oil stock evlo iruku"
    || raw.match(/\bstock\s+check\s+(?:karo|pannu|pannunga)\s+(.+?)(?:\s+(?:ka|ki|ku|oda))?$/i)
    || raw.match(/^(.+?)\s+(?:ka|ki|oda)\s+stock\b/i)
    || raw.match(/^(.+?)\s+stock\s+(?:evlo|evvalavu|kitna|kitne)\b/i);
  if (m && stripArticles(m[1]).length >= 2) return {
    tool: "inventory.stock_lookup",
    args: { query: stripArticles(m[1]) },
    summary: `Stock lookup: ${stripArticles(m[1])}`,
  };

  /* ---- CRM follow-up task linked to a record ---- */
  // Plain "create task X" stays with the generic parser; the tool
  // path is for tasks linked to a named lead/contact/account/deal.
  m = raw.match(/\b(?:create|add|new)\s+(?:a\s+)?(?:follow[ -]?up\s+)?task\s+(.+?)\s+for\s+(lead|contact|account|deal|ticket|case)\s+(.+)$/i)
    || raw.match(/\bfollow[ -]?up\s+(?:task\s+)?for\s+(lead|contact|account|deal)\s+(.+)$/i);
  if (m) {
    const isFollowUpOnly = m.length === 3;
    const kindWord = (isFollowUpOnly ? m[1] : m[2]).toLowerCase();
    const queryRaw = isFollowUpOnly ? m[2] : m[3];
    const due = t.match(/\bin\s+(\d{1,3})\s+days?\b/);
    const query = stripArticles(clean(queryRaw
      .replace(/\bin\s+\d{1,3}\s+days?\b/gi, " ")
      .replace(/\btomorrow\b/gi, " ")));
    const title = isFollowUpOnly
      ? `Follow up with ${query}`
      : stripArticles(m[1]);
    if (query.length >= 2 && title.length >= 2) return {
      tool: "crm.create_task",
      args: {
        title,
        ...(due ? { due_days: Number(due[1]) }
          : /\btomorrow\b/.test(t) ? { due_days: 1 } : {}),
      },
      resolve: {
        kind: kindWord === "lead" ? "lead"
          : kindWord === "deal" ? "deal"
          : kindWord === "account" ? "account"
          : kindWord === "ticket" || kindWord === "case" ? "case"
          : "person",
        query, argKey: "related",
      },
      summary: `Create task “${title}” linked to ${kindWord} “${query}”`,
    };
  }


  /* ---- Projects ---- */
  m = raw.match(/\badd\s+task\s+(.+?)\s+to\s+(?:project\s+)?(.+)$/i)
    || raw.match(/\bcreate\s+(?:a\s+)?task\s+(.+?)\s+(?:in|for)\s+(?:project\s+)?(.+)$/i);
  if (m) return {
    tool: "projects.create_task",
    args: { title: stripArticles(m[1]), priority: priorityOf(t) },
    resolve: { kind: "project", query: stripArticles(m[2]), argKey: "project_id" },
    summary: `Add task “${stripArticles(m[1])}” to project “${stripArticles(m[2])}”`,
  };
  m = raw.match(/\b(?:add|create)\s+(?:a\s+)?milestone\s+(.+?)\s+(?:to|in|for)\s+(?:project\s+)?(.+)$/i);
  if (m) return {
    tool: "projects.create_milestone",
    args: { name: stripArticles(m[1]) },
    resolve: { kind: "project", query: stripArticles(m[2]), argKey: "project_id" },
    summary: `Add milestone “${stripArticles(m[1])}” to project “${stripArticles(m[2])}”`,
  };
  if (/\b(project|projects)\b/.test(t) &&
      /\b(status|summary|progress|how is|show|list)\b/.test(t)) {
    const named = raw.match(/\bproject\s+(.+?)(?:\s+(?:status|summary|progress))?$/i);
    const query = named && !/^(status|summary|progress|list)$/i.test(named[1].trim())
      ? stripArticles(named[1].replace(/\b(status|summary|progress)\b/gi, " "))
      : "";
    return {
      tool: "projects.summary", args: {},
      ...(query ? {
        resolve: { kind: "project" as const, query, argKey: "project_id" },
      } : {}),
      summary: query ? `Project summary: ${query}` : "Projects summary",
    };
  }

  /* ---- Quotes / Books-from-quote (Phase 4 tools, now reachable) ---- */
  // "create invoice from quote X" / "convert quote X to invoice"
  m = raw.match(/\b(?:create|draft|make|generate)\s+(?:an?\s+)?invoice\s+(?:draft\s+)?from\s+(?:the\s+)?(?:accepted\s+)?quote\s+(.+)$/i)
    || raw.match(/\bconvert\s+(?:the\s+)?quote\s+(.+?)\s+(?:in)?to\s+(?:an?\s+)?invoice\b/i)
    || raw.match(/\binvoice\s+(?:draft\s+)?from\s+(?:the\s+)?(?:accepted\s+)?quote\s+(.+)$/i);
  if (m && stripArticles(m[1]).length >= 2) return {
    tool: "books.invoice_draft_from_quote", args: {},
    resolve: { kind: "quote", query: stripArticles(m[1]), argKey: "quote_id" },
    summary: `Create invoice DRAFT from quote “${stripArticles(m[1])}” (accepted quotes only, nothing sent)`,
  };
  // "mark quote X accepted" / "accept quote X" / "quote X accepted"
  m = raw.match(/\bmark\s+(?:the\s+)?quote\s+(.+?)\s+(?:as\s+)?accepted\b/i)
    || raw.match(/\baccept\s+(?:the\s+)?quote\s+(.+)$/i)
    || raw.match(/\bquote\s+(.+?)\s+(?:is\s+)?accepted\b/i);
  if (m && stripArticles(m[1]).length >= 2) return {
    tool: "quotes.mark_accepted", args: {},
    resolve: { kind: "quote", query: stripArticles(m[1]), argKey: "quote_id" },
    summary: `Mark quote “${stripArticles(m[1])}” accepted (only if the customer said yes)`,
  };
  // "create quote for deal X worth 50000" — needs a named deal AND
  // an amount; otherwise the generic parser's shallow quote applies.
  m = raw.match(/\b(?:create|draft|make|new|prepare)\s+(?:a\s+)?(?:quote|quotation|estimate)\s+for\s+(?:the\s+)?deal\s+(.+)$/i);
  if (m) {
    const amount = amountRupees(t);
    const dealQuery = stripArticles(clean(m[1]
      .replace(/\b(?:worth|for|of|at)\s+(?:₹|rs\.?|inr)?\s*[\d,]+(?:\.\d+)?\s*(?:k|lakh|lac)?\b/gi, " ")
      .replace(/[:\-]\s*$/, "")));
    if (amount && dealQuery.length >= 2) return {
      tool: "quotes.create_draft",
      args: {
        items: [{
          description: `Quote for ${dealQuery}`, qty: 1,
          unit_price_paise: amount * 100,
        }],
      },
      resolve: { kind: "deal", query: dealQuery, argKey: "deal_id" },
      summary: `Draft quote for deal “${dealQuery}” — ₹${amount.toLocaleString("en-IN")} before GST (not sent)`,
    };
    return null;
  }

  /* ---- Custom modules (Phase 5 tools, now reachable) ---- */
  m = raw.match(/\bsearch\s+(?:custom\s+)?records?\s+in\s+(?:the\s+)?(.+?)\s+(?:module|app)\s+for\s+(.+)$/i)
    || raw.match(/\bsearch\s+(?:the\s+)?(.+?)\s+(?:module|app)\s+records?\s+for\s+(.+)$/i);
  if (m) return {
    tool: "custom.search_records",
    args: { query: stripArticles(m[2]), module_slug: slugify(stripArticles(m[1])) },
    summary: `Search ${stripArticles(m[1])} records for “${stripArticles(m[2])}”`,
  };
  m = raw.match(/\bsearch\s+custom\s+records?\s+for\s+(.+)$/i);
  if (m) return {
    tool: "custom.search_records",
    args: { query: stripArticles(m[1]) },
    summary: `Search custom-module records for “${stripArticles(m[1])}”`,
  };
  // "add record to <module>: <title> [key=value …]"
  m = raw.match(/\b(?:add|create|new)\s+(?:a\s+)?record\s+(?:in|to)\s+(?:the\s+)?(.+?)\s*(?:module|app)?\s*[:\-]\s*(.+)$/i)
    || raw.match(/\b(?:add|create)\s+(?:a\s+)?(.+?)\s+(?:module|app)\s+record\s*[:\-]?\s*(.+)$/i);
  if (m && stripArticles(m[2]).length >= 2) {
    const values: Record<string, string> = {};
    const title = stripArticles(clean(m[2].replace(
      /\b([a-z][a-z0-9_]*)\s*=\s*([^,]+)/gi,
      (_all, k: string, v: string) => {
        values[k.toLowerCase()] = clean(v);
        return " ";
      })));
    if (title.length >= 2) return {
      tool: "custom.create_record",
      args: {
        module_slug: slugify(stripArticles(m[1])), title,
        ...(Object.keys(values).length ? { values } : {}),
      },
      summary: `Create ${stripArticles(m[1])} record “${title}” (published modules only)`,
    };
  }

  /* ---- CRM tools from Phase 4, now reachable by chat ---- */
  m = raw.match(/\bqualify\s+(?:lead\s+)?(.+)$/i);
  if (m && /\blead\b/.test(t)) return {
    tool: "crm.qualify_lead", args: {},
    resolve: { kind: "lead", query: stripArticles(m[1]), argKey: "lead_id" },
    summary: `Qualify lead “${stripArticles(m[1])}” (deal + follow-up task)`,
  };
  m = raw.match(/\b(?:customer 360|360|full profile|profile)\s+(?:of|for)\s+(.+)$/i);
  if (m) return {
    tool: "crm.customer_360", args: {},
    resolve: { kind: "person", query: stripArticles(m[1]), argKey: "person360" },
    summary: `Customer 360: ${stripArticles(m[1])}`,
  };
  m = raw.match(/\bsearch\s+customers?\s+(?:for\s+)?(.+)$/i);
  if (m) return {
    tool: "crm.search_customers",
    args: { query: stripArticles(m[1]) },
    summary: `Search customers: ${stripArticles(m[1])}`,
  };

  return null;
}
