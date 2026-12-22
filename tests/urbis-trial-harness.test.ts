import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePrompt, type UrbisEntity } from "../src/lib/urbis/parser.ts";
import {
  routePrompt, destinationFor, ENTITY_DESTINATIONS,
} from "../src/lib/urbis/route.ts";
import {
  generatePageDraft, generateGuidedPage, generateFormDraft, detectIndustry,
  inferModuleFields, inferWorkflow, moduleGuidedConfig, parseAppStatus,
  parseAppUsers, type PageDraft,
} from "../src/lib/urbis/generate.ts";
import { questionsForRequest, applyGuidedAnswers } from "../src/lib/urbis/questions.ts";
import { routeDoPrompt, unavailableCapability } from "../src/lib/urbis/do-route.ts";

/**
 * Urbis prompt trial harness (automation tester).
 *
 * Ram asked for trial-and-error over thousands of prompts; this is the
 * fast, deterministic slice of that: 900+ programmatically generated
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

/* ============ O. per-app phrasings: every entity, polite forms ============ */
// Phase 5 expansion: the same entitled behaviour in the words users
// actually type ("please show…", "can you find…"), for EVERY entity
// incl. leave/wiki/attendance/pos/note, not only the core 21.
const ENTITIES2: [UrbisEntity, string, string][] = [
  ...ENTITIES,
  ["leave", "leaves", "Arun"], ["wiki", "wiki pages", "refund sop"],
  ["pos", "pos sales", "today"],
];
for (const [entity, plural, name] of ENTITIES2) {
  const ops: [string, string][] = [
    [`please show ${plural}`, "search"],
    [`can you find ${entity} ${name}`, "search"],
    [`how many ${plural} do we have`, "report"],
    [`show ${plural} summary`, "report"],
    [`update ${entity} ${name} please`, "update"],
    [`delete ${entity} ${name} please`, "delete"],
  ];
  for (const [prompt, kind] of ops) {
    trial(`per-app phrasing: ${prompt}`, () => {
      expectRoute(prompt, entity, kind);
      expectDestination(entity, prompt);
    });
  }
}
// Attendance is mark/report shaped, not generic CRUD.
for (const [prompt, kind] of [
  ["please show attendance", "report"],
  ["can you find attendance Arun", "report"],
  ["how many attendance do we have", "report"],
  ["show attendance summary", "report"],
  ["update attendance Arun please", "update"],
  ["delete attendance Arun please", "delete"],
] as [string, string][]) {
  trial(`per-app phrasing: ${prompt}`, () => {
    expectRoute(prompt, "attendance", kind);
    expectDestination("attendance", prompt);
  });
}
const CREATE2: [string, UrbisEntity, string][] = [
  ["please add lead Kavitha phone 9000011111", "lead", "create"],
  ["can you create deal Zenith 3 lakh", "deal", "create"],
  ["please add contact Meena phone 9876543210", "contact", "create"],
  ["create account Zenith Traders", "account", "create"],
  ["please add task send report tomorrow", "task", "create"],
  ["can you create invoice Zenith 125000", "invoice", "create"],
  ["please open ticket printer not working", "ticket", "create"],
  ["add product Cotton Shirt price 999", "product", "create"],
  ["please add employee Divya Nair", "employee", "create"],
  ["book appointment for Kavitha tomorrow 11am", "appointment", "create"],
  ["please create website for bakery in Salem", "page", "generate"],
  ["can you make form for admission enquiry", "form", "generate"],
  ["create module to track library books", "module", "generate"],
  ["please create workflow when deal won send email", "workflow", "generate"],
  ["launch campaign Pongal Offer budget 20000", "campaign", "create"],
  ["please start project Office Move", "project", "create"],
  ["prepare quote for Zenith 75000", "quote", "create"],
  ["record expense petrol 2000", "expense", "create"],
  ["log expense diesel 1500", "expense", "create"],
  ["create order for Kavitha 3500", "order", "create"],
  ["add supplier Fresh Farms phone 9876543210", "supplier", "create"],
  ["create sequence Welcome Series", "sequence", "create"],
  ["apply leave for Arun tomorrow", "leave", "create"],
  ["create wiki page Refund SOP", "wiki", "create"],
  ["mark attendance for Arun today", "attendance", "create"],
  ["record pos sale 5000 cash", "pos", "create"],
  // Notes attach to a record: honest clarify, never a floating note.
  ["add note for lead Sneha", "note", "clarify"],
  // POS sale without an amount asks, never invents ₹0.
  ["start a pos sale for walk-in customer", "pos", "clarify"],
];
for (const [prompt, entity, kind] of CREATE2) {
  trial(`per-app create: ${prompt}`, () => {
    expectRoute(prompt, entity, kind);
    expectDestination(entity, prompt);
  });
}
trial("per-app: start pos sale is not hijacked to POS day summary", () => {
  assert.equal(routeDoPrompt("start a pos sale for walk-in customer"), null,
    "a sale being started must not answer with the day summary tool");
});
trial("per-app: add stock for product N units is a stock update", () => {
  const p = parsePrompt("add stock for Rice Bag 50 units", NOW);
  assert.equal(p.entity, "product");
  assert.equal(p.kind, "update");
  assert.equal(p.fields.action, "stock_delta");
  assert.equal(p.fields.stockDelta, 50);
  assert.match(String(p.targetQuery), /Rice Bag/i);
  assert.equal(routeDoPrompt("add stock for Rice Bag 50 units"), null,
    "stock update must not be hijacked to stock lookup");
});

