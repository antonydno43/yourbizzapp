import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePrompt, type UrbisEntity } from "../src/lib/urbis/parser.ts";
import {
  routePrompt, destinationFor, ENTITY_DESTINATIONS,
} from "../src/lib/urbis/route.ts";
import {
  generatePageDraft, generateGuidedPage, generateFormDraft, detectIndustry,
  inferModuleFields, inferWorkflow, type PageDraft,
} from "../src/lib/urbis/generate.ts";

/**
 * Urbis prompt trial harness (automation tester).
 *
 * Ram asked for trial-and-error over thousands of prompts; this is the
 * fast, deterministic slice of that: 500+ programmatically generated
 * cases crossing industries x intents x phrasings/synonyms (incl.
 * Tamil/Hindi transliteration and typos) x long briefs x junk x
 * ambiguity. Every case asserts the behaviour a user is entitled to
 * expect — routing entity/action, destination app, brief fidelity,
 * generation variety, no bracket placeholders, no crashes, and junk
 * creating nothing. A failure here is a product bug report: the
 * assertion message always carries prompt / expected / actual.
 *
 * No live data, no network; must stay well under 60s.
 */
const NOW = new Date("2026-12-18T10:00:00+05:30"); // Fri, IST
let CASES = 0;
const trial = (name: string, fn: () => void) => { CASES++; test(name, fn); };

const BRACKET = /\[[A-Za-z][^\]]{0,60}\]/;
const hero = (d: PageDraft) => d.blocks.find((b) => b.type === "hero")!;
const signature = (d: PageDraft) =>
  [d.meta.layout, d.theme, String(hero(d).heading), String(hero(d).sub)].join("|");

/** Route assertion with a bug-report-grade failure message. */
function expectRoute(prompt: string, entity: UrbisEntity | null, kind: string,
  context?: string) {
  const r = routePrompt(prompt, context); // a throw here = crash failure
  assert.equal(r.entity, entity,
    `prompt=${JSON.stringify(prompt)} context=${context} expected entity=${entity} actual=${r.entity} (kind=${r.kind})`);
  assert.equal(r.kind, kind,
    `prompt=${JSON.stringify(prompt)} context=${context} expected kind=${kind} actual=${r.kind} (entity=${r.entity})`);
  return r;
}

/** A created/found record must land in its own app, never generic. */
function expectDestination(entity: UrbisEntity, prompt: string) {
  const dest = destinationFor(entity, "rec-1", { name: "Sample", slug: "sample" });
  const list = ENTITY_DESTINATIONS[entity].list;
  assert.ok(dest.startsWith(list),
    `prompt=${JSON.stringify(prompt)} expected destination under ${list} (${ENTITY_DESTINATIONS[entity].app}) actual=${dest}`);
  assert.ok(dest.includes("rec-1") || dest.includes("sample"),
    `prompt=${JSON.stringify(prompt)} destination must open/highlight the record, actual=${dest}`);
}

/* ============ A. industries x page phrasings (routing+industry) ============ */
// [industry phrase as a user types it, business name, expected industry key]
const INDUSTRIES: [string, string, string][] = [
  ["salon", "Glow Studio", "salon"],
  ["dental clinic", "Sri Dental", "clinic"],
  ["coffee shop", "Bean Story", "cafe"],
  ["restaurant", "Annapoorna", "restaurant"],
  ["gym", "FitZone", "gym"],
  ["NEET coaching institute", "Rank Academy", "coaching"],
  ["school", "Sunrise School", "school"],
  ["marketing agency", "PixelWorks", "agency"],
  ["saas software company", "CloudDesk", "software"],
  ["wholesale trader", "Metro Traders", "trader"],
  ["kirana grocery store", "FreshMart", "grocery"],
  ["real estate agency", "Prime Plots", "realestate"],
  ["wedding planner", "Dream Day", "wedding"],
  ["photography studio", "Lens Craft", "photography"],
  ["appliance repair service", "FixIt", "repair"],
  ["car service workshop", "AutoCare", "automobile"],
  ["resort hotel", "Palm Resort", "hotel"],
  ["gold jewellery showroom", "Sri Gold", "jewellery"],
  ["women boutique", "Style Nest", "boutique"],
  ["home interiors company", "Nest Interiors", "construction"],
  ["chartered accountant firm", "Ledger Pro", "finance"],
  ["pet grooming service", "Pawsome", "generic"],
];
for (const [phrase, name, key] of INDUSTRIES) {
  const phrasings = [
    `create website for my ${phrase} in Chennai`,
    `make a landing page for ${name}, a ${phrase}`,
    `build a site for a ${phrase} called ${name}`,
  ];
  for (const prompt of phrasings) {
    trial(`industry page: ${prompt}`, () => {
      expectRoute(prompt, "page", "generate");
      expectDestination("page", prompt);
      assert.equal(detectIndustry(prompt), key,
        `prompt=${JSON.stringify(prompt)} expected industry=${key} actual=${detectIndustry(prompt)}`);
    });
  }
}

