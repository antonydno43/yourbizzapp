/**
 * Urbis AI parser — YourBizz's own deterministic language engine.
 * Zero external AI calls. Turns plain-English (incl. Indian English and
 * basic Tamil/Hindi command words) into a structured action that the UI
 * shows as a confirmation card. Nothing executes from here.
 */
export type UrbisEntity = "lead"|"deal"|"contact"|"account"|"task"|"invoice"|"ticket"|"product"|"employee"|"appointment"|"note"|"page"|"form"|"module"|"workflow"|"campaign"|"project"|"quote"|"expense"|"order"|"supplier"|"sequence";
export type UrbisKind = "create"|"update"|"delete"|"search"|"report"|"generate"|"clarify"|"unknown";
import { semanticEntityScores, isAmbiguous, fuzzyVerbPos, type EntityScore } from "./semantics.ts";
import { isPlaceholderSlot, resolveBracketSlots } from "./brief-spec.ts";
export interface ParsedAction {
  kind: UrbisKind; entity: UrbisEntity | null; prompt: string;
  fields: Record<string, string | number | null>;
  targetQuery: string | null; summary: string; confidence: number;
  clarify?: { question: string; options: string[] };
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
];
const CREATE = /\b(add|create|new|make|build|generate|set up|setup|insert|register|raise|book|schedule|bill|launch|start|prepare|draft|design|open|enrol|enroll|spin up|put together|automate|want|need|ser|seru|serunga|jodo|banao|bana do|bana|naya|kholo|likho|uruvakku|uruvakkunga|seyyu|sey|podu|podunga|thira|thiranga|ezhudhu|pannu|pannunga|create pannu|add pannu|venum|chahiye|darj karo|darj|karo|remind me)\b/i;
const DELETE = /\b(delete|remove|erase|drop|hatao|hata do|mitao|mita do|azhi|azhiyu|neekku|neekunga|delete pannu|remove pannu)\b/i;
const UPDATE = /\b(update|change|edit|move|mark|set|assign|complete|finish|close|resolve|paid|maathu|maathunga|badlo|badal do)\b/i;
const NEGATION = /\b(don't|do not|never|dont|no need to|stop)\b[^.]*\b(delete|remove|erase|create|add|update|change)\b/i;
const SEARCH = /\b(find|search|show|list|who|where|get|display|kaattu|kaatunga|dikhao|dikha do|thedu|dhoondho)\b/i;
const REPORT = /\b(how many|how much|total|report|summary|overdue|pending|revenue|sales|collection|outstanding)\b/i;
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
  const prompt = promptRaw.trim();
  if (prompt.length <= 160) return false;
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
  const briefHeader = /^\s*(task|role)\b/im.test(prompt) || flowMarkers >= 2;
  if (!buildVerb && !briefHeader) return false;
  // A report question that merely mentions a website stays a report:
  // "show me the funnel report for our website performance this month
  // with revenue, conversion and pipeline numbers in detail please…"
  const head = prompt.slice(0, 120);
  if (/^\s*(please\s+)?(show|list|how many|how much|what is|give me|report|summary)\b/i.test(head) &&
      !/\b(create|build|design|generate|make|launch|develop)\b/i.test(head) &&
      flowMarkers < 2)
    return false;
  return true;
}
const CITIES = ["Chennai","Mumbai","Delhi","Bengaluru","Bangalore","Hyderabad","Pune","Kolkata","Ahmedabad","Jaipur","Coimbatore","Madurai","Salem","Trichy","Kochi","Lucknow","Indore","Surat","Nagpur","Patna"];

export function extractAmount(text: string): number | null {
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
  return Math.round(n);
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
  return raw.replace(/\b(phone|mobile|email|from|in|at|for|with|amount|value|price|budget|stage|priority|tomorrow|today|next|due|on|by|gst|plus|and)\b.*$/i,"")
    .replace(/\b(lead|prospect|contact|deal|opportunity|ticket|case|complaint|grievance|task|todo|reminder|invoice|bill|receipt|appointment|booking|slot|landing page|page|website|webpage|homepage|microsite|portal|site|form|questionnaire|survey|application|registration|enrolment|module|tracker|workflow|automation|rule|pannu|banao|hatao|uruvakku|venum|chahiye|darj|karo|podu|ku|ke|liye)\b/gi," ").replace(/[₹\d.,]+/g," ").replace(/\s+/g," ").trim().replace(/^(my|the|a|an|new)\s+/i,"").replace(/\b\w/g,c=>c.toUpperCase());
}
/** Record names keep their words ("Website Redesign" project); only
 * trailing field phrases are cut. Page/form names use cleanName. */
