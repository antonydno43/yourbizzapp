import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePrompt, type UrbisEntity } from "../src/lib/urbis/parser.ts";
import { routePrompt, destinationFor } from "../src/lib/urbis/route.ts";
import {
  generateGuidedPage, generateFormDraft, inferModuleFields, inferWorkflow,
  formDestinationTarget, formPurposeKey, guidedCampaign, parseSequenceSteps,
  parseInvoiceItems, parseGstRate, parseDueDate, parsePriority,
  workflowTriggerKey, parseWorkflowCondition, moduleGuidedConfig,
  type PageDraft,
} from "../src/lib/urbis/generate.ts";
import { extractBriefSpec } from "../src/lib/urbis/brief-spec.ts";
import { buildSitePlan, generateSiteFromPlan } from "../src/lib/urbis/site-plan.ts";
import { questionsForRequest } from "../src/lib/urbis/questions.ts";
import { routeDoPrompt, unavailableCapability } from "../src/lib/urbis/do-route.ts";

/**
 * Urbis trial combinations (automation tester, Phase 5).
 *
 * The harness (urbis-trial-harness.test.ts) trials single-app
 * prompts; this file trials COMBINATIONS — the prompts ram actually
 * gives: page+automation, form+CRM+Books, website+order+WhatsApp,
 * custom app+workflow, guided answers steering generation, site
 * plans whose pages link to each other. Each combination asserts:
 * the prompt routes to its primary app (never hijacked by a flow
 * keyword or a Do tool), the requested flows exist as functional
 * blocks / workflow steps / destinations, and nothing is faked.
 * A failure message carries prompt / expected / actual; cases named
 * BUG are known product bugs for the parent to fix.
 */
const NOW = new Date("2026-12-18T10:00:00+05:30");
let CASES = 0;
const trial = (name: string, fn: () => void) => { CASES++; test(name, fn); };
const BRACKET = /\[[A-Za-z][^\]]{0,60}\]/;
const blockTypes = (d: PageDraft) => d.blocks.map((b) => b.type);

function expectRoute(prompt: string, entity: UrbisEntity | null, kind: string) {
  const r = routePrompt(prompt);
  assert.equal(r.entity, entity,
    `prompt=${JSON.stringify(prompt)} expected entity=${entity} actual=${r.entity} (kind=${r.kind})`);
  assert.equal(r.kind, kind,
    `prompt=${JSON.stringify(prompt)} expected kind=${kind} actual=${r.kind} (entity=${r.entity})`);
  return r;
}

