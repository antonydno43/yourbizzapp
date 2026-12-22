import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveGuidedAnswers, mergeGuidedAnswers, guidedSummaryLines,
  parseGuidedList, guidedStyle, parseGuidedSections, normalizeGoal,
  formPurposeKey, formDestinationTarget, guidedNotify, parseAppUsers,
  parseAppRecords, parseAppStatus, workflowTriggerKey,
  parseWorkflowCondition, guidedCampaign, parseSequenceSteps,
  parseGstRate, parseDueDate, parseInvoiceItems, parsePriority,
  generateGuidedPage, generateFormDraft, inferModuleFields,
  moduleGuidedConfig, inferWorkflow,
} from "../src/lib/urbis/generate.ts";

test("resolve: answers map wins over flat, city/location sync, junk dropped", () => {
  const ans = resolveGuidedAnswers({
    goal: "leads", city: "Pune",
    answers: { goal: "get bookings", businessName: " Sunrise Salon ",
      notASlot: "x", sections: "services, pricing" },
  });
  assert.equal(ans.goal, "get bookings");
  assert.equal(ans.businessName, "Sunrise Salon");
  assert.equal(ans.city, "Pune");
  assert.equal(ans.location, "Pune");
  assert.equal(ans.notASlot, undefined);
  assert.deepEqual(resolveGuidedAnswers(null), {});
  assert.deepEqual(resolveGuidedAnswers({ answers: { goal: "  " } }), {});
});

test("merge: execute answers override pinned per slot, seed kept", () => {
  const merged = mergeGuidedAnswers(
    { answers: { goal: "leads", city: "Pune" }, seed: 7 },
    { answers: { goal: "sales" } });
  const ans = resolveGuidedAnswers(merged);
  assert.equal(ans.goal, "sales");
  assert.equal(ans.city, "Pune");
  assert.equal(merged.seed, 7);
});

test("summary lines use human labels, no [object Object]", () => {
  const lines = guidedSummaryLines({
    answers: { goal: "get bookings", dueDate: "in 15 days", city: "Pune" },
  });
  assert.ok(lines.includes("Goal: get bookings"));
  assert.ok(lines.includes("Due date: in 15 days"));
  assert.equal(lines.filter((l) => l.startsWith("City:")).length, 1);
});

test("list parsing: commas, arrows, and", () => {
  assert.deepEqual(parseGuidedList("New → In progress → Done"),
    ["New", "In progress", "Done"]);
  assert.deepEqual(parseGuidedList("services, pricing and gallery"),
    ["services", "pricing", "gallery"]);
});

test("style answer maps to theme + tone; exact theme key wins", () => {
  assert.deepEqual(guidedStyle("dark"), { theme: "dark" });
  assert.equal(guidedStyle("premium and elegant").theme, "dark");
  assert.equal(guidedStyle("premium and elegant").tone, "premium");
  assert.equal(guidedStyle("clean minimal white").theme, "minimal");
  assert.equal(guidedStyle("warm friendly").tone, "friendly");
  assert.deepEqual(guidedStyle("something unrecognisable"), {});
});

test("goal phrases normalise", () => {
  assert.equal(normalizeGoal("get bookings"), "booking");
  assert.equal(normalizeGoal("sell products online"), "sales");
  assert.equal(normalizeGoal("calls on WhatsApp"), "calls");
  assert.equal(normalizeGoal("more walk-ins"), "visit");
  assert.equal(normalizeGoal("collect enquiries"), "leads");
  assert.equal(normalizeGoal("banana"), null);
});

test("sections answer maps to block types, unknown reported", () => {
  const { sections, unknown } = parseGuidedSections(
    "about, our services, prices, reviews, contact, hologram");
  assert.deepEqual(sections,
    ["about", "services", "pricing", "testimonials", "contact"]);
  assert.deepEqual(unknown, ["hologram"]);
});