/* ============ B. industry generation: structure, name, no placeholders ============ */
for (const [phrase, name] of INDUSTRIES) {
  trial(`generate ${phrase} page: structure + no bracket placeholders`, () => {
    const prompt = `create website for my ${phrase} in Chennai called [Shop Name] in [City]`;
    const d = generatePageDraft(prompt, name);
    const json = JSON.stringify(d.blocks);
    assert.equal(d.blocks[0].type, "hero", `${phrase}: first block hero, got ${d.blocks.map((b) => b.type)}`);
    assert.equal(d.blocks[d.blocks.length - 1].type, "footer", `${phrase}: last block footer`);
    assert.ok(d.blocks.length >= 6, `${phrase}: >=6 sections, got ${d.blocks.length}`);
    assert.ok(json.includes(name), `${phrase}: business name ${name} appears in output`);
    assert.ok(!BRACKET.test(json),
      `${phrase}: bracket placeholder leaked into output: ${json.match(BRACKET)?.[0]}`);
    const services = d.blocks.find((b) => b.type === "services");
    assert.ok(services && (services.items as unknown[]).length >= 3,
      `${phrase}: services/menu block with >=3 items`);
  });
}

/* ============ C. variety: same prompt twice in a row must differ ============ */
for (const [phrase, name] of INDUSTRIES) {
  trial(`variety ${phrase}: consecutive generations differ`, () => {
    const prompt = `create website for my ${phrase} in Chennai to get enquiries`;
    const a = generatePageDraft(prompt, name);
    const b = generatePageDraft(prompt, name);
    assert.notEqual(signature(a), signature(b),
      `prompt=${JSON.stringify(prompt)} regenerated identical design: ${signature(a)}`);
    assert.ok(!BRACKET.test(JSON.stringify(b.blocks)), `${phrase}: placeholder leak on regen`);
  });
}

