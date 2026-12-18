/**
 * Urbis AI parser — YourBizz's own deterministic language engine.
 * Zero external AI calls. Turns plain-English (incl. Indian English and
 * basic Tamil/Hindi command words) into a structured action that the UI
 * shows as a confirmation card. Nothing executes from here.
 */
export type UrbisEntity = "lead"|"deal"|"contact"|"account"|"task"|"invoice"|"ticket"|"product"|"employee"|"appointment"|"note"|"page"|"form"|"module"|"workflow";
export type UrbisKind = "create"|"update"|"delete"|"search"|"report"|"generate"|"clarify"|"unknown";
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
];
const CREATE = /\b(add|create|new|make|insert|register|raise|book|schedule|bill|ser|seru|jodo|banao|naya|create pannu|add pannu|remind me)\b/i;
const DELETE = /\b(delete|remove|erase|hatao|delete pannu|remove pannu)\b/i;
const UPDATE = /\b(update|change|edit|move|mark|set|assign|complete|finish|close|resolve|paid|maathu|badlo)\b/i;
const NEGATION = /\b(don't|do not|never|dont|no need to|stop)\b[^.]*\b(delete|remove|erase|create|add|update|change)\b/i;
const SEARCH = /\b(find|search|show|list|who|where|get|display|kaattu|dikhao)\b/i;
const REPORT = /\b(how many|how much|total|report|summary|overdue|pending|revenue|sales|collection|outstanding)\b/i;
const STAGES = ["Qualification","Discovery","Needs Analysis","Proposal","Negotiation","Closed Won","Closed Lost"];
const CITIES = ["Chennai","Mumbai","Delhi","Bengaluru","Bangalore","Hyderabad","Pune","Kolkata","Ahmedabad","Jaipur","Coimbatore","Madurai","Salem","Trichy","Kochi","Lucknow","Indore","Surat","Nagpur","Patna"];

export function extractAmount(text: string): number | null {
  const t = text.toLowerCase().replace(/,/g, "");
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
  return raw.replace(/\b(phone|mobile|email|from|in|at|for|with|amount|value|price|stage|priority|tomorrow|today|next|due|on|by|gst|plus|and)\b.*$/i,"")
    .replace(/\b(lead|contact|deal|ticket|task|invoice|bill|appointment|page|form|module|workflow|automation|pannu|banao|hatao)\b/gi," ").replace(/[₹\d.,]+/g," ").replace(/\s+/g," ").trim().replace(/\b\w/g,c=>c.toUpperCase());
}
export function parsePrompt(promptRaw: string, now = new Date()): ParsedAction {
  const prompt = promptRaw.trim().slice(0, 500);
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

  // Entity = earliest entity word in the sentence (so "form for appointment"
  // is a form, "bill customer Meena" is an invoice), with strong overrides.
  let entity: UrbisEntity | null = null; let bestPos = Infinity;
  for (const [e, re] of ENTITY_WORDS) {
    const m = prompt.match(re);
    if (m && m.index !== undefined && m.index < bestPos) { bestPos = m.index; entity = e; }
  }
  if (/\b(workflow|automation)\b/i.test(prompt)) entity = "workflow";
  if (/^\s*(when|whenever|if)\b/i.test(prompt) && /\b(send|create task|notify|whatsapp|email)\b/i.test(prompt)) entity = "workflow";
  if (/\b(page|website|landing page|site)\b/i.test(prompt) && CREATE.test(prompt)) entity = "page";
  if (/\bremind me\b/i.test(prompt)) entity = "task";
  // "customer" context: a person (phone / single name) is a contact;
  // a company-ish name stays an account.
  if (entity === "account" && /\bcustomers?\b/i.test(prompt) &&
      (phone || !/\b(corp|ltd|limited|traders|hospital|industries|enterprises|solutions|labs|retail|stores?)\b/i.test(prompt))) {
    if (phone) entity = "contact";
  }
  if (NEGATION.test(prompt)) {
    return { kind: "clarify", entity, prompt, fields, targetQuery: null, confidence: 0.9,
      summary: "Understood — I will not do that. Nothing was changed.",
      clarify: { question: "Understood — I will not do that. Nothing was changed. What would you like instead?",
        options: ["Show overdue invoices", "How many hot leads?"] } };
  }
  // Two different record types in one create = ask to split (never half-do).
  const entityHits = ENTITY_WORDS.filter(([, re]) => re.test(prompt)).map(([e]) => e);
  if (CREATE.test(prompt) && !DELETE.test(prompt) && entityHits.length > 1 &&
      /\band\b/i.test(prompt) && !["page","form","module","workflow"].includes(entity ?? "")) {
    return { kind: "clarify", entity: null, prompt, fields, targetQuery: null, confidence: 0.6,
      summary: "One record at a time, please.",
      clarify: { question: `I found ${entityHits.slice(0,2).join(" and ")} in one command. I do one record at a time so nothing is half-created — which first?`,
        options: entityHits.slice(0,2).map((e) => `Create ${e}`) } };
  }

  let kind: UrbisKind = "unknown";
  if (DELETE.test(prompt)) kind = "delete";
  else if (entity && ["page","form","module","workflow"].includes(entity) && (CREATE.test(prompt) || entity==="workflow")) kind = "generate";
  else if (/\b(how many|how much|total)\b/i.test(prompt)) kind = "report";
  else if (/^\s*open\s+(a\s+)?(ticket|case|complaint)\b/i.test(prompt)) kind = "create";
  else if (REPORT.test(prompt) && !CREATE.test(prompt)) kind = "report";
  else if (CREATE.test(prompt)) kind = "create";
  else if (UPDATE.test(prompt)) kind = "update";
  else if (SEARCH.test(prompt)) kind = "search";
  if (kind === "create" && /\bremind me\b/i.test(prompt)) { entity = "task"; }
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
      clarify:{ question:"What should I create?", options:["Create lead","Create deal","Create task","Create invoice","Create ticket"] } };
  }
  if (kind === "unknown") {
    return { kind:"clarify", entity, prompt, fields, targetQuery:null, confidence:0.3,
      summary:"I can create, update, delete, search and report. Try one of these:",
      clarify:{ question:"What would you like me to do?", options:["Add lead Ramesh phone 9876543210 from Chennai","Create deal Sri Corp 1.5 lakh","Show overdue invoices","Create a page for my salon"] } };
  }
  // Name / title extraction
  const namePatterns = [
    new RegExp(`\\b(?:lead|enquiry|prospect|contact|deal|opportunity|account|company|client|customer|employee|staff(?: member)?|product|item|ticket|case|complaint|task|invoice|bill|appointment|booking|meeting|page|form|module|app)\\s+(?:named?\\s+|called\\s+|for\\s+|from\\s+|with\\s+)?["']?([A-Za-z][A-Za-z .&'-]{1,60})`, "i"),
    /\bfor\s+["']?([A-Z][A-Za-z .&'-]{1,60})/,
    /\bfrom\s+["']?([A-Z][A-Za-z .&'-]{1,60})/,
    /\b(?:add|create|new|make|raise|book|schedule)\s+(?:a\s+|an\s+)?["']?([A-Z][A-Za-z .&'-]{1,60})/,
  ];
  let name = "";
  for (const re of namePatterns) { const m = prompt.match(re); if (m) { name = cleanName(m[1]); if (name) break; } }
  if (name && !/^(a|an|the|my|new)$/i.test(name)) fields.name = name;
  const targetQuery = (kind==="update"||kind==="delete"||kind==="search") ? (fields.name as string ?? prompt.replace(DELETE,"").replace(UPDATE,"").replace(SEARCH,"").trim()) : null;
  if ((kind==="create"||kind==="generate") && !fields.name && entity!=="task" && entity!=="workflow") {
    return { kind:"clarify", entity, prompt, fields, targetQuery:null, confidence:0.5,
      summary:`What name should the ${entity} have?`,
      clarify:{ question:`What name should the ${entity} have? Reply like: create ${entity} <name>`, options:[] } };
  }
  const bits = [fields.name, fields.amount?`₹${Number(fields.amount).toLocaleString("en-IN")}`:null,
    fields.phone, fields.city, fields.stage, fields.date].filter(Boolean).join(" · ");
  const verb = {create:"Create",update:"Update",delete:"Delete",search:"Find",report:"Report",generate:"Generate",clarify:"",unknown:""}[kind];
  return { kind, entity, prompt, fields, targetQuery: targetQuery ? String(targetQuery).slice(0,120) : null,
    summary: `${verb} ${entity ?? ""}${bits?": "+bits:""}`.trim(), confidence: entity?0.85:0.5 };
}
export const URBIS_EXAMPLES = [
  "Add lead Ramesh Kumar phone 9876543210 from Chennai",
  "Create deal Sri Corp 1.5 lakh stage Proposal",
  "Create invoice for Sri Corp 50000 plus GST",
  "Remind me to call Ramesh tomorrow",
  "Move Sri Corp deal to Negotiation",
  "Show overdue invoices",
  "How many hot leads?",
  "Create a page for my salon with services and prices",
];
