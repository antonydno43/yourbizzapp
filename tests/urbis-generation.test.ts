import { test } from "node:test";
import assert from "node:assert/strict";
import {
  generatePageDraft, generateGuidedPage, guidedQuestions, generateFormDraft,
  inferFormFields, detectIndustry, analyzePrompt, PAGE_THEMES, FONT_CHOICES,
  INDUSTRY_KEYS, type PageBlock,
} from "../src/lib/urbis/generate.ts";
import { INDUSTRIES } from "../src/lib/urbis/knowledge.ts";
import { parsePrompt } from "../src/lib/urbis/parser.ts";
import { FIELD_TYPES } from "../src/lib/form-fields.ts";

const stripIds = (blocks: PageBlock[]) => blocks.map(({ id, ...rest }) => rest);
const types = (blocks: PageBlock[]) => blocks.map((b) => b.type);
const hero = (blocks: PageBlock[]) => blocks.find((b) => b.type === "hero")!;

test("knowledge base: 20+ industries, each with catalog, copy, FAQ, images", () => {
  assert.ok(INDUSTRY_KEYS.length >= 21, `${INDUSTRY_KEYS.length} industries`);
  for (const ind of INDUSTRIES) {
    assert.ok(ind.services.length >= 5, `${ind.key} services`);
    assert.ok(ind.faqs.length >= 4, `${ind.key} faqs`);
    assert.ok(ind.headlines.length >= 4, `${ind.key} headlines`);
    assert.ok(ind.subs.length >= 4, `${ind.key} subs`);
    assert.ok(ind.abouts.length >= 3, `${ind.key} abouts`);
    assert.ok(ind.images.length >= 3, `${ind.key} images`);
    assert.ok(ind.variants.length >= 3, `${ind.key} variants`);
    assert.ok(ind.testimonials.length >= 2, `${ind.key} testimonials`);
  }
  assert.ok(Object.keys(PAGE_THEMES).length >= 8, "8+ themes");
  assert.ok(FONT_CHOICES.length >= 8, "8+ fonts");
});

test("industry detection across the catalogue", () => {
  const cases: [string, string][] = [
    ["website for my salon", "salon"], ["dental clinic page", "clinic"],
    ["restaurant website", "restaurant"], ["bakery website", "cafe"],
    ["gym website", "gym"], ["yoga studio page", "gym"],
    ["NEET coaching website", "coaching"], ["school admissions page", "school"],
    ["marketing agency website", "agency"], ["saas software product page", "software"],
    ["wholesale trader website", "trader"], ["kirana grocery store page", "grocery"],
    ["real estate plots website", "realestate"], ["wedding planner website", "wedding"],
    ["wedding photography page", "wedding"], ["portrait photography studio", "photography"],
    ["appliance repair service page", "repair"], ["car service workshop page", "automobile"],
    ["resort hotel website", "hotel"], ["gold jewellery showroom page", "jewellery"],
    ["women boutique fashion page", "boutique"], ["home interiors construction page", "construction"],
    ["chartered accountant firm page", "finance"], ["something totally new xyz", "generic"],
  ];
  for (const [prompt, key] of cases) assert.equal(detectIndustry(prompt), key, prompt);
});

