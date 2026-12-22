import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parsePrompt, isBuildBrief, coreFieldsFor, describeUpdatePatch,
  extractTarget, isJunkName,
} from "../src/lib/urbis/parser.ts";
import { routeDoPrompt } from "../src/lib/urbis/do-route.ts";
import { routePrompt, destinationFor } from "../src/lib/urbis/route.ts";

/**
 * Error Hunt P0 (docs/ERROR_HUNT.md, Urbis 5-10): Do-router hijacks,
 * named search ignoring the name, dead update/delete cards for
 * page/form/module/workflow, short briefs becoming tasks, silent
 * ₹0/tomorrow creates, update target mangling + narrow patch map,
 * junk record names, narrow duplicate guard.
 */
const read = (p: string) =>
  readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const actions = read("src/app/dashboard/urbis-actions.ts");
const panel = read("src/components/urbis.tsx");
const console_ = read("src/components/urbis/console.tsx");

/* (1) Do-router hijacks: parse first, exact tool phrases only. */
test("create/generate prompts are not hijacked by tool keywords", () => {
  const cases: [string, string, string][] = [
    ["create workflow when invoice paid send whatsapp", "generate", "workflow"],
    ["create website with enquiry form and ticket support", "generate", "page"],
    ["launch campaign Diwali offer", "create", "campaign"],
    ["create automation for invoice reminder", "generate", "workflow"],
    ["create leave request for Divya tomorrow", "create", "leave"],
    ["delete workflow invoice reminder", "delete", "workflow"],
    ["create website with funnel and campaign sections", "generate", "page"],
  ];
  for (const [prompt, kind, entity] of cases) {
    assert.equal(routeDoPrompt(prompt), null, prompt);
    const p = parsePrompt(prompt);
    assert.equal(p.kind, kind, prompt);
    assert.equal(p.entity, entity, prompt);
  }
});

test("report phrasing reaches the right tool, not a create", () => {
  assert.equal(routeDoPrompt("campaign Diwali stats")?.tool,
    "campaigns.audience_stats");
  assert.equal(routeDoPrompt("campaign Diwali stats")?.resolve?.query, "Diwali");
  const stats = parsePrompt("campaign Diwali stats");
  assert.equal(stats.kind, "report");
  assert.equal(stats.targetQuery, "Diwali");
  // Bare "overdue" is not Books: invoice branch needs an invoice noun.
  assert.equal(routeDoPrompt("overdue tasks"), null);
  const overdue = parsePrompt("overdue tasks");
  assert.equal(overdue.kind, "report");
  assert.equal(overdue.entity, "task");
  assert.equal(routeDoPrompt("show overdue invoices")?.tool,
    "books.invoice_status");
  assert.equal(routeDoPrompt("how much is outstanding?")?.tool,
    "books.invoice_status");
});

test("allowlisted exact tool phrases still route to tools", () => {
  const cases: [string, string][] = [
    ["send campaign Diwali Offer", "campaigns.send"],
    ["WhatsApp Priya: your order is ready", "whatsapp.send_message"],
    ["send whatsapp to Priya: hi", "whatsapp.send_message"],
    ["create ticket printer not working", "desk.create_ticket"],
    ["create ticket about website down", "desk.create_ticket"],
    ["draft a payment reminder for Priya", "books.reminder_draft"],
    ["create task call bank for lead Priya", "crm.create_task"],
    ["qualify lead Priya", "crm.qualify_lead"],
    ["who is on leave", "people.headcount"],
  ];
  for (const [prompt, tool] of cases)
    assert.equal(routeDoPrompt(prompt)?.tool, tool, prompt);
});

/* (2) Named search uses targetQuery. */
test("named search lead/deal/task/ticket keeps the name", () => {
  const cases: [string, string, string][] = [
    ["find lead Sneha", "lead", "Sneha"],
    ["show deal Acme Website", "deal", "Acme Website"],
    ["search task call bank", "task", "Call Bank"],
    ["find ticket wifi issue", "ticket", "Wifi Issue"],
  ];
  for (const [prompt, entity, target] of cases) {
    const p = parsePrompt(prompt);
    assert.equal(p.kind, "search", prompt);
    assert.equal(p.entity, entity, prompt);
    assert.equal(p.targetQuery, target, prompt);
  }
  // answerQuery searches the named record before any count branch.
  assert.match(actions, /Named search uses the named record/);
  assert.match(actions, /parsed\.kind === "search" && parsed\.entity &&\s+TABLES\[parsed\.entity\] && parsed\.targetQuery/);
  assert.match(actions, /overdue task\(s\)/);
});