/* ===== A. page + automation / integration briefs ===== */
interface Combo {
  label: string; prompt: string; name: string;
  flows: string[]; blocks: string[];
}
const COMBOS: Combo[] = [
  { label: "coffee order+enquiry+support+newsletter+whatsapp",
    name: "Bean Story",
    prompt: "Create a website for a coffee shop called Bean Story in Kochi with " +
      "online ordering and checkout, enquiry form that creates a CRM lead, " +
      "whatsapp button, newsletter signup, support ticket form, gallery of 6 photos, " +
      "reviews, location and hours. Nav: Home, Menu, Order, Support, Contact.",
    flows: ["order", "enquiry", "support", "newsletter", "whatsapp-cta", "gallery"],
    blocks: ["hero", "order", "enquiry", "support", "newsletter", "whatsapp-cta", "footer"] },
  { label: "grocery store checkout+newsletter+whatsapp",
    name: "FreshMart",
    prompt: "Create online store for grocery called FreshMart with checkout, " +
      "products, order tracking, whatsapp ordering, newsletter signup.",
    flows: ["order", "newsletter", "whatsapp-cta"],
    blocks: ["hero", "order", "products", "newsletter", "whatsapp-cta", "footer"] },
  { label: "restaurant reservation+live menu+catering",
    name: "Annapoorna",
    prompt: "Design restaurant website Annapoorna in Salem with table reservation, " +
      "live menu, catering enquiry, reviews, location and hours.",
    flows: ["live-menu", "reservation", "catering", "reviews", "location"],
    blocks: ["hero", "live-menu", "reservation", "catering", "reviews", "location", "footer"] },
  { label: "salon booking+enquiry+gallery",
    name: "Glow Studio",
    prompt: "Build a salon website for Glow Studio in Chennai with booking form, " +
      "services haircut 300 facial 999, gallery, reviews, whatsapp booking, enquiry form.",
    flows: ["enquiry", "gallery", "reviews"],
    blocks: ["hero", "services", "form", "gallery", "footer"] },
  { label: "coaching demo enquiry+newsletter+gallery",
    name: "Rank Academy",
    prompt: "Build coaching institute website Rank Academy with demo class enquiry " +
      "form, courses, fees, gallery, newsletter, whatsapp.",
    flows: ["enquiry", "newsletter", "gallery"],
    blocks: ["hero", "services", "form", "gallery", "footer"] },
  { label: "clinic appointment+enquiry+location",
    name: "Sri Dental",
    prompt: "Create website for dental clinic called Sri Dental in Kochi with " +
      "appointment booking form, treatments, gallery of 6 photos, patient reviews, " +
      "location and opening hours, enquiry form, whatsapp button.",
    flows: ["enquiry", "gallery"],
    blocks: ["hero", "services", "gallery", "footer"] },
];
for (const c of COMBOS) {
  trial(`combo ${c.label}: routes to page generate`, () =>
    expectRoute(c.prompt, "page", "generate"));
  trial(`combo ${c.label}: no Do-tool / unavailable hijack`, () => {
    assert.equal(routeDoPrompt(c.prompt), null,
      `build brief hijacked by Do tool ${routeDoPrompt(c.prompt)?.tool}`);
    assert.equal(unavailableCapability(c.prompt), null,
      "a build brief mentioning flows is not an unavailable capability");
  });
  trial(`combo ${c.label}: requested flows extracted`, () => {
    const spec = extractBriefSpec(c.prompt);
    const got = spec.flows.map((f) => f.key);
    for (const want of c.flows)
      assert.ok(got.includes(want as never),
        `prompt=${JSON.stringify(c.prompt)} expected flow=${want} actual flows=${got}`);
  });
  trial(`combo ${c.label}: functional blocks generated, no placeholders`, () => {
    const d = generateGuidedPage(c.prompt, c.name, {},
      { orgName: c.name, phone: "9876543210", address: "12 MG Road" });
    const types = blockTypes(d);
    for (const want of c.blocks)
      assert.ok(types.includes(want),
        `${c.label} expected block=${want} actual blocks=${types}`);
    assert.equal(types[0], "hero");
    assert.equal(types[types.length - 1], "footer");
    assert.ok(!BRACKET.test(JSON.stringify(d.blocks)),
      `${c.label} placeholder leaked`);
    assert.ok(JSON.stringify(d.blocks).includes(c.name),
      `${c.label} business name missing from output`);
  });
  trial(`combo ${c.label}: same route from every surface`, () => {
    for (const surface of ["pages", "forms", "desk", "crm", "automation"]) {
      const r = routePrompt(c.prompt, surface);
      assert.equal(`${r.entity}/${r.kind}`, "page/generate",
        `surface=${surface} changed the route to ${r.entity}/${r.kind}`);
    }
  });
}

/* ===== B. form + CRM + Books / Desk combinations ===== */
const FORM_COMBOS: [string, string, string][] = [
  // prompt, guided destination answer, expected target
  ["create form for admission, submissions should create lead in CRM and send email",
    "crm_lead", "lead"],
  ["create form for support requests that creates desk ticket and notifies team",
    "desk_ticket", "ticket"],
  ["create feedback form, just store the responses",
    "store_only", "store"],
  ["create enquiry form for real estate plots, create CRM lead",
    "crm_lead", "lead"],
];
for (const [prompt, answer, target] of FORM_COMBOS) {
  trial(`form combo routes to form: ${prompt}`, () =>
    expectRoute(prompt, "form", "generate"));
  trial(`form combo destination ${answer} -> ${target}`, () => {
    const dest = formDestinationTarget(answer)!;
    assert.equal(dest.target, target);
    const draft = generateFormDraft(prompt,
      { answers: { formDestination: answer, notify: "email" } });
    assert.equal(draft.destination?.target, target,
      `guided destination must ride on the draft, actual=${JSON.stringify(draft.destination)}`);
    assert.ok(draft.fields.length >= 4, "form has real fields");
    assert.ok(draft.fields.some((f) => /phone|mobile/.test(f.key)),
      `form asks for phone, keys=${draft.fields.map((f) => f.key)}`);
  });
}
trial("form+CRM+Books: order form -> lead + invoice workflow steps", () => {
  expectRoute("create order form for bakery, submissions create lead and invoice",
    "form", "generate");
  const w = inferWorkflow("when form submitted create invoice and send whatsapp");
  assert.equal(w.trigger, "form.submitted");
  assert.ok(w.actions.some((a) => a.type === "create_invoice_draft"),
    `expected invoice step actual=${w.actions.map((a) => a.type)}`);
  assert.ok(w.actions.some((a) => a.type === "send_whatsapp"));
});
trial("form combo: guided purpose answers pick the field set", () => {
  for (const [answer, purpose] of [
    ["enquiry", "generic-lead"], ["feedback", "feedback"],
    ["admission", "school-admissions"], ["order", "order"],
  ] as [string, string][]) {
    assert.equal(formPurposeKey(answer), purpose);
    const draft = generateFormDraft("create a form",
      { answers: { formPurpose: answer } });
    assert.equal(draft.purpose, purpose,
      `purpose answer=${answer} expected draft purpose=${purpose} actual=${draft.purpose}`);
  }
});
trial("form combo: destination answered in prompt is not re-asked", () => {
  const qs = questionsForRequest({ entity: "form", kind: "generate",
    prompt: "create feedback form, submissions create a CRM lead, notify me by email" });
  assert.deepEqual(qs.map((q) => q.id), []);
});