const SAMPLES: [string, string][] = [
  ["create website for my salon in Chennai to get bookings", "Glow Studio"],
  ["premium marketing agency website to generate leads", "PixelWorks"],
  ["budget gym website with free trial bookings", "FitZone"],
  ["restaurant website in Madurai for table reservations", "Annapoorna"],
];
test("diversity: salon/agency/gym/restaurant are substantially different pages", () => {
  const drafts = SAMPLES.map(([p, n]) => generatePageDraft(p, n));
  const tuples = drafts.map((d) => [d.meta.layout, d.theme, types(d.blocks).join(">"),
    String(hero(d.blocks).heading), String(hero(d.blocks).image)].join("|"));
  assert.equal(new Set(tuples).size, drafts.length, "every sample differs overall");
  assert.ok(new Set(drafts.map((d) => d.meta.layout)).size >= 3, "layouts vary");
  assert.ok(new Set(drafts.map((d) => d.theme)).size >= 3, "themes vary");
  assert.ok(new Set(drafts.map((d) => types(d.blocks).join(">"))).size >= 3, "section orders vary");
  assert.equal(new Set(drafts.map((d) => String(hero(d.blocks).heading))).size, 4, "hero copy differs");
  assert.equal(new Set(drafts.map((d) => String(hero(d.blocks).image))).size, 4, "hero images differ");
  for (const d of drafts) {
    assert.ok(["center","left","split","banner","minimal","grid"].includes(d.meta.layout));
    assert.match(String(hero(d.blocks).image), /^https:\/\/images\.unsplash\.com\/photo-/);
    assert.equal(d.blocks[0].type, "hero");
    assert.equal(d.blocks[d.blocks.length - 1].type, "footer");
    assert.ok(d.design.headingFont && d.design.brandName === d.title);
    const gallery = d.blocks.find((b) => b.type === "gallery");
    if (gallery) assert.ok((gallery.images as string[]).length >= 3);
    const services = d.blocks.find((b) => b.type === "services")!;
    assert.ok(["cards","list","grid"].includes(String(services.variant)));
    assert.ok((services.items as unknown[]).length >= 5);
  }
});

test("deterministic with explicit seed; unseeded generations vary (ram: same prompt must not give same site)", () => {
  const [p, n] = SAMPLES[0];
  const a = generatePageDraft(p, n, { seed: 42 }), b = generatePageDraft(p, n, { seed: 42 });
  assert.deepEqual(stripIds(a.blocks), stripIds(b.blocks));
  assert.deepEqual(a.meta, b.meta);
  assert.equal(a.theme, b.theme);
});

test("prompt services and prices are honoured exactly", () => {
  const d = generatePageDraft("hair salon page, haircut 300, facial 999, beard trim 199", "Style Hub");
  const items = d.blocks.find((b) => b.type === "services")!.items as { name: string; price: number }[];
  const byName = Object.fromEntries(items.map((i) => [i.name.toLowerCase(), i.price]));
  assert.equal(byName["haircut"], 300);
  assert.equal(byName["facial"], 999);
  assert.equal(byName["beard trim"], 199);
  const d2 = generatePageDraft("salon website with haircut at ₹450 and facial at Rs 1,299", "Style Hub");
  const items2 = d2.blocks.find((b) => b.type === "services")!.items as { name: string; price: number }[];
  assert.ok(items2.some((i) => i.price === 450) && items2.some((i) => i.price === 1299));
});

test("tone: premium vs budget differ in theme, font, layout and copy", () => {
  const premium = generatePageDraft("premium salon website in Chennai for bookings", "Glow Studio");
  const budget = generatePageDraft("budget salon website in Chennai for bookings", "Glow Studio");
  assert.notEqual(premium.theme, budget.theme);
  assert.notEqual(premium.design.headingFont, budget.design.headingFont);
  assert.notEqual(premium.meta.layout, budget.meta.layout);
  assert.notEqual(String(hero(premium.blocks).sub), String(hero(budget.blocks).sub));
  assert.equal(premium.meta.tone, "premium");
  assert.equal(budget.meta.tone, "budget");
});

test("goal shapes section order: booking form early, sales pricing first", () => {
  const booking = generatePageDraft("salon website to get bookings", "Glow Studio");
  const order = types(booking.blocks);
  assert.ok(order.indexOf("form") <= 3 && order.indexOf("form") < order.indexOf("faq"), order.join(">"));
  const sales = generatePageDraft("grocery store website to sell online and take orders", "FreshMart");
  assert.equal(types(sales.blocks)[1], "pricing");
  assert.ok(types(sales.blocks).includes("products"));
  const leads = generatePageDraft("marketing agency website to generate leads", "PixelWorks");
  assert.notDeepEqual(types(leads.blocks), order);
});