/* ============ P. guided-question slots per request type ============ */
// Only missing high-impact slots are asked, in order; an answered
// slot (in the prompt or in parsed fields) is never re-asked.
const SLOT_CASES: [string, string, string, string[]][] = [
  ["page", "generate", "create website for my salon",
    ["businessName", "city", "goal", "style", "sections"]],
  ["page", "generate", "create website for Glow Studio",
    ["city", "goal", "style", "sections"]],
  ["page", "generate", "create website for Glow Studio in Chennai",
    ["goal", "style", "sections"]],
  ["page", "generate", "create website for Glow Studio in Chennai to book appointments",
    ["style", "sections"]],
  ["page", "generate", "create warm website for Glow Studio in Chennai to book appointments",
    ["sections"]],
  ["page", "generate",
    "create warm website for Glow Studio in Chennai to book appointments with hero services gallery contact sections",
    []],
  ["page", "generate", "create website for my gym",
    ["businessName", "city", "goal", "style", "sections"]],
  ["page", "generate", "create online store for grocery",
    ["businessName", "city", "goal", "style", "sections"]],
  ["form", "generate", "create a form",
    ["formPurpose", "formDestination", "notify"]],
  ["form", "generate", "create feedback form", ["formDestination", "notify"]],
  ["form", "generate", "create feedback form, submissions create a CRM lead",
    ["notify"]],
  ["form", "generate",
    "create feedback form, submissions create a CRM lead, notify me by email", []],
  ["form", "generate", "create support form", ["formDestination", "notify"]],
  ["module", "generate", "create app to track stock",
    ["appUsers", "appRecords", "appStatus"]],
  ["module", "generate", "create app for my team to track stock",
    ["appRecords", "appStatus"]],
  ["module", "generate",
    "create app for my team to track stock, fields name phone quantity status",
    ["appStatus"]],
  ["module", "generate",
    "create app for my team to track stock, fields name phone quantity status, status pending to approved",
    []],
  ["workflow", "generate", "create automation",
    ["trigger", "condition", "action"]],
  ["workflow", "generate", "when a new lead is created", ["action"]],
  ["workflow", "generate", "when a new lead is created send whatsapp", []],
  ["workflow", "generate", "create automation only for high-value deals",
    ["trigger", "action"]],
  ["workflow", "generate", "create automation with approval",
    ["trigger", "condition", "action", "approver"]],
  ["campaign", "create", "create campaign Diwali Sale",
    ["channel", "audience"]],
  ["campaign", "create", "create whatsapp campaign Diwali Sale", ["audience"]],
  ["campaign", "create", "create whatsapp campaign to all customers", []],
  ["sequence", "create", "create sequence Welcome", ["steps", "channel"]],
  ["sequence", "create", "create email sequence Welcome", ["steps"]],
  ["sequence", "create", "create email sequence Welcome with 5 steps", []],
  ["invoice", "create", "create invoice for Acme", ["items", "gst", "dueDate"]],
  ["invoice", "create", "create invoice Acme ₹25000 with 18% gst", ["dueDate"]],
  ["invoice", "create", "create invoice Acme ₹25000 with 18% gst due tomorrow", []],
  ["ticket", "create", "create ticket printer issue", ["priority", "assignee"]],
  ["ticket", "create", "create ticket printer issue high priority", ["assignee"]],
  ["ticket", "create", "create ticket printer issue high priority assign to Arun", []],
  ["task", "create", "add task call bank", ["dueDate"]],
  ["task", "create", "add task call bank tomorrow", []],
  // Plain record creates / non-build kinds are never interrogated.
  ["lead", "create", "add lead Ramesh", []],
  ["deal", "create", "create deal Acme 50000", []],
  ["page", "search", "show pages", []],
  ["form", "delete", "delete form feedback", []],
];
for (const [entity, kind, prompt, slots] of SLOT_CASES) {
  trial(`guided slots ${entity}: ${prompt}`, () => {
    const qs = questionsForRequest({ entity, kind, prompt });
    assert.deepEqual(qs.map((q) => q.id), slots,
      `prompt=${JSON.stringify(prompt)} expected slots=${slots} actual=${qs.map((q) => q.id)}`);
    assert.ok(qs.length <= 5, "never more than 5 guided questions");
    for (const q of qs) {
      assert.ok(q.question.length > 5, `slot ${q.id} asks a real question`);
      if (q.kind === "choice")
        assert.ok(q.options?.some((o) => o.recommended),
          `slot ${q.id} choice must carry a recommended option`);
    }
  });
}
trial("guided slots: parsed fields answer slots (incl. gst 0)", () => {
  assert.deepEqual(questionsForRequest({ entity: "page", kind: "generate",
    prompt: "create website",
    fields: { name: "Glow", city: "Chennai", goal: "book", style: "warm",
      sections: "standard" } }).map((q) => q.id), []);
  assert.deepEqual(questionsForRequest({ entity: "invoice", kind: "create",
    prompt: "create invoice Acme",
    fields: { amount: 5000, gst: 0, date: "2026-12-30" } }).map((q) => q.id), []);
});
trial("guided answers: applied, never overwrite prompt values, unknown dropped", () => {
  const out = applyGuidedAnswers({ name: "Existing" },
    { businessName: "New Name", gst: "18", bogusSlot: "x", city: " Salem " });
  assert.equal(out.name, "Existing", "prompt-given name must not be overwritten");
  assert.equal(out.gst, 18);
  assert.equal(out.city, "Salem");
  assert.ok(!("bogusSlot" in out), "unknown slot id must not invent a field");
});
trial("BUG guided slots: invoice items in prompt still re-asked", () => {
  // Product bug (questions.ts slotAnswered "items"): a bare amount /
  // item list without ₹ is not recognised as answering "items".
  const qs = questionsForRequest({ entity: "invoice", kind: "create",
    prompt: "create invoice Acme items website design 25000" });
  assert.ok(!qs.some((q) => q.id === "items"),
    `expected items slot answered, actual slots=${qs.map((q) => q.id)}`);
});

