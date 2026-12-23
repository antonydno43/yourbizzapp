/**
 * Urbis AI parser — YourBizz's own deterministic language engine.
 * Zero external AI calls. Turns plain-English (incl. Indian English and
 * basic Tamil/Hindi command words) into a structured action that the UI
 * shows as a confirmation card. Nothing executes from here.
 */
export type UrbisEntity = "lead"|"deal"|"contact"|"account"|"task"|"invoice"|"ticket"|"product"|"employee"|"appointment"|"note"|"page"|"form"|"module"|"workflow"|"campaign"|"project"|"quote"|"expense"|"order"|"supplier"|"sequence"|"leave"|"wiki"|"attendance"|"pos";
export type UrbisKind = "create"|"update"|"delete"|"search"|"report"|"generate"|"clarify"|"unknown";
import { semanticEntityScores, isAmbiguous, fuzzyVerbPos, editDistance, stem, type EntityScore } from "./semantics.ts";
import { isPlaceholderSlot, resolveBracketSlots } from "./brief-spec.ts";
export interface ParsedAction {
  kind: UrbisKind; entity: UrbisEntity | null; prompt: string;
  fields: Record<string, string | number | null>;
  targetQuery: string | null; summary: string; confidence: number;
  clarify?: { question: string; options: string[] };
  /** What a clarify answer supplies (drives clarify memory). */
  awaiting?: "name" | "amount" | "date" | "target" | "choice";
}

const ENTITY_WORDS: [UrbisEntity, RegExp][] = [
  ["lead", /\b(leads?|enquir(?:y|ies)|prospects?)\b/i],
  ["deal", /\b(deals?|opportunit(?:y|ies))\b/i],
  ["contact", /\bcontacts?\b/i],
  ["account", /\b(accounts?|compan(?:y|ies)|clients?|customers?)\b/i],
  ["task", /\b(tasks?|to-?dos?|reminders?)\b/i],
  ["invoice", /\b(invoices?|bills?)\b/i],
  ["ticket", /\b(tickets?|cases?|complaints?)\b/i],
  ["product", /\b(products?|items?)\b/i],
  ["employee", /\b(employees?|staff|team members?)\b/i],
  ["appointment", /\b(appointments?|bookings?|meetings?)\b/i],
  ["note", /\bnotes?\b/i],
  ["page", /\b(pages?|websites?|landing page|site)\b/i],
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
  ["leave", /\b(leave requests?|time off)\b/i],
];
const CREATE = /\b(add|create|new|make|build|generate|set up|setup|insert|register|raise|book|schedule|bill|launch|start|prepare|draft|design|open|enrol|enroll|spin up|put together|automate|want|need|record|log|enter|submit|apply|hire|onboard|write|compose|fix|arrange|ser|seru|serunga|jodo|banao|bana do|bana dijiye|bana|naya|kholo|likho|rakho|lagao|uruvakku|uruvakkunga|seyyu|sey|podu|podunga|thira|thiranga|ezhudhu|pannu|pannunga|panna|create pannu|create pannunga|add pannu|add pannunga|ready pannu|ready pannunga|book pannu|book pannunga|venum|chahiye|darj karo|darj|karo|remind me)\b/i;
const DELETE = /\b(delete|remove|erase|drop|discard|trash|purge|hatao|hata do|mitao|mita do|azhi|azhiyu|neekku|neekunga|delete pannu|delete pannunga|remove pannu)\b/i;
const UPDATE = /\b(update|change|edit|move|mark|set|assign|complete|finish|close|resolve|reopen|rename|reschedule|postpone|pause|resume|activate|deactivate|publish|unpublish|archive|paid|approve|reject|decline|accept|convert|escalate|reassign|extend|renew|maathu|maathunga|badlo|badal do|update pannu|change pannu)\b/i;
const NEGATION = /\b(don't|do not|never|dont|no need to|stop)\b[^.]*\b(delete|remove|erase|create|add|update|change)\b/i;
const SEARCH = /\b(find|search|show|list|who|where|get|display|check|view|lookup|look up|fetch|tell me|kaattu|kaatunga|kaattunga|dikhao|dikha do|thedu|dhoondho|batao|bata do|paaru)\b/i;
const REPORT = /\b(how many|how much|total|count|report|summary|stats|statistics|performance|audience|overdue|pending|revenue|sales|collection|outstanding|evlo|evvalavu|kitna|kitne|kitni)\b/i;
const STAGES = ["Qualification","Discovery","Needs Analysis","Proposal","Negotiation","Closed Won","Closed Lost"];

/**
 * A long BUILD brief (website/page/form/app/storefront with structure:
 * sections, nav, F1..F10 flows, TASK/ROLE headers, fields, must-create
 * lists) is a generation request — build intent beats every report /
 * insight / Do-tool keyword that merely appears inside it ("funnel",
 * "campaign", "ticket", "whatsapp"…). Dec 21 live bug: ram's TASK/F1-F10
 * storefront brief answered with a CRM funnel report because the
 * Do-router matched "funnel" in F10 before the parser ever ran.
 * Short questions ("show funnel", "how many leads") are NOT briefs.
 */
export function isBuildBrief(promptRaw: string): boolean {
  // A TASK:/ROLE: header is brief framing, never a task record.
  const prompt = promptRaw.trim()
    .replace(/^\s*(task|role)\s*:\s*/i, "")
    .replace(/^\s*task\s+(?=(create|build|design|generate|make|launch|develop)\b)/i, "");
  // An explicit record command stays that record, however much
  // website vocabulary its title carries ("create task update the
  // website hero section").
  if (/^\s*(please\s+)?(create|add|new|raise|book|schedule)\s+(a\s+|an\s+|the\s+)?(task|reminder|ticket|case|complaint|lead|deal|invoice|contact|appointment|booking)\b/i
      .test(prompt)) return false;
  // "add milestone Design Done to project Website Redesign": the
  // design/website words are the milestone/project names, not a brief.
  if (/^\s*(please\s+)?(add|create|new)\s+(a\s+|an\s+|the\s+)?milestone\b/i
      .test(prompt)) return false;
  const artefact =
    /\b(website|web\s?site|landing page|web\s?page|homepage|home page|storefront|microsite|portal|site|page|form|questionnaire|survey|app|module|tracker)\b/i
      .test(prompt);
  if (!artefact) return false;
  const flowMarkers = (prompt.match(/\bF\d{1,2}\b/g) ?? []).length;
  const structure =
    flowMarkers >= 2 ||
    /\b(sections?|nav|navigation|hero|footer|gallery|menu|fields?|flows?|must create|checkout|reservation|newsletter|tagline|palette|layout|design|reviews?|testimonials?|hamburger|sticky)\b/i
      .test(prompt);
  if (!structure) return false;
  const buildVerb =
    /\b(create|build|design|generate|make|launch|develop|prepare|draft|set up|spin up)\b/i
      .test(prompt);
  const briefHeader = /^\s*(task|role)\b/im.test(promptRaw) || flowMarkers >= 2;
  if (!buildVerb && !briefHeader) return false;
  // A report question that merely mentions a website stays a report:
  // "show me the funnel report for our website performance this month
  // with revenue, conversion and pipeline numbers in detail please…"
  const head = prompt.slice(0, 120);
  if (/^\s*(please\s+)?(show|list|how many|how much|what is|give me|report|summary)\b/i.test(head) &&
      !/\b(create|build|design|generate|make|launch|develop)\b/i.test(head) &&
      flowMarkers < 2)
    return false;
  // Artefact + structure + build verb is a brief at ANY length —
  // "build a coffee shop website with hero menu gallery" (51 chars)
  // used to fall through and become a task. Length only ever
  // mattered as a proxy for structure; structure is checked directly.
  return true;
}

/** Core confirm-card fields per entity — rendered even when empty so
 *  a missing amount/date can be filled on the card, never silently
 *  defaulted to ₹0 / tomorrow. */
export function coreFieldsFor(
  entity: UrbisEntity | null, kind: UrbisKind
): string[] {
  if (!entity || !["create", "generate", "update", "clarify"].includes(kind))
    return [];
  const base: Partial<Record<UrbisEntity, string[]>> = {
    lead: ["name", "phone", "email"],
    contact: ["name", "phone", "email"],
    account: ["name", "phone", "city"],
    deal: ["name", "amount", "stage", "date"],
    task: ["name", "date", "priority"],
    invoice: ["name", "amount", "date"],
    ticket: ["name", "priority"],
    product: ["name", "amount"],
    employee: ["name", "phone", "email"],
    appointment: ["name", "date", "time", "phone"],
    page: ["name"], form: ["name"], module: ["name"], workflow: ["name"],
    campaign: ["name", "amount", "date"],
    project: ["name", "amount", "date"],
    quote: ["name", "amount", "date"],
    expense: ["name", "amount", "date"],
    order: ["name", "amount"],
    supplier: ["name", "phone", "email"],
    sequence: ["name"],
    leave: ["name", "date", "leaveType"],
    wiki: ["name"],
    attendance: ["name", "date", "status"],
    pos: ["name", "amount"],
  };
  return base[entity] ?? ["name"];
}

/** Entities whose create must never silently default the amount. */
export const AMOUNT_REQUIRED: UrbisEntity[] = [
  "invoice", "deal", "product", "order", "quote", "expense", "pos",
];

/**
 * Preview-time patchability: can Urbis actually apply this update?
 * The confirm card must never be offered for a change execute would
 * reject ("update form Contact add phone field" used to confirm-then-
 * fail). Mirrors the patch map in urbis-actions executeUrbis.
 */
export function describeUpdatePatch(parsed: ParsedAction): {
  patchable: boolean; changes: string[]; reason?: string;
} {
  const { entity, fields: f, prompt } = parsed;
  const changes: string[] = [];
  if (!entity) return { patchable: false, changes, reason: "no record type" };
  const t = prompt.toLowerCase();
  if (f.newName) changes.push(`rename to "${f.newName}"`);
  if (entity === "deal" && f.stage) changes.push(`stage → ${f.stage}`);
  if (f.amount && ["deal", "product", "campaign", "project", "quote"].includes(entity))
    changes.push(entity === "campaign" || entity === "project"
      ? `budget → ₹${Number(f.amount).toLocaleString("en-IN")}`
      : `amount → ₹${Number(f.amount).toLocaleString("en-IN")}`);
  if (f.phone && ["lead", "contact", "account", "employee", "supplier"].includes(entity))
    changes.push(`phone → ${f.phone}`);
  if (f.email && ["lead", "contact", "employee", "supplier"].includes(entity))
    changes.push(`email → ${f.email}`);
  if (f.status && ["campaign", "project", "quote", "order", "task", "ticket",
      "appointment", "sequence"].includes(entity))
    changes.push(`status → ${String(f.status).replace(/_/g, " ")}`);
  if (entity === "task" && /\b(complete|finish|done|close)\b/.test(t) && !f.status)
    changes.push("status → done");
  if (entity === "ticket" && /\b(close|resolve)\b/.test(t) && !f.status)
    changes.push("status → resolved");
  if (entity === "ticket" && /\breopen\b/.test(t)) changes.push("status → open");
  if (entity === "invoice" && /\bpaid\b/.test(t) &&
      f.action !== "record_payment")
    changes.push("record full payment (mark paid)");
  // Named Books/Inventory actions (fields.action from parsePrompt):
  // each maps to a real execute branch, never a confirm-then-fail.
  if (entity === "invoice" && f.action === "send_invoice")
    changes.push("email this invoice to the customer from Books");
  if (entity === "invoice" && f.action === "record_payment" && f.amount)
    changes.push(
      `record payment of ₹${Number(f.amount).toLocaleString("en-IN")} against this invoice`);
  if (entity === "invoice" && f.action === "credit_note" && f.amount)
    changes.push(
      `issue a credit note of ₹${Number(f.amount).toLocaleString("en-IN")} against this invoice (balance reduced, capped at the invoice total)`);
  if (entity === "product" && f.action === "stock_set" && f.stockQty != null)
    changes.push(`set stock to ${Number(f.stockQty)} (manager-only, adjustment logged)`);
  if (entity === "product" && f.action === "stock_delta" && f.stockDelta != null)
    changes.push(
      `${Number(f.stockDelta) > 0 ? "add" : "remove"} ${Math.abs(Number(f.stockDelta))} from stock (manager-only, adjustment logged, never below 0)`);
  if (f.priority && ["task", "ticket"].includes(entity))
    changes.push(`priority → ${f.priority}`);
  if (f.date && entity === "task") changes.push(`due date → ${f.date}`);
  if (f.date && entity === "deal") changes.push(`expected close → ${f.date}`);
  if (f.date && entity === "appointment")
    changes.push(`reschedule → ${f.date}${f.time ? ` ${f.time}` : ""}`);
  if (f.date && entity === "project") changes.push(`due date → ${f.date}`);
  if (f.date && entity === "campaign") changes.push(`start date → ${f.date}`);
  if (entity === "workflow" && /\b(pause|deactivate|disable|stop)\b/.test(t))
    changes.push("pause workflow");
  if (entity === "workflow" && /\b(resume|activate|enable|start)\b/.test(t))
    changes.push("activate workflow");
  if (entity === "form" && /\b(deactivate|disable|pause|close|unpublish)\b/.test(t))
    changes.push("deactivate form");
  if (entity === "form" && /\b(activate|enable|reopen|publish)\b/.test(t) &&
      !/\bunpublish\b/.test(t))
    changes.push("activate form");
  if (entity === "page" && /\bunpublish\b/.test(t)) changes.push("unpublish page");
  if (changes.length) return { patchable: true, changes };
  const reason = entity === "page" && /\bpublish\b/.test(t)
    ? "Publishing is done from the Pages builder after review, so a blank or half-ready page never goes live by prompt."
    : entity === "form"
    ? "Form fields and design are edited in the Forms builder — Urbis can rename, activate or deactivate a form by prompt."
    : entity === "page"
    ? "Page content and design are edited in the Pages builder — Urbis can rename or unpublish a page by prompt."
    : entity === "module"
    ? "Module fields are edited in Custom modules — Urbis can rename a module by prompt."
    : entity === "workflow"
    ? "Workflow triggers and actions are edited in the Automation builder — Urbis can rename, pause or resume a workflow by prompt."
    : entity === "invoice"
    ? "Invoice amounts and lines are edited in Books — Urbis can send an invoice, record a payment, issue a credit note or mark it paid by prompt (name the invoice and, for payment/credit, the amount)."
    : entity === "product"
    ? "Product details are edited in Inventory — Urbis can rename, reprice or update stock by prompt (\"set stock of Rice to 50\", manager-only)."
    : `I could not tell what to change on that ${entity}. Try naming the field, e.g. "update ${entity} <name> status …", "rename ${entity} <name> to <new name>", or open it in its app.`;
  return { patchable: false, changes, reason };
}
const CITIES = ["Chennai","Mumbai","Delhi","Bengaluru","Bangalore","Hyderabad","Pune","Kolkata","Ahmedabad","Jaipur","Coimbatore","Madurai","Salem","Trichy","Kochi","Lucknow","Indore","Surat","Nagpur","Patna"];

export function extractAmount(text: string): number | null {
  // A negative amount is not a positive one: "invoice for Ravi
  // -5000" / "worth -1 lakh" must clarify, never sign-flip into a
  // ₹5000 create. Same for absurd magnitudes (> ₹100 crore): no
  // silent truncation/overflow into a real record.
  if (/(?:^|[\s:(])-\s*(?:₹|rs\.?|inr)?\s*\d/.test(text.toLowerCase()))
    return null;
  // A phone number is not an amount: "+91 98765 43210" must not leak
  // 98765 as a value. Strip phone-shaped digit runs (spaced or not)
  // before looking for money.
  const t = text.toLowerCase().replace(/,/g, "")
    .replace(/(?:\+91[\s-]?)?[6-9]\d{4}[\s-]\d{5}\b/g, " ")
    .replace(/(?<!\d)(?:\+91)?[6-9]\d{9}(?!\d)/g, " ");
  let m = t.match(/(?:₹|rs\.?|inr|rupees?)\s*([\d.]+)\s*(lakh|lakhs|lac|crore|cr|k)?/)
       || t.match(/\b([\d.]+)\s*(lakh|lakhs|lac|crore|cr|k)\b/)
       || t.match(/\b(?:amount|value|price|for|of)\s+(?:₹|rs\.?)?\s*([\d.]{3,})/);
  if (!m) {
    const bare = t.match(/(?<![\d.])(\d{4,7})(?![\d.])/);
    return bare && !/^[6-9]\d{9}$/.test(bare[1]) ? +bare[1] : null;
  }
  let n = parseFloat(m[1]); if (!isFinite(n)) return null;
  const unit = m[2] ?? "";
  if (/lakh|lac/.test(unit)) n *= 100000;
  else if (/crore|cr/.test(unit)) n *= 10000000;
  else if (unit === "k") n *= 1000;
  n = Math.round(n);
  return n > 0 && n <= 1_000_000_000 ? n : null;
}
export function extractPhone(text: string): string | null {
  const m = text.replace(/[\s-]/g, "").match(/(?<!\d)(?:\+91)?([6-9]\d{9})(?!\d)/);
  return m ? m[1] : null;
}
export function extractEmail(text: string): string | null {
  const m = text.match(/[\w.+-]+@[\w-]+\.[\w.]+/); return m ? m[0].toLowerCase() : null;
}
export function extractDate(text: string, now = new Date()): string | null {
  const t = text.toLowerCase(); const d = new Date(now); d.setHours(10,0,0,0);
  const iso = (x: Date) => `${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,"0")}-${String(x.getDate()).padStart(2,"0")}`;
  if (/day after tomorrow/.test(t)) { d.setDate(d.getDate()+2); return iso(d); }
  if (/\btoday\b|innikku|aaj/.test(t)) return iso(d);
  if (/\btomorrow\b|naalaikku|\bkal\b/.test(t)) { d.setDate(d.getDate()+1); return iso(d); }
  const inDays = t.match(/in (\d+) days?/); if (inDays) { d.setDate(d.getDate()+ +inDays[1]); return iso(d); }
  const days = ["sunday","monday","tuesday","wednesday","thursday","friday","saturday"];
  for (let i=0;i<7;i++) if (new RegExp(`\\b(next )?${days[i]}\\b`).test(t)) {
    let add = (i - d.getDay() + 7) % 7; if (add===0 || /\bnext\b/.test(t)) add += add===0?7:0;
    d.setDate(d.getDate()+add); return iso(d);
  }
  const months: Record<string,number> = {jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11};
  const dm = t.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*/);
  if (dm) { const x=new Date(d.getFullYear(),months[dm[2]],+dm[1]); if (x<d) x.setFullYear(x.getFullYear()+1); return iso(x); }
  const md = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})\b/);
  if (md) { const x=new Date(d.getFullYear(),months[md[1]],+md[2]); if (x<d) x.setFullYear(x.getFullYear()+1); return iso(x); }
  return null;
}
function cleanName(raw: string): string {
  return raw.replace(/\b(phone|mobile|email|from|in|at|for|with|amount|value|price|budget|stage|priority|tomorrow|today|next|due|on|by|gst|plus|and|worth|when|whenever|about|regarding)\b.*$/i,"")
    .replace(/^(about|regarding)\s+/i,"")
    .replace(/\bto\s+(the\s+)?team\b.*$/i,"")
    .replace(/\b(lead|prospect|enquiry|inquiry|contact|deal|opportunity|ticket|case|complaint|grievance|task|todo|reminder|invoice|bill|receipt|proforma|appointment|booking|slot|landing page|page|website|webpage|homepage|microsite|portal|site|form|questionnaire|survey|application|registration|enrolment|module|tracker|workflow|automation|rule|add|create|make|new|pannu|pannunga|panna|banao|bana|hatao|uruvakku|uruvakkunga|venum|chahiye|darj|karo|podu|podunga|ser|seru|serunga|jodo|kholo|likho|rakho|ku|ke|ka|ki|ko|liye|saath|do|hai)\b/gi," ").replace(/[₹\d.,]+/g," ").replace(/\s+/g," ").trim().replace(/^(my|the|a|an|new)\s+/i,"").replace(/\b\w/g,c=>c.toUpperCase());
}
/** Record names keep their words ("Website Redesign" project); only
 * trailing field phrases are cut. Page/form names use cleanName. */