/* ============ D. create intents across every app, many phrasings ============ */
// [prompt, entity, kind] — synonyms, Tamil/Hindi transliteration, compounds.
const CREATE: [string, UrbisEntity, string][] = [
  ["create a website for my salon", "page", "generate"],
  ["make landing page for gym", "page", "generate"],
  ["build microsite for bakery", "page", "generate"],
  ["design a web page for clinic", "page", "generate"],
  ["salon website uruvakku", "page", "generate"],
  ["website banao salon ke liye", "page", "generate"],
  ["make a webste for dental clinic", "page", "generate"],
  ["create online store for grocery", "page", "generate"],
  ["create form for feedback", "form", "generate"],
  ["make questionnaire for patient satisfaction", "form", "generate"],
  ["build admission form for school", "form", "generate"],
  ["form uruvakku feedback ku", "form", "generate"],
  ["form banao admission ke liye", "form", "generate"],
  ["set up signup form for gym trial", "form", "generate"],
  ["create a ticket form for website", "form", "generate"],
  ["create order form for bakery", "form", "generate"],
  ["create ticket printer not working", "ticket", "create"],
  ["raise complaint for login issue", "ticket", "create"],
  ["open support request billing doubt", "ticket", "create"],
  ["pugaar podu login problem", "ticket", "create"],
  ["ticket banao printer kharab", "ticket", "create"],
  ["shikayat darj karo login issue", "ticket", "create"],
  ["add a tiket for printer issue", "ticket", "create"],
  ["new case for customer Meena refund", "ticket", "create"],
  ["add lead Ramesh phone 9876543210", "lead", "create"],
  ["new enquiry from Karthik 7654321098", "lead", "create"],
  ["add prospect Deepa from Salem", "lead", "create"],
  ["lead seru Vijay phone 6543210987", "lead", "create"],
  ["naya lead banao Rohit phone 9876501234", "lead", "create"],
  ["register lead Anitha email anitha@gmail.com", "lead", "create"],
  ["create deal Sri Corp 2 lakh", "deal", "create"],
  ["new sales opportunity Zenith 3 lakh", "deal", "create"],
  ["deal create pannu Acme 1 lakh", "deal", "create"],
  ["sauda banao Metro 50000", "deal", "create"],
  ["add deal Acme 50k", "deal", "create"],
  ["add task call bank tomorrow", "task", "create"],
  ["remind me to call Ramesh tomorrow", "task", "create"],
  ["velai podu bank ku call pannu", "task", "create"],
  ["kaam jodo bank call karo", "task", "create"],
  ["new todo send quotation", "task", "create"],
  ["create invoice for Sri Corp 50000", "invoice", "create"],
  ["make bill for Acme 25000", "invoice", "create"],
  ["bill podu Acme ku 5000", "invoice", "create"],
  ["invoice banao Acme 10000", "invoice", "create"],
  ["raise tax invoice Zenith 75000", "invoice", "create"],
  ["create campaign Diwali Sale budget 50000", "campaign", "create"],
  ["launch marketing campaign Festive Sale", "campaign", "create"],
  ["pracharam uruvakku Diwali offer", "campaign", "create"],
  ["abhiyaan banao Diwali sale", "campaign", "create"],
  ["start whatsapp campaign Pongal Offer", "campaign", "create"],
  ["create project Website Redesign", "project", "create"],
  ["start project Office Move", "project", "create"],
  ["new project Mobile App Launch", "project", "create"],
  ["thittam uruvakku Website Redesign", "project", "create"],
  ["create quote for Sri Corp 50000", "quote", "create"],
  ["prepare quotation for Acme 75000", "quote", "create"],
  ["draft estimate for kitchen work 200000", "quote", "create"],
  ["mathippu podu Acme ku 40000", "quote", "create"],
  ["create workflow when lead created send whatsapp", "workflow", "generate"],
  ["automation rule when invoice overdue send email", "workflow", "generate"],
  ["when deal won create task", "workflow", "generate"],
  ["automate follow up when deal won", "workflow", "generate"],
  ["create module to track vehicle service", "module", "generate"],
  ["build custom app for stock checking", "module", "generate"],
  ["create tracker for tenant rent", "module", "generate"],
  ["make mini app to track student fees", "module", "generate"],
  ["add contact Meena phone 9876543210", "contact", "create"],
  ["create account Sri Corp", "account", "create"],
  ["add product Rice Bag price 1400", "product", "create"],
  ["add employee Arun Kumar", "employee", "create"],
  ["book appointment for Meena tomorrow", "appointment", "create"],
  ["create expense rent 15000", "expense", "create"],
  ["create order for Meena 2500", "order", "create"],
  ["add supplier Fresh Farms phone 9876543210", "supplier", "create"],
  ["create email sequence Welcome Series", "sequence", "create"],
  ["add vendor Fresh Farms phone 9876543210", "supplier", "create"],
];
for (const [prompt, entity, kind] of CREATE) {
  trial(`create intent: ${prompt}`, () => {
    expectRoute(prompt, entity, kind);
    expectDestination(entity, prompt);
  });
}

/* ============ E. search/report/update/delete for every app ============ */
// [entity, plural, sample record name]
const ENTITIES: [UrbisEntity, string, string][] = [
  ["lead", "leads", "Sneha"], ["deal", "deals", "Acme"],
  ["contact", "contacts", "Meena"], ["account", "accounts", "Sri Corp"],
  ["task", "tasks", "call bank"], ["invoice", "invoices", "Acme"],
  ["ticket", "tickets", "printer issue"], ["product", "products", "Rice Bag"],
  ["employee", "employees", "Arun"], ["appointment", "appointments", "Meena"],
  ["page", "pages", "salon site"], ["form", "forms", "feedback"],
  ["module", "modules", "vehicle tracker"], ["workflow", "workflows", "lead follow up"],
  ["campaign", "campaigns", "Diwali Sale"], ["project", "projects", "Website Redesign"],
  ["quote", "quotes", "Sri Corp"], ["expense", "expenses", "rent"],
  ["order", "orders", "Meena"], ["supplier", "suppliers", "Fresh Farms"],
  ["sequence", "sequences", "Welcome Series"],
];
for (const [entity, plural, name] of ENTITIES) {
  const ops: [string, string][] = [
    [`show ${plural}`, "search"], [`list ${plural}`, "search"],
    [`find ${entity} ${name}`, "search"], [`how many ${plural}`, "report"],
    [`delete ${entity} ${name}`, "delete"], [`update ${entity} ${name}`, "update"],
  ];
  for (const [prompt, kind] of ops) {
    trial(`entity op: ${prompt}`, () => {
      expectRoute(prompt, entity, kind);
      expectDestination(entity, prompt);
    });
  }
}