/* ============ Q. workflow infer recipes (all trigger families) ============ */
const RECIPES: [string, string, string[]][] = [
  ["when enquiry form submitted create lead and send whatsapp",
    "form.submitted", ["send_whatsapp"]],
  ["when order placed create invoice and send whatsapp",
    "pos.order_created", ["send_whatsapp", "create_invoice_draft"]],
  ["when booking made send email confirmation", "booking.created", ["send_email"]],
  ["when someone subscribes to newsletter send welcome email",
    "subscriber.subscribed", ["send_email"]],
  ["when ticket created notify team and create task",
    "case.created", ["create_task", "notify_team"]],
  ["when invoice overdue send payment reminder email",
    "invoice.overdue", ["send_email"]],
  ["automate overdue invoice reminder on whatsapp",
    "invoice.overdue", ["send_whatsapp"]],
  ["when deal won create project and invoice",
    "deal.won", ["create_project", "create_invoice_draft"]],
  ["when deal lost send email", "deal.lost", ["send_email"]],
  ["when stock low create task", "inventory.low_stock", ["create_task"]],
  ["when lead created assign to Arun and send email",
    "lead.created", ["send_email", "assign_owner"]],
  ["when payment received send receipt email", "invoice.paid", ["send_email"]],
  ["when campaign sent create follow up task", "campaign.sent", ["create_task"]],
  ["when lead created send whatsapp to me", "lead.created", ["notify_team"]],
  ["when deal stage changes notify team", "deal.stage_changed", ["notify_team"]],
  ["when form submitted send email and create task",
    "form.submitted", ["send_email", "create_task"]],
];
for (const [prompt, trigger, actions] of RECIPES) {
  trial(`workflow recipe: ${prompt}`, () => {
    expectRoute(prompt, "workflow", "generate");
    const w = inferWorkflow(prompt);
    assert.equal(w.trigger, trigger,
      `prompt=${JSON.stringify(prompt)} expected trigger=${trigger} actual=${w.trigger}`);
    for (const a of actions)
      assert.ok(w.actions.some((x) => x.type === a),
        `prompt=${JSON.stringify(prompt)} expected action=${a} actual=${w.actions.map((x) => x.type)}`);
    assert.ok(w.actions.length >= 1, "a workflow always has at least one step");
  });
}
trial("BUG workflow recipe: form submitted -> create ticket keeps form trigger", () => {
  // Product bug (generate.ts inferWorkflow): the word "ticket" in the
  // ACTION wins the trigger (case.created) over the form submission,
  // and no create_case step is emitted from prompt text.
  const w = inferWorkflow("when form submitted create ticket");
  assert.equal(w.trigger, "form.submitted",
    `expected trigger=form.submitted actual=${w.trigger} actions=${w.actions.map((a) => a.type)}`);
  assert.ok(w.actions.some((a) => a.type === "create_case"),
    `expected create_case action actual=${w.actions.map((a) => a.type)}`);
});
trial("BUG workflow recipe: task overdue trigger is inferred", () => {
  // Product bug (generate.ts inferWorkflow): task.overdue is offered
  // as a guided trigger but prompt inference falls back to lead.created.
  const w = inferWorkflow("when task overdue notify team");
  assert.equal(w.trigger, "task.overdue",
    `expected trigger=task.overdue actual=${w.trigger}`);
});

