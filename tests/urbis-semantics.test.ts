import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePrompt } from "../src/lib/urbis/parser.ts";
import { routePrompt } from "../src/lib/urbis/route.ts";
import { semanticEntityScores, stem } from "../src/lib/urbis/semantics.ts";
import {
  analyzePrompt, generateGuidedPage, generateFormDraft, guidedQuestions,
} from "../src/lib/urbis/generate.ts";
import {
  searchLiveImages, enrichPageDraftImages, licenceAllowed,
  parseOpenverse, parseWikimedia, clearImageCache,
} from "../src/lib/urbis/images.ts";

/**
 * Semantic understanding trials: users name things many ways. Every
 * entity must be reachable through 5+ phrasings (synonyms, compounds,
 * typos, Tamil/Hindi transliteration), ambiguous words must clarify
 * instead of guessing, and unknown businesses must compose from the
 * prompt's own subject.
 */
const SYNONYMS: [string, string][] = [
  // ticket
  ["create a ticket printer not working", "ticket"],
  ["raise a complaint about late delivery", "ticket"],
  ["open a support request for login issue", "ticket"],
  ["new grievance from customer Meena", "ticket"],
  ["create a case for refund delay", "ticket"],
  ["raise an issue with the billing", "ticket"],
  ["create a tickt for wifi down", "ticket"], // typo
  // page
  ["create a website for my salon", "page"],
  ["build a landing page for Diwali offers", "page"],
  ["make a microsite for the event", "page"],
  ["design a homepage for our clinic", "page"],
  ["launch an online store for sarees", "page"],
  ["create a portal for customers", "page"],
  ["build a webpage for admissions", "page"],
  ["website uruvakku for my gym", "page"], // Tamil verb-last
  // form
  ["create a form for enquiries", "form"],
  ["make a questionnaire for feedback", "form"],
  ["prepare a survey for customers", "form"],
  ["create an application form for jobs", "form"],
  ["new registration form for the workshop", "form"],
  ["create enrolment form for coaching", "form"],
  ["make a signup form for the trial", "form"],
  // lead
  ["add lead Ramesh phone 9876543210", "lead"],
  ["new prospect Karthik from Madurai", "lead"],
  ["create enquiry from Sneha phone 8765432109", "lead"],
  ["register lead Anitha email anitha@gmail.com", "lead"],
  ["lead add pannu Vijay phone 6543210987", "lead"],
  ["naya lead banao Rohit phone 9876501234", "lead"],
  // deal
  ["create deal Sri Corp 2 lakh", "deal"],
  ["new opportunity with Ram Traders 5 lakh", "deal"],
  ["add sales deal for Kumar Industries", "deal"],
  ["create deal for website project 75000", "deal"],
  ["make a deal named Annual contract", "deal"],
  // contact / account
  ["add contact Priya phone 9876543210", "contact"],
  ["create customer Ravi phone 9876543210", "contact"],
  ["add company Sri Corp Traders", "account"],
  ["create client account for Kumar Ltd", "account"],
  ["new account named Ram Enterprises", "account"],
  // task
  ["create task call Ramesh tomorrow", "task"],
  ["add todo send quotation", "task"],
  ["remind me to pay rent tomorrow", "task"],
  ["new reminder for GST filing", "task"],
  ["make a task follow up with Priya", "task"],
  // invoice
  ["create invoice for Sri Corp 50000", "invoice"],
  ["bill customer Meena 4999", "invoice"],
  ["raise a tax invoice for Kumar 12000", "invoice"],
  ["make bill for Ram Traders 8000", "invoice"],
  ["generate invoice named April services 25000", "invoice"],
  ["create invoise for Sri Corp 5000", "invoice"], // typo
  // product
  ["add product Hair Oil 299", "product"],
  ["create item named Cotton Saree", "product"],
  ["new sku ABC123 price 499", "product"],
  ["add stock item Rice Bag 50kg", "product"],
  ["create product named Neem Soap", "product"],
  // employee
  ["add employee Ravi Kumar", "employee"],
  ["new staff member Priya", "employee"],
  ["create team member Arun", "employee"],
  ["add joinee Karthik", "employee"],
  ["register employee Sneha", "employee"],
  // appointment
  ["book appointment for Meena tomorrow", "appointment"],
  ["schedule a meeting with Sri Corp", "appointment"],
  ["book a slot for haircut tomorrow", "appointment"],
  ["create appointment for dental checkup", "appointment"],
  ["schedule site visit for Ram Nagar plot", "appointment"],
  // module / workflow
  ["create module to track vehicle service", "module"],
  ["make a tracker for expenses", "module"],
  ["build a custom app for attendance", "module"],
  ["create workflow when lead created send whatsapp", "workflow"],
  ["set up automation rule for overdue invoice", "workflow"],
  ["make automation when deal won notify team", "workflow"],
];

