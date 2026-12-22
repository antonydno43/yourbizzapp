import { test } from "node:test";
import assert from "node:assert/strict";
import {
  questionsForRequest, applyGuidedAnswers, GUIDED_SLOT_IDS,
} from "../src/lib/urbis/questions.ts";

const ids = (qs: { id: string }[]) => qs.map((q) => q.id);
const ask = (entity: string, prompt: string, fields = {}, kind = "generate") =>
  questionsForRequest({ entity, kind, prompt, fields });

test("slot id catalogue is exactly the contract list", () => {
  assert.deepEqual(GUIDED_SLOT_IDS, [
    "businessName", "city", "style", "goal", "sections",
    "formPurpose", "formDestination", "notify",
    "appUsers", "appRecords", "appStatus",
    "trigger", "condition", "action", "approver",
    "channel", "audience", "steps", "items", "gst", "dueDate",
    "priority", "assignee",
  ]);
});

test("website: bare prompt asks name→city→goal→style→sections, max 5", () => {
  const qs = ask("page", "build a website for my salon");
  assert.deepEqual(ids(qs), ["businessName", "city", "goal", "style", "sections"]);
  assert.equal(qs[0].kind, "text");
  assert.ok(qs[0].placeholder);
});

test("website: only missing slots — answered ones are not re-asked", () => {
  const qs = ask("page",
    "build a warm website for Sri Salon in Chennai where customers book appointments");
  assert.deepEqual(ids(qs), ["sections"]);
  const none = ask("page",
    "build a warm website for Sri Salon in Chennai, customers book appointments, " +
    "with hero, services, gallery and contact sections");
  assert.deepEqual(ids(none), []);
  // Parsed fields count as answered too.
  const fromFields = ask("page", "build a website",
    { name: "Sri Salon", city: "Chennai", goal: "book", style: "warm", sections: "standard" });
  assert.deepEqual(ids(fromFields), []);
});

test("website: goal/style options tailored with one recommended", () => {
  const qs = ask("page", "build a website for my salon");
  const goal = qs.find((q) => q.id === "goal")!;
  assert.deepEqual(goal.options!.map((o) => o.value),
    ["book", "buy", "enquire", "call", "visit"]);
  assert.equal(goal.options!.filter((o) => o.recommended).length, 1);
  assert.equal(goal.options!.find((o) => o.recommended)!.value, "book"); // salon
  const style = qs.find((q) => q.id === "style")!;
  assert.deepEqual(style.options!.map((o) => o.value),
    ["warm", "modern", "bold", "minimal", "playful"]);
  assert.equal(style.options!.find((o) => o.recommended)!.value, "warm");
  const shop = ask("page", "build a website for my boutique store");
  assert.equal(shop.find((q) => q.id === "goal")!
    .options!.find((o) => o.recommended)!.value, "buy");
});

test("long structured brief: 0 questions, or 1 for a blank name slot", () => {
  const brief = "Create a warm and welcoming website for a coffee shop called Brew House " +
    "in Chennai. Vibe: cozy and modern. Colour palette: espresso brown, cream and sage. " +
    "Typography: elegant serif headings with clean sans body. Sections: hero with tagline " +
    "and buttons View Menu and Visit Us, about our story, menu with prices, gallery of " +
    "photos, testimonials from regulars, opening hours, location map, contact form and " +
    "newsletter signup in the footer. Sticky navigation with logo left and links right. " +
    "Customers should book a table or call us. Mobile first, fast loading, SEO for Chennai.";
  assert.ok(brief.length > 400);
  assert.deepEqual(ids(ask("page", brief)), []);
  const blankName = brief.replace("called Brew House", "called [Shop Name]");
  assert.deepEqual(ids(ask("page", blankName)), ["businessName"]);
});

test("form: purpose→destination→notify, missing only", () => {
  assert.deepEqual(ids(ask("form", "create a form")),
    ["formPurpose", "formDestination", "notify"]);
  assert.deepEqual(ids(ask("form", "create an enquiry form")),
    ["formDestination", "notify"]);
  assert.deepEqual(ids(ask("form",
    "create an enquiry form, create a CRM lead from each submission and email me")),
    []);
  const dest = ask("form", "create a support form")
    .find((q) => q.id === "formDestination")!;
  assert.deepEqual(dest.options!.map((o) => o.value),
    ["crm_lead", "desk_ticket", "store_only"]);
  assert.equal(dest.options!.find((o) => o.recommended)!.value, "desk_ticket");
});