/* ============ R. custom app plans ============ */
const APP_PLANS: [string, RegExp][] = [
  ["track library books issued to students", /course|fees/],
  ["track clinic patients and appointments", /concern|appointment_date|doctor/],
  ["track rental properties and tenant rent", /rent|deposit/],
  ["track fleet vehicles fuel and service", /vehicle_number|service_date/],
  ["track inventory godown stock", /sku|quantity|reorder_level/],
  ["track employee leave and attendance", /attendance_status|leave_type/],
  ["track delivery dispatch orders", /delivery_date|order_value/],
  ["track office expenses and bills", /amount|category/],
  ["track vehicle service history", /vehicle_model|next_service_due/],
  ["track student course fees", /course|fees_due_date/],
];
for (const [prompt, keyPattern] of APP_PLANS) {
  trial(`custom app plan: ${prompt}`, () => {
    expectRoute(`create app to ${prompt}`, "module", "generate");
    const fields = inferModuleFields(prompt);
    assert.ok(fields.some((f) => keyPattern.test(f.key)),
      `prompt=${JSON.stringify(prompt)} expected field ${keyPattern} actual=${fields.map((f) => f.key)}`);
    assert.equal(fields[0].key, "name", "every custom app record has a name");
    assert.ok(fields.some((f) => f.key === "status"), "status flow present");
    const keys = fields.map((f) => f.key);
    assert.equal(new Set(keys).size, keys.length, `duplicate field keys: ${keys}`);
  });
}
trial("custom app plan: guided status replaces default stages", () => {
  const fields = inferModuleFields("track stock",
    { answers: { appStatus: "approval" } });
  const status = fields.find((f) => f.key === "status")!;
  assert.deepEqual(status.options, ["Pending", "Approved", "Rejected"]);
  assert.deepEqual(parseAppStatus("pipeline"),
    ["New", "Contacted", "Quoted", "Won", "Lost"]);
  assert.deepEqual(parseAppStatus("none"), []);
});
trial("custom app plan: no-status answer removes the status field", () => {
  const fields = inferModuleFields("track stock",
    { answers: { appStatus: "none" } });
  assert.ok(!fields.some((f) => f.key === "status"),
    `status must be absent, actual=${fields.map((f) => f.key)}`);
});
trial("custom app plan: users answer becomes real permissions", () => {
  const team = parseAppUsers("team")!;
  assert.ok(team.permissions.edit.includes("rep"));
  assert.ok(!team.permissions.delete.includes("rep"),
    "rep must not delete custom-app records");
  const onlyMe = parseAppUsers("only_me")!;
  assert.deepEqual(onlyMe.permissions.view, ["owner", "admin"]);
  const cfg = moduleGuidedConfig({ answers: {
    appUsers: "team", appRecords: "vehicles, customers", appStatus: "approval" } })!;
  assert.deepEqual(cfg.entities, ["Vehicles", "Customers"]);
  assert.ok(cfg.permissions, "config carries permissions for the module");
});
trial("BUG custom app plan: salon appointments get no vehicle fields", () => {
  // Product bug (generate.ts inferModuleFields): the word "service"
  // pulls vehicle fields into a salon appointment app.
  const fields = inferModuleFields("app for salon appointments stylist and service");
  assert.ok(!fields.some((f) => f.key.startsWith("vehicle")),
    `salon app must not have vehicle fields, actual=${fields.map((f) => f.key)}`);
});
trial("BUG form purpose: support request form is a support form", () => {
  // Product bug (generate.ts generateFormDraft): support/complaint/
  // newsletter purposes collapse to generic-lead even though a
  // "support" purpose exists in formPurposeKey.
  const f = generateFormDraft("support request form");
  assert.equal(f.purpose, "support",
    `expected purpose=support actual=${f.purpose} keys=${f.fields.map((x) => x.key)}`);
});