/* ===== C. website + order + WhatsApp (storefront recipes) ===== */
const STOREFRONT: [string, string, string[]][] = [
  ["when order placed send whatsapp confirmation and create invoice",
    "pos.order_created", ["send_whatsapp", "create_invoice_draft"]],
  ["when order placed notify team and create task",
    "pos.order_created", ["notify_team", "create_task"]],
  ["when booking made send whatsapp and create task",
    "booking.created", ["send_whatsapp", "create_task"]],
  ["when newsletter subscriber joins send welcome email",
    "subscriber.subscribed", ["send_email"]],
  ["when enquiry form submitted send whatsapp and create task",
    "form.submitted", ["send_whatsapp", "create_task"]],
  ["when support ticket created notify team",
    "case.created", ["notify_team"]],
  ["when invoice overdue send whatsapp payment reminder",
    "invoice.overdue", ["send_whatsapp"]],
];
for (const [prompt, trigger, actions] of STOREFRONT) {
  trial(`storefront recipe: ${prompt}`, () => {
    expectRoute(prompt, "workflow", "generate");
    const w = inferWorkflow(prompt);
    assert.equal(w.trigger, trigger,
      `expected trigger=${trigger} actual=${w.trigger}`);
    for (const a of actions)
      assert.ok(w.actions.some((x) => x.type === a),
        `expected action=${a} actual=${w.actions.map((x) => x.type)}`);
    // Message steps carry a merge tag, never a fake customer name.
    for (const step of w.actions)
      if (typeof step.body === "string" && step.type !== "notify_team")
        assert.ok(step.body.includes("{{name}}"),
          `message body must use merge tag, actual=${step.body}`);
  });
}
trial("website+order+whatsapp brief: order flow has checkout option", () => {
  const spec = extractBriefSpec(
    "Build an online store for a bakery called Crumb House with add to cart, " +
    "checkout, online payment, whatsapp ordering and order tracking.");
  const order = spec.flows.find((f) => f.key === "order")!;
  assert.ok(order, `order flow missing, flows=${spec.flows.map((f) => f.key)}`);
  assert.equal(order.options.checkout, true);
  assert.ok(spec.flows.some((f) => f.key === "whatsapp-cta"),
    "whatsapp flow missing");
});

