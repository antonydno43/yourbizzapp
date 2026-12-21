import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { routePrompt, destinationFor, ENTITY_DESTINATIONS } from "../src/lib/urbis/route.ts";
import type { UrbisEntity } from "../src/lib/urbis/parser.ts";

/**
 * Direct routing (ram): "if I write create ticket it directly goes
 * to ticket page; we have 20+ apps, anything I do it directly has
 * to go to that page; create page -> directly into page and its
 * project." Every create/search/report intent must resolve to an
 * entity whose destination is that record open in its own app
 * (detail/editor route), or its list with the record highlighted
 * where the app has no detail route.
 */

// [prompt, entity, kind, destination for a created/found record id]
const ID = "rec-1";
const MATRIX: [string, UrbisEntity, string, string][] = [
  ["create ticket printer not working", "ticket", "create", `/dashboard/cases/${ID}`],
  ["add lead Ramesh Kumar phone 9876543210", "lead", "create", `/dashboard/leads/${ID}`],
  ["create deal Sri Corp 2 lakh", "deal", "create", `/dashboard/deals/${ID}`],
  ["add contact Meena phone 9876543210", "contact", "create", `/dashboard/contacts/${ID}`],
  ["create account Sri Corp", "account", "create", `/dashboard/accounts/${ID}`],
  ["create task call the bank tomorrow", "task", "create", `/dashboard/tasks?highlight=${ID}`],
  ["create invoice for Sri Corp 5000", "invoice", "create", `/dashboard/books/${ID}`],
  ["add product Basmati Rice 500", "product", "create", `/dashboard/inventory?highlight=${ID}&q=Basmati+Rice`],
  ["add employee Arun Kumar", "employee", "create", `/dashboard/people?highlight=${ID}`],
  ["book appointment for Meena tomorrow", "appointment", "create", `/dashboard/calendar?highlight=${ID}`],
  ["create page for my salon", "page", "generate", `/dashboard/pages/${ID}`],
  ["create form for feedback", "form", "generate", `/dashboard/forms/${ID}/builder`],
  ["create workflow when a lead is created send whatsapp", "workflow", "generate", `/dashboard/automation/${ID}`],
  // Apps that were not reachable via Urbis before:
  ["create campaign Diwali Sale budget 50000", "campaign", "create", `/dashboard/campaigns/${ID}`],
  ["create project Website Redesign", "project", "create", `/dashboard/projects/${ID}`],
  ["create quote for Sri Corp 50000", "quote", "create", `/dashboard/quotes/${ID}`],
  ["create expense office supplies 500", "expense", "create", `/dashboard/books?highlight=${ID}`],
  ["create order for Meena 2500", "order", "create", `/dashboard/inventory?highlight=${ID}`],
  ["add supplier Fresh Farms phone 9876543210", "supplier", "create", `/dashboard/inventory?highlight=${ID}&q=Fresh+Farms`],
  ["create email sequence Welcome Series", "sequence", "create", `/dashboard/sequences?highlight=${ID}`],
];

test("every create intent routes to its entity and record destination", () => {
  for (const [prompt, entity, kind, dest] of MATRIX) {
    const r = routePrompt(prompt);
    assert.equal(r.entity, entity, prompt);
    assert.equal(r.kind, kind, prompt);
    const name = typeof r.parsed.fields.name === "string" ? r.parsed.fields.name : null;
    assert.equal(destinationFor(entity, ID, { name }), dest, prompt);
  }
});

test("module builds land on the module (slug) for managers, list otherwise", () => {
  const r = routePrompt("create module to track vehicle service");
  assert.equal(r.entity, "module");
  assert.equal(r.kind, "generate");
  assert.equal(destinationFor("module", ID, { slug: "vehicle-service" }),
    "/dashboard/modules/vehicle-service");
  assert.equal(destinationFor("module", ID), `/dashboard/modules?highlight=${ID}`);
  assert.equal(destinationFor("module"), "/dashboard/modules");
});

test("search/report intents exist for every app and link to records", () => {
  const cases: [string, UrbisEntity][] = [
    ["show campaigns", "campaign"], ["how many projects", "project"],
    ["find quote Sri", "quote"], ["show expenses", "expense"],
    ["list orders", "order"], ["show suppliers", "supplier"],
    ["show sequences", "sequence"], ["show products", "product"],
    ["how many employees", "employee"], ["show appointments", "appointment"],
    ["find contact Meena", "contact"], ["show accounts", "account"],
    ["show overdue invoices", "invoice"], ["how many hot leads", "lead"],
  ];
  for (const [prompt, entity] of cases) {
    const r = routePrompt(prompt);
    assert.equal(r.entity, entity, prompt);
    assert.ok(r.kind === "search" || r.kind === "report", `${prompt} -> ${r.kind}`);
    // A found record links into its app, never a generic dashboard.
    assert.ok(destinationFor(entity, ID).startsWith("/dashboard/"), prompt);
  }
});

test("update/delete intents resolve for the new apps too", () => {
  for (const [prompt, entity, kind] of [
    ["delete campaign Diwali Sale", "campaign", "delete"],
    ["delete project Website Redesign", "project", "delete"],
    ["delete expense office supplies", "expense", "delete"],
    ["delete supplier Fresh Farms", "supplier", "delete"],
  ] as [string, UrbisEntity, string][]) {
    const r = routePrompt(prompt);
    assert.equal(r.entity, entity, prompt);
    assert.equal(r.kind, kind, prompt);
    // Delete lands on the app list.
    assert.equal(destinationFor(entity), ENTITY_DESTINATIONS[entity].list);
  }
});

test("purchase order never becomes a sales order; order form stays a form", () => {
  const po = routePrompt("create purchase order for rice");
  assert.equal(po.kind, "clarify");
  assert.match(po.parsed.clarify?.question ?? "", /Inventory/);
  assert.equal(routePrompt("create order form for my bakery").entity, "form");
  assert.equal(routePrompt("create a website with online ordering for my cafe").entity, "page");
  assert.equal(routePrompt("create expense rent").kind, "clarify"); // amount missing
});

test("every destination route exists under src/app/dashboard", () => {
  const root = join(process.cwd(), "src/app");
  const routeExists = (href: string) => {
    const path = href.split("?")[0].replace(/^\//, "");
    const parts = path.split("/");
    // Try literal, then [param] segments for record ids.
    const walk = (dir: string, i: number): boolean => {
      if (i === parts.length) return existsSync(join(dir, "page.tsx"));
      if (walk(join(dir, parts[i]), i + 1)) return true;
      for (const param of ["[id]", "[slug]"])
        if (existsSync(join(dir, param)) && walk(join(dir, param), i + 1)) return true;
      return false;
    };
    return walk(root, 0);
  };
  for (const [entity, dest] of Object.entries(ENTITY_DESTINATIONS)) {
    assert.ok(routeExists(dest.list), `${entity} list ${dest.list}`);
    if (dest.detail) assert.ok(routeExists(dest.detail(ID)), `${entity} detail ${dest.detail(ID)}`);
    assert.ok(routeExists(destinationFor(entity as UrbisEntity, ID, { slug: "x" })),
      `${entity} destination`);
  }
  assert.ok(routeExists("/dashboard/studio/rec-1"), "build project route");
});