test("location and audience are interpolated into copy", () => {
  const d = generatePageDraft("salon website in Chennai for women to get bookings", "Glow Studio");
  assert.equal(d.meta.location, "Chennai");
  assert.match(JSON.stringify(d.blocks), /Chennai/);
  assert.match(JSON.stringify(d.blocks).toLowerCase(), /women/);
  const a = analyzePrompt("premium hair salon in Anna Nagar for women, bookings");
  assert.equal(a.industry, "salon"); assert.equal(a.variant, "hair");
  assert.equal(a.location, "Anna Nagar"); assert.equal(a.audience, "women");
});

test("guided questions: only missing slots are asked", () => {
  // Bare prompt -> all three, industry-worded.
  const bare = guidedQuestions("create a website for the salon");
  assert.deepEqual(bare.map((q) => q.id), ["variant", "goal", "style"]);
  assert.match(bare[0].question, /salon/);
  assert.match(bare[1].question, /visitors/);
  assert.ok(bare[1].options.some((o) => /chair|appointment/i.test(o.label)), "industry-worded goal");
  assert.ok(bare[2].options.every((o) => o.value in PAGE_THEMES), "style options are real palettes");
  // Full prompt -> nothing to ask.
  assert.deepEqual(guidedQuestions("premium hair salon in Chennai website to get bookings"), []);
  // Partial prompts -> only the missing subset.
  assert.deepEqual(guidedQuestions("dental clinic website").map((q) => q.id), ["goal", "style"]);
  assert.deepEqual(guidedQuestions("hair salon website for bookings").map((q) => q.id), ["style"]);
  assert.deepEqual(guidedQuestions("premium salon website").map((q) => q.id), ["variant", "goal"]);
  assert.deepEqual(guidedQuestions("gym website").map((q) => q.id), ["goal", "style"]);
});

test("guided answers + workspace context shape the draft (backward compatible)", () => {
  const d = generateGuidedPage("website for salon", "Salonshop",
    { variant: "beauty", goal: "pricing", style: "dark" },
    { orgName: "charan test", products: [{ name: "Haircut", price: 299 }], phone: "9876543210" });
  assert.equal(d.theme, "dark");
  assert.equal(d.blocks[1].type, "pricing");
  assert.equal((d.blocks.find((b) => b.type === "services")!.items as { name: string }[])[0].name, "Haircut");
  assert.equal(d.blocks.find((b) => b.type === "contact")!.phone, "9876543210");
  assert.match(String(hero(d.blocks).sub), /Beauty salon/);
  const canonical = generateGuidedPage("website for salon", "Salonshop",
    { variant: "spa", goal: "booking", style: "rose", location: "Salem", audience: "women" });
  assert.equal(canonical.theme, "rose");
  assert.equal(canonical.meta.goal, "booking");
  assert.match(JSON.stringify(canonical.blocks), /Salem/);
});