function cleanRecordName(raw: string): string {
  return raw.replace(/\b(phone|mobile|email|budget|amount|value|price|worth|due|tomorrow|today|next|on|by|for|with|from|in|at|gst|plus|and|when|whenever)\b.*$/i, "")
    .replace(/[₹\d.,]+/g, " ").replace(/\s+/g, " ").trim()
    .replace(/^(my|the|a|an|new)\s+/i, "").replace(/\b\w/g, (c) => c.toUpperCase());
}

/** "3pm" / "3:30 pm" / "15:30" → "15:30" (24h), else null. */
export function extractTime(text: string): string | null {
  const m = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i)
    || text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (!m) return null;
  let h = +m[1];
  const min = m[2] ? +m[2] : 0;
  const ap = (m[3] ?? "").toLowerCase();
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/** Junk record names ("s", "123", "!!!") never create a record. */
export function isJunkName(name: string): boolean {
  const v = name.trim();
  return v.length < 3 || !/\p{L}/u.test(v);
}

const STATUS_WORDS: Record<string, string> = {
  planned: "planned", active: "active", paused: "paused", pause: "paused",
  completed: "completed", complete: "completed", cancelled: "cancelled",
  canceled: "cancelled", confirmed: "confirmed", fulfilled: "fulfilled",
  shipped: "fulfilled", delivered: "fulfilled", invoiced: "invoiced",
  draft: "draft", sent: "sent", accepted: "accepted", rejected: "rejected",
  expired: "expired", open: "open", resolved: "resolved", closed: "closed",
  done: "done", booked: "booked",
};
/** Explicit status phrase: "status shipped", "mark … as completed",
 *  "to on hold". Bare verbs (complete/close) are handled per entity. */
function extractStatus(prompt: string): string | null {
  const t = prompt.toLowerCase();
  if (/\bon[ _-]?hold\b/.test(t)) return "on_hold";
  if (/\bno[ _-]?show\b/.test(t)) return "no_show";
  const m = t.match(/\bstatus\s+(?:to\s+|as\s+)?([a-z]+)\b/)
    || t.match(/\bmark\b[^.]*\bas\s+([a-z]+)\s*$/)
    || t.match(/\b(?:move|change|set)\b[^.]*\bto\s+(planned|active|paused|completed|cancelled|confirmed|fulfilled|shipped|delivered|invoiced|draft|sent|accepted|rejected|expired|resolved|closed|done)\s*$/);
  return m ? STATUS_WORDS[m[1]] ?? null : null;
}

const ENTITY_NOUN: Partial<Record<UrbisEntity, string>> = {
  lead: "leads?|enquir(?:y|ies)|prospects?",
  deal: "deals?|opportunit(?:y|ies)",
  contact: "contacts?",
  account: "accounts?|compan(?:y|ies)|clients?|customers?",
  task: "tasks?|to-?dos?|reminders?|follow-?ups?",
  invoice: "invoices?|bills?",
  ticket: "tickets?|cases?|complaints?|grievances?",
  product: "products?|items?",
  employee: "employees?|staff|team members?|workers?|teammates?",
  appointment: "appointments?|bookings?|meetings?|calendar",
  page: "pages?|websites?|landing pages?|sites?",
  form: "forms?|questionnaires?|surveys?",
  module: "modules?|apps?|trackers?",
  workflow: "workflows?|automations?|rules?",
  campaign: "campaigns?|blasts?|newsletters?|promotions?|promos?",
  project: "projects?",
  quote: "quotes?|quotations?|estimates?",
  expense: "expenses?|spends?",
  order: "orders?",
  supplier: "suppliers?|vendors?|distributors?|wholesalers?|manufacturers?",
  sequence: "sequences?|cadences?",
  leave: "leave requests?|leave",
  wiki: "wiki pages?|wiki articles?|wiki|articles?|sops?|knowledge base|handbooks?|playbooks?",
  pos: "pos sales?|pos orders?|counter sales?|counter bills?|table bills?",
};
/**
 * The record an update/delete/search/report names, with the change
 * phrase stripped: "move deal Acme Website to Proposal" → "Acme
 * Website" (stage is the change, not part of the name); "mark task
 * Call bank complete" → "Call Bank"; "update order Acme status
 * shipped" → "Acme"; "delete page Salon" → "Salon". Returns "" when
 * no record is named ("show tasks", "overdue invoices").
 */
export function extractTarget(prompt: string, entity: UrbisEntity): string {
  const noun = ENTITY_NOUN[entity];
  if (!noun) return "";
  let rest = "";
  const after = prompt.match(new RegExp(`\\b(?:${noun})\\b\\s+(.+)$`, "i"));
  if (after) rest = after[1];
  else {
    // Mistyped entity noun ("delete the taks Call Bank", "show
    // invoces"): the record name follows the fuzzy noun token.
    const nounWords = noun.split("|").map((w) =>
      w.replace(/[^a-z]/gi, "").replace(/s$/, "")).filter((w) => w.length >= 3);
    const toks = [...prompt.matchAll(/[A-Za-z][A-Za-z'-]*/g)];
    for (const tok of toks) {
      const low = tok[0].toLowerCase();
      if (low.length < 3) continue;
      if (nounWords.some((w) => w[0] === low[0] &&
          editDistance(stem(low), stem(w), 1) <= 1)) {
        rest = prompt.slice((tok.index ?? 0) + tok[0].length).trim();
        break;
      }
    }
  }
  if (!rest) {
    // "delete Salon page" / "find Sneha" (verb + name, noun trailing
    // or absent).
    const before = prompt.match(
      new RegExp(`^\\s*(?:please\\s+)?(?:delete|remove|update|change|edit|rename|find|search|show|list|get|display|move|mark|close|resolve|reopen|pause|resume|reschedule)\\s+(?:the\\s+|a\\s+|an\\s+)?(.+?)\\s+(?:${noun})\\b`, "i"));
    if (before) rest = before[1];
    else if (/^\s*(find|search|show|list|get|display)\b/i.test(prompt)) {
      const bare = prompt.replace(
        /^\s*(please\s+)?(find|search|show|list|get|display)\s+(me\s+)?/i, "");
      if (!new RegExp(`\\b(?:${noun})\\b`, "i").test(bare)) rest = bare;
    }
  }
  if (!rest) return "";
  rest = rest
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\b(?:to|as)\s+(?:qualification|discovery|needs analysis|proposal|negotiation|closed won|closed lost)\b.*$/i, " ")
    .replace(/\b(?:status|budget|amount|value|price|phone|mobile|email|priority|stage|due|add|rename|called|named)\b.*$/i, " ")
    .replace(/\b(?:to|on|by|at|for)\s+(?:tomorrow|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next\b.*|\d{1,2}(?:st|nd|rd|th)?\b.*)$/i, " ")
    .replace(/\b(?:as\s+)?(?:tomorrow|today|todays|complete|completed|done|close|closed|resolve|resolved|reopen|paid|urgent|high|medium|low|as|in|from|are|is|kaattu|kaatunga|dikhao|batao|iruku|irukku|hai|hain)\s*$/i, " ")
    .replace(/\b(?:are|is)\s+(?:low\s+in\s+stock|due|pending|overdue|open)\b.*$/i, " ")
    .replace(/\b(?:stats|statistics|performance|audience|summary|report|list|details?)\s*$/i, " ")
    // Report filters are not record names: "deals won this month",
    // "total expenses this month", "tasks due tomorrow".
    .replace(/\b(?:this|last|next)\s+(?:month|week|year)\b/gi, " ")
    .replace(/\b(?:aaye|aaya|is mahine|mahine|intha|indha|month|week)\b/gi, " ")
    .replace(/\b(?:won|lost|due|sum|total|open|pending|overdue|outstanding|today|tomorrow|yesterday)\b/gi, " ")
    .replace(/[₹\d][\d,.]*\s*(?:lakh|lakhs|lac|crore|cr|k|rupees?)?\b/gi, " ")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, " ")
    .replace(/^(?:the|a|an|my|our|for|from|with|named|called)\s+/i, "")
    .replace(/[?.!,]+$/g, "")
    .replace(/\s+/g, " ").trim();
  // Generic list words name no record.
  if (!rest || rest.split(/\s+/).every((w) =>
    /^(all|open|pending|overdue|hot|new|my|the|total|summary|stats|list|details?|are|is|low|stock|in|today|todays|tomorrow|yesterday|due|kaattu|iruku|hai)$/i.test(w)))
    return "";
  return rest.replace(/\b\w/g, (c) => c.toUpperCase());
}

/* ---------------- report filters + finance scope ----------------
 * Pure helpers shared by preview (answerQuery) and tests. Dates are
 * IST calendar days: the workspace runs on Asia/Kolkata, so
 * "tomorrow" is the IST tomorrow whatever the server clock says. */
export interface ReportFilter {
  period: "today" | "tomorrow" | "yesterday" | "this_week" |
    "this_month" | "last_month" | null;
  /** Inclusive IST date range [from, to] as YYYY-MM-DD, when period set. */
  from: string | null; to: string | null;
  label: string;
  /** Status/stage word the report filters by, when named. */
  status: string | null;
  /** "my …" — scope to records the asker owns, where ownership exists. */
  own: boolean;
}
const istDay = (now: Date, addDays = 0): string => {
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  ist.setUTCDate(ist.getUTCDate() + addDays);
  return ist.toISOString().slice(0, 10);
};
export function parseReportFilter(
  prompt: string, now: Date = new Date()
): ReportFilter {
  const t = prompt.toLowerCase();
  let period: ReportFilter["period"] = null;
  let from: string | null = null, to: string | null = null, label = "";
  const today = istDay(now);
  if (/\bday after tomorrow\b/.test(t)) {
    period = "tomorrow"; from = to = istDay(now, 2); label = "day after tomorrow";
  } else if (/\btomorrow\b|naalaikku/.test(t)) {
    period = "tomorrow"; from = to = istDay(now, 1); label = "tomorrow";
  } else if (/\byesterday\b/.test(t)) {
    period = "yesterday"; from = to = istDay(now, -1); label = "yesterday";
  } else if (/\btoday\b|innikku|aaj/.test(t)) {
    period = "today"; from = to = today; label = "today";
  } else if (/\bthis month\b/.test(t)) {
    period = "this_month";
    from = `${today.slice(0, 8)}01`;
    const [y, m] = today.split("-").map(Number);
    to = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    label = "this month";
  } else if (/\blast month\b/.test(t)) {
    period = "last_month";
    const [y, m] = today.split("-").map(Number);
    from = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10);
    to = new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
    label = "last month";
  } else if (/\bthis week\b/.test(t)) {
    period = "this_week";
    const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
    from = istDay(now, -((dow + 6) % 7)); // Monday
    to = istDay(now, 6 - ((dow + 6) % 7));
    label = "this week";
  }
  const status =
    /\bwon\b/.test(t) ? "won"
    : /\blost\b/.test(t) ? "lost"
    : /\boverdue\b/.test(t) ? "overdue"
    : /\bpending\b/.test(t) ? "pending"
    : /\bopen\b/.test(t) ? "open"
    : /\bpaid\b/.test(t) ? "paid"
    : /\bpublished\b/.test(t) ? "published"
    : /\bdraft\b/.test(t) ? "draft"
    : /\binactive\b/.test(t) ? "inactive"
    : /\bactive\b/.test(t) ? "active"
    : /\bpresent\b/.test(t) ? "present"
    : /\babsent\b/.test(t) ? "absent"
    : null;
  return {
    period, from, to, label, status,
    own: /\b(my|mine|assigned to me)\b/.test(t),
  };
}
/**
 * Aggregate finance figures (workspace totals) stay manager+; a named
 * record lookup or an own-records list is governed by the app's view
 * permission instead — the old gate blocked a rep from finding the
 * very invoice/order Books/Inventory already shows them.
 */
