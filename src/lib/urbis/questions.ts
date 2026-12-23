/**
 * Urbis guided questioning — Phase 1 (docs/ERROR_HUNT.md research):
 * ask ONLY the missing high-impact slots for the request type, in a
 * fixed order, max 5, each choice carrying a recommended option so
 * "just build" always has a sensible default. A long structured
 * brief has already answered almost everything → 0–1 questions.
 * Deterministic, zero external calls; nothing executes from here.
 */
export type GuidedSlot = {
  id: string; label: string; question: string;
  kind: "choice" | "text";
  options?: { value: string; label: string; recommended?: boolean }[];
  placeholder?: string;
};

export const GUIDED_SLOT_IDS: string[] = [
  "businessName", "city", "style", "goal", "sections",
  "formPurpose", "formDestination", "notify",
  "appUsers", "appRecords", "appStatus",
  "trigger", "condition", "action", "approver",
  "channel", "audience", "steps", "items", "gst", "dueDate",
  "priority", "assignee",
];

/* ---------------- presence helpers ---------------- */

type Fields = Record<string, unknown>;

function isEmpty(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  return false; // 0 / false are real values (gst 0%)
}
function hasField(fields: Fields, ...keys: string[]): boolean {
  // A generator default ("neutral" tone) is not a user answer.
  return keys.some((k) => !isEmpty(fields[k]) &&
    !((k === "tone" || k === "style") && fields[k] === "neutral"));
}

const CITIES = [
  "Chennai", "Mumbai", "Delhi", "New Delhi", "Bengaluru", "Bangalore",
  "Hyderabad", "Pune", "Kolkata", "Ahmedabad", "Jaipur", "Coimbatore",
  "Madurai", "Salem", "Trichy", "Tiruchirappalli", "Kochi", "Lucknow",
  "Indore", "Surat", "Nagpur", "Patna", "Bhopal", "Vadodara", "Ludhiana",
  "Agra", "Nashik", "Rajkot", "Meerut", "Thiruvananthapuram", "Mysuru",
  "Mysore", "Tiruppur", "Erode", "Vellore", "Pondicherry", "Puducherry",
];

const SUBJECTS = [
  "salon", "spa", "clinic", "dental clinic", "hospital", "gym", "yoga studio",
  "restaurant", "cafe", "coffee shop", "bakery", "school", "coaching centre",
  "academy", "agency", "boutique", "store", "shop", "hotel", "jewellery shop",
  "photography studio", "repair shop", "grocery store", "pharmacy",
];

function subjectOf(prompt: string): string | null {
  const t = prompt.toLowerCase();
  return SUBJECTS.find((s) => new RegExp(`\\b${s}\\b`).test(t)) ?? null;
}

/** A real business name in the prompt: called/named/quoted, or
 *  "for Sri Salon" (capitalised words). "for my salon" is not a name,
 *  and a bracket slot ([Shop Name]) is a blank, not a name. */