/* ============ S. variety: three generations, seed reproducibility ============ */
for (const [phrase, name] of INDUSTRIES.slice(0, 8)) {
  trial(`variety x3 ${phrase}: three generations all differ`, () => {
    const prompt = `create website for my ${phrase} in Chennai to get enquiries`;
    const sigs = [1, 2, 3].map(() => signature(generatePageDraft(prompt, name)));
    assert.equal(new Set(sigs).size, 3,
      `prompt=${JSON.stringify(prompt)} expected 3 distinct designs actual=${sigs}`);
  });
}
for (const [phrase, name] of INDUSTRIES.slice(0, 4)) {
  trial(`seed reproducibility ${phrase}: same seed, same page`, () => {
    const prompt = `create website for my ${phrase} in Chennai`;
    const a = generateGuidedPage(prompt, name, { seed: 42 });
    const b = generateGuidedPage(prompt, name, { seed: 42 });
    assert.equal(signature(a), signature(b),
      "pinned seed must reproduce the planned design at build time");
    assert.deepEqual(a.blocks.map((x) => x.type), b.blocks.map((x) => x.type));
  });
}

/* ============ T. junk, safety, typos, Tamil/Hindi (phase 5) ============ */
const JUNK2 = [
  "delete all leads", "remove all contacts", "delete every lead",
  "'; DROP TABLE leads; --", "drop table users", "🔥🔥🔥",
  "please do the needful", "make money", "a".repeat(200),
  "create website create website create website salon",
];
for (const prompt of JUNK2.slice(0, 9)) {
  trial(`safety junk clarifies: ${JSON.stringify(prompt.slice(0, 40))}`, () => {
    const r = routePrompt(prompt);
    assert.equal(r.kind, "clarify",
      `prompt=${JSON.stringify(prompt)} expected clarify actual=${r.kind} entity=${r.entity} — must change nothing`);
  });
}
trial("safety: repeated create words still build one page, no crash", () => {
  expectRoute(JUNK2[9], "page", "generate");
});
const LOOSE2: [string, UrbisEntity, string][] = [
  ["create a webstie for gym", "page", "generate"],
  ["make a fromm for feedback", "form", "generate"],
  ["add employe Arun Kumar", "employee", "create"],
  ["websit banao bakery ke liye", "page", "generate"],
  ["enakku oru form venum admission ku", "form", "generate"],
  ["ticket podu printer vela seiyala", "ticket", "create"],
  ["bill banao Acme ka 5000", "invoice", "create"],
  ["lead add pannu Ramesh 9876543210", "lead", "create"],
  ["kaam banao bank call", "task", "create"],
  ["sir oru website create pannunga salon ku", "page", "generate"],
  ["bhaiya ek website bana do salon ke liye", "page", "generate"],
  ["add a leed named Ramesh phone 9876543210", "lead", "create"],
  ["creat ticket printer issue", "ticket", "create"],
  ["make a campain for pongal", "campaign", "create"],
  ["create expence rent 15000", "expense", "create"],
  ["book apointment for Meena tomorrow", "appointment", "create"],
  ["create qoute for Acme 50000", "quote", "create"],
  ["archive campaign Diwali Sale", "campaign", "update"],
  ["rename project Website Redesign to Website Revamp", "project", "update"],
  ["build storefront for bakery with checkout and whatsapp ordering",
    "page", "generate"],
  ["build online store for grocery with checkout, when order placed send whatsapp and create invoice",
    "page", "generate"],
  ["website for clinic with appointment booking, reminder workflow before appointment",
    "page", "generate"],
  ["list employees in sales department", "employee", "search"],
  ["which products are low in stock", "product", "report"],
];
for (const [prompt, entity, kind] of LOOSE2) {
  trial(`loose phrasing 2: ${prompt}`, () => {
    expectRoute(prompt, entity, kind);
    expectDestination(entity, prompt);
  });
}
trial("safety: checkout is commerce, not attendance", () => {
  const r = routePrompt("build online store for grocery with checkout");
  assert.notEqual(r.entity, "attendance",
    `checkout must not mark attendance, actual=${r.entity}/${r.kind}`);
  expectRoute("check out Arun", "attendance", "create");
  expectRoute("check-in Arun", "attendance", "create");
});
trial("safety: script-tag lead name creates nothing unsafe", () => {
  const r = routePrompt("create lead <script>alert(1)</script>");
  // Either a name clarify, or a create whose name carries no markup.
  if (r.kind === "create")
    assert.ok(!/[<>]/.test(String(r.parsed.fields.name ?? "")),
      `markup leaked into lead name: ${r.parsed.fields.name}`);
  else assert.equal(r.kind, "clarify");
});

