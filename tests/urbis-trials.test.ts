import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePrompt } from "../src/lib/urbis/parser.ts";

/**
 * Urbis prompt trials — fixture-based efficiency suite (no live data).
 * Each row: prompt, expected kind, expected entity, expected fields.
 * Fixed "now" = Fri 18 Dec 2026 IST-ish for deterministic dates.
 */
const NOW = new Date("2026-12-18T10:00:00+05:30");
type Row = [string, string, string | null, Record<string, string | number>?];
const ROWS: Row[] = [
  // --- create lead variants ---
  ["Add lead Ramesh Kumar phone 9876543210 from Chennai", "create", "lead", { name: "Ramesh Kumar", phone: "9876543210", city: "Chennai" }],
  ["add a new lead Sneha", "create", "lead", { name: "Sneha" }],
  ["please create lead Priya Sharma mobile 8765432109", "create", "lead", { name: "Priya Sharma", phone: "8765432109" }],
  ["new enquiry from Karthik 7654321098 Madurai", "create", "lead", { phone: "7654321098", city: "Madurai" }],
  ["register lead Anitha email anitha@gmail.com", "create", "lead", { name: "Anitha", email: "anitha@gmail.com" }],
  ["lead add pannu Vijay phone 6543210987", "create", "lead", { phone: "6543210987" }],
  ["naya lead banao Rohit phone 9876501234", "create", "lead", { phone: "9876501234" }],
  ["add prospect Deepa from Coimbatore", "create", "lead", { name: "Deepa", city: "Coimbatore" }],
  ["create lead", "clarify", "lead"],
  ["add lead phone 9876543210", "clarify", "lead"],
  // --- contact / account / customer context ---
  ["add contact Sneha R phone 9876543210", "create", "contact", { name: "Sneha R" }],
  ["create account Sri Corp from Chennai", "create", "account", { name: "Sri Corp", city: "Chennai" }],
  ["add company Acme Traders", "create", "account", { name: "Acme Traders" }],
  ["add customer Ramesh phone 9876543210", "create", "contact", { name: "Ramesh", phone: "9876543210" }],
  ["add customer Sri Corp Ltd", "create", "account"],
  ["new client Green Valley Hospital", "create", "account"],
  // --- deals + amounts ---
  ["Create deal Sri Corp 1.5 lakh stage Proposal", "create", "deal", { name: "Sri Corp", amount: 150000, stage: "Proposal" }],
  ["add deal Acme 50k", "create", "deal", { amount: 50000 }],
  ["new deal for Green Valley worth 2.5 lakh", "create", "deal", { amount: 250000 }],
  ["create opportunity Zenith 1 crore", "create", "deal", { amount: 10000000 }],
  ["add deal Metro Retail ₹1,50,000", "create", "deal", { amount: 150000 }],
  ["create deal Orbit Labs Rs 75000 closing tomorrow", "create", "deal", { amount: 75000 }],
  ["move Sri Corp deal to Negotiation", "update", "deal", { stage: "Negotiation" }],
  ["move deal Acme to proposal stage", "update", "deal", { stage: "Proposal" }],
  ["change deal Acme amount to 2 lakh", "update", "deal", { amount: 200000 }],
  ["mark deal Sri Corp closed won", "update", "deal", { stage: "Closed Won" }],
  ["delete deal Acme", "delete", "deal"],
  ["remove the deal Zenith", "delete", "deal"],
  // --- invoices / bills ---
  ["Create invoice for Sri Corp 50000 plus GST", "create", "invoice", { name: "Sri Corp", amount: 50000, gst: 18 }],
  ["make a bill for Acme Traders 25000 with 12% GST", "create", "invoice", { amount: 25000, gst: 12 }],
  ["raise invoice Zenith ₹75,000", "create", "invoice", { amount: 75000 }],
  ["bill customer Meena 4999", "create", "invoice", { amount: 4999 }],
  ["create invoice 5000", "clarify", "invoice"],
  ["mark invoice Sri Corp paid", "update", "invoice"],
  ["show overdue invoices", "report", "invoice"],
  ["how much outstanding amount", "report", null],
  ["total collection this month", "report", null],
  // --- tasks / reminders / dates ---
  ["Remind me to call Ramesh tomorrow", "create", "task", { date: "2026-12-19" }],
  ["add task send quotation due 25 Dec", "create", "task", { date: "2026-12-25" }],
  ["create task follow up in 3 days", "create", "task", { date: "2026-12-21" }],
  ["new task prepare report next Monday", "create", "task", { date: "2026-12-21" }],
  ["add task call supplier day after tomorrow", "create", "task", { date: "2026-12-20" }],
  ["add task urgent priority fix server", "create", "task", { priority: "urgent" }],
  ["mark task send quotation complete", "update", "task"],
  ["complete task call Ramesh", "update", "task"],
  ["delete task old reminder", "delete", "task"],
  ["show pending tasks", "report", "task"],
  ["how many open tasks", "report", "task"],
  // --- tickets ---
  ["create ticket printer not working high priority", "create", "ticket", { priority: "high" }],
  ["raise a complaint for Acme login issue", "create", "ticket"],
  ["open ticket website down urgent", "create", "ticket", { priority: "urgent" }],
  ["close ticket printer issue", "update", "ticket"],
  ["resolve case login issue", "update", "ticket"],
  ["how many open tickets", "report", "ticket"],
  // --- products / employees / appointments ---
  ["add product Cotton Shirt price 999", "create", "product", { amount: 999 }],
  ["new item Rice Bag 25kg price 1400", "create", "product", { amount: 1400 }],
  ["update product Cotton Shirt price 1099", "update", "product", { amount: 1099 }],
  ["add employee Kavitha phone 9876543210", "create", "employee", { name: "Kavitha" }],
  ["register staff member Arun Kumar", "create", "employee"],
  ["book appointment for Meena tomorrow", "create", "appointment", { date: "2026-12-19" }],
  ["schedule meeting with Sri Corp on 25 Dec", "create", "appointment", { date: "2026-12-25" }],
  // No date = clarify, never a silent "tomorrow" booking.
  ["add appointment Ramesh 9876543210", "clarify", "appointment", { phone: "9876543210" }],
  // --- delete / disambiguation safety ---
  ["delete lead Sneha", "delete", "lead", { name: "Sneha" }],
  ["remove contact Sneha R", "delete", "contact"],
  ["erase lead old test", "delete", "lead"],
  ["Sneha lead delete pannu", "delete", "lead"],
  ["lead hatao Sneha", "delete", "lead"],
  ["delete Sneha", "clarify", null],
  ["remove Ramesh", "clarify", null],
  ["don't delete lead Sneha", "clarify", "lead"],
  ["do not create lead Test", "clarify", "lead"],
  ["never delete contact Priya", "clarify", "contact"],
  // --- search / report ---
  ["find lead Sneha", "search", "lead"],
  ["search contacts Priya", "search", "contact"],
  ["show leads from Chennai", "search", "lead", { city: "Chennai" }],
  ["list deals", "search", "deal"],
  ["how many hot leads?", "report", "lead"],
  ["how many leads total", "report", "lead"],
  ["show deals summary", "report", "deal"],
  ["total sales", "report", null],
  ["find Sneha", "search", null],
  ["who is Ramesh", "search", null],
  // --- update contact details ---
  ["update lead Sneha phone 9876543210", "update", "lead", { phone: "9876543210" }],
  ["change contact Priya email priya@x.com", "update", "contact", { email: "priya@x.com" }],
  ["assign task call Ramesh to Priya", "update", "task"],
  // --- generation ---
  ["Create a page for my salon with services and prices", "generate", "page"],
  ["make website for Sri Clinic", "generate", "page"],
  ["create landing page for agency", "generate", "page"],
  ["create form for appointment booking", "generate", "form"],
  ["make a form to collect feedback", "generate", "form"],
  ["create module to track vehicle service", "generate", "module"],
  ["create app for inventory checking", "generate", "module"],
  ["when lead created send whatsapp", "generate", "workflow"],
  ["create workflow when deal won create task", "generate", "workflow"],
  ["automation: when invoice overdue send email", "generate", "workflow"],
  // --- misc / clarify safety ---
  ["hello", "clarify", null],
  ["what can you do", "clarify", null],
  ["add Ramesh", "clarify", null],
  ["create lead and deal for Sri Corp", "clarify", null],
  ["please add lead Divya from Salem source referral", "create", "lead", { city: "Salem", source: "referral" }],
  ["add lead Manoj +91 98765 43210", "create", "lead", { phone: "9876543210" }],
  ["create deal for Acme 3 lakh expected close Dec 25", "create", "deal", { amount: 300000, date: "2026-12-25" }],
  ["add task pay rent on 1 Jan", "create", "task", { date: "2027-01-01" }],
  ["remind me tomorrow", "create", "task", { date: "2026-12-19" }],
  ["show me overdue bills", "report", "invoice"],
  ["list all customers", "search", "account"],
  ["delete product old item", "delete", "product"],
  ["update employee Kavitha phone 8765432109", "update", "employee", { phone: "8765432109" }],
  ["create ticket for Sri Corp billing doubt", "create", "ticket"],
  ["add note for lead Sneha called today", "clarify", "note"],
  ["make new lead Harini from Trichy", "create", "lead", { name: "Harini", city: "Trichy" }],
  ["insert lead Gokul", "create", "lead", { name: "Gokul" }],
  ["deal create pannu Sri Corp 1 lakh", "create", "deal", { amount: 100000 }],
  ["invoice banao Acme 10000", "create", "invoice", { amount: 10000 }],
  ["kaattu overdue invoices", "report", "invoice"],
  ["dikhao pending tasks", "report", "task"],
];

for (const [prompt, kind, entity, fields] of ROWS) {
  test(`trial: ${prompt}`, () => {
    const p = parsePrompt(prompt, NOW);
    assert.equal(p.kind, kind, `kind ${p.kind} != ${kind} (entity=${p.entity}, fields=${JSON.stringify(p.fields)})`);
    assert.equal(p.entity, entity, `entity ${p.entity} != ${entity}`);
    for (const [k, v] of Object.entries(fields ?? {})) {
      assert.equal(p.fields[k], v, `field ${k}: ${p.fields[k]} != ${v}`);
    }
  });
}
test("trial count >= 100", () => assert.ok(ROWS.length >= 100, `${ROWS.length}`));