/* ===== D. custom app + workflow combinations ===== */
const APP_WORKFLOW: [string, RegExp, string, string][] = [
  ["create custom app to track vehicle service with workflow when service due send whatsapp reminder",
    /vehicle_number/, "lead.created", "send_whatsapp"],
  ["create app to track tenant rent, when invoice overdue send email",
    /rent/, "invoice.overdue", "send_email"],
  ["build tracker for student fees with automation when form submitted send email",
    /fees/, "form.submitted", "send_email"],
  ["create module to track delivery dispatch, when order placed notify team",
    /delivery_date/, "pos.order_created", "notify_team"],
];
for (const [prompt, fieldPattern, trigger, action] of APP_WORKFLOW) {
  trial(`app+workflow routes to module: ${prompt.slice(0, 60)}`, () =>
    expectRoute(prompt, "module", "generate"));
  trial(`app+workflow fields+recipe: ${prompt.slice(0, 60)}`, () => {
    const fields = inferModuleFields(prompt);
    assert.ok(fields.some((f) => fieldPattern.test(f.key)),
      `expected field ${fieldPattern} actual=${fields.map((f) => f.key)}`);
    const w = inferWorkflow(prompt);
    assert.equal(w.trigger, trigger,
      `expected trigger=${trigger} actual=${w.trigger}`);
    assert.ok(w.actions.some((a) => a.type === action),
      `expected action=${action} actual=${w.actions.map((a) => a.type)}`);
  });
}
trial("app+workflow: guided answers shape fields, config and recipe together", () => {
  const guided = { answers: {
    appUsers: "team", appRecords: "vehicles, customers",
    appStatus: "approval", trigger: "booking.created",
    action: "send_whatsapp", approver: "Priya",
  } };
  const fields = inferModuleFields("track vehicle service", guided);
  assert.deepEqual(fields.find((f) => f.key === "status")?.options,
    ["Pending", "Approved", "Rejected"]);
  assert.ok(fields.some((f) => f.key === "customer_ref"),
    `linked customer record field missing: ${fields.map((f) => f.key)}`);
  const cfg = moduleGuidedConfig(guided)!;
  assert.deepEqual(cfg.entities, ["Vehicles", "Customers"]);
  const w = inferWorkflow("create automation", guided);
  assert.equal(w.trigger, "booking.created");
  assert.equal(w.actions[0].type, "approval",
    "approver step must run first and pause the rest");
  assert.ok(w.actions.some((a) => a.type === "send_whatsapp"));
  assert.ok(w.summary.some((s) => /Priya/.test(s)),
    "summary must honestly state the approval pause");
});

/* ===== E. join clarifies vs with-combinations ===== */
for (const prompt of [
  "create lead and deal for Sri Corp",
  "create page and form for salon",
  "create invoice and quote for Acme",
  "add contact and account for Meena",
]) {
  trial(`join clarifies, half-creates nothing: ${prompt}`, () => {
    const r = routePrompt(prompt);
    assert.equal(r.kind, "clarify",
      `expected clarify actual=${r.kind} entity=${r.entity}`);
    assert.ok(r.parsed.clarify?.question, "clarify asks which first");
  });
}
for (const [prompt, entity, kind] of [
  ["create a landing page with enquiry form", "page", "generate"],
  ["create website with booking form and whatsapp", "page", "generate"],
  ["create form with phone and email fields for feedback", "form", "generate"],
  ["when deal won create project and invoice", "workflow", "generate"],
  ["create app to track expenses and bills", "module", "generate"],
  ["create workflow when lead created send email and whatsapp",
    "workflow", "generate"],
] as [string, UrbisEntity, string][]) {
  trial(`with-combination builds: ${prompt}`, () =>
    expectRoute(prompt, entity, kind));
}