/* ============ F. same prompt, any surface, same destination app ============ */
const SURFACE_PROMPTS: [string, UrbisEntity, string][] = [
  ["create a form for my salon website", "form", "generate"],
  ["create a ticket for website down", "ticket", "create"],
  ["add lead Ramesh phone 9876543210", "lead", "create"],
  ["create deal Sri Corp 2 lakh", "deal", "create"],
  ["create invoice for Sri Corp 5000", "invoice", "create"],
  ["create campaign Diwali Sale", "campaign", "create"],
  ["create project Website Redesign", "project", "create"],
  ["create quote for Sri Corp 50000", "quote", "create"],
  ["create workflow when lead created send whatsapp", "workflow", "generate"],
  ["create module to track vehicle service", "module", "generate"],
  ["create a website for my gym", "page", "generate"],
  ["delete lead Sneha", "lead", "delete"],
  ["show overdue invoices", "invoice", "report"],
  ["add task call bank tomorrow", "task", "create"],
  ["book appointment for Meena tomorrow", "appointment", "create"],
  ["add product Rice Bag price 1400", "product", "create"],
  ["add employee Arun Kumar", "employee", "create"],
  ["create expense rent 15000", "expense", "create"],
  ["add supplier Fresh Farms phone 9876543210", "supplier", "create"],
  ["create email sequence Welcome Series", "sequence", "create"],
  ["create order for Meena 2500", "order", "create"],
  ["raise complaint for login issue", "ticket", "create"],
  ["make questionnaire for feedback", "form", "generate"],
  ["start project Office Move", "project", "create"],
];
for (const [prompt, entity, kind] of SURFACE_PROMPTS) {
  for (const context of ["pages", "forms", "desk"]) {
    trial(`surface=${context}: ${prompt}`, () => {
      expectRoute(prompt, entity, kind, context);
      expectDestination(entity, prompt);
    });
  }
}

/* ============ G. typos, loose synonyms, Tamil/Hindi want-phrasings ============ */
// A user who mistypes or speaks Tanglish/Hinglish still asked for a
// specific thing: route to it (confirm card protects execution),
// do not dead-end in a generic clarify or build the wrong app.
const LOOSE: [string, UrbisEntity, string][] = [
  ["creat a websit for my salon", "page", "generate"],
  ["create a from for feedback", "form", "generate"],
  ["cretae lead Ramesh phone 9876543210", "lead", "create"],
  ["make invioce for Acme 5000", "invoice", "create"],
  ["create campain Diwali offer", "campaign", "create"],
  ["add taks call bank tomorrow", "task", "create"],
  ["create projct Website Redesign", "project", "create"],
  ["make qoutation for Sri Corp 50000", "quote", "create"],
  ["create workflo when lead created send email", "workflow", "generate"],
  ["create modul to track stock", "module", "generate"],
  ["enakku oru website venum salon ku", "page", "generate"],
  ["mujhe ek website chahiye salon ke liye", "page", "generate"],
  ["run a survey for patient satisfaction", "form", "generate"],
  ["edit form feedback add phone field", "form", "update"],
  ["raise a grievance about portal login", "ticket", "create"],
  ["open a support request for billing doubt", "ticket", "create"],
  ["set up a questionnaire for customer feedback", "form", "generate"],
  ["launch a marketing campaign Festive Sale budget 40000", "campaign", "create"],
  ["create a booking page for my salon", "page", "generate"],
  ["create a landing page with enquiry form", "page", "generate"],
  ["website for chartered accountant firm", "page", "generate"],
  ["landing page for NEET coaching institute", "page", "generate"],
  ["website for women boutique", "page", "generate"],
  ["page for resort hotel in Ooty", "page", "generate"],
  ["website for real estate plots in Salem", "page", "generate"],
];
for (const [prompt, entity, kind] of LOOSE) {
  trial(`loose phrasing: ${prompt}`, () => {
    expectRoute(prompt, entity, kind);
    expectDestination(entity, prompt);
  });
}