function nameInPrompt(prompt: string): boolean {
  if (/\b(?:called|named)\s+["']?[A-Za-z][\w&'.]*(?:\s+[A-Z][\w&'.]*)*/.test(prompt)
      && !/\b(?:called|named)\s+\[/.test(prompt)) return true;
  const quoted = [...prompt.matchAll(/["“]([^"”]{2,60})["”]/g)]
    .some((m) => !/[\[\]]/.test(m[1]) &&
      !/\b(view menu|visit us|book now|order now|call us|tagline)\b/i.test(m[1]));
  if (quoted && /\b(?:called|named|business|shop|store|brand)\b/i.test(prompt)) return true;
  // "for Sri Salon" and single-word names alike ("for Annapoorna",
  // "for FitZone", "for PixelWorks" — a capitalised word after
  // "for" is a proper noun). Cities and generic capitalised words
  // are not names: "SEO for Chennai" must still ask the name.
  for (const m of prompt.matchAll(
    /\bfor\s+(?:my\s+|our\s+|the\s+)?([A-Z][a-zA-Z&'.]+(?:\s+[A-Z][a-zA-Z&'.]+)*)/g)) {
    const first = m[1].split(/\s+/)[0].replace(/[.']+$/, "");
    if (CITIES.some((c) => c.toLowerCase() === first.toLowerCase()))
      continue;
    if (!/^(The|My|Our|India|Tamil|English|Hindi|Diwali|Pongal|Christmas|Eid|Ramadan|NEET|JEE|CBSE|ICSE|SSC|UPSC|GATE|IELTS|TOEFL|Salon|Spa|Clinic|Hospital|Gym|Restaurant|Cafe|Bakery|School|Academy|Agency|Boutique|Store|Shop|Hotel|Pharmacy|Website|Page|Business|Customers?|Clients?|Team|Staff)$/
      .test(first)) return true;
  }
  return false;
}

function cityInPrompt(prompt: string): boolean {
  if (CITIES.some((c) => new RegExp(`\\b${c}\\b`, "i").test(prompt))) return true;
  // "in Madurai" / "based in Kochi" — capitalised word after in/at,
  // but not a bracket slot and not a generic word.
  const m = prompt.match(/\b(?:in|at|based in|located in)\s+([A-Z][a-z]{2,})\b/);
  return Boolean(m && !/^(The|My|Our|India|Tamil|English|Hindi)$/.test(m[1]));
}

const GOAL_WORDS: Record<string, RegExp> = {
  book: /\b(book|booking|appointments?|reservations?|reserve|schedule a visit|trial class)\b/i,
  buy: /\b(buy|order online|shop online|checkout|add to cart|purchase|place an order)\b/i,
  enquire: /\b(enquir\w*|inquir\w*|get a quote|request a quote|lead generation|contact form)\b/i,
  call: /\b(call us|phone us|whatsapp us|click to call|call now)\b/i,
  visit: /\b(visit us|walk[ -]?in|directions|find us|store visit|footfall)\b/i,
};
const STYLE_WORDS =
  /\b(warm|cozy|cosy|modern|bold|minimal|minimalist|playful|elegant|premium|luxury|luxurious|rustic|dark|bright|colourful|colorful|vibrant|traditional|classic|friendly|professional|corporate|sleek|clean look|pastel|earthy|vintage|retro|futuristic|simple look)\b/i;
const SECTION_WORDS =
  /\b(hero|menu|gallery|about us|services|pricing|price list|testimonials?|reviews?|faq|faqs|contact|footer|navigation|nav|newsletter|team|portfolio|features|offers?|timings|opening hours)\b/gi;

function sectionsInPrompt(prompt: string): boolean {
  if (/\bsections?\s*:/i.test(prompt)) return true;
  const hits = new Set((prompt.match(SECTION_WORDS) ?? []).map((s) => s.toLowerCase()));
  return hits.size >= 2;
}

const TRIGGER_WORDS =
  /\b(new lead|lead (?:is )?created|deal (?:is )?won|won a deal|deal (?:is )?created|stage changes?|invoice (?:is )?paid|payment (?:is )?received|invoice overdue|overdue invoice|form (?:is )?submitted|ticket (?:is )?created|new ticket|low stock|stock (?:runs )?low|task overdue|overdue task|leave (?:is )?requested|leave request|booking (?:is )?(?:created|made)|new booking|order (?:is )?placed|new order|campaign (?:is )?sent|new subscriber|record (?:is )?created)\b/i;
const ACTION_WORDS =
  /\b(send (?:an? )?(?:email|mail|whatsapp|message|sms)|email (?:them|the|him|her|customer|client)|whatsapp (?:them|the|customer|client)|create (?:a )?task|create (?:a )?ticket|raise (?:a )?ticket|notify|alert|remind)\b/i;
const CHANNEL_WORDS = /\b(email|e-mail|whatsapp|sms|both channels?)\b/i;
const PRIORITY_WORDS = /\b(low|medium|high|urgent)\s*priority|priority\s*(low|medium|high|urgent)|\burgent\b/i;
const DATE_WORDS =
  /\b(today|tomorrow|day after tomorrow|in \d+ days?|next (?:week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2})\b/i;

/** Invoice items stated in the prompt, with or without a ₹ sign:
 *  "items website design 25000", "website design 25,000",
 *  "hosting 3k", "2 x chairs @ 5000". A bare amount counts — users
 *  rarely type the currency symbol — but numbers that are clearly
 *  something else (GST %, due-in days, dates, phone, invoice no.)
 *  are stripped first so they cannot masquerade as an amount. */
function itemsInPrompt(prompt: string): boolean {
  if (/(?:₹|rs\.?|inr)\s*[\d,]+/i.test(prompt)) return true;
  if (/\b\d+\s*(?:x|×|nos?\.?|pcs?|units?|kg|litres?|liters?)\b/i.test(prompt))
    return true;
  const t = prompt
    .replace(/\b\d{1,2}\s*%\s*(?:gst|tax)?\b/gi, " ")
    .replace(/\bgst\s*\d{1,2}\s*%?/gi, " ")
    .replace(/\b(?:in|within|after)\s+\d+\s*(?:days?|weeks?|months?)\b/gi, " ")
    .replace(/\b\d+\s*(?:days?|weeks?|months?)\b/gi, " ")
    .replace(/\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?:\s+\d{4})?\b/gi, " ")
    .replace(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?\b/gi, " ")
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ")
    .replace(/\b(?:no|number)\s*#?\s*\d+\b|#\s*\d+\b/gi, " ")
    .replace(/(?:\+?91[\s-]?)?\b[6-9]\d{9}\b/g, " ");
  // Explicit item list: "items website design 25000" / "item: hosting 3000".
  if (/\bitems?\b\s*[:\-]?\s*[a-z][^.;]*?\b\d[\d,]*(?:\.\d+)?\b/i.test(t))
    return true;
  // Bare amount: grouped (25,000 / 1,50,000), 3+ digits (25000, 999),
  // a decimal price (499.50), or Indian shorthand (25k, 1.5 lakh).
  return /\b\d{1,3}(?:,\d{2,3})+(?:\.\d+)?\b/.test(t) ||
    /\b\d{3,}(?:\.\d+)?\b/.test(t) ||
    /\b\d+\.\d{2}\b/.test(t) ||
    /\b\d+(?:\.\d+)?\s*(?:k|lakh|lac|crore|cr)\b/i.test(t);
}

/** Is this slot already answered by the prompt or parsed fields? */
function slotAnswered(id: string, prompt: string, f: Fields): boolean {
  const t = prompt;
  switch (id) {
    case "businessName":
      return hasField(f, "name", "businessName") || nameInPrompt(t);
    case "city":
      return hasField(f, "city", "location") || cityInPrompt(t);
    case "goal":
      return hasField(f, "goal") ||
        Object.values(GOAL_WORDS).some((re) => re.test(t));
    case "style":
      return hasField(f, "style", "tone", "theme") || STYLE_WORDS.test(t);
    case "sections":
      return hasField(f, "sections") || sectionsInPrompt(t);
    case "formPurpose":
      return hasField(f, "formPurpose", "purpose") ||
        /\b(enquiry|inquiry|booking|appointment|feedback|admission|registration|order|support|complaint|job|application|survey|contact|newsletter|lead|reservation|trial|demo|event|membership|intake|rsvp|vendor|supplier|quotation|quote|estimate)\b/i.test(t);
    case "formDestination":
      return hasField(f, "formDestination", "destination") ||
        /\b(create (?:a )?(?:crm )?lead|into (?:the )?crm|desk ticket|create (?:a )?ticket|support ticket|store only|just store|save (?:the )?responses|only store)\b/i.test(t);
    case "notify":
      return hasField(f, "notify") ||
        /\b(notify|alert me|email me|whatsapp me|inform me|no notification|don't notify|do not notify)\b/i.test(t);
    case "appUsers":
      return hasField(f, "appUsers", "users") ||
        /\b(for (?:my |our )?(?:team|staff|employees)|team (?:will|can) use|staff (?:will|can) use|customers? (?:will|can) use|clients? (?:will|can) use|public|anyone can|only me|just me|admin only)\b/i.test(t);
    case "appRecords":
      return hasField(f, "appRecords", "records", "recordFields") ||
        /\b(fields?|columns?)\s*:/i.test(t) ||
        (t.match(/\b(name|phone|email|date|amount|status|address|quantity|price|notes?|city|type|category)\b/gi) ?? []).length >= 3;
    case "appStatus":
      return hasField(f, "appStatus", "statuses", "statusFlow") ||
        /\b(status|stages?|workflow states?)\b[^.]*\b(pending|approved|rejected|done|in progress|open|closed|new)\b/i.test(t) ||
        /\b(pending\s*(?:→|->|to)\s*approved|new\s*(?:→|->|to)\s*(?:in progress|done))\b/i.test(t);
    case "trigger":
      return hasField(f, "trigger", "triggerEvent") || TRIGGER_WORDS.test(t);
    case "condition":
      return hasField(f, "condition", "conditions") ||
        /\b(only (?:if|when)|amount (?:above|over|greater)|above ₹|over ₹|at least ₹|greater than|high[- ]value|urgent only|city is|status is)\b/i.test(t);
    case "action":
      return hasField(f, "action", "actions") || ACTION_WORDS.test(t);
    case "approver":
      return hasField(f, "approver") ||
        /\b(approved by|approval (?:from|by)|sign[- ]?off by)\s+[A-Za-z]/i.test(t);
    case "channel":
      return hasField(f, "channel") || CHANNEL_WORDS.test(t);
    case "audience":
      return hasField(f, "audience", "segment") ||
        /\b(to|for)\s+(?:all\s+)?(customers?|clients?|leads?|subscribers?|inactive|members?|everyone)\b/i.test(t) ||
        /\b(inactive customers?|hot leads?|new leads?|all contacts|subscribers? list)\b/i.test(t);
    case "steps":
      return hasField(f, "steps") ||
        /\b\d+\s*(?:steps?|emails?|messages?|touches)\b/i.test(t) ||
        /\bday\s*\d+\b[^.]*\bday\s*\d+\b/i.test(t);
    case "items":
      return hasField(f, "items", "lineItems", "amount") || itemsInPrompt(t);
    case "gst":
      return hasField(f, "gst") ||
        /\b\d{1,2}\s*%\s*gst|gst\s*\d{1,2}\s*%|plus gst|with gst|\+ ?gst|no gst|without gst|gst included|incl\.? gst\b/i.test(t);
    case "dueDate":
      return hasField(f, "dueDate", "date") || DATE_WORDS.test(t);
    case "priority":
      return hasField(f, "priority") || PRIORITY_WORDS.test(t);
    case "assignee":
      return hasField(f, "assignee", "assignedTo") ||
        /\bassign(?:ed)?\s+to\s+[A-Za-z]/i.test(t);
    default:
      return true;
  }
}

/* ---------------- slot definitions ---------------- */

function recommendedGoal(prompt: string): string {
  const t = prompt.toLowerCase();
  if (/\b(salon|spa|clinic|doctor|dental|gym|yoga|restaurant|cafe|hotel|repair|coaching|school|academy)\b/.test(t)) return "book";
  if (/\b(store|shop|boutique|grocery|jewellery|bakery|retail|products?)\b/.test(t)) return "buy";
  return "enquire";
}
function recommendedStyle(prompt: string): string {
  const t = prompt.toLowerCase();
  if (/\b(salon|spa|cafe|coffee|restaurant|bakery|boutique|yoga)\b/.test(t)) return "warm";
  if (/\b(gym|fitness|agency|marketing|software|tech)\b/.test(t)) return "bold";
  if (/\b(clinic|doctor|dental|school|academy|finance|accountant)\b/.test(t)) return "minimal";
  return "modern";
}

function slotDef(id: string, entity: string, prompt: string): GuidedSlot {
  const subject = subjectOf(prompt);
  const thing = subject ? `your ${subject}` : "your business";
  switch (id) {
    case "businessName": return {
      id, label: "Business name", kind: "text",
      question: `What is the name of ${thing}?`,
      placeholder: subject ? `e.g. Sri ${subject.replace(/\b\w/g, (c) => c.toUpperCase())}` : "e.g. Sri Traders",
    };
    case "city": return {
      id, label: "City", kind: "text",
      question: `Which city is ${thing} in? (Used for local copy, map and SEO — leave blank to keep it location-neutral.)`,
      placeholder: "e.g. Chennai",
    };
    case "goal": {
      const rec = recommendedGoal(prompt);
      const opts = [
        { value: "book", label: "Book an appointment / reserve" },
        { value: "buy", label: "Buy / order online" },
        { value: "enquire", label: "Send an enquiry / get a quote" },
        { value: "call", label: "Call or WhatsApp you" },
        { value: "visit", label: "Visit you in person" },
      ];
      return { id, label: "Main goal", kind: "choice",
        question: `What should visitors to ${thing === "your business" ? "the website" : thing + " website"} mainly do?`,
        options: opts.map((o) => ({ ...o, recommended: o.value === rec })) };
    }
    case "style": {
      const rec = recommendedStyle(prompt);
      const opts = [
        { value: "warm", label: "Warm & welcoming" },
        { value: "modern", label: "Modern & clean" },
        { value: "bold", label: "Bold & striking" },
        { value: "minimal", label: "Minimal & calm" },
        { value: "playful", label: "Playful & colourful" },
      ];
      return { id, label: "Style", kind: "choice",
        question: "What look and feel should it have?",
        options: opts.map((o) => ({ ...o, recommended: o.value === rec })) };
    }
    case "sections": return {
      id, label: "Sections", kind: "choice",
      question: "Which sections should the page include?",
      options: [
        { value: "standard", label: "Standard — hero, about, services, reviews, contact", recommended: true },
        { value: "booking", label: "Booking-focused — hero, services & pricing, timings, book now" },
        { value: "shop", label: "Shop-focused — hero, products, offers, order / enquiry" },
        { value: "minimal", label: "Minimal one-pager — hero, about, contact" },
      ],
    };
    case "formPurpose": return {
      id, label: "Form purpose", kind: "choice",
      question: "What is this form for?",
      options: [
        { value: "enquiry", label: "Enquiries / leads", recommended: true },
        { value: "booking", label: "Bookings / appointments" },
        { value: "feedback", label: "Feedback / reviews" },
        { value: "admission", label: "Admissions / registrations" },
        { value: "support", label: "Support requests" },
        { value: "order", label: "Orders" },
      ],
    };
    case "formDestination": {
      const support = /\b(support|complaint|ticket|grievance)\b/i.test(prompt);
      return { id, label: "Where submissions go", kind: "choice",
        question: "When someone submits this form, where should it go?",
        options: [
          { value: "crm_lead", label: "Create a CRM lead", recommended: !support },
          { value: "desk_ticket", label: "Create a Desk support ticket", recommended: support },
          { value: "store_only", label: "Just store the responses in Forms" },
        ] };
    }
    case "notify": return {
      id, label: "Notify you", kind: "choice",
      question: "Should we notify you on each new submission?",
      options: [
        { value: "email", label: "Yes — email me", recommended: true },
        { value: "whatsapp", label: "Yes — WhatsApp me" },
        { value: "none", label: "No notification" },
      ],
    };
    case "appUsers": return {
      id, label: "Who uses it", kind: "choice",
      question: "Who will use this app?",
      options: [
        { value: "team", label: "My team / staff", recommended: true },
        { value: "customers", label: "My customers" },
        { value: "team_customers", label: "Both team and customers" },
        { value: "only_me", label: "Only me" },
      ],
    };
    case "appRecords": return {
      id, label: "Record fields", kind: "text",
      question: "What should each record hold? List the fields you need.",
      placeholder: "e.g. customer name, phone, service, amount, date, status",
    };
    case "appStatus": return {
      id, label: "Status flow", kind: "choice",
      question: "How do records move through stages?",
      options: [
        { value: "simple", label: "Simple — New → In progress → Done", recommended: true },
        { value: "approval", label: "Approval — Pending → Approved / Rejected" },
        { value: "pipeline", label: "Pipeline — New → Contacted → Quoted → Won / Lost" },
        { value: "none", label: "No stages — just a list" },
      ],
    };
    case "trigger": return {
      id, label: "Trigger", kind: "choice",
      question: "When should this automation run?",
      options: [
        { value: "lead.created", label: "A new lead is created", recommended: true },
        { value: "form.submitted", label: "A form is submitted" },
        { value: "deal.won", label: "A deal is won" },
        { value: "invoice.paid", label: "An invoice is paid" },
        { value: "case.created", label: "A support ticket is created" },
        { value: "booking.created", label: "A booking is made" },
        { value: "task.overdue", label: "A task becomes overdue" },
        { value: "inventory.low_stock", label: "Stock runs low" },
      ],
    };
    case "condition": return {
      id, label: "Condition", kind: "choice",
      question: "Should it run every time, or only in some cases?",
      options: [
        { value: "always", label: "Every time — no condition", recommended: true },
        { value: "high_value", label: "Only for high-value records" },
        { value: "urgent_only", label: "Only when urgent / high priority" },
      ],
    };
    case "action": return {
      id, label: "Action", kind: "choice",
      question: "What should happen then?",
      options: [
        { value: "send_email", label: "Send an email", recommended: true },
        { value: "send_whatsapp", label: "Send a WhatsApp message" },
        { value: "create_task", label: "Create a follow-up task" },
        { value: "create_ticket", label: "Create a support ticket" },
        { value: "notify_team", label: "Notify my team" },
      ],
    };
    case "approver": return {
      id, label: "Approver", kind: "text",
      question: "Who approves this? (Name or role)",
      placeholder: "e.g. Priya, or Manager",
    };
    case "channel": return {
      id, label: "Channel", kind: "choice",
      question: entity === "sequence"
        ? "Which channel should the sequence use?"
        : "Which channel should this campaign use?",
      options: [
        { value: "email", label: "Email", recommended: true },
        { value: "whatsapp", label: "WhatsApp" },
        { value: "both", label: "Both email and WhatsApp" },
      ],
    };
    case "audience": return {
      id, label: "Audience", kind: "choice",
      question: "Who should receive it?",
      options: [
        { value: "leads", label: "Leads", recommended: true },
        { value: "all_contacts", label: "All contacts / customers" },
        { value: "subscribers", label: "Subscribers only" },
        { value: "inactive_customers", label: "Inactive customers (win-back)" },
      ],
    };
    case "steps": return {
      id, label: "Steps", kind: "choice",
      question: "How many follow-up steps should the sequence have?",
      options: [
        { value: "3", label: "3 steps over about a week", recommended: true },
        { value: "5", label: "5 steps over about two weeks" },
        { value: "2", label: "2 steps — short and simple" },
      ],
    };
    case "items": return {
      id, label: entity === "invoice" ? "Invoice items" : "Items",
      kind: "text",
      question: entity === "invoice"
        ? "What is this invoice for, and how much? (Item and amount)"
        : "What items and amounts should it include?",
      placeholder: "e.g. Website design ₹25000, Hosting ₹3000",
    };
    case "gst": return {
      id, label: "GST rate", kind: "choice",
      question: "Which GST rate applies?",
      options: ["0", "5", "12", "18", "28"].map((v) => ({
        value: v, label: v === "0" ? "No GST (0%)" : `${v}% GST`,
        recommended: v === "18",
      })),
    };
    case "dueDate": return {
      id, label: entity === "task" ? "Due date" : "Due date", kind: "choice",
      question: entity === "invoice"
        ? "When is payment due?"
        : entity === "task" ? "When is this due?" : "By when?",
      options: entity === "task"
        ? [
            { value: "today", label: "Today" },
            { value: "tomorrow", label: "Tomorrow", recommended: true },
            { value: "7_days", label: "In a week" },
          ]
        : [
            { value: "today", label: "Today" },
            { value: "7_days", label: "In 7 days" },
            { value: "15_days", label: "In 15 days", recommended: true },
            { value: "30_days", label: "In 30 days" },
          ],
    };
    case "priority": return {
      id, label: "Priority", kind: "choice",
      question: entity === "ticket"
        ? "How urgent is this ticket?" : "What priority?",
      options: [
        { value: "low", label: "Low" },
        { value: "medium", label: "Medium", recommended: true },
        { value: "high", label: "High" },
        { value: "urgent", label: "Urgent" },
      ],
    };
    case "assignee": return {
      id, label: "Assignee", kind: "text",
      question: "Who should handle this? (Leave blank to keep it unassigned.)",
      placeholder: "Team member name",
    };
    default:
      return { id, label: id, kind: "text", question: id };
  }
}

/* ---------------- request → slots ---------------- */

/** Slot order per request type (research: highest-impact first). */
const SLOT_ORDER: Record<string, string[]> = {
  page: ["businessName", "city", "goal", "style", "sections"],
  form: ["formPurpose", "formDestination", "notify"],
  module: ["appUsers", "appRecords", "appStatus"],
  workflow: ["trigger", "condition", "action", "approver"],
  campaign: ["channel", "audience"],
  sequence: ["steps", "channel"],
  invoice: ["items", "gst", "dueDate"],
  ticket: ["priority", "assignee"],
  task: ["dueDate"],
};

/** Entity inference when the caller has not classified yet — the
 *  direct object noun wins, context words after with/for do not. */
function inferEntity(prompt: string): string | null {
  const head = prompt.slice(0, 90);
  const rules: [string, RegExp][] = [
    ["workflow", /\b(workflow|automation|automate)\b/i],
    ["sequence", /\b(sequence|drip|cadence)\b/i],
    ["campaign", /\bcampaign\b/i],
    ["invoice", /\b(invoice|bill)\b/i],
    ["ticket", /\b(ticket|complaint|grievance)\b/i],
    ["form", /\b(form|questionnaire|survey)\b/i],
    ["module", /\b(module|tracker|custom app|app)\b/i],
    ["page", /\b(website|landing page|web ?page|homepage|site|page)\b/i],
    ["task", /\b(task|reminder|to-?do)\b/i],
  ];
  for (const [e, re] of rules) if (re.test(head)) return e;
  if (/^\s*(when|whenever|if)\b/i.test(prompt)) return "workflow";
  return null;
}

function isLongStructuredBrief(prompt: string): boolean {
  if (prompt.length <= 400) return false;
  const structure =
    (prompt.match(/\bF\d{1,2}\b/g) ?? []).length >= 2 ||
    /\b(sections?|fields?|flows?|hero|footer|gallery|nav|palette|layout|must create|checkout|newsletter|tagline)\b/i.test(prompt) ||
    (prompt.match(/[:\n•\-]/g) ?? []).length >= 4;
  return structure;
}

export function questionsForRequest(input: {
  entity?: string | null; kind: string; prompt: string;
  fields?: Record<string, unknown>;
}): GuidedSlot[] {
  const prompt = (input.prompt ?? "").trim();
  const fields = input.fields ?? {};
  // Guided questioning is for building things. Search/report/update/
  // delete/clarify flows have their own confirm/picker cards — never
  // interrogate those, and never ask style questions for records.
  if (!["create", "generate"].includes(input.kind)) return [];
  const rawEntity = input.entity ?? inferEntity(prompt);
  const entity = rawEntity === "app" ? "module"
    : rawEntity === "website" ? "page" : rawEntity;
  if (!entity) return [];
  const order = SLOT_ORDER[entity];
  if (!order) return []; // plain record creates: confirm card suffices

  let missing = order.filter((id) => !slotAnswered(id, prompt, fields));
  // Approver is only a real slot when approval was actually asked
  // for; condition only when the workflow is still vague (no trigger
  // or action yet) or a filter was hinted at without specifics.
  if (entity === "workflow") {
    const approvalWanted = /\b(approv\w*|sign[- ]?off)\b/i.test(prompt);
    const filterHinted = /\b(only|above|over|at least|high[- ]value|filter)\b/i.test(prompt);
    const vague = missing.includes("trigger") && missing.includes("action");
    missing = missing.filter((id) =>
      id === "approver" ? approvalWanted
      : id === "condition" ? vague || filterHinted
      : true);
  }

  if (isLongStructuredBrief(prompt)) {
    // The brief already answered it — at most ask the one thing a
    // brief commonly leaves blank: the business name (bracket slot).
    const nameMissing = entity === "page" &&
      missing.includes("businessName");
    return nameMissing ? [slotDef("businessName", entity, prompt)] : [];
  }
  return missing.slice(0, 5).map((id) => slotDef(id, entity, prompt));
}

/* ---------------- answers → fields ---------------- */

function dueDateIso(value: string, now = new Date()): string {
  const d = new Date(now); d.setHours(10, 0, 0, 0);
  const add = value === "today" ? 0
    : value === "tomorrow" ? 1
    : value === "7_days" ? 7
    : value === "15_days" ? 15
    : value === "30_days" ? 30
    : NaN;
  if (Number.isNaN(add)) return value; // typed date passes through
  d.setDate(d.getDate() + add);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Answer id → field keys it fills (first key is the canonical one
 *  downstream generators read; aliases keep older readers working). */
const ANSWER_FIELDS: Record<string, string[]> = {
  businessName: ["name", "businessName"],
  city: ["city"],
  goal: ["goal"],
  style: ["style", "tone"],
  sections: ["sections"],
  formPurpose: ["formPurpose", "purpose"],
  formDestination: ["formDestination", "destination"],
  notify: ["notify"],
  appUsers: ["appUsers"],
  appRecords: ["appRecords"],
  appStatus: ["appStatus"],
  trigger: ["trigger", "triggerEvent"],
  condition: ["condition"],
  action: ["action"],
  approver: ["approver"],
  channel: ["channel"],
  audience: ["audience"],
  steps: ["steps"],
  items: ["items"],
  gst: ["gst"],
  dueDate: ["dueDate", "date"],
  priority: ["priority"],
  assignee: ["assignee"],
};

export function applyGuidedAnswers(
  fields: Record<string, unknown>,
  answers: Record<string, string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...fields };
  for (const [id, raw] of Object.entries(answers ?? {})) {
    const keys = ANSWER_FIELDS[id];
    if (!keys) continue; // unknown slot id — never invent fields
    const value = typeof raw === "string" ? raw.trim() : raw;
    if (isEmpty(value)) continue;
    const mapped: unknown =
      id === "gst" ? (Number.isFinite(Number(value)) ? Number(value) : value)
      : id === "steps" ? (Number.isFinite(Number(value)) ? Number(value) : value)
      : id === "dueDate" ? dueDateIso(String(value))
      : value;
    // Never overwrite a value the user already gave in the prompt —
    // if any key for this slot is already set, the slot is answered.
    if (keys.some((k) => !isEmpty(out[k]) &&
        !((k === "tone" || k === "style") && out[k] === "neutral"))) continue;
    for (const key of keys) out[key] = mapped;
  }
  return out;
}