/* ===== F. site plan: pages link to pages (Power Apps behaviour) ===== */
const SITE_BRIEFS: [string, string][] = [
  ["create website for my salon called Glow Studio in Chennai", "Glow Studio"],
  ["create website for coffee shop called Bean Story in Kochi", "Bean Story"],
  ["build website for gym called FitZone in Madurai", "FitZone"],
  ["create website for dental clinic called Sri Dental in Kochi", "Sri Dental"],
];
for (const [prompt, name] of SITE_BRIEFS) {
  trial(`site plan ${name}: sitemap + nav resolve to real pages`, () => {
    const plan = buildSitePlan({ prompt, fallbackName: name });
    assert.equal(plan.businessName, name);
    const slugs = plan.pages.map((p) => p.slug);
    assert.ok(slugs.includes("home") && slugs.includes("contact"),
      `sitemap must include home+contact, actual=${slugs}`);
    assert.equal(new Set(slugs).size, slugs.length, "no duplicate pages");
    for (const link of plan.navLinks)
      assert.ok(slugs.includes(link.slug),
        `nav link ${link.label} -> ${link.slug} has no page (slugs=${slugs})`);
    for (const page of plan.pages) {
      assert.ok(page.seoTitle.includes(name),
        `page ${page.slug} seo title must carry the business name`);
      assert.ok(page.sections.length >= 2,
        `page ${page.slug} needs planned sections`);
    }
    assert.ok(plan.assumptions.length >= 1,
      "plan states its assumptions honestly");
    assert.ok(plan.questions.length <= 3,
      "plan asks only the missing slots");
  });
  trial(`site build ${name}: every page hero..footer, nav intact`, () => {
    const plan = buildSitePlan({ prompt, fallbackName: name });
    const site = generateSiteFromPlan(plan, { phone: "9876543210" });
    assert.equal(site.pages.length, plan.pages.length);
    for (const page of site.pages) {
      const types = page.blocks.map((b) => b.type);
      assert.equal(types[0], "hero", `${page.slug} first block hero: ${types}`);
      assert.equal(types[types.length - 1], "footer",
        `${page.slug} last block footer: ${types}`);
      assert.ok(!BRACKET.test(JSON.stringify(page.blocks)),
        `${page.slug} placeholder leaked`);
    }
    const slugs = site.pages.map((p) => p.slug);
    for (const link of site.navLinks)
      assert.ok(slugs.includes(link.slug) || link.href.startsWith("#"),
        `built nav link ${link.label} -> ${link.href} resolves nowhere`);
  });
  trial(`site plan ${name}: regeneration varies the design`, () => {
    const a = buildSitePlan({ prompt, fallbackName: name });
    const b = buildSitePlan({ prompt, fallbackName: name });
    assert.notEqual(
      [a.theme, a.brand.palette.primary, a.brand.headingFont].join("|"),
      [b.theme, b.brand.palette.primary, b.brand.headingFont].join("|"),
      "same brief planned twice must vary theme/palette/font");
  });
}

/* ===== G. guided answers steering generation ===== */
trial("guided campaign: whatsapp channel + hot leads audience", () => {
  const c = guidedCampaign("whatsapp", "hot leads");
  assert.equal(c.type, "whatsapp");
  assert.equal(c.segment.min_score, 70);
});
trial("guided campaign: both channels is honest, not fake-sent twice", () => {
  const c = guidedCampaign("both", "all contacts");
  assert.equal(c.type, "email");
  assert.ok(c.notes.some((n) => /WhatsApp/.test(n)),
    `both-channel limit must be stated, notes=${c.notes}`);
});
trial("guided campaign: sms channel limit stated", () => {
  const c = guidedCampaign("sms", "leads");
  assert.equal(c.type, "other");
  assert.ok(c.notes.some((n) => /SMS is not/.test(n)));
});
trial("guided sequence: 3 email steps with delays", () => {
  const steps = parseSequenceSteps("3", "email", "Welcome");
  assert.equal(steps.length, 3);
  assert.deepEqual(steps.map((s) => s.delay_days), [0, 2, 4]);
  assert.ok(steps.every((s) => s.step_kind === "email"));
});
trial("guided sequence: named whatsapp steps keep user words", () => {
  const steps = parseSequenceSteps("welcome, reminder, offer", "whatsapp");
  assert.equal(steps.length, 3);
  assert.ok(steps.every((s) => s.step_kind === "whatsapp"));
  assert.match(steps[0].subject, /welcome/i);
});
trial("guided invoice: items with qty and prices parsed", () => {
  const items = parseInvoiceItems("2 x Chairs @ ₹5,000, Table 12000");
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], { description: "Chairs", qty: 2, unitPrice: 5000 });
  assert.equal(items[1].unitPrice, 12000);
  const total = items.reduce((s, i) => s + i.qty * i.unitPrice, 0);
  assert.equal(total, 22000);
});
trial("guided invoice: gst answers incl. 0 and inclusive", () => {
  assert.deepEqual(parseGstRate("18"), { rate: 18, inclusive: false });
  assert.deepEqual(parseGstRate("no gst"), { rate: 0, inclusive: false });
  assert.equal(parseGstRate("18% inclusive")?.inclusive, true);
  assert.equal(parseGstRate("bogus"), null);
});
trial("guided invoice: due-date answers resolve relative to today", () => {
  assert.equal(parseDueDate("15_days", NOW), "2027-01-02");
  assert.equal(parseDueDate("tomorrow", NOW), "2026-12-19");
  assert.equal(parseDueDate("end of month", NOW), "2026-12-31");
  assert.equal(parseDueDate("25 Dec 2026", NOW), "2026-12-25");
  assert.equal(parseDueDate("whenever", NOW), null);
});
trial("guided priority answers map to record priorities", () => {
  assert.equal(parsePriority("urgent"), "urgent");
  assert.equal(parsePriority("high"), "high");
  assert.equal(parsePriority("normal"), "medium");
  assert.equal(parsePriority("whenever"), "low");
  assert.equal(parsePriority("bogus"), null);
});
trial("guided workflow: trigger keys validate, condition honesty", () => {
  for (const key of ["lead.created", "form.submitted", "deal.won",
    "invoice.paid", "case.created", "booking.created", "task.overdue",
    "inventory.low_stock"])
    assert.equal(workflowTriggerKey(key), key);
  assert.equal(workflowTriggerKey(""), null);
  const urgent = parseWorkflowCondition("urgent_only")!;
  assert.equal(urgent.enforced, true);
  const vague = parseWorkflowCondition("amount above 50000")!;
  assert.equal(vague.enforced, false,
    "unparseable condition must be reported unenforced, never faked");
  const w = inferWorkflow("create automation",
    { answers: { trigger: "invoice.paid", action: "send_whatsapp",
      condition: "amount above 50000" } });
  assert.equal(w.trigger, "invoice.paid");
  assert.ok(w.summary.some((s) => /will not filter/.test(s)),
    `condition limit must be in summary: ${w.summary}`);
});