/* ============ H. junk / ambiguity / negation: create nothing ============ */
const JUNK = [
  "s", "", "asdf", "😀😀", "hi", "hello", "ok", "create something",
  "make it", "delete Sneha", "add Ramesh", "create", "website", "form",
  "ticket", "12345", "????", "delete everything", "update it", "show me",
  "how many", "what can you do", "don't delete lead Sneha",
  "do not create lead Test", "never delete contact Priya",
  "create lead and deal for Sri Corp", "create page and form for salon",
  "xyzzy plugh", "a", "....", "ok build it",
];
for (const prompt of JUNK) {
  trial(`junk clarifies, creates nothing: ${JSON.stringify(prompt)}`, () => {
    const r = routePrompt(prompt); // must not crash
    assert.equal(r.kind, "clarify",
      `prompt=${JSON.stringify(prompt)} expected kind=clarify actual=${r.kind} entity=${r.entity} — junk must not create/generate/delete`);
    assert.ok(r.parsed.clarify?.question,
      `prompt=${JSON.stringify(prompt)} clarify must ask a question`);
  });
}

/* ============ I. long briefs: fidelity of sections/buttons/menu ============ */
interface BriefCase {
  label: string; brief: string; name: string;
  buttons: string[]; categories: string[]; gallery: [number, number];
  menuHeadingForbidden?: RegExp;
}
const coffeeBrief = (name: string, city: string) =>
  `Design and build a responsive, single-page website for a coffee shop called ${name} in ${city}. ` +
  `Vibe: warm and cozy. Use a palette of espresso brown, cream and a sage green accent. ` +
  `Pair a serif heading font with a clean sans-serif body font. ` +
  `Sections, in order: Hero: a full-width photo, the tagline "[your tagline]", and two buttons, "View Menu" and "Visit Us". ` +
  `About: a short story of the shop. Menu: categories for Coffee, Tea, Pastries and Seasonal Specials, each item with a name, short description and price. ` +
  `Gallery: a grid of 6 to 8 photos. Reviews: 3 customer testimonials. ` +
  `Location and hours: address, opening hours, phone. Contact and newsletter: simple form and email signup. ` +
  `Footer: social media links (Instagram, Facebook) and copyright. Tone: friendly and welcoming.`;