test("module/app: users→records→status, missing only", () => {
  assert.deepEqual(ids(ask("module", "create an app to track repairs")),
    ["appUsers", "appRecords", "appStatus"]);
  assert.deepEqual(ids(ask("module",
    "create an app for my team to track repairs with fields: customer name, phone, " +
    "device, amount, status pending to approved")), []);
});

test("workflow: trigger→condition→action; approver only when approval asked", () => {
  const bare = ask("workflow", "create a workflow");
  assert.deepEqual(ids(bare), ["trigger", "condition", "action"]);
  const trig = bare.find((q) => q.id === "trigger")!;
  assert.ok(trig.options!.every((o) => /^[a-z_]+\.[a-z_]+$/.test(o.value)),
    "trigger options are real workflow events");
  assert.ok(trig.options!.some((o) => o.value === "lead.created" && o.recommended));
  const act = bare.find((q) => q.id === "action")!;
  assert.deepEqual(act.options!.map((o) => o.value),
    ["send_email", "send_whatsapp", "create_task", "create_ticket", "notify_team"]);
  // Fully specified: nothing to ask, no condition/approver nagging.
  assert.deepEqual(ids(ask("workflow",
    "when an invoice is paid send a whatsapp message")), []);
  // Trigger given, action missing → only action.
  assert.deepEqual(ids(ask("workflow",
    "create a workflow when a new lead is created")), ["action"]);
  // Approval mentioned but approver unnamed → approver asked.
  assert.deepEqual(ids(ask("workflow",
    "when a deal is won send an email after manager approval")), ["approver"]);
});

test("campaign channel→audience; sequence steps→channel", () => {
  assert.deepEqual(ids(ask("campaign", "create a Diwali campaign", {}, "create")),
    ["channel", "audience"]);
  assert.deepEqual(ids(ask("campaign",
    "create an email campaign to all customers", {}, "create")), []);
  const ch = ask("campaign", "create a campaign", {}, "create")
    .find((q) => q.id === "channel")!;
  assert.deepEqual(ch.options!.map((o) => o.value), ["email", "whatsapp", "both"]);
  assert.deepEqual(ids(ask("sequence", "create a welcome sequence", {}, "create")),
    ["steps", "channel"]);
  assert.deepEqual(ids(ask("sequence",
    "create a 3 steps email sequence", {}, "create")), []);
});

test("invoice items→gst→dueDate; gst options and 0% respected", () => {
  assert.deepEqual(ids(ask("invoice", "create an invoice for Acme", { name: "Acme" }, "create")),
    ["items", "gst", "dueDate"]);
  assert.deepEqual(ids(ask("invoice", "create invoice Acme ₹5000 plus gst due tomorrow",
    { name: "Acme", amount: 5000, gst: 18, date: "2026-12-23" }, "create")), []);
  // gst 0 is a real answer, not a missing slot.
  assert.deepEqual(ids(ask("invoice", "create invoice Acme",
    { name: "Acme", amount: 5000, gst: 0, date: "2026-12-23" }, "create")), []);
  const gst = ask("invoice", "create an invoice", {}, "create")
    .find((q) => q.id === "gst")!;
  assert.deepEqual(gst.options!.map((o) => o.value), ["0", "5", "12", "18", "28"]);
  assert.equal(gst.options!.find((o) => o.recommended)!.value, "18");
});

test("ticket priority→assignee only if missing; task only due date", () => {
  assert.deepEqual(ids(ask("ticket", "create a ticket printer is broken", {}, "create")),
    ["priority", "assignee"]);
  assert.deepEqual(ids(ask("ticket",
    "create an urgent priority ticket assign to Priya", {}, "create")), []);
  assert.deepEqual(ids(ask("task", "create a task call the bank", {}, "create")),
    ["dueDate"]);
  assert.deepEqual(ids(ask("task", "create a task call the bank tomorrow", {}, "create")),
    []);
});

test("record creates and non-build kinds are not interrogated", () => {
  for (const e of ["lead", "contact", "deal", "product", "employee",
                   "appointment", "project", "quote", "order", "supplier"])
    assert.deepEqual(ids(ask(e, `create a ${e}`, {}, "create")), [], e);
  for (const kind of ["search", "report", "update", "delete", "clarify", "unknown"])
    assert.deepEqual(ids(ask("page", "website", {}, kind)), [], kind);
  // No style questions ever leak into record creates.
  assert.ok(!ids(ask("lead", "add a lead", {}, "create")).includes("style"));
});