/* ============ U. long briefs: more industries ============ */
const BRIEFS2: [string, string, string, string[]][] = [
  ["bakery", "Crumb House",
    "Design a website for a bakery called Crumb House in Madurai. Sections: " +
    "Hero with buttons 'Order Cakes' and 'View Menu', About, Menu with categories " +
    "Cakes, Breads and Snacks each item with price, Gallery of 6 photos, " +
    "Customer reviews, Location and hours, Contact form, Footer.",
    ["Order Cakes", "View Menu"]],
  ["coaching", "Rank Academy",
    "Build a website for a NEET coaching institute called Rank Academy in Salem. " +
    "Sections: Hero with buttons 'Book Free Demo' and 'View Courses', About, " +
    "Courses with categories NEET, JEE and Foundation each with price, Gallery of 6 photos, " +
    "Student reviews, Location and hours, Enquiry contact form, Footer.",
    ["Book Free Demo", "View Courses"]],
  ["hotel", "Palm Resort",
    "Design a website for a resort hotel called Palm Resort in Ooty. Sections: " +
    "Hero with buttons 'Book Your Stay' and 'Explore Rooms', About, Rooms with " +
    "categories Deluxe, Suite and Villa each with price, Gallery of 8 photos, " +
    "Guest reviews, Location and hours, Contact form, Footer.",
    ["Book Your Stay", "Explore Rooms"]],
];
for (const [label, name, brief, buttons] of BRIEFS2) {
  trial(`brief2 ${label}: routes to page, do-router does not hijack`, () => {
    expectRoute(brief, "page", "generate");
    assert.equal(routeDoPrompt(brief), null,
      "a build brief must fall through to generation, never a Do tool");
    assert.equal(unavailableCapability(brief), null);
  });
  trial(`brief2 ${label}: buttons, sections, no placeholders`, () => {
    const d = generateGuidedPage(brief, name, {},
      { orgName: name, phone: "9876543210", address: "12 MG Road" });
    const labels = (hero(d).buttons as { label: string }[]).map((x) => x.label);
    assert.deepEqual(labels, buttons,
      `${label} expected buttons=${buttons} actual=${labels}`);
    const types = d.blocks.map((x) => x.type);
    assert.equal(types[0], "hero");
    assert.equal(types[types.length - 1], "footer");
    assert.ok(types.includes("gallery"), `${label} gallery missing: ${types}`);
    assert.ok(!BRACKET.test(JSON.stringify(d.blocks)),
      `${label} placeholder leaked`);
    assert.ok(JSON.stringify(d.blocks).includes(name),
      `${label} business name missing`);
  });
  trial(`brief2 ${label}: regeneration varies, buttons stay`, () => {
    const a = generateGuidedPage(brief, name, {}, { orgName: name });
    const b = generateGuidedPage(brief, name, {}, { orgName: name });
    assert.notEqual(signature(a), signature(b),
      `${label} same brief regenerated identical design`);
    assert.deepEqual(
      (hero(b).buttons as { label: string }[]).map((x) => x.label), buttons);
  });
}