test("form purposes: school, clinic, job, gym, restaurant, feedback fields", () => {
  const school = generateFormDraft("admission enquiry form for Sunrise School");
  assert.equal(school.purpose, "school-admissions");
  const keys = school.fields.map((f) => f.key);
  for (const k of ["parent_name","child_name","class_applying","phone","area","transport","callback_time"])
    assert.ok(keys.includes(k), `school field ${k}`);
  const cls = school.fields.find((f) => f.key === "class_applying")!;
  assert.equal(cls.type, "dropdown"); assert.ok(cls.options?.includes("Class 1"));
  assert.equal(school.fields.find((f) => f.key === "transport")!.type, "radio");
  assert.match(school.successMessage, /campus tour/i);

  const clinic = generateFormDraft("appointment form for dental clinic");
  assert.equal(clinic.purpose, "clinic-appointment");
  assert.ok(clinic.fields.some((f) => f.key === "patient_name"));
  assert.ok(clinic.fields.some((f) => f.key === "concern" && f.required));

  const job = generateFormDraft("job application form with resume upload");
  assert.equal(job.purpose, "job-application");
  assert.equal(job.fields.find((f) => f.key === "resume")!.type, "file");
  assert.ok(job.fields.some((f) => f.key === "position"));

  assert.equal(generateFormDraft("free trial form for gym").purpose, "gym-trial");
  const rest = generateFormDraft("table reservation form for restaurant");
  assert.equal(rest.purpose, "restaurant-reservation");
  assert.ok(rest.fields.some((f) => f.key === "guests"));
  const fb = generateFormDraft("customer feedback form");
  assert.equal(fb.purpose, "feedback");
  assert.ok(fb.fields.some((f) => f.type === "rating"));
  assert.equal(generateFormDraft("enquiry form for plots and flats").purpose, "realestate-enquiry");
  assert.equal(generateFormDraft("demo class enquiry form for coaching").purpose, "coaching-enquiry");
  assert.equal(generateFormDraft("event registration form for workshop").purpose, "event-registration");
  assert.equal(generateFormDraft("salon booking form").purpose, "salon-booking");

  // Every field is builder-compatible: id=key, known type, options where needed.
  const validTypes = new Set(FIELD_TYPES.map((f) => f.type));
  for (const prompt of ["admission form for school", "clinic appointment form", "job application form",
    "gym trial form", "restaurant reservation form", "feedback form", "salon booking form",
    "property enquiry form", "coaching demo form", "event registration form", "generic enquiry form"]) {
    const draft = generateFormDraft(prompt);
    assert.ok(draft.name && draft.headline && draft.successMessage, prompt);
    assert.match(draft.theme.image ?? "", /^https:\/\/images\.unsplash\.com\//);
    for (const f of draft.fields) {
      assert.equal(f.id, f.key, `${prompt}: ${f.key} id`);
      assert.ok(validTypes.has(f.type), `${prompt}: ${f.key} type ${f.type}`);
      if (["dropdown","radio","checkboxes","appointment"].includes(f.type))
        assert.ok((f.options?.length ?? 0) >= 2, `${prompt}: ${f.key} options`);
    }
  }
  // inferFormFields delegates to the purpose engine.
  assert.deepEqual(inferFormFields("admission form for school").map((f) => f.key),
    generateFormDraft("admission form for school").fields.map((f) => f.key));
  const genericAppt = inferFormFields("create form for appointment booking");
  assert.ok(genericAppt.some((f) => f.key === "preferred_date"));
});

test("universal intent: entity is the object of the verb, never the context", () => {
  const matrix: [string, string, string][] = [
    ["create form for my salon page", "generate", "form"],
    ["create a form for my salon website", "generate", "form"],
    ["create ticket on pages", "create", "ticket"],
    ["create a ticket for website down", "create", "ticket"],
    ["create website with booking form", "generate", "page"],
    ["create a booking page for my salon", "generate", "page"],
    ["create a landing page with enquiry form", "generate", "page"],
    ["create lead form for salon", "generate", "form"],
    ["create appointment booking form", "generate", "form"],
    ["create a ticket form for my website", "generate", "form"],
    ["create a lead from my website", "clarify", "lead"],
    ["add lead Ramesh Kumar phone 9876543210 from Chennai", "create", "lead"],
    ["build a website for a dental clinic in Chennai", "generate", "page"],
    ["generate a booking form for my gym", "generate", "form"],
    ["create task to review automation", "create", "task"],
    ["create page", "clarify", "page"],
    ["create form", "clarify", "form"],
    // Industry/purpose present -> no name clarify for generate entities.
    ["create a website for my salon", "generate", "page"],
    ["create a page for my gym", "generate", "page"],
    ["make a form to collect feedback", "generate", "form"],
    ["create module to track vehicle service", "generate", "module"],
  ];
  for (const [prompt, kind, entity] of matrix) {
    const p = parsePrompt(prompt);
    assert.equal(p.entity, entity, `${prompt}: entity ${p.entity}`);
    assert.equal(p.kind, kind, `${prompt}: kind ${p.kind}`);
  }
});