test("entity inference when caller has not classified", () => {
  assert.deepEqual(ids(questionsForRequest(
    { kind: "generate", prompt: "build a website for my salon" })),
    ["businessName", "city", "goal", "style", "sections"]);
  assert.deepEqual(ids(questionsForRequest(
    { entity: null, kind: "generate", prompt: "when a new lead is created" })),
    ["action"]);
});

test("every choice slot has exactly one recommended option", () => {
  const prompts: [string, string][] = [
    ["page", "build a website"], ["form", "create a form"],
    ["module", "create an app"], ["workflow", "create a workflow"],
    ["campaign", "create a campaign"], ["sequence", "create a sequence"],
    ["invoice", "create an invoice"], ["ticket", "create a ticket"],
  ];
  for (const [e, p] of prompts)
    for (const q of ask(e, p, {}, "create")) {
      assert.ok(GUIDED_SLOT_IDS.includes(q.id), q.id);
      assert.ok(q.label && q.question, q.id);
      if (q.kind === "choice") {
        assert.ok(q.options!.length >= 2, q.id);
        assert.equal(q.options!.filter((o) => o.recommended).length, 1, q.id);
      }
    }
});

test("applyGuidedAnswers maps answers into fields", () => {
  const out = applyGuidedAnswers({}, {
    businessName: "Sri Salon", city: "Chennai", goal: "book",
    style: "warm", sections: "standard", formPurpose: "enquiry",
    formDestination: "crm_lead", notify: "email", appUsers: "team",
    appRecords: "name, phone, status", appStatus: "simple",
    trigger: "lead.created", condition: "always", action: "send_email",
    approver: "Priya", channel: "both", audience: "leads",
    steps: "3", items: "Design ₹25000", gst: "18",
    priority: "high", assignee: "Priya",
  });
  assert.equal(out.name, "Sri Salon");
  assert.equal(out.businessName, "Sri Salon");
  assert.equal(out.city, "Chennai");
  assert.equal(out.goal, "book");
  assert.equal(out.style, "warm");
  assert.equal(out.tone, "warm");
  assert.equal(out.sections, "standard");
  assert.equal(out.formPurpose, "enquiry");
  assert.equal(out.purpose, "enquiry");
  assert.equal(out.formDestination, "crm_lead");
  assert.equal(out.destination, "crm_lead");
  assert.equal(out.notify, "email");
  assert.equal(out.appUsers, "team");
  assert.equal(out.appRecords, "name, phone, status");
  assert.equal(out.appStatus, "simple");
  assert.equal(out.trigger, "lead.created");
  assert.equal(out.triggerEvent, "lead.created");
  assert.equal(out.condition, "always");
  assert.equal(out.action, "send_email");
  assert.equal(out.approver, "Priya");
  assert.equal(out.channel, "both");
  assert.equal(out.audience, "leads");
  assert.equal(out.steps, 3);
  assert.equal(out.items, "Design ₹25000");
  assert.equal(out.gst, 18);
  assert.equal(out.priority, "high");
  assert.equal(out.assignee, "Priya");
});

test("applyGuidedAnswers: dueDate becomes an ISO date; gst 0 stays 0", () => {
  const out = applyGuidedAnswers({}, { dueDate: "15_days", gst: "0" });
  assert.match(String(out.dueDate), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(out.date, out.dueDate);
  assert.equal(out.gst, 0);
  const typed = applyGuidedAnswers({}, { dueDate: "2027-01-15" });
  assert.equal(typed.dueDate, "2027-01-15");
});

test("applyGuidedAnswers never overwrites prompt-given fields", () => {
  const before = { name: "Prompt Name", gst: 5, date: "2026-12-25", tone: "neutral" };
  const out = applyGuidedAnswers(before, {
    businessName: "Answer Name", gst: "18", dueDate: "7_days", style: "bold",
  });
  assert.equal(out.name, "Prompt Name");
  assert.equal(out.gst, 5);
  assert.equal(out.date, "2026-12-25");
  assert.equal(out.dueDate, undefined);
  // A default "neutral" tone is not a user answer — style may fill it.
  assert.equal(out.style, "bold");
  assert.equal(out.tone, "bold");
  // Input not mutated; empty/unknown answers ignored.
  assert.deepEqual(before, { name: "Prompt Name", gst: 5, date: "2026-12-25", tone: "neutral" });
  assert.deepEqual(applyGuidedAnswers({ a: 1 }, { city: "  ", bogus: "x" }), { a: 1 });
});