/* (3) Update/delete page/form/module/workflow: picker + execute. */
test("page/form/module/workflow are in TABLES with destinations", () => {
  for (const [entity, table] of [
    ["page", "pages"], ["form", "web_forms"],
    ["module", "custom_modules"], ["workflow", "workflows"],
  ] as const) {
    assert.match(actions, new RegExp(`${entity}: \\{ table: "${table}"`));
    assert.ok(destinationFor(entity, "x").startsWith("/dashboard/"));
  }
  for (const [prompt, entity, target] of [
    ["delete page Salon", "page", "Salon"],
    ["delete Salon page", "page", "Salon"],
    ["update form Contact add phone", "form", "Contact"],
    ["delete workflow invoice reminder", "workflow", "Invoice Reminder"],
    ["rename module Attendance to Staff Attendance", "module", "Attendance"],
    ["pause workflow invoice reminder", "workflow", "Invoice Reminder"],
    ["unpublish page Salon", "page", "Salon"],
  ] as const) {
    const p = parsePrompt(prompt);
    assert.equal(p.entity, entity, prompt);
    assert.equal(p.targetQuery, target, prompt);
    assert.ok(["update", "delete"].includes(p.kind), prompt);
  }
  // Non-patchable edits answer honestly with a deep link, never a
  // dead confirm card.
  const formEdit = parsePrompt("update form Contact add phone");
  const patch = describeUpdatePatch(formEdit);
  assert.equal(patch.patchable, false);
  assert.match(patch.reason ?? "", /Forms builder/);
  assert.match(actions, /Preview-time patchability/);
  assert.match(actions, /answerLinks: \[link\]/);
  assert.equal(describeUpdatePatch(parsePrompt("pause workflow reminders")).patchable, true);
  assert.equal(describeUpdatePatch(parsePrompt("rename page Salon to Sri Salon")).patchable, true);
});

/* (4) Short build briefs + TASK header. */
test("short briefs build; TASK header never creates a task", () => {
  for (const prompt of [
    "TASK build a coffee shop website with hero menu gallery",
    "TASK: build a coffee shop website with hero menu gallery",
    "build website hero menu gallery contact",
    "create landing page with hero and gallery",
  ]) {
    assert.equal(isBuildBrief(prompt), true, prompt);
    const p = parsePrompt(prompt);
    assert.equal(p.kind, "generate", prompt);
    assert.equal(p.entity, "page", prompt);
    assert.equal(routeDoPrompt(prompt), null, prompt);
  }
  // Explicit record commands and report questions are not briefs.
  assert.equal(isBuildBrief("create task update website hero section"), false);
  assert.equal(parsePrompt("create task update website hero section").entity, "task");
  assert.equal(isBuildBrief("show website funnel report with revenue"), false);
});

/* (5) Required-field clarify + core fields incl. empty. */
test("amount/date required clarifies instead of silent defaults", () => {
  for (const [prompt, entity] of [
    ["create invoice for Acme", "invoice"],
    ["create deal Acme", "deal"],
    ["create product Widget", "product"],
    ["create order Acme", "order"],
    ["create quote Acme", "quote"],
    ["create expense office supplies", "expense"],
  ] as const) {
    const p = parsePrompt(prompt);
    assert.equal(p.kind, "clarify", prompt);
    assert.equal(p.entity, entity, prompt);
    assert.equal(p.awaiting, "amount", prompt);
    // Answered amount completes the create.
    assert.equal(parsePrompt(`${prompt} 5000`).kind, "create", prompt);
  }
  const appt = parsePrompt("book appointment with Priya");
  assert.equal(appt.kind, "clarify");
  assert.equal(appt.awaiting, "date");
  const booked = parsePrompt("book appointment with Priya tomorrow 3pm");
  assert.equal(booked.kind, "create");
  assert.equal(booked.fields.time, "15:00");
  const leave = parsePrompt("create leave request for Divya");
  assert.equal(leave.kind, "clarify");
  assert.equal(leave.awaiting, "date");
  // Execute re-validates: no ₹0, no tomorrow default.
  assert.match(actions, /I will not create it at ₹0/);
  assert.doesNotMatch(actions, /Date\.now\(\) \+ 86400000/);
  // Clarify memory carries amount/date answers.
  assert.match(actions, /pending\.awaiting === "date"/);
  assert.match(actions, /parsed\.awaiting \?\?/);
});

