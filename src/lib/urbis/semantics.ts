/**
 * Urbis semantic layer — understanding beyond exact keywords.
 *
 * A lexicon + scoring engine (NOT transformer embeddings, no external
 * calls): stemming, edit-distance fuzzy matching, a synonym/concept
 * graph for entities, verbs and industries, object-of-verb proximity
 * and modifier context. Every prompt is scored against every entity;
 * the winner carries a confidence, and when the top two are too close
 * the caller asks a clarifying question instead of silently guessing.
 *
 * Optional future plug-in: if URBIS_LLM_API_KEY is ever set in the
 * environment, an LLM re-ranker can be layered behind
 * `semanticEntityScores()` — the interface (ranked scores + confidence)
 * is already the shape such a model would return. Off by default,
 * nothing here requires a key.
 */
import type { UrbisEntity } from "./parser.ts";

/* ---------------- text normalisation ---------------- */

/** Lowercase, strip punctuation, fold common transliteration variants. */
export function normalizeText(raw: string): string {
  return raw.toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/-/g, " ")
    .replace(/[^a-z0-9'+\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Light stemming: enough to fold plurals/verb forms together
 * (tickets->ticket, bookings->book, enquiries->enquiry, creating->create).
 * Deliberately conservative — over-stemming merges unrelated words.
 */
export function stem(word: string): string {
  let w = word.toLowerCase().replace(/[^a-z]/g, "");
  if (w.length <= 3) return w;
  if (/ies$/.test(w) && w.length > 4) w = w.slice(0, -3) + "y";       // enquiries -> enquiry
  else if (/(sses|shes|ches|xes|zes)$/.test(w)) w = w.slice(0, -2);    // classes -> class
  else if (/s$/.test(w) && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1); // tickets -> ticket
  if (/ing$/.test(w) && w.length > 5) {
    w = w.slice(0, -3);
    if (/(.)\1$/.test(w)) w = w.slice(0, -1);                          // running -> run
    else if (!/[aeiou][^aeiou]$/.test(w)) w += "e";                    // creating -> create
  } else if (/ed$/.test(w) && w.length > 4) {
    w = w.slice(0, -2);
    if (/(.)\1$/.test(w)) w = w.slice(0, -1);
    else if (!/[aeiou][^aeiou]$/.test(w)) w += "e";                    // created -> create
  }
  // Final-e folding (create/creating -> creat, invoice/invoices ->
  // invoic). Applied to both lexicon and prompt, so it stays consistent.
  if (/[^aeiou]e$/.test(w) && w.length >= 5) w = w.slice(0, -1);
  return w;
}

export function tokenize(raw: string): { token: string; stemmed: string; pos: number }[] {
  const text = normalizeText(raw);
  const out: { token: string; stemmed: string; pos: number }[] = [];
  // Hyphenated words split into their parts ("e-commerce" -> e,
  // commerce; "coffee-shop" -> coffee, shop) so each part can match
  // the lexicon; positions stay exact for proximity/compound checks.
  for (const m of text.matchAll(/[a-z0-9][a-z0-9']*/g)) {
    if (m.index === undefined) continue;
    out.push({ token: m[0], stemmed: stem(m[0]), pos: m.index });
  }
  return out;
}

/**
 * Damerau (optimal-string-alignment) distance, capped early for speed.
 * Adjacent transposition counts as ONE edit — the commonest human typo
 * ("invioce", "qoutation", "taks", "from" for form, "cretae") is a
 * swapped pair, and plain Levenshtein charged it as two.
 */
export function editDistance(a: string, b: string, cap = 3): number {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  let prevPrev: number[] | null = null;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      let best = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (prevPrev && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        best = Math.min(best, prevPrev[j - 2] + 1); // transposed pair
      cur[j] = best;
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > cap) return cap + 1;
    prevPrev = prev;
    prev = cur;
  }
  return prev[b.length];
}

/* ---------------- concept graph ---------------- */

interface Concept { terms: string[]; phrases?: string[]; weight?: number }

/**
 * Entity concepts: every way a user might name the thing, including
 * Indian-English and Tamil/Hindi transliterations. Weights < 1 mark
 * ambiguous terms whose meaning depends on modifiers (store, booking,
 * order, customer) — context scoring resolves those.
 */
export const ENTITY_CONCEPTS: Record<UrbisEntity, Concept> = {
  ticket: {
    phrases: ["support ticket", "support request", "help desk ticket", "service request",
      "customer complaint", "complaint ticket", "issue ticket", "bug report",
      "support case", "help request", "service ticket", "customer issue",
      "delivery complaint", "refund request", "escalation ticket"],
    terms: ["ticket", "case", "complaint", "grievance", "issue", "problem report",
      "escalation", "pugaar", "shikayat", "samasyai", "prachanai"],
  },
  page: {
    phrases: ["landing page", "web page", "online store", "ecommerce store", "e-commerce store",
      "business website", "company website", "home page", "web site", "micro site",
      "online shop", "web store", "ecommerce website", "e commerce website",
      "business site", "company site", "sales page", "product page",
      "booking page", "store front", "shop website", "digital storefront"],
    terms: ["page", "website", "webpage", "homepage", "microsite", "portal",
      "storefront", "webstore", "inalayam", "websiteu", "webpageu", "siteu"],
  },
  form: {
    phrases: ["enquiry form", "booking form", "admission form", "registration form",
      "application form", "feedback form", "contact form", "lead form", "order form",
      "sign up form", "signup form", "google form", "online form", "web form",
      "feedback survey", "rsvp form", "job application form", "intake form",
      "membership form", "appointment form", "quote request form",
      "service request form", "complaint form", "ticket form", "demo form",
      "reservation form", "event registration form", "demo booking form"],
    terms: ["form", "questionnaire", "survey", "application", "registration",
      "enrolment", "enrollment", "signup", "rsvp", "padivam", "formu", "avedan"],
  },
  lead: {
    phrases: ["sales lead", "new enquiry", "customer enquiry", "prospect lead",
      "walk in enquiry", "walkin lead", "website enquiry", "phone enquiry",
      "whatsapp enquiry", "prospective customer", "potential customer",
      "hot lead", "cold lead", "warm lead", "qualified lead"],
    terms: ["lead", "prospect", "enquiry", "inquiry", "walkin", "visaranai",
      "poochtaach", "enquiryu"],
  },
  deal: {
    phrases: ["sales deal", "sales opportunity", "business deal",
      "new opportunity", "deal pipeline entry", "revenue opportunity"],
    terms: ["deal", "opportunity", "sale", "oppam", "sauda", "dealu"],
  },
  contact: {
    phrases: ["contact person", "phone contact", "contact details",
      "person contact", "customer contact", "vendor contact"],
    terms: ["contact", "thodarbu", "sampark", "contactu"],
  },
  account: {
    phrases: ["client company", "customer account", "company account", "business account",
      "key account", "corporate client", "retail customer", "wholesale customer",
      "b2b client", "enterprise account"],
    terms: ["account", "company", "client", "customer", "organisation",
      "organization", "niruvanam", "graahak", "companyu"],
  },
  task: {
    phrases: ["to do", "follow up task", "reminder task", "action item",
      "to do item", "pending work", "call back task",
      "callback task", "daily task", "work item"],
    terms: ["task", "todo", "reminder", "followup", "callback",
      "velai", "kaam", "yaad", "tasku", "nyabagam"],
  },
  invoice: {
    phrases: ["tax invoice", "gst invoice", "sales invoice", "payment bill",
      "proforma invoice", "gst bill", "sales bill", "credit note",
      "debit note", "invoice bill", "customer bill", "final bill"],
    terms: ["invoice", "bill", "receipt", "proforma", "rasidhu", "raseed",
      "billu", "invoiceu", "pattiyal"],
  },
  product: {
    phrases: ["product item", "stock item", "catalogue item", "catalog item",
      "inventory item", "sale item", "product listing", "new product"],
    terms: ["product", "item", "sku", "goods", "merchandise", "variant",
      "porul", "samaan", "vastu", "productu", "sarakku"],
  },
  employee: {
    phrases: ["team member", "staff member", "new joinee", "new hire",
      "sales rep", "sales executive", "field staff", "office staff",
      "support agent", "team mate"],
    terms: ["employee", "staff", "joinee", "worker", "teammate", "colleague",
      "salesperson", "paniyalar", "karmachari", "naukar", "velaiyaal",
      "staffu", "employeeu"],
  },
  appointment: {
    phrases: ["doctor appointment", "salon booking", "table booking", "slot booking",
      "site visit", "demo session", "trial session", "calendar event",
      "demo call", "sales call", "discovery call", "consultation booking",
      "table reservation", "room booking", "service booking", "class booking"],
    terms: ["appointment", "booking", "slot", "visit", "meeting", "calendar",
      "demo", "event", "session", "consultation", "webinar",
      "sandhippu", "mulakaat", "appointmentu", "bookingu"],
  },
  note: {
    phrases: ["internal note", "meeting note", "call note"],
    terms: ["note", "memo", "remark", "kurippu", "tippani"],
  },
  module: {
    phrases: ["custom module", "custom app", "mini app", "internal tool", "tracker app",
      "custom database", "internal app", "business app", "record tracker",
      "data tracker", "register app", "management app"],
    terms: ["module", "tracker", "app", "database", "moduleu"],
  },
  workflow: {
    phrases: ["automation rule", "auto rule", "workflow automation", "trigger rule",
      "follow up automation", "auto email rule", "auto whatsapp rule",
      "reminder automation", "approval workflow", "notification rule"],
    terms: ["workflow", "automation", "automate", "rule", "trigger",
      "thaaniyangi", "automationu"],
  },
  campaign: {
    phrases: ["marketing campaign", "email campaign", "whatsapp campaign",
      "ad campaign", "promo campaign", "festival campaign",
      "marketing blast", "email blast", "whatsapp blast", "sms campaign",
      "offer campaign", "discount campaign", "re engagement campaign",
      "newsletter campaign", "promotional campaign", "lead generation campaign"],
    terms: ["campaign", "blast", "newsletter", "promotion", "promo",
      "pracharam", "abhiyaan", "campaignu"],
  },
  project: {
    phrases: ["client project", "new project", "internal project",
      "implementation project", "delivery project"],
    terms: ["project", "milestone", "thittam", "pariyojana", "projectu"],
  },
  quote: {
    phrases: ["price quote", "sales quote", "cost estimate", "price estimate",
      "rate quote", "price quotation", "cost quotation", "quotation estimate",
      "service quote", "work estimate"],
    terms: ["quote", "quotation", "estimate", "tender", "mathippu", "andaaz",
      "quotationu", "estimateu"],
  },
  expense: {
    phrases: ["business expense", "office expense", "expense claim",
      "petty cash", "travel expense", "fuel expense", "vendor payment",
      "office spend", "monthly expense"],
    terms: ["expense", "spend", "expenditure", "reimbursement", "selavu",
      "kharcha", "expenseu", "selavugal"],
  },
  order: {
    phrases: ["sales order", "customer order", "new order",
      "booking order", "bulk order", "wholesale order", "repeat order",
      "online order", "phone order", "whatsapp order"],
    terms: ["order", "aadar", "farmaish", "orderu"],
  },
  supplier: {
    phrases: ["raw material supplier", "material vendor", "goods supplier",
      "service vendor", "product supplier"],
    terms: ["supplier", "vendor", "distributor", "wholesaler", "manufacturer",
      "vazhangunar", "aapoortikarta", "supplieru", "vendoru"],
  },
  sequence: {
    phrases: ["email sequence", "drip campaign", "follow up sequence",
      "nurture sequence", "sales cadence", "follow up cadence",
      "whatsapp sequence", "reminder sequence", "onboarding sequence",
      "welcome sequence", "re engagement sequence", "email cadence"],
    terms: ["sequence", "cadence", "drip", "nurture", "sequenceu"],
  },
  wiki: {
    phrases: ["team wiki", "wiki page", "wiki pages", "wiki article", "wiki articles",
      "internal wiki",
      "sop document", "playbook page", "knowledge base", "knowledge base article",
      "knowledge base articles",
      "help article", "process document", "training manual", "staff handbook",
      "internal guide", "how to guide"],
    terms: ["wiki", "sop", "playbook", "handbook", "documentation", "wikiyu"],
  },
  attendance: {
    phrases: ["mark attendance", "attendance register", "check in",
      "check out", "present today", "absent today", "attendance marking",
      "daily attendance", "staff attendance"],
    terms: ["attendance", "varugai", "haziri", "haazri", "attendanceu"],
  },
  pos: {
    phrases: ["pos sale", "pos sales", "pos order", "counter sale", "point of sale",
      "pos bill", "counter bill", "counter bills", "table bill", "billing counter sale",
      "walk in sale", "retail sale", "checkout bill", "khata sale"],
    // "possale" is the common run-together spelling of the phrase.
    terms: ["pos", "khata", "possale", "possales"],
  },
  leave: {
    phrases: ["leave request", "time off request", "holiday request",
      "sick leave", "casual leave", "earned leave", "day off",
      "half day leave", "maternity leave", "comp off", "leave application"],
    terms: ["leave", "time off", "vacation", "vidupu", "chhutti", "leaveu"],
  },
};

/** Terms that are genuinely ambiguous without a modifier. */
const AMBIGUOUS: Record<string, { entity: UrbisEntity; weight: number }[]> = {
  store: [{ entity: "page", weight: 0.55 }, { entity: "product", weight: 0.3 }],
  booking: [{ entity: "appointment", weight: 0.8 }],
  customer: [{ entity: "account", weight: 0.7 }, { entity: "contact", weight: 0.55 }],
  client: [{ entity: "account", weight: 0.75 }, { entity: "contact", weight: 0.5 }],
  sale: [{ entity: "deal", weight: 0.6 }, { entity: "invoice", weight: 0.35 }],
  application: [{ entity: "form", weight: 0.75 }, { entity: "module", weight: 0.35 }],
  registration: [{ entity: "form", weight: 0.8 }, { entity: "appointment", weight: 0.3 }],
  site: [{ entity: "page", weight: 0.8 }, { entity: "appointment", weight: 0.25 }],
  visit: [{ entity: "appointment", weight: 0.65 }, { entity: "lead", weight: 0.25 }],
  issue: [{ entity: "ticket", weight: 0.7 }],
  problem: [{ entity: "ticket", weight: 0.55 }],
  request: [{ entity: "ticket", weight: 0.5 }, { entity: "form", weight: 0.3 }],
  enquiry: [{ entity: "lead", weight: 0.8 }, { entity: "form", weight: 0.35 }],
  inquiry: [{ entity: "lead", weight: 0.8 }, { entity: "form", weight: 0.35 }],
  app: [{ entity: "module", weight: 0.65 }, { entity: "page", weight: 0.3 }],
  receipt: [{ entity: "invoice", weight: 0.65 }],
  meeting: [{ entity: "appointment", weight: 0.75 }, { entity: "task", weight: 0.3 }],
  call: [{ entity: "appointment", weight: 0.7 }, { entity: "task", weight: 0.4 }],
  feedback: [{ entity: "form", weight: 0.65 }, { entity: "ticket", weight: 0.35 }],
  claim: [{ entity: "expense", weight: 0.6 }, { entity: "ticket", weight: 0.4 }],
  visitor: [{ entity: "lead", weight: 0.6 }, { entity: "contact", weight: 0.45 }],
  person: [{ entity: "contact", weight: 0.6 }, { entity: "employee", weight: 0.4 }],
  shop: [{ entity: "page", weight: 0.5 }, { entity: "account", weight: 0.35 }],
  firm: [{ entity: "account", weight: 0.6 }, { entity: "page", weight: 0.3 }],
  register: [{ entity: "form", weight: 0.55 }, { entity: "attendance", weight: 0.4 }],
  broadcast: [{ entity: "campaign", weight: 0.7 }],
  payment: [{ entity: "invoice", weight: 0.55 }, { entity: "expense", weight: 0.35 }],
  stock: [{ entity: "product", weight: 0.65 }],
  inventory: [{ entity: "product", weight: 0.65 }],
  price: [{ entity: "product", weight: 0.4 }, { entity: "quote", weight: 0.35 }],
  discount: [{ entity: "campaign", weight: 0.45 }, { entity: "quote", weight: 0.3 }],
  offer: [{ entity: "campaign", weight: 0.55 }, { entity: "quote", weight: 0.3 }],
};

/** Modifier words that disambiguate a neighbouring ambiguous term. */
const MODIFIER_BOOST: [RegExp, UrbisEntity, number][] = [
  [/\b(online|e-?commerce|web|digital|internet)\b/i, "page", 0.5],
  [/\b(support|help ?desk|customer care|service desk)\b/i, "ticket", 0.5],
  [/\b(stock|inventory|catalogue|catalog|price list)\b/i, "product", 0.4],
  [/\b(doctor|clinic|salon|table|slot|chair)\b/i, "appointment", 0.35],
  [/\b(admission|job|loan)\b/i, "form", 0.35],
  [/\b(whatsapp|email|sms|festival|diwali|pongal|offer)\b/i, "campaign", 0.3],
  [/\b(gst|tax|payment|due|overdue)\b/i, "invoice", 0.3],
  [/\b(stock|qty|quantity|units?)\b/i, "product", 0.3],
  [/\b(counter|table|khata|cash|upi)\b/i, "pos", 0.3],
  [/\b(sick|casual|earned|half day)\b/i, "leave", 0.35],
  [/\b(present|absent|check in|check out)\b/i, "attendance", 0.35],
];

export const VERB_CONCEPTS: Record<string, string[]> = {
  create: ["create", "make", "build", "generate", "add", "new", "set up", "setup",
    "launch", "start", "prepare", "draft", "design", "open", "raise", "book",
    "schedule", "register", "enrol", "enroll", "insert", "put together", "spin up",
    "automate", "run", "want", "need", "log", "record", "enter", "file",
    "submit", "apply", "hire", "onboard", "write", "compose",
    "give me", "i want", "i need", "please create", "kindly create",
    // Tamil transliteration (incl. want-phrasing: "website venum" = I want a website)
    "uruvakku", "uruvakkunga", "seyyu", "sey", "podu", "podunga", "thira", "thiranga",
    "ser", "seru", "serunga", "pannu", "pannunga", "panna", "ezhudhu", "venum",
    "create pannu", "create pannunga", "add pannu", "add pannunga",
    "ready pannu", "ready pannunga", "start pannu", "book pannu",
    "book pannunga", "open pannu", "enakku venum",
    // Hindi transliteration ("website chahiye" = I want a website,
    // "shikayat darj karo" = register a complaint)
    "banao", "bana", "bana do", "jodo", "kholo", "likho", "shuru karo", "naya",
    "chahiye", "darj", "darj karo", "karo", "rakho", "lagao", "bana dijiye",
    "create karo", "add karo", "mujhe chahiye"],
  delete: ["delete", "remove", "erase", "drop", "cancel out", "discard",
    "trash", "purge", "wipe", "clear out",
    "azhi", "azhiyu", "neekku", "neekunga", "hatao", "hata do", "mitao", "mita do",
    "delete pannu", "delete pannunga", "remove pannu"],
  update: ["update", "change", "edit", "move", "mark", "set", "assign", "complete",
    "finish", "close", "resolve", "reschedule", "postpone", "approve",
    "reject", "accept", "decline", "convert", "escalate", "reassign",
    "extend", "renew", "pause", "activate", "deactivate",
    "publish", "unpublish", "archive", "rename", "reopen",
    "maathu", "maathunga", "badlo", "badal do", "update pannu", "change pannu"],
  search: ["find", "search", "show", "list", "display", "get", "check", "view",
    "lookup", "look up", "fetch", "pull up", "tell me", "kaattu", "kaatunga",
    "dikhao", "dikha do", "thedu", "dhoondho", "batao", "bata do",
    "kaattunga", "paaru", "check karo", "check pannu"],
  // Action families beyond CRUD. The parser/honest-redirect layer
  // decides routable-vs-capability-answer; these lists are the shared
  // vocabulary so every surface recognises the same verbs.
  send: ["send", "mail", "email", "share", "forward", "whatsapp", "message",
    "blast", "broadcast", "notify", "anuppu", "anuppunga", "bhejo", "bhej do",
    "send pannu", "mail pannu"],
  report: ["report", "summary", "total", "count", "how many", "how much",
    "stats", "statistics", "performance", "revenue", "outstanding",
    "evlo", "evvalavu", "kitna", "kitne", "kitni", "enna status"],
  export: ["export", "download", "extract", "dump",
    "download pannu", "export karo"],
  import: ["import", "upload", "bulk add", "bulk upload",
    "upload pannu", "import karo"],
  approve: ["approve", "reject", "decline", "accept", "sanction",
    "approve pannu", "manzoor karo"],
  schedule: ["schedule", "book", "fix", "arrange", "plan", "set up meeting",
    "rakho", "book pannu", "schedule pannu"],
  remind: ["remind", "reminder", "chase", "follow up", "nudge",
    "nyabagam paduthu", "yaad dilao"],
};

/** Every exact single-word verb across kinds: a token that IS a verb
 *  ("banao" = create) must never fuzzy-match a different kind's verb
 *  ("batao" = tell/search, one edit away). */
const ALL_VERB_WORDS = new Set(
  Object.values(VERB_CONCEPTS).flat().filter((v) => !v.includes(" ")));
function verbTokenSkip(token: string, prompt: string, pos: number): boolean {
  // "resume upload" is a noun (job form); resume-as-verb only counts
  // at the start or before workflow/campaign/sequence.
  if (token === "resume" &&
      !/^\s*$/.test(prompt.slice(0, pos)) &&
      !/\b(workflow|automation|campaign|sequence)\b/i.test(prompt.slice(pos)))
    return true;
  return false;
}

export function verbHit(prompt: string, kind: keyof typeof VERB_CONCEPTS): number {
  const text = " " + normalizeText(prompt) + " ";
  const tokens = tokenize(prompt);
  let best = -1;
  for (const rawV of VERB_CONCEPTS[kind]) {
    const v = normalizeText(rawV);
    const idx = text.indexOf(" " + v + " ");
    if (idx >= 0 && (best < 0 || idx < best)) best = idx;
    // stemmed single-word verbs: creating/created -> create;
    // fuzzy verbs: creat/cretae -> create (one Damerau edit, same
    // first letter, words of 5+ so short words never blur together)
    if (!v.includes(" ")) {
      const vs = stem(v);
      for (const t of tokens) {
        // "booking"/"opening" are nouns here (booking form, opening
        // hours), not the verbs book/open.
        if (t.token === "booking" || t.token === "bookings" ||
            t.token === "opening") continue;
        // "stats"/"status" are report nouns, not the verb "start"
        // ("campaign Diwali stats" used to parse as create campaign).
        if (["stats", "statistics", "status", "statement"].includes(t.token))
          continue;
        if (verbTokenSkip(t.token, prompt, t.pos)) continue;
        if (ALL_VERB_WORDS.has(t.token) && t.token !== v) continue;
        const hit = t.stemmed === vs ||
          (t.token.length >= 5 && vs.length >= 4 && t.stemmed[0] === vs[0] &&
            (editDistance(t.stemmed, vs, 1) <= 1 ||
             editDistance(t.token, v, 1) <= 1));
        if (hit && (best < 0 || t.pos < best)) best = t.pos;
      }
    }
  }
  return best;
}

/**
 * Position of a mistyped/stemmed long verb ("creat", "cretae" ->
 * create), or -1. Only verbs of 5+ letters: short verbs ("open",
 * "book", "add") must be spelled right, so "opening hours" never
 * counts as the verb "open" for kind detection.
 */
export function fuzzyVerbPos(prompt: string, kind: keyof typeof VERB_CONCEPTS): number {
  let best = -1;
  for (const v of VERB_CONCEPTS[kind]) {
    if (v.includes(" ") || v.length < 5) continue;
    const vs = stem(v);
    for (const t of tokenize(prompt)) {
      if (["stats", "statistics", "status", "statement"].includes(t.token))
        continue;
      if (verbTokenSkip(t.token, prompt, t.pos)) continue;
      if (ALL_VERB_WORDS.has(t.token) && t.token !== v) continue;
      if (t.token.length < 5 || t.stemmed[0] !== vs[0]) continue;
      // Compare against the verb AND its stem: "cretae" is one swap
      // from "create" but two edits from its stem "creat".
      if ((t.stemmed === vs || editDistance(t.stemmed, vs, 1) <= 1 ||
           editDistance(t.token, v, 1) <= 1) &&
          (best < 0 || t.pos < best)) best = t.pos;
    }
  }
  return best;
}

/* ---------------- industry lexicon expansion ---------------- */

/**
 * Related terms per industry key (knowledge.ts). Detection scores these
 * too, so "teeth whitening studio" lands on clinic/dental and "kirana"
 * on grocery even when the canonical word never appears.
 */
export const INDUSTRY_TERMS: Record<string, string[]> = {
  salon: ["hair", "beauty", "bridal", "makeup", "facial", "grooming", "parlour", "parlor", "stylist", "manicure", "pedicure", "waxing", "threading", "mehendi artist"],
  clinic: ["teeth", "dentist", "dental", "orthodontic", "braces", "doctor", "patient", "health", "medical", "physio", "skin", "dermatology", "eye", "vision", "child specialist", "ayurveda", "homeopathy", "pharmacy", "medical shop", "lab test", "diagnostic"],
  cafe: ["coffee", "bakery", "cake", "cakes", "pastry", "bread", "croissant", "brew", "espresso"],
  restaurant: ["food", "biryani", "thali", "dining", "cuisine", "chef", "menu", "tiffin", "catering", "meals", "dhaba", "mess", "hotel food", "fast food", "juice", "snacks", "sweets", "mithai"],
  gym: ["fitness", "workout", "yoga", "training", "muscle", "weight loss", "zumba", "pilates", "crossfit", "trainer"],
  coaching: ["tuition", "classes", "course", "exam", "neet", "jee", "spoken english", "academy", "tutor", "upsc", "tnpsc", "bank exam", "computer course", "music class", "dance class", "driving school"],
  school: ["admission", "kindergarten", "playschool", "students", "campus", "cbse", "montessori"],
  agency: ["marketing", "branding", "advertising", "seo", "social media", "digital", "creative"],
  software: ["software", "saas", "app development", "website development", "it services", "startup"],
  trader: ["wholesale", "retail", "distributor", "textile", "dealer", "trading", "supplies", "hardware", "cement", "steel", "electrical", "plumbing supplies", "stationery", "furniture", "electronics", "mobile shop", "printing", "packaging"],
  grocery: ["kirana", "grocery", "supermarket", "vegetables", "provisions", "daily needs", "organic", "maligai", "kadai", "departmental store", "fruits", "dairy", "milk"],
  realestate: ["property", "properties", "plot", "flat", "villa", "apartment", "real estate", "homes", "land"],
  wedding: ["wedding", "bridal", "banquet", "marriage", "sangeet", "mehendi", "event planner"],
  photography: ["photography", "photographer", "photoshoot", "videography", "portrait", "camera", "drone"],
  repair: ["repair", "plumber", "electrician", "mechanic", "appliance", "carpenter", "pest control", "handyman", "fix", "ac service", "ro service", "washing machine", "fridge repair", "mobile repair", "laptop repair"],
  automobile: ["car", "bike", "vehicle", "tyre", "garage", "auto", "two wheeler", "car wash"],
  hotel: ["hotel", "resort", "homestay", "travel", "tour", "holiday", "rooms", "stay"],
  jewellery: ["jewellery", "jewelry", "gold", "diamond", "silver", "ornaments", "necklace"],
  boutique: ["boutique", "fashion", "saree", "clothing", "tailor", "ethnic", "garments", "dress"],
  construction: ["construction", "interior", "architect", "renovation", "contractor", "modular kitchen", "builders"],
  finance: ["chartered accountant", "tax", "gst", "insurance", "mutual fund", "loan", "audit", "accounting"],
  // Indian small-business vocabulary beyond the original 21 keys is
  // folded into the nearest existing industry key (no new keys: the
  // generator's knowledge base owns the key set).
};

/** Score industries by lexicon overlap (stemmed, phrase-aware). */
export function industryScores(prompt: string): { key: string; score: number; pos: number }[] {
  const text = " " + normalizeText(prompt) + " ";
  const stems = new Set(tokenize(prompt).map((t) => t.stemmed));
  const out: { key: string; score: number; pos: number }[] = [];
  for (const [key, terms] of Object.entries(INDUSTRY_TERMS)) {
    let score = 0; let pos = Infinity;
    for (const rawTerm of terms) {
      const term = normalizeText(rawTerm);
      const idx = text.indexOf(" " + term + " ");
      if (idx >= 0) { score += term.includes(" ") ? 2 : 1; pos = Math.min(pos, idx); }
      else if (!term.includes(" ") && stems.has(stem(term))) { score += 1; }
    }
    if (score > 0) out.push({ key, score, pos });
  }
  return out.sort((a, b) => b.score - a.score || a.pos - b.pos);
}

/* ---------------- entity scoring ---------------- */

export interface EntityScore {
  entity: UrbisEntity;
  score: number;
  /** 0..1 — winner's share of total evidence, proximity-adjusted. */
  confidence: number;
  matched: string[];
  /** Character position of the strongest match (object-of-verb checks). */
  pos: number;
  via: "phrase" | "exact" | "stem" | "fuzzy" | "ambiguous" | "modifier";
}

/**
 * Rank every entity the prompt plausibly refers to.
 *
 * Evidence, strongest first: multi-word phrase (3) > exact term (2) >
 * stemmed term (1.6) > fuzzy typo (1, edit distance <=2 on words >=5
 * chars) > ambiguous term (its weight) + modifier boosts. A match that
 * sits right after the create verb (the direct object) gets a proximity
 * bonus; a match buried later ("…for my salon website") is discounted,
 * which is what stops context words hijacking the intent.
 */
export function semanticEntityScores(prompt: string): EntityScore[] {
  const text = " " + normalizeText(prompt) + " ";
  const tokens = tokenize(prompt);
  const verbPositions = ["create", "delete", "update", "search"]
    .map((k) => verbHit(prompt, k)).filter((p) => p >= 0);
  const verbPos = verbPositions.length ? Math.min(...verbPositions) : -1;
  const scores = new Map<UrbisEntity, EntityScore>();
  // Proximity is measured in WORDS from the verb, with a floor: in a
  // long brief ("Create a warm, welcoming website for our coffee shop
  // with a hero section, menu and gallery…") the object noun can sit
  // 40+ characters after the verb and must not be discounted below
  // the entity threshold just for being spelled out in full.
  const verbWord = verbPos >= 0
    ? tokens.filter((t) => t.pos < verbPos).length : -1;
  const add = (entity: UrbisEntity, points: number, matched: string, pos: number,
    via: EntityScore["via"]) => {
    let factor = 1;
    if (verbWord >= 0) {
      const relWords = tokens.filter((t) => t.pos < pos).length - verbWord;
      // Verb-last languages put the object BEFORE the verb:
      // "thittam uruvakku …" (project, create), "abhiyaan banao …"
      // (campaign, make), "lead seru Vijay". A noun hugging the verb
      // on its left is the direct object, not background context.
      if (relWords === -1 || relWords === -2) factor = 1.6;
      else if (relWords < 0) factor = 0.85;
      else if (relWords <= 2) factor = 1.6; // verb + article + noun
      else if (relWords <= 5) factor = 1.15;
      else if (relWords <= 12) factor = 1;
      else factor = 0.8; // floor — late context fades, never vanishes
    }
    const cur = scores.get(entity);
    const total = points * factor;
    if (!cur) {
      scores.set(entity, { entity, score: total, confidence: 0, matched: [matched], pos, via });
    } else {
      cur.score += total;
      if (!cur.matched.includes(matched)) cur.matched.push(matched);
      if (total > 0 && pos < cur.pos) cur.pos = pos;
    }
  };

  // 1) Phrases (compound heads included) — strongest evidence.
  // Overlapping phrases form one compound whose LAST word is the
  // head: "salon booking form" is a form (booking form), not an
  // appointment (salon booking); "customer enquiry form" is a form,
  // not a lead. The earlier, earlier-ending phrase is the modifier
  // chain and is suppressed, not counted as a rival intent.
  const phraseHits: { entity: UrbisEntity; phrase: string; at: number; end: number }[] = [];
  for (const [entity, concept] of Object.entries(ENTITY_CONCEPTS) as [UrbisEntity, Concept][]) {
    for (const rawPhrase of concept.phrases ?? []) {
      const phrase = normalizeText(rawPhrase);
      // Trailing boundary required: "sales rep" must not match
      // inside "sales report". Text is space-padded both ends, so
      // a phrase at the very end still matches with its pad.
      const at = text.indexOf(" " + phrase + " ");
      if (at >= 0) phraseHits.push({ entity, phrase, at, end: at + phrase.length + 1 });
    }
  }
  const phraseSpans: [number, number][] = [];
  for (const hit of phraseHits) {
    const suppressed = phraseHits.some((other) =>
      other !== hit && other.end > hit.end &&
      other.at < hit.end && hit.at < other.end);
    if (suppressed) continue;
    add(hit.entity, 3, hit.phrase, hit.at, "phrase");
    phraseSpans.push([hit.at, hit.end]);
  }
  // Compound chains: entity words immediately before a matched phrase
  // are its modifiers, not rival intents ("appointment booking form",
  // "salon appointment booking form").
  const termStems = new Set<string>();
  for (const concept of Object.values(ENTITY_CONCEPTS))
    for (const term of concept.terms) if (!term.includes(" ")) termStems.add(stem(term));
  const expandedSpans = phraseSpans.map(([a, b]) => {
    let start = a;
    for (let i = tokens.length - 1; i >= 0; i--) {
      const tok = tokens[i];
      if (tok.pos + tok.token.length + 2 >= start && tok.pos < start &&
          (termStems.has(tok.stemmed) || AMBIGUOUS[tok.token] || AMBIGUOUS[tok.stemmed])) {
        start = tok.pos;
      }
    }
    return [start, b] as [number, number];
  });
  const inPhrase = (pos: number) => expandedSpans.some(([a, b]) => pos >= a && pos <= b);

  // 2) Exact + stemmed terms, skipping tokens already inside a phrase
  //    (the phrase already counted; double-counting its head would
  //    inflate e.g. appointment inside "booking form").
  const termIndex = new Map<string, { entity: UrbisEntity; term: string }[]>();
  for (const [entity, concept] of Object.entries(ENTITY_CONCEPTS) as [UrbisEntity, Concept][]) {
    for (const term of concept.terms) {
      if (term.includes(" ")) continue;
      const key = stem(term);
      termIndex.set(key, [...(termIndex.get(key) ?? []), { entity, term }]);
    }
  }
  // Compound nouns: adjacent entity words form one concept whose LAST
  // word is the head ("ticket form" = form, "booking page" = page,
  // "customer complaint" = ticket). The modifier is discounted, not
  // counted as a rival intent.
  const entityOfToken = (tok: string, stemmed: string): boolean =>
    Boolean(AMBIGUOUS[tok] ?? AMBIGUOUS[stemmed] ?? termIndex.get(stemmed));
  const modifierTokens = new Set<number>();
  for (let i = 0; i + 1 < tokens.length; i++) {
    const a = tokens[i], b = tokens[i + 1];
    const COMPOUND_HEADS = new Set(["form", "page", "complaint", "request", "booking", "deal", "ticket"]);
    if (b.pos - a.pos <= a.token.length + 2 &&
        entityOfToken(a.token, a.stemmed) && entityOfToken(b.token, b.stemmed) &&
        COMPOUND_HEADS.has(b.stemmed) &&
        !inPhrase(a.pos)) modifierTokens.add(i);
  }
  for (let ti = 0; ti < tokens.length; ti++) {
    const t = tokens[ti];
    if (inPhrase(t.pos)) continue;
    const discount = modifierTokens.has(ti) ? 0.25 : 1;
    const amb = AMBIGUOUS[t.token] ?? AMBIGUOUS[t.stemmed];
    if (amb) {
      for (const a of amb) add(a.entity, a.weight * 2 * discount, t.token, t.pos, "ambiguous");
      continue;
    }
    const entities = termIndex.get(t.stemmed);
    if (entities) {
      for (const { entity: e, term } of entities) {
        // Stem-to-stem exactness: "website" stems to "websit" on BOTH
        // sides, so correct spelling is an exact match — comparing
        // token to its own stem penalised every correctly spelled
        // word whose stem differs ("website", "invoice", "page").
        const exact = t.token === term || t.stemmed === stem(term);
        add(e, (exact ? 2 : 1.6) * discount, t.token, t.pos,
          t.token === term ? "exact" : "stem");
      }
      continue;
    }
    // 3) Fuzzy: typo tolerance ("tickt", "invoise", "invioce",
    //    "qoutation", "campain", "projct"). One Damerau edit, same
    //    first letter, best (closest) term wins. Four-letter typos
    //    ("taks" -> task, "from" -> form) count only in direct-object
    //    position (right after the verb/article), where a common
    //    word like "firm" or "will" cannot sneak in as an entity.
    const relToVerb = verbWord >= 0 ? ti - verbWord : -99;
    // "add taks …" (verb + noun) or "create a from …" (verb + article
    // + noun) — but not "create enquiry from Sneha", where "from" is
    // the preposition it appears to be.
    const objectPosition = relToVerb === 1 ||
      (relToVerb === 2 && /^(a|an|the)$/.test(tokens[ti - 1]?.token ?? ""));
    // Function words are never mistyped entities: "search for Acme"
    // must not fuzzy-match "for" -> form. ("from" -> form stays: it
    // only counts in verb+article object position, checked above.)
    if (/^(for|with|and|the|all|are|is|was|were|has|have|had|will|would|can|could|should|this|that|then|than|into|onto|over|under|about|after|before|when|what|which|who|how|why|not|but|our|your|their|its|per|via|any|each|one|two|get|got|let|now|out|off|top|own|same|too|very|just|also|more|most|other|some|such|only|own)$/.test(t.token))
      continue;
    if (t.token.length >= 5 ||
        ((t.token.length === 4 || t.token.length === 3) && objectPosition)) {
      let bestDist = 2;
      let bestEntities: { entity: UrbisEntity; term: string }[] = [];
      for (const [key, ents] of termIndex) {
        if (key.length < 4 || key[0] !== t.stemmed[0]) continue;
        const d = editDistance(t.stemmed, key, 1);
        if (d <= 1 && d < bestDist) { bestDist = d; bestEntities = ents; }
        else if (d <= 1 && d === bestDist) bestEntities = [...bestEntities, ...ents];
      }
      if (bestEntities.length) {
        for (const { entity: e } of bestEntities) add(e, 1.3 * discount, t.token, t.pos, "fuzzy");
      }
    }
  }

  // 4) Modifier context boosts.
  for (const [re, entity, boost] of MODIFIER_BOOST) {
    const m = prompt.match(re);
    if (m && scores.has(entity)) add(entity, boost, m[0].toLowerCase(), m.index ?? 0, "modifier");
  }

  // Direct-object rule: the first strong entity noun beside the verb
  // is what the user asked to create — after it in English ("create
  // form for my salon website" = form), before it in Tamil/Hindi
  // word order ("thittam uruvakku Website Redesign" = project, the
  // website is part of its name; "abhiyaan banao Diwali sale" =
  // campaign, sale is part of its name). Later distinct entities are
  // context/name words and are discounted, never hijackers — even
  // when they sit close ("create projct Website Redesign").
  if (verbPos >= 0) {
    const relWordsOf = (pos: number) =>
      tokens.filter((t) => t.pos < pos).length - verbWord;
    const near = [...scores.values()]
      .filter((s) => s.score >= 1.2 && relWordsOf(s.pos) >= -2)
      .sort((a, b) => a.pos - b.pos);
    const anchor = near.find((s) => s.score >= 1.8);
    if (anchor) {
      // Boost every entity tied to the direct-object word itself —
      // "customer" is account AND contact; boosting only one would
      // fake certainty where the user must clarify.
      for (const s of near) if (s.pos === anchor.pos) s.score *= 1.35;
      for (const s of near) if (s.pos > anchor.pos + 2) s.score *= 0.7;
    }
  }
  const ranked = [...scores.values()].sort((a, b) => b.score - a.score || a.pos - b.pos);
  const total = ranked.reduce((s, r) => s + r.score, 0) || 1;
  for (const r of ranked) r.confidence = Math.min(0.98, r.score / total + (r.score >= 4 ? 0.15 : 0));
  return ranked;
}

/**
 * True when the top two interpretations are too close to act on —
 * the caller must clarify with both options, never silently pick.
 * A clear direct-object winner (score ratio) is not ambiguous even if
 * context words also matched.
 */
export function isAmbiguous(ranked: EntityScore[], prompt = ""): boolean {
  if (ranked.length < 2) return false;
  const [top, second] = ranked;
  if (top.score < 1.2) return true;
  if (!(second.score >= top.score * 0.72 && top.score - second.score < 1.5)) return false;
  // Rivalry over the SAME word ("customer" = account/contact,
  // "application" = form/module) or an explicit choice ("form or
  // ticket") is a coin flip. A direct object followed by context
  // words ("ticket for website down") is not.
  const sameWord = top.matched.some((m) => second.matched.includes(m));
  const sameSpot = Math.abs(top.pos - second.pos) <= 2;
  return sameWord || sameSpot || /\bor\b/i.test(prompt);
}