/* ===== H. cross-app destinations in combination prompts ===== */
const DEST_COMBOS: [string, UrbisEntity, string, string][] = [
  ["create ticket for website down", "ticket", "create", "/dashboard/cases"],
  ["create form for my salon website", "form", "generate", "/dashboard/forms"],
  ["create workflow when invoice overdue send email", "workflow", "generate",
    "/dashboard/automation"],
  ["create module to track invoice payments", "module", "generate",
    "/dashboard/modules"],
  ["add lead from website enquiry Ramesh phone 9876543210", "lead", "create",
    "/dashboard/leads"],
  ["create invoice for website design Acme 50000", "invoice", "create",
    "/dashboard/books"],
  ["book appointment from website for Meena tomorrow", "appointment", "create",
    "/dashboard/calendar"],
  ["create campaign for website launch Diwali Sale", "campaign", "create",
    "/dashboard/campaigns"],
];
for (const [prompt, entity, kind, list] of DEST_COMBOS) {
  trial(`destination combo: ${prompt}`, () => {
    expectRoute(prompt, entity, kind);
    const dest = destinationFor(entity, "rec-1", { name: "Sample", slug: "sample" });
    assert.ok(dest.startsWith(list),
      `expected destination under ${list} actual=${dest}`);
  });
}

/* ===== I. long combination brief (storefront flows, TASK framing) ===== */
const LONG_BRIEF =
  "TASK: Create a complete online storefront website for a coffee shop called " +
  "Bean Story in Kochi. F1 Hero with buttons 'View Menu' and 'Order Online'. " +
  "F2 Live menu with categories Coffee, Tea, Pastries and Seasonal Specials. " +
  "F3 Online ordering with add to cart and checkout — the order lands in POS, " +
  "creates a Books invoice, deducts stock and sends email. " +
  "F4 Table reservation form. F5 Enquiry form that creates a CRM lead. " +
  "F6 Support ticket form with tracking. F7 Newsletter signup with double opt-in " +
  "and a welcome coupon. F8 Reviews with customer submission held for approval. " +
  "F9 WhatsApp click-to-chat button. F10 Analytics funnel with KPI tiles. " +
  "Gallery of 6 to 8 photos, location and hours, footer with Instagram and Facebook.";