test("page build: answers steer name, city, goal CTA, style, sections", () => {
  const draft = generateGuidedPage(
    "create a website for my salon", "Workspace Name",
    { answers: {
        businessName: "Sunrise Salon", city: "Pune",
        goal: "sell products", style: "premium dark",
        sections: "about, services, pricing, gallery, faq, contact",
      }, seed: 42 },
    { orgName: "Workspace Name" }, { seed: 42 });
  assert.equal(draft.title, "Sunrise Salon");
  assert.equal(draft.meta.location, "Pune");
  assert.equal(draft.meta.goal, "sales");
  assert.equal(draft.theme, "dark");
  assert.equal(draft.meta.tone, "premium");
  const types = draft.blocks.map((b) => b.type);
  assert.equal(types[0], "hero");
  assert.equal(types[types.length - 1], "footer");
  // Only the chosen sections (plus hero/footer) are included.
  assert.deepEqual([...new Set(types)].sort(),
    ["about", "contact", "faq", "footer", "gallery", "hero", "pricing", "services"]);
  // Goal emphasis: pricing (sales) is pulled early.
  assert.ok(types.indexOf("pricing") <= 2, types.join(","));
  // CTA lands on pricing for a sales goal.
  const hero = draft.blocks.find((b) => b.type === "hero")!;
  assert.equal(hero.ctaHref, "#section-pricing");
  // City reaches copy (footer at minimum).
  const footer = draft.blocks.find((b) => b.type === "footer")!;
  assert.match(String(footer.text), /Pune/);
  assert.equal(draft.meta.guided?.businessName, "Sunrise Salon");
});

test("page build: booking goal CTA + form emphasis, unknown section noted", () => {
  const draft = generateGuidedPage(
    "create a website for my clinic", "Clinic",
    { answers: { goal: "book appointments",
        sections: "about, gallery, faq, booking form, contact, hologram" },
      seed: 3 },
    { orgName: "Clinic" }, { seed: 3 });
  const types = draft.blocks.map((b) => b.type);
  assert.ok(types.includes("form"));
  assert.ok(types.indexOf("form") <= 2, types.join(","));
  assert.ok((draft.meta.assumptions ?? [])
    .some((a) => a.includes("hologram")));
});

test("form purpose/destination/notify mapping", () => {
  assert.equal(formPurposeKey("job application"), "job-application");
  assert.equal(formPurposeKey("support requests"), "support");
  assert.equal(formPurposeKey("newsletter signup"), "newsletter");
  assert.equal(formPurposeKey("get a quote"), "quote");
  assert.equal(formPurposeKey("banana"), null);
  assert.equal(formDestinationTarget("CRM lead")?.target, "lead");
  assert.equal(formDestinationTarget("Desk ticket")?.target, "ticket");
  const store = formDestinationTarget("store orders");
  assert.equal(store?.target, "store");
  assert.equal(store?.mappable, false);
  assert.deepEqual(guidedNotify("email me at Owner@Example.com"),
    { mode: "email", email: "owner@example.com", raw: "email me at Owner@Example.com" });
  assert.equal(guidedNotify("WhatsApp me")?.mode, "whatsapp");
  assert.equal(guidedNotify("nobody")?.mode, "none");
});

test("form draft: purpose answer replaces field set and title", () => {
  const support = generateFormDraft("create a form", {
    answers: { formPurpose: "support requests",
      formDestination: "Desk ticket", businessName: "Acme", city: "Pune" },
  });
  assert.equal(support.name, "Support Request");
  assert.match(support.headline, /Acme/);
  assert.match(support.description, /Pune/);
  assert.ok(support.fields.some((f) => f.key === "priority"));
  assert.equal(support.destination?.target, "ticket");

  const jobs = generateFormDraft("create a form for my company", {
    answers: { formPurpose: "job application" },
  });
  assert.equal(jobs.purpose, "job-application");
  assert.notEqual(jobs.name, "Enquiry Form");
});

test("module answers: status options, entities, permissions", () => {
  const guided = { answers: {
    appStatus: "Received → In repair → Ready → Delivered",
    appRecords: "vehicles, customers, invoices",
    appUsers: "only managers and staff",
  } };
  const fields = inferModuleFields("create a vehicle service tracker", guided);
  const status = fields.find((f) => f.key === "status")!;
  assert.deepEqual(status.options,
    ["Received", "In repair", "Ready", "Delivered"]);
  assert.ok(fields.some((f) => f.key === "customer_ref"));
  assert.ok(fields.some((f) => f.key === "invoice_ref"));

  const users = parseAppUsers("only managers and staff")!;
  assert.ok(users.permissions.view.includes("manager"));
  assert.ok(users.permissions.edit.includes("rep"));
  assert.ok(!users.permissions.view.includes("viewer"));
  assert.ok(users.permissions.delete.includes("manager"));
  assert.ok(!users.permissions.delete.includes("rep"));

  const external = parseAppUsers("our customers and the team")!;
  assert.deepEqual(external.external, ["customers"]);
  assert.match(external.summary, /no workspace role/);

  const config = moduleGuidedConfig(guided)!;
  assert.deepEqual(config.entities, ["Vehicles", "Customers", "Invoices"]);
  assert.ok((config.permissions as { view: string[] }).view.includes("manager"));
  assert.deepEqual(parseAppStatus("only one"), []);
  assert.deepEqual(parseAppRecords(""), []);
});