const BRIEFS: BriefCase[] = [
  { label: "coffee placeholder brief", brief: coffeeBrief("[Shop Name]", "[City]"),
    name: "Charan Coco", buttons: ["View Menu", "Visit Us"],
    categories: ["Coffee", "Tea", "Pastries", "Seasonal"], gallery: [6, 8] },
  { label: "coffee named brief", brief: coffeeBrief("Bean Story", "Kochi"),
    name: "Bean Story", buttons: ["View Menu", "Visit Us"],
    categories: ["Coffee", "Tea", "Pastries", "Seasonal"], gallery: [6, 8] },
  { label: "salon brief", name: "Glow Studio",
    brief: "Design a premium website for a beauty salon called Glow Studio in Chennai. " +
      "Sections in order: Hero with buttons 'Book Appointment' and 'View Services', About, " +
      "Services with categories Hair, Skin and Bridal each item with name description and price, " +
      "Gallery grid of 6 photos, Reviews with 3 testimonials, Location and hours with address phone, " +
      "Contact form, Footer with Instagram and Facebook links.",
    buttons: ["Book Appointment", "View Services"],
    categories: ["Hair", "Skin", "Bridal"], gallery: [6, 8],
    menuHeadingForbidden: /menu/i },
  { label: "clinic brief", name: "Sri Dental",
    brief: "Build a website for a dental clinic called Sri Dental in Kochi. Sections: " +
      "Hero with buttons 'Book Visit' and 'Call Us', About, Treatments menu with categories " +
      "Dental, Orthodontics and Cosmetic, Gallery of 6 photos, Patient reviews, " +
      "Location and opening hours, Appointment contact form, Footer.",
    buttons: ["Book Visit", "Call Us"],
    categories: ["Dental", "Orthodontics", "Cosmetic"], gallery: [6, 8],
    menuHeadingForbidden: /our menu/i },
  { label: "gym brief", name: "FitZone",
    brief: "Create a bold website for a gym called FitZone in Madurai. Sections: " +
      "Hero with buttons 'Start Free Trial' and 'View Plans', About, Programs with categories " +
      "Strength, Cardio and Yoga each with price, Gallery of 6 photos, Member reviews, " +
      "Location and opening hours, Contact form, Footer.",
    buttons: ["Start Free Trial", "View Plans"],
    categories: ["Strength", "Cardio", "Yoga"], gallery: [6, 8],
    menuHeadingForbidden: /menu/i },
  { label: "restaurant brief", name: "Annapoorna",
    brief: "Design a website for a restaurant called Annapoorna in Salem. Sections: " +
      "Hero with buttons 'View Menu' and 'Reserve a Table', About, Menu with categories " +
      "Starters, Mains and Desserts each item with description and price, Gallery of 6 photos, " +
      "Customer reviews, Location and hours, Contact form, Footer.",
    buttons: ["View Menu", "Reserve a Table"],
    categories: ["Starters", "Mains", "Desserts"], gallery: [6, 8] },
];
for (const b of BRIEFS) {
  const draft = () => generateGuidedPage(b.brief, b.name, {},
    { orgName: b.name, phone: "9876543210", address: "12 MG Road" });
  trial(`brief ${b.label}: routes to page generate`, () =>
    expectRoute(b.brief, "page", "generate"));
  trial(`brief ${b.label}: sections in order, hero first footer last`, () => {
    const types = draft().blocks.map((x) => x.type);
    assert.equal(types[0], "hero", `${b.label} types=${types}`);
    assert.equal(types[types.length - 1], "footer", `${b.label} types=${types}`);
    // Functional block names count: reviews=testimonials, a location /
    // enquiry / reservation block satisfies the contact section.
    const has = (...ts: string[]) => ts.some((t) => types.includes(t));
    for (const [label, ok] of [
      ["about", has("about")], ["services/menu", has("services")],
      ["gallery", has("gallery")], ["reviews", has("testimonials", "reviews")],
      ["contact/location", has("contact", "location", "enquiry", "form")],
    ] as [string, boolean][])
      assert.ok(ok, `${b.label} missing section ${label}; types=${types}`);
    assert.ok(types.indexOf("about") < types.indexOf("services") &&
      types.indexOf("services") < types.indexOf("gallery"),
      `${b.label} section order wrong: ${types}`);
  });
  trial(`brief ${b.label}: named hero buttons preserved`, () => {
    const labels = (hero(draft()).buttons as { label: string }[]).map((x) => x.label);
    assert.deepEqual(labels, b.buttons,
      `${b.label} expected buttons=${b.buttons} actual=${labels}`);
  });
  trial(`brief ${b.label}: menu/service categories preserved`, () => {
    const svc = draft().blocks.find((x) => x.type === "services")!;
    const cats = ((svc.categories as { name: string }[] | undefined) ?? [])
      .map((c) => c.name);
    for (const want of b.categories)
      assert.ok(cats.some((c) => c.toLowerCase().includes(want.toLowerCase())),
        `${b.label} expected category ${want} actual categories=${cats}`);
    if (b.menuHeadingForbidden)
      assert.ok(!b.menuHeadingForbidden.test(String(svc.heading ?? "")),
        `${b.label} services heading must not say "menu", actual=${svc.heading}`);
  });
  trial(`brief ${b.label}: gallery count + no placeholders`, () => {
    const d = draft();
    const gallery = d.blocks.find((x) => x.type === "gallery")!;
    const count = Number(gallery.requestedCount ??
      (gallery.images as unknown[] | undefined)?.length ?? 0);
    assert.ok(count >= b.gallery[0] && count <= b.gallery[1],
      `${b.label} gallery expected ${b.gallery[0]}-${b.gallery[1]} actual=${count}`);
    assert.ok(!BRACKET.test(JSON.stringify(d.blocks)),
      `${b.label} placeholder leaked: ${JSON.stringify(d.blocks).match(BRACKET)?.[0]}`);
  });
  trial(`brief ${b.label}: regeneration varies, buttons stay`, () => {
    const a = draft(), c = draft();
    assert.notEqual(signature(a), signature(c),
      `${b.label} same brief regenerated identical design`);
    assert.deepEqual(
      (hero(c).buttons as { label: string }[]).map((x) => x.label), b.buttons);
  });
}