for (const [prompt, entity] of SYNONYMS) {
  test(`synonym: "${prompt}" -> ${entity}`, () => {
    const p = parsePrompt(prompt);
    assert.equal(p.entity, entity, `${prompt}: got ${p.entity}/${p.kind} (${p.summary})`);
    // Entity understood; a clarify is only acceptable for a missing
    // required field (amount/date), never for the entity itself.
    if (p.kind === "clarify")
      assert.ok(p.awaiting === "amount" || p.awaiting === "date",
        `${prompt} should not clarify: ${p.summary}`);
    // Same routing from any surface.
    assert.equal(routePrompt(prompt, "pages").entity, entity);
    assert.equal(routePrompt(prompt, "desk").entity, entity);
  });
}

test("ambiguous words clarify with top-2 options, never guess", () => {
  // "customer" is a true coin flip (account vs contact) -> clarify.
  const p = parsePrompt("create customer");
  assert.equal(p.kind, "clarify");
  assert.equal(p.clarify?.options.length, 2);
  // Weighted primaries resolve, but with visibly lower confidence.
  assert.equal(parsePrompt("create application").entity, "form");
  assert.equal(parsePrompt("create sale").entity, "deal");
  assert.equal(parsePrompt("create request").entity, "ticket");
});

test("direct object beats context words (no false ambiguity)", () => {
  assert.equal(parsePrompt("create a ticket for website down").entity, "ticket");
  assert.equal(parsePrompt("create a form for my salon website").entity, "form");
  assert.equal(parsePrompt("create website with booking form").entity, "page");
  assert.equal(parsePrompt("raise a grievance about the portal").entity, "ticket");
});

test("stemming folds plurals and verb forms", () => {
  assert.equal(stem("tickets"), stem("ticket"));
  assert.equal(stem("enquiries"), stem("enquiry"));
  assert.equal(stem("creating"), stem("create"));
  assert.equal(stem("bookings"), stem("booking"));
});

test("semantic scores carry confidence and matched terms", () => {
  const ranked = semanticEntityScores("raise a grievance about the portal");
  assert.equal(ranked[0].entity, "ticket");
  assert.ok(ranked[0].confidence > 0.4);
  assert.ok(ranked[0].matched.length > 0);
});

/* ---------------- unknown industries ---------------- */

const UNKNOWN: [string, string][] = [
  ["create website for pet grooming van", "pet grooming"],
  ["create page for tiffin subscription for hostel students", "tiffin"],
  ["create website for vintage watch repair", "vintage watch"],
  ["create page for yoga studio for pregnant women", "yoga"],
  ["create website for drone photography for weddings", "drone photography"],
];

for (const [prompt, needle] of UNKNOWN) {
  test(`unknown/specific business composes from subject: ${prompt}`, () => {
    const a = analyzePrompt(prompt);
    assert.ok(a.subject?.includes(needle.split(" ")[0]), `subject=${a.subject}`);
    assert.ok(a.imageQuery.includes(needle.split(" ")[0]), `query=${a.imageQuery}`);
    const draft = generateGuidedPage(prompt, "TestBiz", {});
    const allText = JSON.stringify(draft.blocks).toLowerCase();
    assert.ok(allText.includes(needle), "copy must mention the subject");
    assert.ok(!allText.includes("basic service"), "no generic filler services");
    const services = draft.blocks.find((b) => b.type === "services") as unknown as
      { items: { name: string }[] };
    assert.ok(services.items.length >= 3);
    assert.ok(services.items.some((s) => s.name.toLowerCase().includes(needle.split(" ")[0])));
  });
}

test("unknown businesses get subject questions, known gaps only", () => {
  const qs = guidedQuestions("create website for pet grooming van");
  assert.ok(qs[0].question.includes("pet grooming van"), qs[0].question);
  // Fully specified prompt asks nothing.
  assert.equal(guidedQuestions("premium hair salon in Chennai website to get bookings").length, 0);
});

test("different unknown businesses get different designs", () => {
  const designs = UNKNOWN.map(([p]) => {
    const d = generateGuidedPage(p, "TestBiz", {});
    return `${d.theme}/${d.meta.layout}/${d.design.headingFont}`;
  });
  assert.ok(new Set(designs).size >= 3, designs.join(" | "));
});

test("subject-aware form for unknown business", () => {
  const f = generateFormDraft("create form for pet grooming van booking");
  assert.ok(f.headline.toLowerCase().includes("pet grooming"));
  assert.ok(f.fields.some((x) => /area|locality/i.test(x.label)));
  assert.ok(f.imageQuery.includes("pet grooming"));
});

/* ---------------- live images (mocked) ---------------- */