test("workflow answers override trigger/action, condition, approver", () => {
  const w = inferWorkflow("create a workflow", { answers: {
    trigger: "when a form is submitted",
    action: "send a WhatsApp and notify the team",
    condition: "source is website",
    approver: "Priya (manager)",
  } });
  assert.equal(w.trigger, "form.submitted");
  const types = w.actions.map((a) => a.type);
  assert.equal(types[0], "approval"); // approval step first
  assert.match(JSON.stringify(w.actions[0]), /Priya/);
  assert.ok(types.includes("send_whatsapp"));
  assert.ok(types.includes("notify_team"));
  assert.deepEqual(w.conditions, { field: "source", equals: "website" });
  assert.ok(w.summary.some((s) => /run pauses/.test(s)));

  const vague = inferWorkflow("create a workflow", { answers: {
    trigger: "new lead", condition: "only for big customers",
    action: "send a gift hamper",
  } });
  assert.equal(vague.trigger, "lead.created");
  assert.deepEqual(vague.conditions, { note: "only for big customers" });
  assert.ok(vague.summary.some((s) => /will not filter/.test(s)));
  assert.ok(vague.summary.some((s) => /follow-up task/.test(s)));
  assert.equal(workflowTriggerKey("invoice overdue"), "invoice.overdue");
  assert.deepEqual(
    parseWorkflowCondition("stage in Proposal, Negotiation")?.conditions,
    { field: "stage", in: ["Proposal", "Negotiation"] });
});

test("campaign channel/audience mapping", () => {
  const c = guidedCampaign("WhatsApp", "hot leads from website");
  assert.equal(c.type, "whatsapp");
  assert.equal(c.segment.audience, "hot leads from website");
  assert.equal(c.segment.min_score, 70);
  assert.equal(c.segment.source, "website");
  const sms = guidedCampaign("SMS", "everyone");
  assert.equal(sms.type, "other");
  assert.ok(sms.notes.some((n) => /SMS is not/.test(n)));
});

test("sequence steps: count, list, channel", () => {
  const steps = parseSequenceSteps("4 steps", "WhatsApp", "Diwali offer");
  assert.equal(steps.length, 4);
  assert.ok(steps.every((s) => s.step_kind === "whatsapp"));
  assert.equal(steps[0].delay_days, 0);
  assert.ok(steps[3].delay_days > steps[1].delay_days);
  const named = parseSequenceSteps("welcome, reminder, last chance", "email");
  assert.deepEqual(named.map((s) => s.subject),
    ["Welcome", "Reminder", "Last chance"]);
  assert.deepEqual(parseSequenceSteps("some steps", "email"), []);
  assert.equal(parseSequenceSteps("three", "call").length, 3);
});

test("invoice answers: gst, due date, items, priority", () => {
  assert.deepEqual(parseGstRate("18% GST"), { rate: 18, inclusive: false });
  assert.deepEqual(parseGstRate("5% included"), { rate: 5, inclusive: true });
  assert.deepEqual(parseGstRate("no GST"), { rate: 0, inclusive: false });
  assert.equal(parseGstRate("standard"), null);

  const today = new Date(Date.UTC(2026, 11, 22));
  assert.equal(parseDueDate("in 15 days", today), "2027-01-06");
  assert.equal(parseDueDate("tomorrow", today), "2026-12-23");
  assert.equal(parseDueDate("end of month", today), "2026-12-31");
  assert.equal(parseDueDate("25 Dec", today), "2026-12-25");
  assert.equal(parseDueDate("2027-01-15", today), "2027-01-15");
  assert.equal(parseDueDate("whenever", today), null);

  const items = parseInvoiceItems("2 x Chairs @ ₹5,000, Table 12000 and Lamp");
  assert.deepEqual(items, [
    { description: "Chairs", qty: 2, unitPrice: 5000 },
    { description: "Table", qty: 1, unitPrice: 12000 },
    { description: "Lamp", qty: 1, unitPrice: 0 },
  ]);
  assert.equal(parsePriority("urgent please"), "urgent");
  assert.equal(parsePriority("low"), "low");
  assert.equal(parsePriority("whenever"), "low");
  assert.equal(parsePriority("banana"), null);
});