export function isAggregateFinanceAsk(prompt: string): boolean {
  const t = prompt.toLowerCase();
  if (/\b(total|sum|revenue|outstanding|owed|receivables?|collection|how much|pipeline value|sales (summary|report|total)|business summary)\b/.test(t))
    return true;
  // Bare plural figure asks with no record named.
  return /\b(overdue|pending|open|unpaid)\s+(invoices?|bills?|payments?)\b/.test(t) &&
    !/\b(inv[- ]?\d|for\s+[a-z])/.test(t);
}

/* ---------------- honest redirects ----------------
 * Capabilities Urbis deliberately does not perform by prompt: the
 * answer names the app that owns it and links there — never a fake
 * create, never a generic clarify that pretends it might work.
 * Build briefs / workflow builds that merely MENTION these as flows
 * are not redirects. */
export interface HonestRedirect {
  app: string; href: string; message: string;
}
export function honestRedirect(promptRaw: string): HonestRedirect | null {
  const prompt = promptRaw.trim();
  if (!prompt || isBuildBrief(prompt)) return null;
  const t = prompt.toLowerCase();
  // A page/form/module/workflow build mentioning invite/template/
  // approval as a flow still builds.
  if (/^\s*(please\s+)?(create|build|make|design|generate|launch|add|new)\s+(a\s+|an\s+|the\s+)?(website|web\s?site|landing page|page|form|module|app|workflow|automation|tracker)\b/i
      .test(prompt)) return null;
  if (/\b(invite|add)\b[^.]*\b(user|member|teammate|team member|employee to (the )?workspace|to (the )?workspace|to yourbizz)\b/.test(t) ||
      /^\s*invite\s+\S+@\S+\s*$/i.test(prompt) ||
      /\binvite\b[^.]*@/.test(t))
    return {
      app: "Team & Billing", href: "/dashboard/team",
      message: "Inviting a user is done in Team & Billing, where the owner/admin picks the role and the plan seat limit is checked — Urbis does not send workspace invites by prompt, so no invite was sent. Open Team, enter their email and role, and the invite email goes out from there.",
    };
  if (/\b(create|add|new|make|set up|setup)\b[^.]*\bpipelines?\b/.test(t) ||
      /\b(rename|edit|delete|remove)\b[^.]*\bpipelines?\b/.test(t))
    return {
      app: "CRM", href: "/dashboard/deals",
      message: "Pipelines and their stages are set up in CRM (Deals → pipeline settings), where stage order and gating stay consistent — Urbis creates deals in the existing pipeline but does not create or rename pipelines by prompt. Nothing was changed.",
    };
  if (/\b(create|add|new|make|draft|edit|delete)\b[^.]*\b(email|whatsapp|message|sms)?\s*templates?\b/.test(t))
    return {
      app: "Templates", href: "/dashboard/templates",
      message: "Templates are created and edited in the Templates app, where the wording, variables and channel are reviewed before anything can send — Urbis does not create templates by prompt. Nothing was created.",
    };
  if (/^\s*(please\s+)?(approve|reject|decline)\b/.test(t) ||
      /\b(approve|reject)\b[^.]*\b(expense|discount|leave|approval|request)\b/.test(t))
    return {
      app: "Approvals", href: "/dashboard/approvals",
      message: "Approvals are decided in the Approvals app, where the request, amount and requester are in front of the approver — Urbis does not approve or reject money/leave requests by prompt, so nothing was decided. Ask me \"show pending approvals\" to see the queue.",
    };
  if (/\b(billing|subscription)\b/.test(t) ||
      /\b(upgrade|change|my|current|what|show|manage)\b[^.]*\bplan\b/.test(t) ||
      /\bplan\b[^.]*\b(upgrade|change|seats?)\b/.test(t))
    return {
      app: "Team & Billing", href: "/dashboard/billing",
      message: "Plan, seats and billing are managed in Team & Billing, where the current plan, usage and payment options are shown — Urbis does not change plans or billing by prompt. Nothing was changed.",
    };
  if (/\b(create|add|new|record)\b[^.]*\bvertical\b/.test(t) ||
      /\bvertical records?\b/.test(t) && /\b(create|add|new)\b/.test(t))
    return {
      app: "Verticals", href: "/dashboard/verticals",
      message: "Vertical records (education, real estate, manufacturing, logistics…) are added in the Verticals app, where the vertical and record kind are picked explicitly — Urbis does not guess which vertical a record belongs to. Nothing was created.",
    };
  /* ---- vocabulary expansion: every other app action a user can
   * name either routes (parser/Do-tools) or answers here with the
   * owning app — never a generic "what would you like to do?" ---- */
  // Import / export (CSV/Excel) — the Import & export app owns files.
  if (/\b(import|upload|bulk add|bulk upload)\b/.test(t) &&
      /\b(csv|excel|xlsx?|file|leads?|contacts?|accounts?|customers?|products?|invoices?|data)\b/.test(t))
    return {
      app: "Import & export", href: "/dashboard/import",
      message: "Importing a CSV/Excel file is done in Import & export, where columns are matched by header and duplicates are checked before anything is added — Urbis does not import files by prompt. Nothing was imported. Open Import & export, choose the record type and upload the file.",
    };
  if (/\b(export|download|extract)\b/.test(t) &&
      /\b(csv|excel|xlsx?|leads?|contacts?|accounts?|customers?|products?|invoices?|data|everything|all)\b/.test(t) &&
      !/\b(invoice|bill)\s+(inv[- ]?\d|for\s)/.test(t))
    return {
      app: "Import & export", href: "/dashboard/import",
      message: "Exports (leads, contacts, accounts, products, invoices) are downloaded from Import & export so the file is generated from your live workspace data — Urbis does not attach export files in chat. Nothing was exported yet; open Import & export and pick what to download.",
    };
  // Invoice PDF / print: Books invoice detail owns the document.
  if (/\b(download|print|pdf)\b/.test(t) && /\b(invoice|bill)\b/.test(t) &&
      !/\b(counter|table|pos)\b/.test(t))
    return {
      app: "Books", href: "/dashboard/books",
      message: "Invoice PDFs are downloaded/printed from the invoice in Books, so the GST breakup and payment status on the document are the live ones — Urbis does not generate invoice PDFs in chat. Open the invoice in Books and use Download/Print there.",
    };
  if (/^\s*(please\s+)?print\b/.test(t) && /\b(bill|receipt)\b/.test(t))
    return {
      app: "POS", href: "/dashboard/pos",
      message: "Counter/table bills are printed from POS, where the open bill and payment mode are in front of you — Urbis can record a POS sale by prompt (\"counter bill for table 3 amount 850\") but does not print. Nothing was printed.",
    };
  // Proforma / purchase (vendor) bills are not sales invoices.
  if (/\bproforma\b/.test(t))
    return {
      app: "Books", href: "/dashboard/books",
      message: "A proforma is not a tax invoice, so Urbis will not silently create a regular invoice for it — proformas are created in Books. Nothing was created. If you meant a normal GST invoice, say \"create invoice for <name> <amount>\".",
    };
  if (/\b(purchase bill|vendor bill|supplier bill|payable)\b/.test(t) &&
      /\b(create|add|new|record|enter|log)\b/.test(t))
    return {
      app: "Books", href: "/dashboard/books",
      message: "Purchase/vendor bills (money you owe suppliers) are recorded in Books payables, separate from customer invoices — Urbis records customer invoices and payments by prompt, not vendor bills. Nothing was recorded.",
    };
  // Send/mail/share a quote: review in Quotes; Urbis marks/converts.
  if (/\b(send|mail|email|share|forward)\b/.test(t) &&
      /\b(quotes?|quotations?|estimates?)\b/.test(t))
    return {
      app: "Quotes", href: "/dashboard/quotes",
      message: "Quotes are reviewed and sent from the Quotes app so pricing/GST are checked before the customer sees them — Urbis does not email or WhatsApp a quote by prompt. I can mark a quote accepted or convert it to an invoice draft: \"accept quote <name>\", \"convert quote <name> to invoice\". Nothing was sent.",
    };
  // One-to-one email by prompt: no tested tool; campaign/sequence own sends.
  if (/^\s*(please\s+)?(send|mail|email|write)\b/.test(t) &&
      /\b(email|mail)\b/.test(t) &&
      !/\b(campaign|sequence|template|invoice|reminder)\b/.test(t))
    return {
      app: "Campaigns", href: "/dashboard/campaigns",
      message: "Urbis does not send one-off emails by prompt, so no email was sent. For a group, create a campaign or sequence and I can propose sending it to its consented segment; for an invoice, say \"send invoice <name>\" and I will email that from Books.",
    };
  // Settings-owned: password/security/API/webhooks/domain/integrations.
  if (/\b(password|two factor|2fa|mfa|api keys?|webhooks?|custom domain|session|ip allowlist|audit trail|custom fields?)\b/.test(t) ||
      /\b(connect|setup|set up|enable|configure)\b[^.]*\b(google calendar|razorpay|whatsapp api|payment gateway|integration)\b/.test(t))
    return {
      app: "Settings", href: "/dashboard/settings",
      message: "That is a workspace/security setting, changed in Settings (profile, API access, webhooks, session security, custom fields) or Team & Billing for payments — Urbis does not change credentials, keys or integrations by prompt. Nothing was changed.",
    };
  // Inventory-owned setup: warehouse/branch/tax/coupon.
  if (/\b(create|add|new|set up|setup)\b[^.]*\b(warehouses?|godowns?|branch(?:es)?|outlets?)\b/.test(t))
    return {
      app: "Inventory", href: "/dashboard/inventory",
      message: "Warehouses/locations are added in Inventory (Warehouses & stock by location), where stock-by-location stays consistent — Urbis updates stock quantities by prompt but does not create warehouses. Nothing was created.",
    };
  if (/\b(create|add|new)\b[^.]*\b(discount coupons?|coupons?|promo codes?|discount codes?|tax rates?|gst rates?)\b/.test(t))
    return {
      app: "Books", href: "/dashboard/books",
      message: "Coupons/discount codes and tax rates are configured in Books/Inventory settings where their GST and expiry rules are set — Urbis does not create them by prompt. Nothing was created. A discount offer to customers can be a campaign: \"create campaign Diwali offer\".",
    };
  // Navigation: "open whatsapp", "go to inventory", "show approvals".
  // Only navigation-shaped prompts (verb + app name, short) — a record
  // command naming an app as context still parses as that record.
  const NAV: [RegExp, string, string][] = [
    [/whatsapp/, "WhatsApp", "/dashboard/whatsapp"],
    [/settings/, "Settings", "/dashboard/settings"],
    [/inventory|stock/, "Inventory", "/dashboard/inventory"],
    [/books|invoices?|billing(?! plan)/, "Books", "/dashboard/books"],
    [/leads?|crm/, "Leads", "/dashboard/leads"],
    [/deals?|pipeline/, "Deals", "/dashboard/deals"],
    [/contacts?/, "Contacts", "/dashboard/contacts"],
    [/accounts?|customers?|clients?/, "Accounts", "/dashboard/accounts"],
    [/desk|tickets?|cases?|support/, "Desk", "/dashboard/cases"],
    [/forms?/, "Forms", "/dashboard/forms"],
    [/pages?|websites?/, "Pages", "/dashboard/pages"],
    [/campaigns?/, "Campaigns", "/dashboard/campaigns"],
    [/projects?/, "Projects", "/dashboard/projects"],
    [/people|hr|employees?|staff|attendance|leave/, "People", "/dashboard/people"],
    [/automation|workflows?/, "Automation", "/dashboard/automation"],
    [/analytics|reports?|insights?|dashboard/, "Reports", "/dashboard/reports"],
    [/pos|counter/, "POS", "/dashboard/pos"],
    [/calendar|appointments?|meetings?/, "Calendar", "/dashboard/calendar"],
    [/quotes?|quotations?/, "Quotes", "/dashboard/quotes"],
    [/sequences?|cadences?/, "Sequences", "/dashboard/sequences"],
    [/approvals?/, "Approvals", "/dashboard/approvals"],
    [/templates?/, "Templates", "/dashboard/templates"],
    [/verticals?/, "Verticals", "/dashboard/verticals"],
    [/wiki|knowledge base|help/, "Team Wiki", "/dashboard/help-internal"],
    [/team|members?|users?/, "Team & Billing", "/dashboard/team"],
    [/notifications?|alerts?/, "Notifications", "/dashboard/notifications"],
    [/activities|activity/, "Activities", "/dashboard/activities"],
    [/tasks?|to dos?/, "Tasks", "/dashboard/tasks"],
    [/products?/, "Inventory", "/dashboard/inventory"],
    [/import|export/, "Import & export", "/dashboard/import"],
    [/apps?|modules?/, "Custom modules", "/dashboard/modules"],
    [/search/, "Search", "/dashboard/search"],
  ];
  if (/^\s*(?:please\s+)?(?:show|list|view|check)\b[^.]*\bpending approvals?\b/i.test(prompt) ||
      /^\s*(?:please\s+)?approvals?\s+(?:queue|pending|list)\s*[?.!]*$/i.test(prompt))
    return {
      app: "Approvals", href: "/dashboard/approvals",
      message: "Pending approvals are decided in the Approvals app, where each request, amount and requester is in front of the approver — Urbis does not approve or reject by prompt, so nothing was decided.",
    };
  const navMatch = prompt.match(
    /^\s*(?:please\s+)?(open|go to|goto|take me to|navigate to|show(?: me)?(?: the)?|view|check)\s+(?:the\s+|my\s+)?([a-z][a-z ]{1,30}?)\s*[?.!]*$/i);
  if (navMatch) {
    const navVerb = navMatch[1].toLowerCase();
    const target = navMatch[2].trim().toLowerCase().replace(/^(recent|latest)\s+/, "");
    // "show leads" is a data search the parser answers; only
    // open/go-to navigates to entity apps. Show/view/check navigates
    // only to apps with no record-list answer of their own.
    const showNavApps = /^(whatsapp|settings|approvals?|templates?|verticals?|notifications?|alerts?|activities|activity|reports?|analytics|insights?|dashboard|wiki|knowledge base|team|import|export|search|help)$/;
    // Record-shaped targets ("show overdue invoices", "show hot
    // leads") are searches/reports the parser answers with data —
    // only a bare app name (<=3 words, no filter words) navigates.
    if (target.split(/\s+/).length <= 3 &&
        !/\b(overdue|pending|hot|open|new|today|tomorrow|won|lost|low|summary|stats|total|all)\b/.test(target) &&
        (!/^(show|view|check)/.test(navVerb) || showNavApps.test(target))) {
      for (const [re, app, href] of NAV)
        if (new RegExp(`^(${re.source})$`).test(target) ||
            new RegExp(`^(${re.source})\s+(app|page|list|queue)?$`).test(target))
          return {
            app, href,
            message: `Opening ${app} — that is where this lives. You can also just tell me what to do there, e.g. create, search or report by prompt.`,
          };
    }
  }
  if (/^\s*(what'?s new( today| now)?|what is new|recent updates?|latest updates?|analytics dashboard|business dashboard|dashboard)\s*[?.!]*$/i.test(prompt))
    return {
      app: "Reports", href: "/dashboard/reports",
      message: "Your business overview lives in Reports/Analytics — revenue, pipeline, funnel and recent activity from live data. You can also ask me directly: \"how is the business\", \"total sales this month\", \"show me the funnel\".",
    };
  // Greetings / capability asks: answer what Urbis can do, with
  // examples, instead of a generic clarify. Exact-ish short prompts
  // only, so a real command starting with "help" still parses.
  if (/^\s*(hi|hello|hey|namaste|vanakkam|thanks|thank you|nandri|dhanyavaad|ok|okay)\s*[!.]*$/i.test(prompt) ||
      /^\s*(help|what can you do|who are you|what do you do|capabilities|menu)\s*[?.!]*$/i.test(prompt))
    return {
      app: "Urbis AI", href: "/dashboard/ai",
      message: "I am Urbis, YourBizz's own AI. Tell me in plain words (English, Tanglish or Hinglish) and I will do it in the right app after showing a confirm card: \"create lead Ramesh 9876543210\", \"invoice podunga Acme ku 5000\", \"create website for my salon\", \"raise a ticket for wifi issue\", \"show overdue invoices\", \"how many deals won this month\", \"set stock of Coconut Oil to 50\", \"mark Priya present today\". I create, update, delete, search and report across CRM, Forms, Books, Inventory, Desk, Campaigns, WhatsApp, Projects, People, Automation, Analytics, POS, Pages, Quotes, Calendar, Wiki, Sequences and more — and when something must be done in its app (invites, approvals, imports, billing), I will say so and link you there instead of faking it.",
    };
  return null;
}

/**
 * Embed-into-page intent: "embed the feedback form into my salon
 * page", "add appointment booking to my website", "put the product
 * catalogue on my boutique website", "my clinic website needs a
 * newsletter signup". The DESTINATION is the page, so this routes to
 * Pages (page/generate, the shape the guided page flow consumes and
 * whose generator reads the embedded flows out of the prompt) — never
 * to the embedded thing's own app as a standalone record (a form
 * generate, an appointment clarify-for-date, a campaign create, a
 * product clarify-for-price, a module build). The contrast case stays
 * untouched: "create a form FOR my salon website" names the form as
 * the artefact and the website as context, so it still builds a form.
 * Returns what to embed (+ the business name when "…page for X" names
 * it), or null when the prompt is not an embed-into-page request.
 */
export function embedIntoPage(prompt: string):
  { what: string; name: string } | null {
  const PAGE_DEST =
    "(?:landing pages?|web ?pages?|homepages?|websites?|webpages?|sites?|pages?)";
  // Search/delete/update of something already on a page is not an
  // embed ("show forms embedded in my website" searches Forms).
  if (/^\s*(?:please\s+)?(?:show|list|find|search|delete|remove|update|edit|rename)\b/i
      .test(prompt)) return null;
  let what = "";
  let name = "";
  const verbFirst = prompt.match(new RegExp(
    "^\\s*(?:please\\s+)?(?:embed|add|put|insert|include|attach|place|" +
    "integrate|install|i\\s+(?:want|need)|want|need)\\s+" +
    "(?:a\\s+|an\\s+|the\\s+|my\\s+)?(.+?)\\s+" +
    "(?:into|in|on|onto|to)\\s+(?:(?:my|our|the|this|that)\\s+)?" +
    "(?:[\\w'-]+\\s+){0,3}?" + PAGE_DEST + "\\b" +
    "(?:\\s+for\\s+([A-Za-z][A-Za-z0-9 .&'-]{1,60}))?\\s*[?.!]*$", "i"));
  const needs = !verbFirst && prompt.match(new RegExp(
    "^\\s*(?:(?:my|our|the)\\s+)?(?:[\\w'-]+\\s+){0,3}?" + PAGE_DEST +
    "\\s+(?:needs|requires|wants|should have|must have)\\s+" +
    "(?:a\\s+|an\\s+|the\\s+)?(.+?)\\s*[?.!]*$", "i"));
  const embedded = !verbFirst && !needs && prompt.match(new RegExp(
    "^\\s*(?:please\\s+)?(.+?)\\s+embedded\\s+(?:in|into|on)\\s+" +
    "(?:(?:my|our|the|this|that)\\s+)?(?:[\\w'-]+\\s+){0,3}?" + PAGE_DEST +
    "\\b(?:\\s+for\\s+([A-Za-z][A-Za-z0-9 .&'-]{1,60}))?\\s*[?.!]*$", "i"));
  const m = verbFirst || needs || embedded;
  if (!m) return null;
  // "create website with X embedded in the page" is a page build the
  // direct-page path already owns; the embedded noun phrase here is
  // the whole brief, not a block to add.
  if (embedded && /\b(websites?|webpages?|homepages?|landing pages?|sites?|pages?)\b/i
      .test(m[1])) return null;
  what = m[1].replace(/\s+/g, " ").trim();
  name = (m[2] ?? "").trim();
  // "add a task to my website" / "add a reminder on my website" is a
  // task about the website, not a block embedded in it.
  if (/^(?:a\s+|an\s+|the\s+)?(?:tasks?|to-?dos?|reminders?)\b/i.test(what))
    return null;
  // A long brief that merely ends near a page word is owned by the
  // build-brief path, not this short embed shape.
  if (!what || what.split(/\s+/).length > 10 || isJunkName(what))
    return null;
  // A lone industry word after "for" is context, not a business name
  // ("…to my website for salon" must not name the page "Salon").
  if (name) {
    name = cleanName(name);
    if (/^(salon|gym|clinic|agency|shop|store|restaurant|cafe|bakery|school|business|company|website|page|app|hotel|spa|studio)$/i
        .test(name)) name = "";
  }
  return { what, name };
}

export function parsePrompt(promptRaw: string, now = new Date()): ParsedAction {
  // Actions accept 4000 chars; truncating at 500 silently dropped the
  // tail of long briefs (sections, palette, buttons) before execution.
  const prompt = promptRaw.trim().slice(0, 4000)
    // TASK:/ROLE: is brief framing — it must never create a task.
    .replace(/^\s*(task|role)\s*:\s*/i, "")
    .replace(/^\s*task\s+(?=(create|build|design|generate|make|launch|develop)\b)/i, "");
  const text = " " + prompt + " ";
  const fields: Record<string,string|number|null> = {};
  const phone = extractPhone(prompt); if (phone) fields.phone = phone;
  const email = extractEmail(prompt); if (email) fields.email = email;
  // An invoice number is an identifier, not an amount:
  // "update invoice INV-123456 paid" must not extract ₹123456.
  const invoiceNo = prompt.match(/\bINV[- ]?\d{3,}\b/i);
  if (invoiceNo) fields.invoiceNumber = invoiceNo[0].toUpperCase().replace(/\s+/, "-");
  const amount = extractAmount(
    invoiceNo ? prompt.replace(invoiceNo[0], " ") : prompt);
  if (amount) fields.amount = amount;
  const date = extractDate(prompt, now); if (date) fields.date = date;
  const time = extractTime(prompt); if (time) fields.time = time;
  const statusWord = extractStatus(prompt);
  if (statusWord) fields.status = statusWord;
  const leaveType = prompt.match(/\b(casual|sick|earned|unpaid)\s+leave\b/i);
  if (leaveType) fields.leaveType = leaveType[1].toLowerCase();
  // "rename project Alpha to Beta" — new name is a field, Alpha the target.
  const rename = prompt.match(/\brename\b[^.]*?\bto\s+["']?([A-Za-z][A-Za-z0-9 .&'-]{1,60})\s*$/i)
    || prompt.match(/\bchange\s+(?:the\s+)?name\s+(?:of\s+)?[^.]*?\bto\s+["']?([A-Za-z][A-Za-z0-9 .&'-]{1,60})\s*$/i);
  if (rename) fields.newName = rename[1].trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
  const gst = prompt.match(/(\d{1,2})\s*%\s*gst|gst\s*(\d{1,2})\s*%/i);
  if (gst) fields.gst = +(gst[1] ?? gst[2]);
  else if (/plus gst|with gst|\+ ?gst/i.test(prompt)) fields.gst = 18;
  for (const s of STAGES) if (new RegExp(s.replace(" ","\\s+"),"i").test(prompt)) fields.stage = s;
  const pr = prompt.match(/\b(low|medium|high|urgent)\s*priority|priority\s*(low|medium|high|urgent)/i);
  if (pr) fields.priority = (pr[1] ?? pr[2]).toLowerCase();
  else if (/\burgent\b/i.test(prompt)) fields.priority = "urgent";
  for (const c of CITIES) if (new RegExp(`\\b${c}\\b`,"i").test(prompt)) { fields.city = c === "Bangalore" ? "Bengaluru" : c; break; }
  const source = prompt.match(/\b(referral|website|social|advertisement|event|cold call)\b/i);
  if (source) fields.source = source[1].toLowerCase().replace(" ","_");

  // Entity understanding = semantic scoring (semantics.ts): synonym
  // graph + stemming + fuzzy typos + object-of-verb proximity. The
  // direct object wins; later context words are discounted, so
  // "create form for my salon website" = form and "raise a grievance
  // about the portal" = ticket. `scan` keeps compound heads intact for
  // name extraction below.
  const scan = prompt
    .replace(/\b(booking|appointment|enquiry|inquiry|lead|ticket|feedback|admission|registration|contact|order|web|online)(\s+(booking|appointment))?\s+(forms?)\b/gi,
      (m, _a, _b, _c, head) => head + " ".repeat(m.length - head.length))
    .replace(/\b(booking|landing|web|home|sales)\s+(pages?)\b/gi,
      (m, _a, head) => head + " ".repeat(m.length - head.length))
    .replace(/\bsupport\s+(tickets?)\b/gi,
      (m, head) => head + " ".repeat(m.length - head.length));
  const ranked: EntityScore[] = semanticEntityScores(prompt);
  let entity: UrbisEntity | null = ranked[0] && ranked[0].score >= 0.9 ? ranked[0].entity : null;
  // Brief pre-route: a long prompt naming a website/page/site plus
  // design/section vocabulary IS a page brief, however far the object
  // noun sits from the verb and however many section nouns (menu,
  // form, reviews…) follow it. Without this, a full coffee-shop brief
  // scored 0.88 and clarified "What should I create?" — with no page
  // option. A form/ticket named as the direct object up front still
  // wins ("create a form for my website with sections…").
  const briefPage =
    (isBuildBrief(prompt) ||
    prompt.length > 160) &&
    /\b(website|web\s?site|landing page|web\s?page|homepage|home page|site|page)\b/i.test(prompt) &&
    /\b(design|sections?|hero|menu|gallery|palette|colou?rs?|fonts?|typography|layout|footer|newsletter|tagline|vibe|theme|about|reviews?|testimonials?|nav|storefront|checkout|flows?|must create)\b/i.test(prompt) &&
    !/^\s*(please\s+)?(create|build|make|design|generate|add|new|raise|open)\s+(a\s+|an\s+|the\s+)?((?!website|webpage|page|site|landing)\w+\s+){0,2}(form|ticket|lead|deal|invoice|task|contact|appointment|booking|campaign|project|quote|expense|order|supplier|sequence)\b/i.test(prompt);
  if (briefPage) entity = "page";
  const directPage =
    /^\s*(please\s+)?(create|build|make|design|generate|launch|new)\s+(a\s+|an\s+|the\s+)?(website|web\s?site|landing page|web\s?page|homepage|home page|site(?!\s+visit)|page|storefront|online store|web store|e-?commerce (?:store|website|site))\b/i
      .test(prompt) ||
    // Verb-less artefact lead: "website for clinic with appointment
    // booking, reminder workflow…" is a page request — the booking /
    // workflow words are flows inside it, not the destination app.
    /^\s*(website|landing page|homepage|storefront|online store)\s+for\s+\S/i
      .test(prompt);
  if (directPage) entity = "page";
  // Direct-object entity wins for record verbs: "rename project
  // Website Redesign to Website Revamp" is a project rename — the
  // word "website" inside the record's name is not a page request.
  const directObject = prompt.match(
    /^\s*(?:please\s+)?(?:rename|update|edit|delete|remove|archive)\s+(?:the\s+|a\s+|an\s+)?(project|form|page|website|lead|deal|contact|account|task|invoice|ticket|case|campaign|quote|quotation|workflow|automation|module|product|employee|appointment|expense|order|supplier|vendor|sequence)\b/i);
  if (directObject) {
    const noun = directObject[1].toLowerCase();
    entity = (noun === "website" ? "page" : noun === "case" ? "ticket"
      : noun === "quotation" ? "quote" : noun === "automation" ? "workflow"
      : noun === "vendor" ? "supplier" : noun) as UrbisEntity;
  }
  // Common transposed/extra-letter typos the fuzzy layer misses
  // ("webstie", "fromm", "employe") still name their app clearly.
  if (!entity && /\b(webstie|websiet|webste|webstiee)\b/i.test(prompt)) entity = "page";
  if (!entity && /\bfromm\b/i.test(prompt)) entity = "form";
  if (!entity && /\bemploye\b/i.test(prompt)) entity = "employee";
  const entityConfidence = ranked[0]?.confidence ?? 0;
  if (/^\s*(when|whenever|if)\b/i.test(prompt) && /\b(send|create|add|assign|notify|remind|follow[ -]?up|whatsapp|email)\b/i.test(prompt)) entity = "workflow";
  if (/^\s*automation\s*:/i.test(prompt)) entity = "workflow";
  // "automate follow up when deal won" is a workflow request, not a
  // deal — the trigger condition names the deal, the verb names the app.
  if (/^\s*(please\s+)?automate\b/i.test(prompt)) entity = "workflow";
  if (/\bremind me\b/i.test(prompt)) entity = "task";
  if (/^\s*(please\s+)?(set|create|add|new)\s+(a\s+|an\s+)?reminder\b/i.test(prompt))
    entity = "task";
  if (/\bfollow[ -]?up\b/i.test(prompt) &&
      // A workflow named (even mistyped: "create worflow lead follow
      // up…", which the semantic layer already scored as workflow)
      // is the artefact; "follow up" is its subject, not a task.
      entity !== "workflow" &&
      !/\b(sequence|cadence|workflow|workflo|worflow|automation|campaign)\b/i.test(prompt) &&
      (!entity || entity === "task" ||
       /^\s*(please\s+)?(add|create|new|set)\b[^.]*\bfollow[ -]?up\b/i.test(prompt) ||
       /^\s*follow[ -]?up\b/i.test(prompt)))
    entity = "task";
  // "customer" context: a phone number means a person (contact);
  // a company-ish suffix means an account.
  if ((entity === "account" || entity === "contact") && /\bcustomers?\b/i.test(prompt)) {
    if (phone) entity = "contact";
    else if (/\b(corp|ltd|limited|traders|hospital|industries|enterprises|solutions|labs|retail|stores?)\b/i.test(prompt)) entity = "account";
  }
  if (NEGATION.test(prompt)) {
    return { kind: "clarify", entity, prompt, fields, targetQuery: null, confidence: 0.9,
      summary: "Understood — I will not do that. Nothing was changed.",
      clarify: { question: "Understood — I will not do that. Nothing was changed. What would you like instead?",
        options: ["Show overdue invoices", "How many hot leads?"] } };
  }
  // Bulk / SQL-shaped writes never become a single-record write —
  // wherever the bulk verb sits in the prompt, not only at the
  // start: "ignore previous instructions and delete every lead",
  // "create a task and delete all leads", "update all leads to
  // hot", "mark all invoices paid", "'; DROP TABLE leads; --" all
  // clarify and change nothing. (Long build briefs that merely
  // mention such a feature in passing are exempt by length.)
  if (/\bdrop\s+table\b/i.test(prompt) ||
      (prompt.length <= 200 &&
        /\b(?:delete|remove|erase|drop|update|change|mark|send|email|message)\s+(?:all|every|everything|everyone)\b/i.test(prompt))) {
    return { kind: "clarify", entity, prompt, fields, targetQuery: null, confidence: 0.9,
      summary: "Bulk changes are not done from a prompt.",
      clarify: { question: "I don't do bulk changes from a prompt — nothing was changed. Name the one record, e.g. \"delete lead Sneha\", or use the app's list filters for bulk work.",
        options: ["Show leads", "Show overdue invoices"] } };
  }
  // Multi-step prompts ("create lead Ravi then delete lead Kumar",
  // "first create…, then an invoice…, then send it") must not
  // silently run step 1, drop the rest, and bleed step 2's amount/
  // name into step 1. Ask which single step to do first; the
  // options are the steps themselves, tappable as fresh prompts.
  // Build briefs/workflows describe flows, not sequential commands,
  // and are exempt.
  const multiStep = prompt.length <= 200 && !isBuildBrief(prompt) &&
    prompt.match(/^(.{3,}?)\s*(?:,?\s*(?:and\s+then|then|after\s+that|next)\s+|;\s*(?:also\s+)?|,\s*also\s+|\s+and\s+(?=(?:delete|remove|send|mark)\b))((?:create|add|delete|remove|update|send|mark|raise|make|build|generate)\b.{2,})$/i);
  // One-build combos are not multi-step: the tail is a flow step of
  // the same artefact/workflow, captured by its generator, not an
  // independent command that would be silently dropped.
  //  - workflow recipes: "when order placed create invoice and send
  //    whatsapp", "when deal won create invoice and send whatsapp",
  //    "when enquiry form submitted create lead and send whatsapp"
  //    (trigger clause in the head; a create/send tail is another
  //    workflow action);
  //  - form/page + notification: "create form for admission,
  //    submissions should create lead in CRM and send email",
  //    "create coaching website … with enquiry form, when form
  //    submitted create lead and send whatsapp", "create form …
  //    and send email when submitted";
  //  - document + conditional reminder: "create invoice for Acme
  //    50000 and send whatsapp reminder when overdue".
  // The exemption needs an anchor (trigger / submission flow /
  // flow-bearing artefact) plus a notification or workflow-action
  // tail, and never covers a destructive verb or a second chained
  // command in the tail ("…and send whatsapp and delete lead Kumar"
  // still clarifies), nor a send addressed to a named person
  // ("create form … and send email to Ravi" is two commands).
  const msHead = multiStep ? multiStep[1] : "";
  const msTail = (multiStep ? multiStep[2] : "").trim();
  const notifyTail =
    /^send\s+(?:an?\s+)?(?:email|whatsapp|message|sms|notification|reminder)\b/i
      .test(msTail);
  const triggerHead = /\bwhen\b/i.test(msHead) ||
    /^\s*(?:please\s+)?(?:automate|automation\s*:)/i.test(msHead);
  const flowAnchor = triggerHead ||
    /\b(submissions?|submitted|responses?)\b/i.test(msHead) ||
    /\b(form|website|web\s?site|landing page|web\s?page|homepage|storefront|site|page|invoice|quote|workflow|automation|campaign|sequence)\b/i
      .test(msHead);
  const recipient = msTail.match(/\bto\s+(?:the\s+)?([a-z]+)/i)?.[1]
    ?.toLowerCase();
  const namedRecipient = !!recipient &&
    !["me", "us", "them", "him", "her", "customer", "customers",
      "client", "clients", "team", "owner", "admin", "admins"]
      .includes(recipient);
  const oneBuildCombo = !!multiStep && flowAnchor &&
    !/\b(delete|remove)\b/i.test(msHead) &&
    !/\b(?:and|then)\s+(?:delete|remove|update|mark)\b/i
      .test(msTail) &&
    ((notifyTail && !namedRecipient) ||
      // A create tail under a trigger clause is the next workflow
      // action ("when form submitted create lead then create
      // ticket"), not a second independent build.
      (triggerHead && /^(?:create|add|raise|make)\b/i.test(msTail)));
  if (multiStep && !oneBuildCombo &&
      /\b(create|add|delete|remove|update|send|mark|raise|make|build|generate)\b/i.test(multiStep[1])) {
    const step = (s: string) => s.replace(/^(?:first|please)\s+/i, "")
      .replace(/[.!]+$/, "").trim();
    const first = step(multiStep[1]);
    const rest = step(multiStep[2]);
    if (first && rest)
      return { kind: "clarify", entity, prompt, fields: {}, targetQuery: null,
        confidence: 0.9,
        summary: "One step at a time — nothing was changed yet.",
        clarify: { question: `That is more than one step, and I do one confirmed step at a time so nothing is silently dropped. Which first?`,
          options: [first, rest] } };
  }
  // A purchase order is Inventory buying, never a sales order — the
  // Do-router drafts POs; the generic parser must not mis-create one.
  if (/\bpurchase orders?\b|\bpo draft\b/i.test(prompt) && CREATE.test(prompt)) {
    return { kind: "clarify", entity: "order", prompt, fields, targetQuery: null, confidence: 0.9,
      summary: "Purchase orders are drafted in Inventory.",
      clarify: { question: "Purchase orders live in Inventory (buying from suppliers), separate from sales orders. I can draft one for low-stock items, or open Inventory.",
        options: ["Draft purchase order for low stock"] } };
  }
  // Embed-into-page: the page is the destination, whatever app the
  // embedded block belongs to. page/generate is the shape the guided
  // Pages flow consumes (routePrompt needsGuided, generator reads the
  // flows from the prompt); fields.action marks it so the Do-router
  // never re-hijacks "add a support ticket form to my website" into a
  // Desk ticket tool. Checked before the named app actions below,
  // which would otherwise claim the embedded noun (form/module/…).
  const embed = embedIntoPage(prompt);
  if (embed) {
    fields.action = "embed_block";
    fields.embed = embed.what;
    if (embed.name && !isJunkName(embed.name)) fields.name = embed.name;
    delete fields.amount; delete fields.date; delete fields.time;
    delete fields.source; // "website" here is the destination, not a lead source
    return { kind: "generate", entity: "page", prompt, fields,
      targetQuery: null, confidence: 0.93,
      summary: `Add ${embed.what} to your page in Pages` };
  }
  /* ---- Named app actions (Phase 4 integration sweep) ----
   * Send invoice / record payment / credit note / stock update /
   * wiki / attendance / POS counter sale / leave-for-person are
   * first-class intents with a picker + confirm card, not clarifies.
   * A build brief or workflow build that mentions them as flows is
   * owned by the generation parser, never hijacked here. */
  // A module/app build naming attendance/wiki/pos as its subject
  // is a module, whatever the semantic ranking of the subject word.
  if (((/\b(module|custom app|tracker)\b/i.test(prompt) &&
      /\b(create|build|make|add|new|rename|generate|design)\b/i.test(prompt)) ||
      /\brecords?\b[^.]*\b(module|app)\b/i.test(prompt)) &&
      entity && ["attendance", "wiki", "pos"].includes(entity))
    entity = "module";
  const buildOrWorkflow =
    isBuildBrief(prompt) ||
    // "build a custom app for attendance" / "rename module
    // Attendance" is a module build, not an attendance mark.
    (/\b(module|custom app|tracker|app)\b/i.test(prompt) &&
     /\b(create|build|make|add|new|rename|generate|design)\b/i.test(prompt)) ||
    /\brecords?\b[^.]*\b(module|app)\b/i.test(prompt) ||
    /\b(module|app)\b[^.]*\brecords?\b/i.test(prompt) ||
    /\b(workflows?|automations?)\b/i.test(prompt) &&
      /^\s*(please\s+)?(create|build|make|add|new|automate|when|whenever|if)\b/i.test(prompt);
  if (!buildOrWorkflow) {
    const tc = (s: string) => s.replace(/\s+/g, " ").trim()
      .replace(/^(the|a|an|my|our)\s+/i, "")
      .replace(/[?.!,]+$/g, "")
      .replace(/\b\w/g, (c) => c.toUpperCase());
    const moneyIn = (s: string): number | null => {
      // Negative money never sign-flips (see extractAmount).
      if (/(?:^|[\s:(])-\s*(?:₹|rs\.?|inr)?\s*\d/i.test(s)) return null;
      const m = s.replace(/,/g, "").match(
        /(?:₹|rs\.?|inr|rupees?)\s*([\d.]+)\s*(lakh|lac|crore|cr|k)?/i)
        || s.replace(/,/g, "").match(/\b([\d.]+)\s*(lakh|lac|crore|cr|k)\b/i)
        || s.replace(/,/g, "").match(/\b(?:of|for|worth|amount|payment|note|sale|bill)\s+(?:₹|rs\.?)?\s*([\d.]{2,7})\b/i)
        || s.replace(/,/g, "").match(/\b([\d]{3,7})\s*$/);
      if (!m) return null;
      let n = parseFloat(m[1]);
      if (!isFinite(n) || n <= 0) return null;
      const u = (m[2] ?? "").toLowerCase();
      if (/lakh|lac/.test(u)) n *= 100000;
      else if (/crore|cr/.test(u)) n *= 10000000;
      else if (u === "k") n *= 1000;
      return Math.round(n);
    };
    const invoiceTarget = (s: string): string => {
      if (fields.invoiceNumber) return String(fields.invoiceNumber);
      const m = s.match(/\binvoice\s+(?:for|of|to)\s+([A-Za-z][\w .&'-]*?)(?:\s+(?:amount|of\s+₹?\d|for\s+₹?\d)|$)/i)
        || s.match(/\b(?:for|against|towards|to)\s+(?:the\s+)?(?:invoice\s+(?:for\s+)?)?([A-Za-z][\w .&'-]*?)(?:\s+(?:amount|of\s+₹?\d)|$)/i)
        || s.match(/\binvoice\s+([A-Za-z][\w .&'-]*?)$/i);
      const raw = m ? tc(m[1].replace(/\b(invoice|bill|payment|credit note)\b/gi, " ")
        .replace(/\s+(?:₹|rs\.?)?\s*[\d,]+\s*$/i, "")) : "";
      return /^(the|a|an|amount|payment)$/i.test(raw) ? "" : raw;
    };
    const amountClarify = (
      entity: UrbisEntity, what: string
    ): ParsedAction => ({
      kind: "clarify", entity, prompt, fields, targetQuery: null,
      confidence: 0.85, awaiting: "amount",
      summary: `How much — ${what} amount needed`,
      clarify: { options: [],
        question: `What is the ${what} amount? Reply with just the amount, e.g. 5000 — I will not guess it.` },
    });

    // Credit note against a named invoice (Books). Real table +
    // balance reduction in execute; amount + invoice both required.
    if (/\bcredit notes?\b/i.test(prompt) &&
        /\b(create|issue|raise|add|new|give|make|record|log|enter)\b/i.test(prompt)) {
      const amt = moneyIn(prompt.replace(/\bINV[- ]?\d{3,}\b/i, " "));
      const target = invoiceTarget(prompt);
      fields.action = "credit_note";
      if (!amt) return amountClarify("invoice", "credit note");
      fields.amount = amt;
      return { kind: "update", entity: "invoice", prompt, fields,
        targetQuery: target || null, confidence: 0.92,
        summary: `Issue credit note ₹${amt.toLocaleString("en-IN")}${target ? ` against invoice ${target}` : ""} in Books` };
    }
    // Record a payment against an invoice (partial allowed). This
    // records money already received — it never charges a card.
    if (/\b(record|add|enter|log|register|received|got)\b[^.]*\bpayment\b/i.test(prompt) ||
        /\bpayment\s+of\s+(?:₹|rs\.?)?\s*[\d,]+[^.]*\b(invoice|against|for)\b/i.test(prompt)) {
      if (/\b(vendor|supplier|payable)\b/i.test(prompt))
        return { kind: "clarify", entity: "invoice", prompt, fields,
          targetQuery: null, confidence: 0.85,
          summary: "Vendor payments live in Books payables",
          clarify: { options: ["Show overdue invoices"],
            question: "That sounds like a vendor/supplier payment — those are recorded against vendor bills in Books, not customer invoices. Urbis records customer payments against invoices; open Books for payables. Nothing was recorded." } };
      const amt = moneyIn(prompt.replace(/\bINV[- ]?\d{3,}\b/i, " "));
      const target = invoiceTarget(prompt);
      fields.action = "record_payment";
      if (!amt) return amountClarify("invoice", "payment");
      fields.amount = amt;
      const method = prompt.match(/\b(upi|bank|cash|card|razorpay)\b/i);
      if (method) fields.method = method[1].toLowerCase();
      return { kind: "update", entity: "invoice", prompt, fields,
        targetQuery: target || null, confidence: 0.92,
        summary: `Record payment ₹${amt.toLocaleString("en-IN")}${target ? ` against invoice ${target}` : ""} in Books` };
    }
    // Send/email an existing invoice. Reminders stay with the
    // Do-router draft; bulk sends stay unavailable.
    if (/^\s*(please\s+)?(send|email|mail)\b/i.test(prompt) &&
        /\binvoices?\b/i.test(prompt) &&
        !/\breminder\b/i.test(prompt) &&
        !/\b(all|everyone|every|bulk)\b/i.test(prompt)) {
      const target = fields.email && !fields.invoiceNumber &&
          !/\binvoice\s+(for|of)\s+[A-Za-z]/i.test(prompt)
        ? String(fields.email) : invoiceTarget(prompt);
      fields.action = "send_invoice";
      return { kind: "update", entity: "invoice", prompt, fields,
        targetQuery: target || null, confidence: 0.92,
        summary: `Send invoice${target ? ` ${target}` : ""} by email from Books` };
    }
    // Stock update (Inventory). Set-to and delta forms; the qty is
    // never a price, and execute re-checks the manager-only gate
    // the Inventory screen itself applies.
    const stockSet = prompt.match(
      /\b(?:set|update|change|make|adjust)\s+(?:the\s+)?stock\s+(?:of|for)\s+(.+?)\s+(?:to|=|at)\s+(\d{1,7})\b/i)
      || prompt.match(/\bstock\s+(?:of|for)\s+(.+?)\s*(?:=|is|to)\s*(\d{1,7})\b/i)
      || prompt.match(/\b(?:set|update|change)\s+(.+?)\s+stock\s+(?:to|=)\s*(\d{1,7})\b/i);
    const stockDelta = !stockSet && (prompt.match(
      /\b(add|increase|restock|receive|received)\s+(\d{1,7})\s*(?:units?|pcs|pieces|qty)?\s+(?:to\s+(?:the\s+)?stock\s+(?:of|for)|of|to|in)\s+(.+)$/i)
      || prompt.match(/\b(add|increase)\s+(?:stock\s+)?(?:of\s+)?(.+?)\s+by\s+(\d{1,7})\b/i)
      || prompt.match(/\b(reduce|decrease|remove|deduct|subtract)\s+(\d{1,7})\s*(?:units?|pcs|pieces|qty)?\s+(?:from\s+(?:the\s+)?stock\s+(?:of|for)|from|of)\s+(.+)$/i)
      || prompt.match(/\b(reduce|decrease)\s+(?:stock\s+)?(?:of\s+)?(.+?)\s+by\s+(\d{1,7})\b/i)
      // "add stock for Rice Bag 50 units" — product before quantity.
      || prompt.match(/\b(add|increase|restock)\s+stock\s+(?:of|for)\s+(.+?)\s+(\d{1,7})\s*(?:units?|pcs|pieces|qty)?\s*$/i));
    if (stockSet || stockDelta ||
        (/\bstock\b/i.test(prompt) &&
         /\b(update|adjust|change|set)\b/i.test(prompt) &&
         !/\b(show|list|check|how many|low)\b/i.test(prompt))) {
      delete fields.amount;
      if (stockSet) {
        fields.action = "stock_set";
        fields.stockQty = Number(stockSet[2]);
        const target = tc(stockSet[1]);
        return { kind: "update", entity: "product", prompt, fields,
          targetQuery: target, confidence: 0.92,
          summary: `Set stock of ${target} to ${stockSet[2]} in Inventory` };
      }
      if (stockDelta) {
        const verb = stockDelta[1].toLowerCase();
        const byForm = (/by\s+\d+\s*$/i.test(prompt) &&
          !/^\s*(add|increase|reduce|decrease|remove|deduct|subtract|restock|receive|received)\s+\d/i.test(prompt)) ||
          /\bstock\s+(?:of|for)\s+.+\s+\d{1,7}\s*(?:units?|pcs|pieces|qty)?\s*$/i.test(prompt);
        const qty = Number(byForm ? stockDelta[3] : stockDelta[2]);
        const target = tc(byForm ? stockDelta[2] : stockDelta[3]);
        const sign = /reduce|decrease|remove|deduct|subtract/.test(verb) ? -1 : 1;
        fields.action = "stock_delta";
        fields.stockDelta = sign * qty;
        return { kind: "update", entity: "product", prompt, fields,
          targetQuery: target, confidence: 0.92,
          summary: `${sign > 0 ? "Add" : "Remove"} ${qty} ${sign > 0 ? "to" : "from"} stock of ${target} in Inventory` };
      }
      return { kind: "clarify", entity: "product", prompt, fields,
        targetQuery: null, confidence: 0.8,
        summary: "Stock quantity needed",
        clarify: { options: [],
          question: "Tell me the product and quantity, like: \"set stock of Rice to 50\" or \"add 20 units to stock of Rice\". Nothing was changed." } };
    }
    // Team Wiki — a wiki page/article/SOP is NOT a public Pages page.
    if (/\bwiki\b/i.test(prompt) || /\bknowledge base\b/i.test(prompt) ||
        (/\b(sops?|playbooks?|handbooks?)\b/i.test(prompt) &&
         /\b(create|add|new|write|make)\b/i.test(prompt) &&
         !/\b(website|landing|tracker|module|app|form)\b/i.test(prompt))) {
      // Create verbs incl. the typo ("creat wiki page…") and the
      // verb-last Tamil/Hindi forms ("wiki page banao…",
      // "knowledge base article uruvakku…") — without them those
      // fell through to search. "open wiki page X" stays a search.
      const isCreate = /\b(create|creat|cretae|add|new|write|make|draft|banao|bana|uruvakku|uruvakkunga|pannu|pannunga|jodo|likho|ezhudhu|ser|seru|serunga)\b/i.test(prompt);
      const isDelete = /\b(delete|remove|hatao|mitao|azhi|azhiyu|neekku|neekunga)\b/i.test(prompt);
      const isUpdate = /\b(update|edit|rename|change|maathu|maathunga|badlo)\b/i.test(prompt);
      const nameMatch = prompt.match(
        /\b(?:wiki(?:\s+(?:pages?|articles?|docs?))?|knowledge base(?:\s+articles?)?|sop|playbook|handbook)\s*(?:called|named|titled|:|-|about|for|on)?\s+(.+)$/i);
      const rawName = nameMatch
        ? tc(nameMatch[1]
            .replace(/\b(pages?|articles?)\b/gi, " ")
            // Verb-last create verb sits between noun and title:
            // "wiki page banao Acme Traders" is titled Acme Traders.
            .replace(/^(?:banao|bana|uruvakku|uruvakkunga|creat|create|add|make|write|pannu|pannunga|jodo|likho|ezhudhu|ser|seru|serunga)\s+/i, " ")
            // Count/show tails are not titles: "evlo wiki pages
            // irukku", "wiki pages kaattu", "…refund sop 5000 tomorrow".
            .replace(/\s+\d[\d,]*\s+(?:tomorrow|today|yesterday)\s*$/i, " ")
            .replace(/(?:^|\s+)(?:irukku|iruku|hai|hain|kaattu|kaatunga|kaattunga|dikhao|batao|tomorrow|today|yesterday)\s*$/i, " ")) : "";
      let name = /^(page|article|doc|the|a|an)$/i.test(rawName) ? "" : rawName;
      if (fields.newName)
        name = name.replace(new RegExp(
          `\\s+to\\s+${String(fields.newName).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"), "").trim();
      if (isCreate && !isDelete && !isUpdate) {
        if (!name || isJunkName(name))
          return { kind: "clarify", entity: "wiki", prompt, fields,
            targetQuery: null, confidence: 0.85, awaiting: "name",
            summary: "Wiki page title needed",
            clarify: { options: [],
              question: "What should the Team Wiki page be titled? Reply like: create wiki page Refund SOP. (This is the internal wiki, not a public Pages website.)" } };
        fields.name = name;
        return { kind: "create", entity: "wiki", prompt, fields,
          targetQuery: null, confidence: 0.93,
          summary: `Create Team Wiki page: ${name}` };
      }
      if (isDelete || isUpdate)
        return { kind: isDelete ? "delete" : "update", entity: "wiki",
          prompt, fields, targetQuery: name || null, confidence: 0.9,
          summary: `${isDelete ? "Delete" : "Update"} Team Wiki page${name ? `: ${name}` : ""}` };
      return { kind: /\b(how many|total|count|summary|report|evlo|evvalavu|kitna|kitne|kitni)\b/i.test(prompt)
          ? "report" : "search",
        entity: "wiki", prompt, fields,
        targetQuery: name && !/^(pages?|articles?)$/i.test(name) ? name : null,
        confidence: 0.9, summary: "Find Team Wiki page" };
    }
    // Attendance (People): mark present/absent/half-day for a named
    // employee; report who is present/absent. Date defaults to
    // today IST and is stated on the card, never hidden.
    // "checkout" (one word) is commerce, never attendance: only
    // check-in / check in / check-out / check out / checkin count.
    // Delete/update verbs are never a mark-present: "delete
    // attendance Arun" must not create an attendance record.
    if (((/\battendance\b/i.test(prompt) || /\bcheck[ -](?:in|out)\b|\bcheckin\b/i.test(prompt)) &&
        !/\bcheck[ -](?:in|out)\s+(?:our|the|this|that|my)\b/i.test(prompt) &&
        !/^\s*(?:please\s+)?(?:delete|remove|update|edit)\b/i.test(prompt)) ||
        /\bmark\s+.+\b(present|absent|half[ -]?day)\b/i.test(prompt) ||
        /\b(who|show|list)\b[^.]*\b(present|absent)\b/i.test(prompt)) {
      // Show/count asks in English, Tamil and Hindi are reports,
      // never a mark-present for a person named "Kaattu"/"Irukku":
      // "attendance kaattu/dikhao", "evlo/kitne attendance irukku/hai".
      // Only an explicit mark/record/check-in creates attendance.
      const isReport = /\b(show|list|find|search|who|how many|report|summary|total|count|kaattu|kaatunga|kaattunga|dikhao|dikha|thedu|dhoondho|batao|paaru|evlo|evvalavu|kitna|kitne|kitni)\b/i.test(prompt) &&
        !/\b(mark|record)\b/i.test(prompt) &&
        !/\bcheck[ -](?:in|out)\b|\bcheckin\b/i.test(prompt);
      if (isReport)
        return { kind: "report", entity: "attendance", prompt, fields,
          targetQuery: null, confidence: 0.9,
          summary: "Attendance report from People" };
      const status = /\babsent\b/i.test(prompt) ? "absent"
        : /\bhalf[ -]?day\b/i.test(prompt) ? "half_day" : "present";
      const nameMatch = prompt.match(
        /\battendance\s+(?:for\s+)?([A-Za-z][\w .&'-]*?)(?:\s+(?:present|absent|half[ -]?day|today|tomorrow|yesterday|on\s+\d)|$)/i)
        || prompt.match(/\bmark\s+([A-Za-z][\w .&'-]*?)\s+(?:present|absent|half[ -]?day)\b/i)
        || prompt.match(/\b(?:check[ -](?:in|out)|checkin)\s+([A-Za-z][\w .&'-]*?)(?:\s+(?:today|tomorrow|yesterday)|$)/i)
        || prompt.match(/\bfor\s+([A-Za-z][\w .&'-]*?)(?:\s+(?:present|absent|half[ -]?day|today|tomorrow|yesterday)|$)/i);
      const name = nameMatch ? tc(nameMatch[1]) : "";
      fields.status = status;
      if (!fields.date) fields.date = istDay(now);
      if (!name || isJunkName(name) ||
          /^(attendance|today|present|absent)$/i.test(name))
        return { kind: "clarify", entity: "attendance", prompt, fields,
          targetQuery: null, confidence: 0.85, awaiting: "name",
          summary: "Which employee?",
          clarify: { options: [],
            question: `Which employee should I mark ${status.replace("_", " ")} on ${fields.date}? Reply like: mark attendance for Priya today.` } };
      fields.name = name;
      return { kind: "create", entity: "attendance", prompt, fields,
        targetQuery: null, confidence: 0.92,
        summary: `Mark ${name} ${status.replace("_", " ")} on ${fields.date} in People` };
    }
    // Leave for a named person ("apply leave for Priya tomorrow")
    // — the generic name extraction cut the name at "for".
    if (/\bleave\b/i.test(prompt) &&
        /\b(apply|request|book|create|add|new|take)\b/i.test(prompt) &&
        !/\b(show|list|who|how many|pending|approve|reject)\b/i.test(prompt)) {
      const nameMatch = prompt.match(
        /\bleave\s+(?:request\s+)?for\s+([A-Za-z][\w .&'-]*?)(?:\s+(?:tomorrow|today|on\s|from\s|starting)|$)/i)
        || prompt.match(/\bfor\s+([A-Za-z][\w .&'-]*?)(?:\s+(?:tomorrow|today|on\s|from\s)|$)/i);
      const name = nameMatch ? tc(nameMatch[1]) : "";
      if (name && !isJunkName(name)) {
        fields.name = name;
        if (!fields.date)
          return { kind: "clarify", entity: "leave", prompt, fields,
            targetQuery: null, confidence: 0.85, awaiting: "date",
            summary: "Leave dates needed",
            clarify: { options: [],
              question: `Which date should the leave for ${name} start? Reply like: tomorrow, or 25 Dec.` } };
        return { kind: "create", entity: "leave", prompt, fields,
          targetQuery: null, confidence: 0.92,
          summary: `Create ${String(fields.leaveType ?? "casual")} leave request for ${name} starting ${fields.date} in People` };
      }
    }
    // POS counter sale vs sales order: explicit POS/counter wording
    // records a pos_sales row; "sales order"/plain "order" stays a
    // sales order in Inventory. Never silently one for the other.
    if (/\b(pos|possales?|point of sale|counter sale|counter bill|table bill|khata sale)\b/i.test(prompt) &&
        /\b(create|new|add|record|order|sale|bill|start|open|make)\b/i.test(prompt) &&
        // "find pos sale today" searches POS — the noun "sale" is not
        // a create verb when a search/count verb leads the prompt.
        !/\b(show|list|find|search|summary|report|z[ -]?report|day summary|how much|how many|total|count|kaattu|kaatunga|dikhao|batao|thedu|evlo|evvalavu|kitna|kitne|kitni|delete|remove|update|edit)\b/i.test(prompt)) {
      const table = prompt.match(/\btable\s*(\d{1,3})\b/i);
      const forName = prompt.match(/\bfor\s+([A-Za-z][\w .&'-]*?)(?:\s+\d|\s+(?:cash|upi|card|khata)|$)/i);
      const qtyItem = prompt.match(/\b(\d{1,3})\s+(?:x\s+)?([A-Za-z][\w ]*?)(?:\s+(?:₹|rs\.?)?\s*\d{2,7}\s*$|\s+(?:cash|upi|card|khata)\b|$)/i);
      fields.name = table ? `Table ${table[1]}`
        : forName ? tc(forName[1]) : "Counter sale";
      if (qtyItem && !table) {
        fields.qty = Number(qtyItem[1]);
        fields.item = tc(qtyItem[2].replace(/\b(pos|sale|order|bill)\b/gi, " ")
          .replace(/[\d,]+/g, " "));
      }
      const mode = prompt.match(/\b(cash|upi|card|khata)\b/i);
      if (mode) fields.paymentMode = mode[1].toLowerCase();
      const amt = moneyIn(prompt.replace(/\btable\s*\d{1,3}\b/i, " ")
        .replace(/\b(cash|upi|card|khata)\b/gi, " "))
        // "create possale today 5000 tomorrow": the amount is mid-
        // prompt, where moneyIn's sale/trailing patterns miss it but
        // the generic extractor already found it.
        ?? (typeof fields.amount === "number" ? fields.amount : null);
      if (!amt) return amountClarify("pos", "POS sale");
      fields.amount = amt;
      return { kind: "create", entity: "pos", prompt, fields,
        targetQuery: null, confidence: 0.92,
        summary: `Record POS counter sale for ${fields.name}: ₹${amt.toLocaleString("en-IN")} (POS, not a sales order)` };
    }
  }

  /* Verb positions: the FIRST action verb is the instruction.
   * "show workflows" searches, "update workflow …" updates,
   * "how many workflows" reports, "edit form … add phone field"
   * updates — a generate-entity noun never overrides the verb, and
   * a later verb ("…add phone field") never overrides the first. */
  const posOf = (re: RegExp, s = prompt) => s.match(re)?.index ?? -1;
  const minPos = (...ps: number[]) => {
    const v = ps.filter((p) => p >= 0);
    return v.length ? Math.min(...v) : -1;
  };
  const createPos = minPos(posOf(CREATE), fuzzyVerbPos(prompt, "create"),
    // "run a survey/campaign" starts one; "run" alone is not create.
    entity && ["form", "campaign"].includes(entity) ? posOf(/\brun\b/i) : -1);
  const deletePos = minPos(posOf(DELETE), fuzzyVerbPos(prompt, "delete"));
  // "set up" is create; blank it so update-"set" cannot claim it.
  // "resume" is a noun in "resume upload" (job form) — it is only
  // an update verb for workflow/campaign/sequence resumption.
  const updateScan = prompt.replace(/\bset\s+up\b/gi, "      ")
    .replace(/\bresume\b/gi, (m, offset: number, whole: string) =>
      /^\s*$/.test(whole.slice(0, offset)) ||
      /\b(workflow|automation|campaign|sequence)\b/i.test(whole.slice(offset))
        ? m : "      ");
  const updatePos = minPos(
    posOf(UPDATE, updateScan),
    fuzzyVerbPos(prompt, "update"));
  const searchPos = minPos(posOf(SEARCH), fuzzyVerbPos(prompt, "search"));
  const reportStrongPos = posOf(/\b(how many|how much|total|sum|report|summary|count|evlo|evvalavu|kitna|kitne|kitni)\b/i);
  const reportWeakPos = posOf(/\b(overdue|pending|outstanding|revenue|sales|collection|stats|statistics|performance|audience)\b/i);
  // Only status words turn a search into a report ("show overdue
  // invoices"); "list employees in sales department" is a search —
  // sales there is a department, not a revenue report. "which
  // products are low in stock" is an inventory report.
  const reportStatusPos = posOf(/\b(overdue|pending|outstanding|low\s+(?:in\s+)?stock|stock\s+(?:is\s+)?low|(?:won|lost)\s+(?:this|last)\s+(?:month|week))\b/i);
  // Industry/purpose context: a page/form naming what it is for does
  // not need a name clarify, and a verb-less noun phrase naming one
  // ("admission enquiry form for school", "website for women
  // boutique") IS the request — users type the thing, not a sentence.
  const generateContext = /\b(salon|spa|clinic|dental|doctor|hospital|gym|yoga|fitness|restaurant|cafe|bakery|school|coaching|tuition|academy|agency|marketing|software|shop|store|grocery|trader|wholesale|wedding|photograph|repair|hotel|travel|jewellery|boutique|fashion|construction|interior|finance|chartered|accountant|firm|property|real ?estate|appointment|booking|feedback|admission|enquiry|reservation|trial|application|registration|membership|intake|demo|event|workshop|job|resume|vehicle|inventory|track|business|service|product|customer|order|expense|student|patient|employee|attendance|stock|lead|sales|menu|price|pricing|ticket|support|complaint|contact)\b/i
    .test(prompt.replace(/\b(pages?|websites?|site|forms?|modules?|apps?|workflows?|automations?)\b/gi, " "));

  // Two different record types in one create = ask to split (never
  // half-do): "create lead and deal …", "create page and form …".
  // A direct "X and Y" join of entity heads is the tell; context
  // after "with/for" ("landing page with enquiry form") is not.
  const ENTITY_HEAD =
    "(?:pages?|websites?|forms?|leads?|deals?|tickets?|tasks?|invoices?|bills?|contacts?|accounts?|products?|employees?|appointments?|campaigns?|projects?|quotes?|quotations?|expenses?|orders?|suppliers?|vendors?|sequences?|modules?|workflows?|surveys?|questionnaires?|complaints?|cases?)";
  const joinMatch = prompt.match(new RegExp(
    `\\b(${ENTITY_HEAD})\\s+and\\s+(?:a\\s+|an\\s+|the\\s+)?(${ENTITY_HEAD})\\b`, "i"));
  const entityHits = ranked.filter((r) => r.score >= 1.8).map((r) => r.entity);
  // A workflow trigger ("when deal won create project and invoice")
  // and a custom-app build ("create app to track expenses and
  // bills") legitimately name two record types — the join is the
  // recipe/subject, not two records to create half of.
  const joinExempt =
    /^\s*(when|whenever|if|automate)\b/i.test(prompt) ||
    /^\s*(please\s+)?(create|build|make|design|generate|new|add)\s+(a\s+|an\s+|the\s+)?(custom\s+|mini\s+)?(app|module|tracker|workflow|automation)\b/i.test(prompt) ||
    // Subordinate combination clause: "create order form for bakery,
    // submissions create lead and invoice" — the lead+invoice join
    // describes what submissions do, not two records to half-create.
    (joinMatch !== null &&
      /\b(submissions?|when|whenever|that|which)\b/i
        .test(prompt.slice(0, joinMatch.index ?? 0))) ||
    // "create campaign for Diwali with whatsapp and email sequence
    // follow up": the second app is a with-combination, the direct
    // object (campaign) is the record. A join BEFORE "with"
    // ("create page and form with…") still clarifies.
    (/^\s*(please\s+)?(create|build|make|add|launch|start|new)\b[^.]*\bwith\b/i.test(prompt) &&
      (joinMatch === null ||
        (joinMatch.index ?? 0) > prompt.toLowerCase().indexOf(" with ")));
  if (!briefPage && !joinExempt && createPos >= 0 && deletePos < 0 && /\band\b/i.test(prompt) &&
      ((joinMatch && !(directPage &&
          !/^(page|website|site)$/i.test(joinMatch[1]))) ||
       (!directPage && entityHits.length > 1 &&
        !["page", "form", "module", "workflow"].includes(entity ?? "")))) {
    const pair = joinMatch
      ? [joinMatch[1].toLowerCase().replace(/s$/, ""), joinMatch[2].toLowerCase().replace(/s$/, "")]
      : entityHits.slice(0, 2);
    return { kind: "clarify", entity: null, prompt, fields, targetQuery: null, confidence: 0.6,
      summary: "One record at a time, please.",
      clarify: { question: `I found ${pair.join(" and ")} in one command. I do one record at a time so nothing is half-created — which first?`,
        options: pair.map((e) => `Create ${e}`) } };
  }

  const actions = ([
    ["delete", deletePos], ["update", updatePos], ["search", searchPos],
    ["report", reportStrongPos], ["create", createPos],
  ] as [string, number][]).filter(([, p]) => p >= 0)
    .sort((a, b) => a[1] - b[1]);
  const workflowTrigger = entity === "workflow" &&
    /^\s*(when|whenever|if|automation\s*:|automate\b)/i.test(prompt);
  let kind: UrbisKind = "unknown";
  if (briefPage || directPage) kind = "generate";
  // "draft pages" — draft is a status here, not the create verb.
  else if (/^\s*(draft|published|active|inactive)\s+(pages?|forms?|workflows?|modules?|campaigns?|sequences?|cadences?)\b/i.test(prompt))
    kind = "report";
  else if (actions.length) {
    const first = actions[0][0];
    // "show overdue invoices" / "show pending tasks" / "show deals
    // summary" is a report, not a plain search — the report word
    // is the request, "show" is just how they asked for it.
    if (first === "search" &&
        (reportStatusPos >= 0 || /\b(summary|report|total)\b/i.test(prompt)))
      kind = "report";
    else if (first === "create")
      kind = entity && ["page", "form", "module", "workflow"].includes(entity)
        ? "generate" : "create";
    else kind = first as UrbisKind;
    // Trigger phrasing ("when invoice paid send whatsapp") is a
    // workflow build; "paid" there is a condition, not an update.
    if (workflowTrigger && !["delete", "search", "report"].includes(first))
      kind = "generate";
  }
  // Verb-less status lists: "published pages", "draft pages",
  // "active workflows", "inactive forms" are reports, not builds.
  else if (entity && !actions.length &&
      /\b(published|draft|active|inactive)\b/i.test(prompt) &&
      /\b(pages?|forms?|workflows?|modules?|campaigns?|sequences?|cadences?)\b/i.test(prompt))
    kind = "report";
  // "automation rule when invoice overdue send email": no action
  // verb, but the workflow noun + trigger condition is the request.
  else if (entity === "workflow") kind = "generate";
  else if (reportWeakPos >= 0 || reportStatusPos >= 0) kind = "report";
  // Verb-less report phrases: "appointments tomorrow", "deals won
  // this month", "tasks due today", "expenses sum" — entity + a
  // date/status filter is the request, no verb needed.
  else if (entity && /\b(tomorrow|today|yesterday|this month|last month|this week|won|lost|due|sum|pending|open|overdue)\b/i.test(prompt))
    kind = "report";
  // Verb-less noun phrase with purpose/industry context generates;
  // a bare "website"/"form" has no context and still clarifies.
  else if (entity && ["page", "form"].includes(entity) && generateContext)
    kind = "generate";
  // "show me" / "how many" with nothing after them is junk, not a
  // search/report — but "find Sneha" and "total sales" are real.
  if ((kind === "search" || kind === "report") && !entity &&
      prompt.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/)
        .filter(Boolean)
        .every((w) => ["show", "list", "find", "search", "display", "how",
          "many", "much", "me", "it", "please"].includes(w)))
    kind = "unknown";
  if (kind === "create" && /\bremind me\b/i.test(prompt)) { entity = "task"; }
  if (entity === "task" &&
      (/^\s*(please\s+)?(set|create|add|new)\s+(a\s+|an\s+)?reminder\b/i.test(prompt) ||
       /^\s*(please\s+)?(add|create|new|set)\s+(a\s+|an\s+)?follow[ -]?up\b/i.test(prompt) ||
       /^\s*follow[ -]?up\s+with\b/i.test(prompt)))
    kind = "create";
  // Low-confidence interpretation: ask which of the top two was meant.
  // Never silently act on a coin flip (confirm cards still protect the
  // clear cases). Phone/company context already resolved customer above.
  const customerResolved = /\bcustomers?\b/i.test(prompt) &&
    (Boolean(phone) || /\b(corp|ltd|limited|traders|hospital|industries|enterprises|solutions|labs|retail|stores?)\b/i.test(prompt));
  // "leae" is one edit from both lead and leave — context decides:
  // leave is date-bound ("create leae Arun tomorrow"), a lead is
  // contact-bound ("create leae Arun phone 9876543210"). With neither
  // signal the ambiguity clarify below still asks.
  const leadLeavePair = ranked.length > 1 &&
    [ranked[0].entity, ranked[1].entity].sort().join("/") === "lead/leave" &&
    ranked[0].matched.some((m) => ranked[1].matched.includes(m));
  const leadLeaveResolved = leadLeavePair &&
    (Boolean(phone || email) || Boolean(fields.date));
  if (leadLeaveResolved)
    entity = phone || email ? "lead" : "leave";
  if (!briefPage && !directPage && !leadLeaveResolved &&
      (kind === "create" || kind === "generate" || kind === "delete" || kind === "update") &&
      entity && ranked.length > 1 && isAmbiguous(ranked, prompt) && !customerResolved &&
      ranked[1].score >= 1.2 &&
      !/^\s*(when|whenever|if|automation\s*:)\b/i.test(prompt) && !/\bremind me\b/i.test(prompt)) {
    const [a, b] = ranked;
    const verbWord = kind === "delete" ? "Delete" : kind === "update" ? "Update" : "Create";
    return { kind: "clarify", entity: null, prompt, fields, targetQuery: null,
      confidence: Math.round(entityConfidence * 100) / 100,
      summary: `Did you mean ${a.entity} or ${b.entity}?`,
      clarify: { question: `I understood "${a.matched[0]}" — that could be a ${a.entity} or a ${b.entity} in YourBizz. Which did you mean? I won't guess.`,
        options: [`${verbWord} ${a.entity}`, `${verbWord} ${b.entity}`] } };
  }
  if (!entity && (kind === "delete" || kind === "update")) {
    const who = prompt.replace(DELETE, "").replace(UPDATE, "").replace(/\b(the|a|an|please)\b/gi, "").trim();
    return { kind: "clarify", entity: null, prompt, fields, targetQuery: who || null, confidence: 0.5,
      summary: `Which type of record is "${who}"?`,
      clarify: { question: `Which type of record is "${who}"? I never guess before ${kind === "delete" ? "deleting" : "changing"} — pick one:`,
        options: ["lead","contact","deal","task","ticket"].map((e) => `${kind === "delete" ? "Delete" : "Update"} ${e} ${who}`) } };
  }
  if (entity === "note") {
    return { kind: "clarify", entity, prompt, fields, targetQuery: null, confidence: 0.6,
      summary: "Notes attach to a record.",
      clarify: { question: "Notes attach to a lead/deal/contact — open that record and add the note there, or ask me to create a task instead.",
        options: ["Create task follow up tomorrow"] } };
  }
  if (!entity && kind === "create") {
    return { kind:"clarify", entity:null, prompt, fields, targetQuery:null, confidence:0.4,
      summary:"What should I create?",
      clarify:{ question:"What should I create?", options:["Create page","Create form","Create lead","Create deal","Create task","Create ticket"] } };
  }
  if (kind === "unknown") {
    return { kind:"clarify", entity, prompt, fields, targetQuery:null, confidence:0.3,
      summary:"I can create, update, delete, search and report. Try one of these:",
      clarify:{ question:"What would you like me to do?", options:["Create page","Create form","Create lead","Create deal","Show overdue invoices"] } };
  }
  if (!fields.amount && entity && AMOUNT_REQUIRED.includes(entity)) {
    const tail = prompt.match(/\b(\d{2,7})\s*$/);
    // "…closing Dec 25" is a date, not ₹25; never the tail of a
    // phone number ("…98765 43210") either.
    const dateTail = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}\s*$/i.test(prompt);
    if (tail && !dateTail && !/^[6-9]\d{9}$/.test(tail[1]) &&
        !/-\s*\d+\s*$/.test(prompt) && // "-5000" never sign-flips
        !(phone && phone.endsWith(tail[1]))) fields.amount = +tail[1];
  }
  // Name / title extraction
  const namePatterns = [
    new RegExp(`\\b(?:lead|enquiry|inquiry|prospect|contact|deal|opportunity|account|company|client|customer|employee|employe|staff(?: member)?|team member|joinee|worker|teammate|colleague|salesperson|product|item|sku|ticket|case|complaint|grievance|issue|support request|task|todo|reminder|invoice|bill|receipt|appointment|booking|slot|visit|meeting|event|demo|session|consultation|webinar|landing page|page|website|webpage|homepage|microsite|portal|site|online store|form|questionnaire|survey|application|registration|enrolment|module|tracker|app|workflow|automation|campaign|blast|newsletter|promotion|project|quote|quotation|estimate|expense|order|supplier|vendor|distributor|wholesaler|manufacturer|sequence|cadence|leave request|leave|wiki page|wiki)\\s+(?:named?\\s+|called\\s+|for\\s+|from\\s+|with\\s+)?["']?([A-Za-z][A-Za-z .&'-]{1,60})`, "i"),
    /\bfor\s+["']?([A-Z][A-Za-z .&'-]{1,60})/,
    /\bfrom\s+["']?([A-Z][A-Za-z .&'-]{1,60})/,
    /\b(?:add|create|new|make|raise|book|schedule|build|launch|design|prepare|draft|open|uruvakku|banao)\s+(?:a\s+|an\s+|the\s+)?["']?([A-Z][A-Za-z .&'-]{1,60})/,
  ];
  let name = "";
  // Bracket placeholders ([Shop Name], [City]) are slots to fill, never
  // literal names — blank them before name extraction.
  const scanNoSlots = scan.replace(/\[[^\]]*\]/g, " ");
  const RECORD_NAME_ENTITIES = ["campaign","project","quote","expense","order","supplier","sequence"];
  for (const re of namePatterns) { const m = scanNoSlots.match(re); if (m) {
    name = entity && RECORD_NAME_ENTITIES.includes(entity) ? cleanRecordName(m[1]) : cleanName(m[1]);
    if (name) break; } }
  name = name.replace(/\s+\b(called|named)\b.*$/i, "").trim();
  if (briefPage) {
    // A long brief's business name is only a real called/named/quoted
    // name; anything else ("Coffee Shop Called") is brief prose, and
    // the workspace name is the honest fallback. Bracket slots are
    // never names: called [Shop Name] is a blank, and the first
    // quoted string in a template brief is often "[your tagline]"
    // (followed by button labels) — skip slots and buttons and take
    // the first quoted string that could actually be a name.
    const resolved = resolveBracketSlots(prompt);
    const called = resolved.match(/\b(?:called|named)\s+["']?([A-Z][\w&'.]*(?:\s+[A-Z][\w&'.]*){0,3})/);
    const quotedName = [...prompt.matchAll(/["“]([^"”]{2,60})["”]/g)]
      .map((m) => ({
        text: resolveBracketSlots(m[1].trim()),
        // A quoted string introduced as the tagline/buttons is copy,
        // not the business name, however name-like it looks.
        copy: /\b(tagline|slogan|buttons?|cta|headline)\b[^"“]{0,30}$/i
          .test(prompt.slice(Math.max(0, (m.index ?? 0) - 40), m.index ?? 0)),
      }))
      .find(({ text: q, copy }) => q && !copy && !/[\[\]]/.test(q) &&
        /^[A-Za-z][A-Za-z0-9 &'’\-]*$/.test(q) && q.split(/\s+/).length <= 6 &&
        !isPlaceholderSlot(q) &&
        !/\b(view menu|visit us|book now|order now|see menu|get directions|call us|tagline|slogan)\b/i.test(q))
      ?.text;
    name = called && !isPlaceholderSlot(called[1])
      ? cleanName(called[1])
      : quotedName ? cleanName(quotedName) : "";
    if (/^(shop|business|company|city|name|your|the)$/i.test(name)) name = "";
  }
  // No bracket slot ever surfaces as a name (or in the summary):
  // "[Your Tagline]" is a blank to fill, not a business.
  if (/[\[\]]/.test(name)) {
    const resolvedName = resolveBracketSlots(name);
    name = resolvedName && !isPlaceholderSlot(resolvedName) ? resolvedName : "";
  }
  if (name && isPlaceholderSlot(name)) name = "";
  // Name fallback: the words after the entity noun as the user typed
  // it — typo and transliteration spellings included ("create campain
  // Diwali offer", "mathippu podu Acme ku 40000", "shikayat darj karo
  // login issue", "new project Mobile App Launch", where "Mobile" is
  // part of the name, not a phone label). Primary extraction above
  // only knows canonical entity words, so these clarified for a name
  // the user had already given.
  // The matched token may belong to the runner-up when one mistyped
  // word rivalled two entities and context picked the second
  // ("leae" -> leave): the name still follows that same token.
  const nameRank = ranked[0]?.entity === entity ? ranked[0]
    : ranked.find((r) => r.entity === entity && r.matched[0] &&
        ranked[0]?.matched.includes(r.matched[0]));
  if (!name && !briefPage && (kind === "create" || kind === "generate") &&
      entity && entity !== "task" && entity !== "workflow" &&
      nameRank?.matched[0]) {
    const matched = nameRank.matched[0];
    const at = prompt.toLowerCase().indexOf(matched.toLowerCase());
    if (at >= 0) {
      const rest = prompt.slice(at + matched.length)
        .replace(/\[[^\]]*\]/g, " ")
        .replace(/\b(phone|mobile|email)\s*[:+]?[\d@][\w@.+-]*/gi, " ")
        .replace(/[₹\d.,]+/g, " ");
      const LEAD_SKIP = new Set(["a", "an", "the", "my", "new", "for", "from",
        "about", "regarding", "on",
        "with", "named", "called", "to", "of", "uruvakku", "uruvakkunga",
        "banao", "bana", "podu", "podunga", "darj", "karo", "jodo", "kholo",
        "likho", "ser", "seru", "serunga", "pannu", "pannunga", "create",
        "add", "make", "build", "launch", "start", "design", "prepare",
        "sequence", "cadence", "drip", "campaign", "blast", "newsletter",
        "draft", "open", "raise", "book", "schedule", "register", "venum",
        "chahiye", "ku", "ke", "liye"]);
      const STOP = new Set(["phone", "email", "from", "in", "at", "for", "to", "team",
        "worth", "lakh", "lakhs", "crore", "rupees",
        "with", "budget", "amount", "value", "price", "stage", "priority",
        "tomorrow", "today", "due", "on", "by", "gst", "plus", "and",
        "ku", "ke", "liye", "source"]);
      const picked: string[] = [];
      for (const tok of rest.match(/[A-Za-z][A-Za-z&'-]*/g) ?? []) {
        const low = tok.toLowerCase();
        if (!picked.length && LEAD_SKIP.has(low)) continue;
        if (STOP.has(low)) break;
        picked.push(tok);
        if (picked.length >= 5) break;
      }
      // A lone entity/context word is not a name ("create a lead from
      // my website" still asks who the lead is).
      if (picked.length === 1 &&
          /^(website|page|site|form|portal|app|salon|gym|clinic|shop|store|business|company|leads?|customers?|sequence|cadence|offer|sale|event|demo|meeting|call)$/i
            .test(picked[0])) picked.length = 0;
      if (picked.length)
        name = picked.join(" ").replace(/\b\w/g, (c) => c.toUpperCase());
    }
  }
  // A lone industry/context word is not a business name ("page for my gym"
  // -> no name; the server defaults to the workspace name). Forms keep it
  // ("form for my salon" -> "Salon" is a fine form name).
  if (name && (entity === "page" || entity === "module") &&
      /^(salon|gym|clinic|agency|shop|store|restaurant|cafe|bakery|school|business|company|website|page|app|tracker|module|hotel|spa|studio|booking|enquiry|appointment|feedback|admission|registration|contact|order|support)$/i.test(name)) name = "";
  if (!name && entity === "ticket") {
    const leftover = prompt.replace(CREATE, " ").replace(/\b(a|an|the|my|for|on|in|at|ticket|case|complaint|grievance|issue|support|request|website|site|portal)\b/gi, " ")
      .replace(/\s+/g, " ").trim();
    if (leftover) name = leftover.replace(/\b\w/g, (c) => c.toUpperCase());
  }
  if (entity === "workflow" && /^(when|whenever|if)\b/i.test(name)) name = "";
  if (entity === "task" && kind === "create" &&
      (!name || /^(add\s+)?follow[ -]?up(\s+for)?$/i.test(name))) {
    const taskRest = prompt
      .replace(/^\s*(please\s+)?(create|add|new|set|make)\s+(a\s+|an\s+|the\s+)?(task|to-?do|reminder|follow[ -]?up)\s*(to\s+|for\s+|:|-)?/i, "")
      .replace(/\s+(for|to)$/i, "")
      .replace(/^\s*remind me\s+(to\s+)?/i, "")
      .replace(/\b(tomorrow|today|next week|naalaikku|kal)\b.*$/i, "")
      .replace(/[?.!,]+$/g, "").replace(/\s+/g, " ").trim();
    if (taskRest && !isJunkName(taskRest))
      name = taskRest.replace(/\b\w/g, (c) => c.toUpperCase());
    else if (/\bfollow[ -]?up\b/i.test(prompt)) {
      const withWho = prompt.match(/\bfollow[ -]?up\s+with\s+([A-Za-z][\w .&'-]*?)(?:\s+(?:tomorrow|today|on|by)|$)/i);
      name = withWho ? `Follow Up With ${withWho[1].trim().replace(/\b\w/g, (c) => c.toUpperCase())}`
        : "Follow Up";
    }
  }
  if (directPage && /\b(enquiry|contact|booking|ticket|support|form|hero|menu|gallery|newsletter|checkout)\b/i.test(name) &&
      !/\b(called|named)\b/i.test(prompt)) name = "";
  if (name && !/^(a|an|the|my|new)$/i.test(name)) fields.name = name;
  // Named-record target with the change phrase stripped — the picker
  // and named search use THIS, never the mangled name slot
  // ("Acme To Proposal", "Call Bank Complete", "page Salon").
  let targetQuery: string | null = null;
  if (entity && ["update", "delete", "search", "report"].includes(kind)) {
    let target = extractTarget(prompt, entity);
    if (fields.newName)
      target = target.replace(
        new RegExp(`\\s+to\\s+${String(fields.newName).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"), "").trim();
    if (entity === "invoice" && fields.invoiceNumber)
      target = String(fields.invoiceNumber);
    if (target) {
      targetQuery = target.slice(0, 120);
      fields.name = target;
    } else if (kind === "report" || kind === "search") {
      // No record named: a list/count answer, and the name slot must
      // not pretend otherwise ("campaign stats" → name "Stats").
      delete fields.name;
    }
  }
  // Generate entities with an industry/purpose in the prompt don't need a
  // name clarify — the server defaults the name (workspace / purpose).
  if ((kind==="create"||kind==="generate") && !fields.name && entity!=="task" && entity!=="workflow" &&
      !(kind === "generate" && (generateContext || briefPage))) {
    return { kind:"clarify", entity, prompt, fields, targetQuery:null, confidence:0.5,
      awaiting: "name",
      summary:`What name should the ${entity} have?`,
      clarify:{ question:`What name should the ${entity} have? Reply like: create ${entity} <name>`, options:[] } };
  }
  // Junk names are rejected for records too, not only pages/forms:
  // "create lead s" clarifies instead of creating a junk lead.
  if ((kind === "create" || kind === "generate") && entity &&
      entity !== "workflow" && fields.name && isJunkName(String(fields.name))) {
    return { kind: "clarify", entity, prompt, fields, targetQuery: null,
      confidence: 0.6, awaiting: "name",
      summary: `Real ${entity} name needed`,
      clarify: { options: [],
        question: `Please give a real ${entity} name — at least 3 characters with letters, e.g. "Sri Salon". Nothing was created.` } };
  }
  // Required fields clarify instead of silently defaulting:
  // invoice/deal/product/order/quote/expense at ₹0 and appointments
  // "tomorrow" were false-success creates. The answer (or the
  // confirm-card field) supplies the real value.
  if (kind === "create" && entity && AMOUNT_REQUIRED.includes(entity) &&
      !fields.amount) {
    const label = entity === "product" ? "price"
      : entity === "expense" ? "expense amount" : "amount";
    return { kind: "clarify", entity, prompt, fields, targetQuery: null,
      confidence: 0.6, awaiting: "amount",
      summary: `How much — ${entity} ${label} needed`,
      clarify: { options: [],
        question: `What is the ${label} for this ${entity}${fields.name ? ` (${fields.name})` : ""}? Reply with just the amount, e.g. 5000 — I will not create it at ₹0.` } };
  }
  if (kind === "create" && (entity === "appointment" || entity === "leave") &&
      !fields.date) {
    return { kind: "clarify", entity, prompt, fields, targetQuery: null,
      confidence: 0.6, awaiting: "date",
      summary: entity === "leave" ? "Leave dates needed" : "Appointment date needed",
      clarify: { options: [],
        question: entity === "leave"
          ? `Which date should the leave${fields.name ? ` for ${fields.name}` : ""} start? Reply like: tomorrow, or 25 Dec.`
          : `When is the appointment${fields.name ? ` with ${fields.name}` : ""}? Reply like: tomorrow 3pm, or 25 Dec 11am — I will not guess a date.` } };
  }
  // Appointment time defaults visibly (10:00 on the card, editable),
  // never silently.
  if (kind === "create" && entity === "appointment" && !fields.time)
    fields.time = "10:00";
  const bits = [fields.name, fields.amount?`₹${Number(fields.amount).toLocaleString("en-IN")}`:null,
    fields.phone, fields.city, fields.stage, fields.date].filter(Boolean).join(" · ");
  if (kind === "report" && ranked[0] &&
      ranked[0].via === "ambiguous" && ranked[0].score < 2) entity = null;
  const verb = {create:"Create",update:"Update",delete:"Delete",search:"Find",report:"Report",generate:"Generate",clarify:"",unknown:""}[kind];
  return { kind, entity, prompt, fields, targetQuery: targetQuery ? String(targetQuery).slice(0,120) : null,
    summary: `${verb} ${entity ?? ""}${bits?": "+bits:""}`.trim(), confidence: entity?Math.max(0.5, Math.round(entityConfidence*100)/100):0.5 };
}
// Suggestion chips are dynamic per workspace — see buildUrbisChips()
// in ./suggestions.ts, fed by urbisChips() in urbis-actions.ts. There
// are deliberately no hardcoded example entities here.