trial("long brief: TASK/F1-F10 routes to page, never funnel report", () => {
  expectRoute(LONG_BRIEF, "page", "generate");
  assert.equal(routeDoPrompt(LONG_BRIEF), null,
    "funnel keyword inside a build brief must not hijack to analytics");
  assert.equal(unavailableCapability(LONG_BRIEF), null);
});
trial("long brief: all ten flows extracted", () => {
  const spec = extractBriefSpec(LONG_BRIEF);
  const got = spec.flows.map((f) => f.key);
  for (const want of ["order", "reservation", "enquiry", "support",
    "newsletter", "whatsapp-cta", "gallery", "reviews"])
    assert.ok(got.includes(want as never),
      `expected flow=${want} actual flows=${got}`);
  assert.equal(spec.businessName, "Bean Story");
  assert.equal(spec.city, "Kochi");
});
trial("long brief: generated blocks cover the flows, no placeholders", () => {
  const d = generateGuidedPage(LONG_BRIEF, "Bean Story", {},
    { orgName: "Bean Story", phone: "9876543210", address: "12 MG Road" });
  const types = blockTypes(d);
  for (const want of ["hero", "order", "reservation", "enquiry", "support",
    "newsletter", "whatsapp-cta", "footer"])
    assert.ok(types.includes(want),
      `expected block=${want} actual blocks=${types}`);
  assert.ok(!BRACKET.test(JSON.stringify(d.blocks)), "placeholder leaked");
  assert.ok(!JSON.stringify(d.blocks).includes("TASK"),
    "brief framing must not leak into the site");
});
trial("long brief: guided questions near-zero (brief answered it)", () => {
  const qs = questionsForRequest(
    { entity: "page", kind: "generate", prompt: LONG_BRIEF });
  assert.ok(qs.length <= 1,
    `long structured brief must not be interrogated, slots=${qs.map((q) => q.id)}`);
});
trial("long brief: fields carry no fake amount/date from flow numbers", () => {
  const p = parsePrompt(LONG_BRIEF, NOW);
  assert.equal(p.entity, "page");
  assert.notEqual(p.fields.amount, 10, "F10 is a flow label, not ₹10");
});

/* ===== J. combination routing matrix (primary app wins) ===== */
const MATRIX: [string, UrbisEntity, string][] = [
  ["create website for salon with online booking and reminder automation", "page", "generate"],
  ["create form for job application with resume upload, submissions create lead", "form", "generate"],
  ["build app to track clinic patients with appointment reminder workflow", "module", "generate"],
  ["create campaign for Diwali with whatsapp and email sequence follow up", "campaign", "create"],
  ["create sequence for new leads with whatsapp and email steps", "sequence", "create"],
  ["when deal won create invoice and send whatsapp", "workflow", "generate"],
  ["when quote accepted create invoice", "workflow", "generate"],
  ["create invoice for Acme 50000 and send whatsapp reminder when overdue", "invoice", "create"],
  ["create project for website redesign with tasks and milestones", "project", "create"],
  ["add task to follow up lead Sneha tomorrow", "task", "create"],
  ["create ticket for invoice billing doubt", "ticket", "create"],
  ["book appointment for dental cleaning tomorrow", "appointment", "create"],
  ["create quote for kitchen interiors 200000 with gst", "quote", "create"],
  ["add product Rice Bag price 1400 stock 50", "product", "create"],
  ["create expense for facebook ads 10000", "expense", "create"],
  ["show deals won this month", "deal", "report"],
  ["show invoices overdue summary", "invoice", "report"],
  ["how many tickets open", "ticket", "report"],
  ["list tasks due tomorrow", "task", "search"],
  ["find contact Meena phone", "contact", "search"],
  ["update deal Acme stage to Negotiation", "deal", "update"],
  ["mark invoice Acme as paid", "invoice", "update"],
  ["close ticket printer issue", "ticket", "update"],
  ["assign task call bank to Arun", "task", "update"],
  ["delete duplicate lead Sneha", "lead", "delete"],
  ["create landing page for NEET coaching with demo form and whatsapp", "page", "generate"],
  ["make website for jewellery showroom with gold price enquiry form", "page", "generate"],
  ["create form for vendor registration with gst number field", "form", "generate"],
  ["automate birthday wishes for customers on whatsapp", "workflow", "generate"],
  ["create tracker for gym membership expiry with reminder automation", "module", "generate"],
];
for (const [prompt, entity, kind] of MATRIX) {
  trial(`combo matrix: ${prompt}`, () => {
    expectRoute(prompt, entity, kind);
    const dest = destinationFor(entity, "rec-1", { name: "Sample", slug: "sample" });
    assert.ok(dest.startsWith("/dashboard/"),
      `destination must land in an app, actual=${dest}`);
  });
}
trial("BUG guided workflow: unknown dotted trigger key is rejected", () => {
  // Product bug (generate.ts workflowTriggerKey): any dotted string
  // passes through, so a bogus guided trigger would build a workflow
  // that can never fire instead of being rejected/clarified.
  assert.equal(workflowTriggerKey("bogus.trigger"), null,
    `expected null actual=${workflowTriggerKey("bogus.trigger")}`);
});

test(`trial combinations case count >= 120 (actual ${CASES})`, () =>
  assert.ok(CASES >= 120, `only ${CASES} cases generated`));
