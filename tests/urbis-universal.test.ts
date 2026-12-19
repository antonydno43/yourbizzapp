import { test } from "node:test";
import assert from "node:assert/strict";
import { routePrompt } from "../src/lib/urbis/route.ts";

/**
 * Universal Urbis routing: intent comes from the prompt only. The same
 * prompt typed on Pages, Forms, Desk or anywhere else must route to the
 * same entity — the surface context is ignored. Regression suite for
 * "asking Urbis for a form/ticket on the Pages page creates a page".
 */
const CONTEXTS = [undefined, "pages", "forms", "desk", "dashboard", "ai"] as const;

// [prompt, expected entity, expected kind, needsGuided]
const MATRIX: [string, string | null, string, boolean][] = [
  // The reported bug: non-page intents typed on the Pages page.
  ["create a form for my salon website", "form", "generate", false],
  ["create a ticket for website down", "ticket", "create", false],
  ["raise a ticket for my website", "ticket", "clarify", false], // name truly missing
  ["create a lead from my website", "lead", "clarify", false], // name truly missing
  ["new ticket for customer Meena website login issue", "ticket", "create", false],
  // Forms / tickets / leads / deals / invoices anywhere.
  ["make a form named Admission enquiry", "form", "generate", false],
  ["create form for feedback", "form", "generate", false],
  ["create a ticket form for my website", "form", "generate", false], // compound head = form; draft names it
  ["open a ticket printer not working", "ticket", "create", false],
  ["add lead Ramesh Kumar phone 9876543210 from Chennai", "lead", "create", false],
  ["create deal Sri Corp 2 lakh", "deal", "create", false],
  ["create invoice for Sri Corp 5000", "invoice", "create", false],
  ["show overdue invoices", "invoice", "report", false],
  ["delete lead Sneha", "lead", "delete", false],
  // Genuine page intent still builds a page (guided), from any surface.
  ["create a page for my gym", "page", "generate", true],
  ["create a website for Sri Salon", "page", "generate", true],
  ["create a landing page with enquiry form", "page", "generate", true],
  ["create a booking page for my salon", "page", "generate", true], // compound head = page; guided fills name
  ["create a website for my salon", "page", "generate", true], // name filled by guided flow
];

for (const [prompt, entity, kind, needsGuided] of MATRIX) {
  test(`routes "${prompt}" -> ${entity}/${kind} regardless of context`, () => {
    for (const context of CONTEXTS) {
      const r = routePrompt(prompt, context);
      assert.equal(r.entity, entity, `context=${context}`);
      assert.equal(r.kind, kind, `context=${context}`);
      assert.equal(r.needsGuided, needsGuided, `context=${context}`);
      assert.equal(r.parsed.entity, entity, `context=${context}`);
      assert.equal(r.parsed.kind, kind, `context=${context}`);
    }
  });
}

test("corrected names drop page words the parser folded in", () => {
  assert.equal(routePrompt("create a form for my salon website", "pages").parsed.fields.name, "Salon");
  assert.equal(routePrompt("create a ticket for website down", "pages").parsed.fields.name, "Down");
  assert.equal(
    routePrompt("new ticket for customer Meena website login issue", "pages").parsed.fields.name,
    "Customer Meena Login Issue",
  );
});

test("non-page routes never need guided page questions", () => {
  for (const [prompt, entity] of MATRIX) {
    if (entity !== "page") assert.equal(routePrompt(prompt, "pages").needsGuided, false, prompt);
  }
});