const openverseJson = {
  results: [
    { url: "https://live.staticflickr.com/dog-grooming.jpg", title: "Dog grooming van",
      creator: "Jane Doe", license: "by", license_version: "2.0",
      license_url: "https://creativecommons.org/licenses/by/2.0/",
      foreign_landing_url: "https://flickr.com/photos/jane/1", width: 1600, height: 1000 },
    { url: "https://example.com/nc.jpg", title: "Pet grooming NC",
      creator: "No Commercial", license: "by-nc", width: 2000, height: 1200 },
    { url: "https://example.com/nd.jpg", title: "Pet grooming ND",
      creator: "No Derivatives", license: "by-nd", width: 2000, height: 1200 },
  ],
};
const wikimediaJson = {
  query: { pages: { "1": {
    title: "File:Pet grooming salon.jpg",
    imageinfo: [{
      url: "https://upload.wikimedia.org/pet.jpg",
      thumburl: "https://upload.wikimedia.org/thumb/pet-1600.jpg",
      width: 2400, height: 1500,
      descriptionurl: "https://commons.wikimedia.org/wiki/File:Pet_grooming_salon.jpg",
      extmetadata: {
        LicenseShortName: { value: "CC BY-SA 4.0" },
        LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0" },
        Artist: { value: '<a href="//commons.wikimedia.org/wiki/User:Bob">Bob Smith</a>' },
      },
    }],
  } } },
};

test("licence policy accepts commercial-safe, rejects NC/ND", () => {
  for (const ok of ["by", "by-sa", "cc0", "pdm", "CC BY 4.0", "CC BY-SA 3.0"]) {
    assert.ok(licenceAllowed(ok), ok);
  }
  for (const no of ["by-nc", "by-nd", "by-nc-sa", "CC BY-NC 4.0", "all rights reserved"]) {
    assert.ok(!licenceAllowed(no), no);
  }
});

test("provider parsers extract licence + attribution, drop NC/ND", () => {
  const ov = parseOpenverse(openverseJson);
  assert.equal(ov.length, 1);
  assert.equal(ov[0].licence, "CC BY 2.0");
  assert.ok(ov[0].attribution.includes("Jane Doe"));
  const wm = parseWikimedia(wikimediaJson);
  assert.equal(wm.length, 1);
  assert.equal(wm[0].creator, "Bob Smith");
  assert.ok(wm[0].url.includes("thumb"));
});

function mockFetch(routes: Record<string, unknown>): typeof fetch {
  return (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (init?.method === "HEAD") {
      return new Response(null, { status: 200, headers: { "content-type": "image/jpeg" } });
    }
    for (const [needle, body] of Object.entries(routes)) {
      if (u.includes(needle)) {
        return new Response(JSON.stringify(body), {
          status: 200, headers: { "content-type": "application/json" },
        });
      }
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

test("live search merges providers, verifies, caches", async () => {
  clearImageCache();
  let calls = 0;
  const base = mockFetch({ openverse: openverseJson, wikimedia: wikimediaJson });
  const counting = (async (u: string | URL, i?: RequestInit) => { calls++; return base(u, i); }) as typeof fetch;
  const imgs = await searchLiveImages("pet grooming van", { fetchImpl: counting });
  assert.equal(imgs.length, 2);
  assert.ok(imgs.every((i) => i.attribution.length > 5));
  const before = calls;
  const again = await searchLiveImages("pet grooming van", { fetchImpl: counting });
  assert.equal(again.length, 2);
  assert.equal(calls, before, "second search served from cache");
});

test("live search degrades to [] on provider failure / timeout", async () => {
  clearImageCache();
  const failing = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
  assert.deepEqual(await searchLiveImages("anything", { fetchImpl: failing }), []);
  clearImageCache();
  const hanging = ((_u: string, init?: RequestInit) => new Promise((_res, rej) => {
    init?.signal?.addEventListener("abort", () => rej(new Error("aborted")));
  })) as unknown as typeof fetch;
  const started = Date.now();
  assert.deepEqual(await searchLiveImages("slow query", { fetchImpl: hanging, timeoutMs: 150 }), []);
  assert.ok(Date.now() - started < 1500, "timeout budget respected");
});

test("enrichment swaps in live images with credits; fallback keeps curated", async () => {
  clearImageCache();
  const draft = generateGuidedPage("create website for pet grooming van", "PawsVan", {});
  const live = await enrichPageDraftImages(draft, {
    fetchImpl: mockFetch({ openverse: openverseJson, wikimedia: wikimediaJson }),
  });
  assert.equal(live.imageSource, "live");
  const hero = live.blocks.find((b) => b.type === "hero") as unknown as { image: string; imageCredit: string };
  assert.ok(hero.image.includes("flickr") || hero.image.includes("wikimedia"));
  assert.ok(hero.imageCredit.includes("Photo by"));
  clearImageCache();
  const fallback = await enrichPageDraftImages(draft, {
    fetchImpl: (async () => { throw new Error("down"); }) as unknown as typeof fetch,
  });
  assert.equal(fallback.imageSource, "curated");
  assert.deepEqual(fallback.blocks, draft.blocks);
});