test("confirm card renders core fields including empty ones", () => {
  assert.deepEqual(coreFieldsFor("invoice", "create"),
    ["name", "amount", "date"]);
  assert.deepEqual(coreFieldsFor("appointment", "clarify"),
    ["name", "date", "time", "phone"]);
  assert.match(panel, /urbisEditedFields/);
  assert.match(panel, /coreFieldsFor\(p\.entity, p\.kind\)/);
  assert.match(console_, /urbisEditedFields\(pv\)/);
  assert.match(panel, /urbisConfirmBlocked/);
  assert.match(console_, /urbisConfirmBlocked\(preview, turn\.edited, turn\.targetId\)/);
});

/* (6) Update target stripping + wider patch map. */
test("update targets strip stage/status/change phrases", () => {
  const cases: [string, string][] = [
    ["move deal Acme Website to Proposal", "Acme Website"],
    ["mark task Call bank complete", "Call Bank"],
    ["update order Acme status shipped", "Acme"],
    ["update campaign Diwali budget 10000", "Diwali"],
    ["rename project Alpha to Beta", "Alpha"],
    ["reschedule appointment Priya to tomorrow", "Priya"],
    ["update supplier Sharma Traders phone 9876543210", "Sharma Traders"],
  ];
  for (const [prompt, target] of cases)
    assert.equal(parsePrompt(prompt).targetQuery, target, prompt);
  assert.equal(extractTarget("delete page Salon", "page"), "Salon");
  // Invoice search by number; the number is not an amount.
  const inv = parsePrompt("update invoice INV-123456 paid");
  assert.equal(inv.targetQuery, "INV-123456");
  assert.equal(inv.fields.amount, undefined);
  assert.match(actions, /Invoices are found by number too/);
});

test("patch map covers campaign/project/quote/order/supplier/appointment/rename", () => {
  const patchable = [
    "update campaign Diwali budget 10000",
    "update campaign Diwali status paused",
    "update project Alpha budget 50000",
    "update project Alpha status completed",
    "update quote Acme amount 20000",
    "update order Acme status shipped",
    "update supplier Sharma Traders phone 9876543210",
    "reschedule appointment Priya to tomorrow",
    "rename project Alpha to Beta",
    "rename lead Sneha to Sneha Rao",
  ];
  for (const prompt of patchable) {
    const p = parsePrompt(prompt);
    assert.equal(p.kind, "update", prompt);
    assert.equal(describeUpdatePatch(p).patchable, true,
      `${prompt}: ${JSON.stringify(p.fields)}`);
  }
  assert.equal(parsePrompt("update order Acme status shipped").fields.status,
    "fulfilled");
  assert.equal(parsePrompt("rename project Alpha to Beta").fields.newName, "Beta");
  // Execute side of the map.
  for (const re of [/budget_paise/, /STATUS_OK/, /quote_items/,
    /patch\.starts_at/, /patch\[meta\.nameCol\]/, /describeUpdatePatch\(parsed\)\.patchable/])
    assert.match(actions, re);
});

/* (7) Junk names + duplicate guard breadth. */
test("junk names rejected for records too", () => {
  for (const prompt of ["create lead s", "create account x",
    "create product 123", "create campaign ab"]) {
    const p = parsePrompt(prompt);
    assert.equal(p.kind, "clarify", prompt);
    assert.equal(p.awaiting, "name", prompt);
  }
  assert.equal(isJunkName("s"), true);
  assert.equal(isJunkName("Sri Salon"), false);
  assert.match(actions, /Junk names rejected for records too/);
});

test("duplicate guard covers account/product/employee/supplier/campaign/project/page/form", () => {
  assert.match(actions, /const GUARDED = \["lead", "contact", "account", "product", "employee",\s+"supplier", "campaign", "project", "page", "form", "module"\]/);
  // Wired into both create and generate previews.
  assert.equal((actions.match(/duplicateWarning\(org, supabase, parsed\)/g) ?? []).length, 2);
  // Leave resolves the employee through the picker.
  assert.match(actions, /parsed\.entity === "leave"/);
  assert.match(actions, /leave_requests/);
  assert.equal(routePrompt("create leave request for Divya tomorrow").entity, "leave");
  assert.equal(destinationFor("leave", "x"), "/dashboard/people?highlight=x");
});