test("questioning-UI option values all map (questions.ts contract)", () => {
  // goal / style / sections presets
  assert.equal(normalizeGoal("book"), "booking");
  assert.equal(normalizeGoal("buy"), "sales");
  assert.equal(normalizeGoal("enquire"), "leads");
  assert.equal(guidedStyle("warm").tone, "friendly");
  assert.equal(guidedStyle("playful").tone, "bold");
  assert.deepEqual(parseGuidedSections("standard").sections,
    ["about", "services", "testimonials", "contact"]);
  assert.ok(parseGuidedSections("booking").sections.includes("form"));
  assert.ok(parseGuidedSections("shop").sections.includes("products"));
  assert.deepEqual(parseGuidedSections("minimal").sections, ["about", "contact"]);
  // form slots
  assert.equal(formPurposeKey("enquiry"), "generic-lead");
  assert.equal(formPurposeKey("booking"), "booking");
  assert.equal(formPurposeKey("admission"), "school-admissions");
  assert.equal(formDestinationTarget("crm_lead")?.target, "lead");
  assert.equal(formDestinationTarget("desk_ticket")?.target, "ticket");
  assert.match(formDestinationTarget("store_only")!.label, /responses in Forms/);
  const bookingForm = generateFormDraft("create a form",
    { answers: { formPurpose: "booking" } });
  assert.equal(bookingForm.name, "Booking Form");
  assert.ok(bookingForm.fields.some((f) => f.key === "preferred_date"));
  // module slots
  assert.deepEqual(parseAppStatus("approval"),
    ["Pending", "Approved", "Rejected"]);
  assert.deepEqual(parseAppStatus("pipeline"),
    ["New", "Contacted", "Quoted", "Won", "Lost"]);
  const noStatus = inferModuleFields("create a tracker",
    { answers: { appStatus: "none" } });
  assert.ok(!noStatus.some((f) => f.key === "status"));
  const team = parseAppUsers("team")!;
  assert.ok(team.permissions.edit.includes("rep"));
  assert.ok(!team.permissions.view.includes("viewer"));
  const onlyMe = parseAppUsers("only_me")!;
  assert.deepEqual(onlyMe.permissions.view, ["owner", "admin"]);
  const customers = parseAppUsers("customers")!;
  assert.deepEqual(customers.external, ["customers"]);
  assert.ok(!customers.permissions.view.includes("viewer"));
  // appRecords as a field list (what the UI asks)
  const fields = inferModuleFields("create a service tracker", { answers: {
    appRecords: "customer name, phone, service, amount, date, status",
    appStatus: "approval",
  } });
  const byKey = Object.fromEntries(fields.map((f) => [f.key, f]));
  assert.equal(byKey.amount.type, "number");
  assert.equal(byKey.date.type, "date");
  assert.deepEqual(byKey.status.options, ["Pending", "Approved", "Rejected"]);
  assert.ok(byKey.service);
  // workflow slots
  assert.deepEqual(parseWorkflowCondition("always"),
    { conditions: {}, enforced: true });
  assert.deepEqual(parseWorkflowCondition("urgent_only")?.conditions,
    { field: "priority", in: ["high", "urgent"] });
  assert.equal(parseWorkflowCondition("high_value")?.enforced, false);
  const w = inferWorkflow("create a workflow", { answers: {
    trigger: "lead.created", action: "send_email", condition: "always",
  } });
  assert.deepEqual(w.actions.map((a) => a.type), ["send_email"]);
  assert.deepEqual(w.conditions, {});
  // campaign / sequence / invoice slots
  assert.equal(guidedCampaign("both", "leads").type, "email");
  assert.equal(parseSequenceSteps("3", "both").length, 3);
  assert.deepEqual(parseGstRate("0"), { rate: 0, inclusive: false });
  assert.deepEqual(parseGstRate("18"), { rate: 18, inclusive: false });
  const today = new Date(Date.UTC(2026, 11, 22));
  assert.equal(parseDueDate("7_days", today), "2026-12-29");
  assert.equal(parseDueDate("15_days", today), "2027-01-06");
});