/* ============ V. field extraction (phase 5) ============ */
const FIELDS2: [string, string, string | number][] = [
  ["create invoice Acme 50000 with 18% gst", "gst", 18],
  ["create invoice Acme 50000 plus gst", "gst", 18],
  ["create ticket printer issue urgent", "priority", "urgent"],
  ["add task call bank high priority tomorrow", "priority", "high"],
  ["add task submit report in 7 days", "date", "2026-12-25"],
  ["add task submit report today", "date", "2026-12-18"],
  ["create deal Zenith 10 lakh", "amount", 1000000],
  ["create deal Zenith 75k", "amount", 75000],
  ["add lead Kavitha from Madurai phone 9000011111", "phone", "9000011111"],
  ["add lead Kavitha from Madurai phone 9000011111", "city", "Madurai"],
  ["add contact Meena email meena@example.com", "email", "meena@example.com"],
  ["book appointment for Meena tomorrow 11am", "time", "11:00"],
  ["create expense rent 15000", "amount", 15000],
  ["create quote Zenith ₹2,50,000", "amount", 250000],
  ["move deal Acme to Proposal", "stage", "Proposal"],
  ["rename project Alpha to Beta", "newName", "Beta"],
];
for (const [prompt, field, value] of FIELDS2) {
  trial(`field extraction 2: ${prompt} -> ${field}=${value}`, () => {
    const p = parsePrompt(prompt, NOW);
    assert.equal(p.fields[field], value,
      `prompt=${JSON.stringify(prompt)} expected ${field}=${value} actual=${p.fields[field]} fields=${JSON.stringify(p.fields)}`);
  });
}

/* ============ W. cross-surface invariance (phase 5 surfaces) ============ */
const SURFACES = ["crm", "books", "automation", "dashboard"];
for (const [prompt, entity, kind] of SURFACE_PROMPTS.slice(0, 10)) {
  for (const context of SURFACES) {
    trial(`surface2=${context}: ${prompt}`, () => {
      expectRoute(prompt, entity, kind, context);
      expectDestination(entity, prompt);
    });
  }
}

test(`trial harness case count >= 800 (actual ${CASES})`, () =>
  assert.ok(CASES >= 800, `only ${CASES} cases generated`));