/* ============ J. form generation purposes + field sanity ============ */
const FORMS: [string, string][] = [
  ["admission enquiry form for school", "school-admissions"],
  ["appointment form for dental clinic", "clinic-appointment"],
  ["job application form with resume upload", "job-application"],
  ["customer feedback form", "feedback"],
  ["table reservation form for restaurant", "restaurant-reservation"],
  ["free trial form for gym", "gym-trial"],
  ["salon booking form", "salon-booking"],
  ["enquiry form for real estate plots", "realestate-enquiry"],
  ["demo class enquiry form for coaching", "coaching-enquiry"],
  ["event registration form for workshop", "event-registration"],
  ["patient intake form for clinic", "clinic-appointment"],
  ["membership form for gym", "gym-trial"],
  ["contact form for agency", "generic-lead"],
  ["lead form for coaching", "coaching-enquiry"],
];
for (const [prompt, purpose] of FORMS) {
  trial(`form draft: ${prompt}`, () => {
    expectRoute(prompt, "form", "generate");
    const f = generateFormDraft(prompt);
    assert.equal(f.purpose, purpose,
      `prompt=${JSON.stringify(prompt)} expected purpose=${purpose} actual=${f.purpose}`);
    assert.ok(f.fields.length >= 4, `${prompt}: >=4 fields, got ${f.fields.length}`);
    assert.ok(f.fields.some((x) => /phone|mobile/.test(x.key)),
      `${prompt}: a phone field is expected, keys=${f.fields.map((x) => x.key)}`);
    assert.ok(!BRACKET.test(JSON.stringify(f)), `${prompt}: placeholder leak`);
  });
}
trial("form draft: bakery order form asks what to order, not table booking", () => {
  const f = generateFormDraft("order form for bakery");
  assert.ok(f.fields.some((x) => /item|order|product|cake|quantity/.test(x.key)),
    `expected an item/order field, actual purpose=${f.purpose} keys=${f.fields.map((x) => x.key)}`);
});

/* ============ K. workflow / custom-app inference ============ */
const WORKFLOWS: [string, string, string][] = [
  ["when lead created send whatsapp", "lead.created", "send_whatsapp"],
  ["when form submitted send email", "form.submitted", "send_email"],
  ["when deal won create task", "deal.won", "create_task"],
  ["when invoice overdue send email", "invoice.overdue", "send_email"],
  ["when invoice paid send whatsapp", "invoice.paid", "send_whatsapp"],
  ["when ticket created notify team", "case.created", "notify_team"],
];
for (const [prompt, trigger, action] of WORKFLOWS) {
  trial(`workflow inference: ${prompt}`, () => {
    const w = inferWorkflow(prompt);
    assert.equal(w.trigger, trigger,
      `prompt=${JSON.stringify(prompt)} expected trigger=${trigger} actual=${w.trigger}`);
    assert.ok(w.actions.some((a) => a.type === action),
      `prompt=${JSON.stringify(prompt)} expected action=${action} actual=${w.actions.map((a) => a.type)}`);
  });
}
const MODULES: [string, RegExp][] = [
  ["track vehicle service", /vehicle/],
  ["track tenant rent and deposit", /rent|deposit/],
  ["track student fees", /fees/],
  ["track warehouse stock quantity", /quantity|stock/],
  ["track patient treatments", /concern|treatment|patient/],
  ["track employee attendance", /attendance/],
  ["track delivery dispatch", /delivery/],
  ["track office expenses", /amount|category/],
];
for (const [prompt, keyPattern] of MODULES) {
  trial(`custom app fields: ${prompt}`, () => {
    const fields = inferModuleFields(prompt);
    assert.ok(fields.some((f) => keyPattern.test(f.key) || keyPattern.test(f.label.toLowerCase())),
      `prompt=${JSON.stringify(prompt)} expected a field matching ${keyPattern}, actual keys=${fields.map((f) => f.key)}`);
  });
}