function cleanRecordName(raw: string): string {
  return raw.replace(/\b(phone|mobile|email|budget|amount|value|price|due|tomorrow|today|next|on|by|for|with|from|in|at|gst|plus|and)\b.*$/i, "")
    .replace(/[₹\d.,]+/g, " ").replace(/\s+/g, " ").trim()
    .replace(/^(my|the|a|an|new)\s+/i, "").replace(/\b\w/g, (c) => c.toUpperCase());
}
export function parsePrompt(promptRaw: string, now = new Date()): ParsedAction {
  // Actions accept 4000 chars; truncating at 500 silently dropped the
  // tail of long briefs (sections, palette, buttons) before execution.
  const prompt = promptRaw.trim().slice(0, 4000);
  const text = " " + prompt + " ";
  const fields: Record<string,string|number|null> = {};
  const phone = extractPhone(prompt); if (phone) fields.phone = phone;
  const email = extractEmail(prompt); if (email) fields.email = email;
  const amount = extractAmount(prompt); if (amount) fields.amount = amount;
  const date = extractDate(prompt, now); if (date) fields.date = date;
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
    !/^\s*(please\s+)?(create|build|make|design|generate|add|new|raise|open)\b[^.]{0,40}\b(form|ticket|lead|deal|invoice|task|contact|appointment|booking|campaign|project|quote|expense|order|supplier|sequence)\b/i.test(prompt);
  if (briefPage) entity = "page";
  const entityConfidence = ranked[0]?.confidence ?? 0;
  if (/^\s*(when|whenever|if)\b/i.test(prompt) && /\b(send|create task|notify|whatsapp|email)\b/i.test(prompt)) entity = "workflow";
  if (/^\s*automation\s*:/i.test(prompt)) entity = "workflow";
  // "automate follow up when deal won" is a workflow request, not a
  // deal — the trigger condition names the deal, the verb names the app.
  if (/^\s*(please\s+)?automate\b/i.test(prompt)) entity = "workflow";
  if (/\bremind me\b/i.test(prompt)) entity = "task";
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
  // A purchase order is Inventory buying, never a sales order — the
  // Do-router drafts POs; the generic parser must not mis-create one.
  if (/\bpurchase orders?\b|\bpo draft\b/i.test(prompt) && CREATE.test(prompt)) {
    return { kind: "clarify", entity: "order", prompt, fields, targetQuery: null, confidence: 0.9,
      summary: "Purchase orders are drafted in Inventory.",
      clarify: { question: "Purchase orders live in Inventory (buying from suppliers), separate from sales orders. I can draft one for low-stock items, or open Inventory.",
        options: ["Draft purchase order for low stock"] } };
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
  const updatePos = minPos(
    posOf(UPDATE, prompt.replace(/\bset\s+up\b/gi, "      ")),
    fuzzyVerbPos(prompt, "update"));
  const searchPos = minPos(posOf(SEARCH), fuzzyVerbPos(prompt, "search"));
  const reportStrongPos = posOf(/\b(how many|how much|total|report|summary)\b/i);
  const reportWeakPos = posOf(/\b(overdue|pending|outstanding|revenue|sales|collection)\b/i);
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
  if (!briefPage && createPos >= 0 && deletePos < 0 && /\band\b/i.test(prompt) &&
      (joinMatch || (entityHits.length > 1 &&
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
  if (briefPage) kind = "generate";
  else if (actions.length) {
    const first = actions[0][0];
    // "show overdue invoices" / "show pending tasks" / "show deals
    // summary" is a report, not a plain search — the report word
    // is the request, "show" is just how they asked for it.
    if (first === "search" &&
        (reportWeakPos >= 0 || /\b(summary|report|total)\b/i.test(prompt)))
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
  // "automation rule when invoice overdue send email": no action
  // verb, but the workflow noun + trigger condition is the request.
  else if (entity === "workflow") kind = "generate";
  else if (reportWeakPos >= 0) kind = "report";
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
  // Low-confidence interpretation: ask which of the top two was meant.
  // Never silently act on a coin flip (confirm cards still protect the
  // clear cases). Phone/company context already resolved customer above.
  const customerResolved = /\bcustomers?\b/i.test(prompt) &&
    (Boolean(phone) || /\b(corp|ltd|limited|traders|hospital|industries|enterprises|solutions|labs|retail|stores?)\b/i.test(prompt));
  if (!briefPage &&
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
  if (!fields.amount && entity && ["expense","order","quote"].includes(entity)) {
    const tail = prompt.match(/\b(\d{2,7})\s*$/);
    // Never the tail of a phone number ("…98765 43210").
    if (tail && !/^[6-9]\d{9}$/.test(tail[1]) &&
        !(phone && phone.endsWith(tail[1]))) fields.amount = +tail[1];
  }
  // Name / title extraction
  const namePatterns = [
    new RegExp(`\\b(?:lead|enquiry|inquiry|prospect|contact|deal|opportunity|account|company|client|customer|employee|staff(?: member)?|team member|joinee|product|item|sku|ticket|case|complaint|grievance|issue|support request|task|todo|reminder|invoice|bill|receipt|appointment|booking|slot|visit|meeting|landing page|page|website|webpage|homepage|microsite|portal|site|online store|form|questionnaire|survey|application|registration|enrolment|module|tracker|app|workflow|automation|campaign|project|quote|quotation|estimate|expense|order|supplier|vendor|sequence)\\s+(?:named?\\s+|called\\s+|for\\s+|from\\s+|with\\s+)?["']?([A-Za-z][A-Za-z .&'-]{1,60})`, "i"),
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
  if (!name && !briefPage && (kind === "create" || kind === "generate") &&
      entity && entity !== "task" && entity !== "workflow" &&
      ranked[0]?.entity === entity && ranked[0].matched[0]) {
    const matched = ranked[0].matched[0];
    const at = prompt.toLowerCase().indexOf(matched.toLowerCase());
    if (at >= 0) {
      const rest = prompt.slice(at + matched.length)
        .replace(/\[[^\]]*\]/g, " ")
        .replace(/\b(phone|mobile|email)\s*[:+]?[\d@][\w@.+-]*/gi, " ")
        .replace(/[₹\d.,]+/g, " ");
      const LEAD_SKIP = new Set(["a", "an", "the", "my", "new", "for", "from",
        "with", "named", "called", "to", "of", "uruvakku", "uruvakkunga",
        "banao", "bana", "podu", "podunga", "darj", "karo", "jodo", "kholo",
        "likho", "ser", "seru", "serunga", "pannu", "pannunga", "create",
        "add", "make", "build", "launch", "start", "design", "prepare",
        "draft", "open", "raise", "book", "schedule", "register", "venum",
        "chahiye", "ku", "ke", "liye"]);
      const STOP = new Set(["phone", "email", "from", "in", "at", "for",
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
          /^(website|page|site|form|portal|app|salon|gym|clinic|shop|store|business|company)$/i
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
  if (name && !/^(a|an|the|my|new)$/i.test(name)) fields.name = name;
  const targetQuery = (kind==="update"||kind==="delete"||kind==="search") ? (fields.name as string ?? prompt.replace(DELETE,"").replace(UPDATE,"").replace(SEARCH,"").trim()) : null;
  // Generate entities with an industry/purpose in the prompt don't need a
  // name clarify — the server defaults the name (workspace / purpose).
  if ((kind==="create"||kind==="generate") && !fields.name && entity!=="task" && entity!=="workflow" &&
      !(kind === "generate" && (generateContext || briefPage))) {
    return { kind:"clarify", entity, prompt, fields, targetQuery:null, confidence:0.5,
      summary:`What name should the ${entity} have?`,
      clarify:{ question:`What name should the ${entity} have? Reply like: create ${entity} <name>`, options:[] } };
  }
  if (kind === "create" && entity === "expense" && !fields.amount) {
    return { kind: "clarify", entity, prompt, fields, targetQuery: null, confidence: 0.6,
      summary: "How much was the expense?",
      clarify: { question: `How much was this expense? Reply like: create expense ${fields.name ?? "office supplies"} 500`, options: [] } };
  }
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