/* ============ L. destination registry: every app reachable ============ */
for (const entity of Object.keys(ENTITY_DESTINATIONS) as UrbisEntity[]) {
  trial(`destination registry: ${entity} -> ${ENTITY_DESTINATIONS[entity].app}`, () => {
    expectDestination(entity, `create ${entity}`);
    assert.ok(destinationFor(entity).startsWith("/dashboard/"),
      `${entity} list destination=${destinationFor(entity)}`);
  });
}

/* ============ M. field extraction: amounts, dates, phone, city ============ */
const FIELDS: [string, string, string | number][] = [
  ["create deal Acme 50k", "amount", 50000],
  ["create deal Acme 1.5 lakh", "amount", 150000],
  ["create deal Acme 2 crore", "amount", 20000000],
  ["create invoice Acme ₹1,50,000", "amount", 150000],
  ["create invoice Acme Rs 40000", "amount", 40000],
  ["create quote Acme 75000", "amount", 75000],
  ["create campaign Diwali budget 50000", "amount", 50000],
  ["add task pay rent tomorrow", "date", "2026-12-19"],
  ["add task pay rent in 3 days", "date", "2026-12-21"],
  ["add task pay rent day after tomorrow", "date", "2026-12-20"],
  ["add task submit report on 25 Dec", "date", "2026-12-25"],
  ["add lead Ramesh phone 9876543210", "phone", "9876543210"],
  ["add lead Ramesh +91 98765 43210", "phone", "9876543210"],
  ["add lead Priya email priya@x.com", "email", "priya@x.com"],
  ["add lead Deepa from Coimbatore", "city", "Coimbatore"],
  ["add lead Harini from Trichy", "city", "Trichy"],
  ["create deal Sri Corp 1 lakh stage Proposal", "stage", "Proposal"],
  ["move deal Acme to Negotiation", "stage", "Negotiation"],
  ["create ticket printer issue high priority", "priority", "high"],
  ["add product Cotton Shirt price 999", "amount", 999],
];
for (const [prompt, field, value] of FIELDS) {
  trial(`field extraction: ${prompt} -> ${field}=${value}`, () => {
    const p = parsePrompt(prompt, NOW);
    assert.equal(p.fields[field], value,
      `prompt=${JSON.stringify(prompt)} expected ${field}=${value} actual=${p.fields[field]} fields=${JSON.stringify(p.fields)}`);
  });
}
trial("field extraction: phone number is not also an amount", () => {
  const p = parsePrompt("add lead Ramesh +91 98765 43210", NOW);
  assert.equal(p.fields.amount ?? null, null,
    `phone leaked into amount: fields=${JSON.stringify(p.fields)}`);
});

/* ============ N. priced services in the prompt are honoured ============ */
const PRICED: [string, string, [string, number][]][] = [
  ["hair salon page, haircut 300, facial 999, beard trim 199", "Style Hub",
    [["haircut", 300], ["facial", 999], ["beard trim", 199]]],
  ["salon website with haircut at ₹450 and facial at Rs 1,299", "Style Hub",
    [["haircut", 450], ["facial", 1299]]],
  ["dental clinic website, cleaning 999, root canal 4999", "Sri Dental",
    [["cleaning", 999], ["root canal", 4999]]],
  ["coffee shop website, espresso 99, cappuccino 149", "Bean Story",
    [["espresso", 99], ["cappuccino", 149]]],
  ["gym website, monthly plan 999, personal training 4999", "FitZone",
    [["monthly", 999], ["personal training", 4999]]],
];
for (const [prompt, name, items] of PRICED) {
  trial(`priced services honoured: ${prompt}`, () => {
    const d = generatePageDraft(prompt, name);
    const svc = d.blocks.find((b) => b.type === "services")!;
    const got = (svc.items as { name: string; price: number }[])
      .map((i) => [i.name.toLowerCase(), i.price] as [string, number]);
    for (const [wantName, wantPrice] of items)
      assert.ok(got.some(([n, p]) => n.includes(wantName) && p === wantPrice),
        `prompt=${JSON.stringify(prompt)} expected item ${wantName}@${wantPrice} actual=${JSON.stringify(got)}`);
  });
}

test(`trial harness case count >= 500 (actual ${CASES})`, () =>
  assert.ok(CASES >= 500, `only ${CASES} cases generated`));
