import test from "node:test";
import assert from "node:assert/strict";
import {
  buildUrbisChips,
  nextUrbisStage,
  type UrbisChipContext,
} from "../src/lib/urbis/suggestions.ts";
import { parsePrompt } from "../src/lib/urbis/parser.ts";

// Dynamic Urbis chips: generated from each workspace's real data.
// Run with: node --test tests/urbis-suggestions.test.ts

const salon: UrbisChipContext = {
  orgName: "Lotus Salon",
  topDeal: { title: "Bridal Package Renewal", stage: "Discovery" },
  stageOrder: ["Qualification", "Discovery", "Proposal", "Negotiation", "Closed Won", "Closed Lost"],
  overdueInvoiceCount: 3,
  hotLeadCount: 2,
  recentLeadName: "Meera Das",
  productName: "Hair Spa Session",
  pageTitle: "Lotus Salon Home",
  counts: { leads: 12, deals: 5, invoices: 9, products: 4, pages: 1 },
};

const textiles: UrbisChipContext = {
  orgName: "Kaveri Textiles",
  topDeal: { title: "Bulk Cotton Order", stage: "Quote Sent" },
  stageOrder: ["Enquiry", "Quote Sent", "Negotiation", "Closed Won", "Closed Lost"],
  overdueInvoiceCount: 0,
  hotLeadCount: 0,
  recentLeadName: "Arun Vel",
  productName: null,
  pageTitle: null,
  counts: { leads: 3, deals: 1, invoices: 2, products: 0, pages: 0 },
};

const labels = (ctx: UrbisChipContext) => buildUrbisChips(ctx).map((c) => c.label);
const prompts = (ctx: UrbisChipContext) => buildUrbisChips(ctx).map((c) => c.prompt);

test("chips are built from this workspace's real data", () => {
  const chips = buildUrbisChips(salon);
  const text = chips.map((c) => `${c.label} | ${c.prompt}`).join("\n");
  assert.match(text, /Move Bridal Package Renewal to Proposal/);
  assert.match(text, /3 overdue invoices/);
  assert.match(text, /2 hot leads/);
  assert.match(text, /Follow up with Meera Das tomorrow/);
  assert.match(text, /enquiry form for Hair Spa Session/);
  assert.match(text, /offers page like "Lotus Salon Home"/);
  // No hardcoded example entities anywhere.
  assert.doesNotMatch(text, /Sri Corp|Ramesh|Chennai/);
});

test("a different workspace gets different chips", () => {
  const a = labels(salon);
  const b = labels(textiles);
  assert.notDeepEqual(a, b);
  const textB = b.join("\n") + prompts(textiles).join("\n");
  // Custom stage order is honoured: Quote Sent -> Negotiation.
  assert.match(textB, /Move Bulk Cotton Order to Negotiation/);
  assert.match(textB, /Follow up with Arun Vel tomorrow/);
  // No page/product yet: setup fillers use the workspace name.
  assert.match(textB, /Create a page for Kaveri Textiles/);
  assert.match(textB, /Create your first product/);
  // Nothing leaks from the other workspace, and zero counts stay quiet.
  assert.doesNotMatch(textB, /Lotus|Meera|Bridal|overdue invoice.*review|hot lead.*waiting/);
});

test("empty workspace gets setup chips, never invented names", () => {
  const chips = buildUrbisChips({
    orgName: "Fresh Start Studio",
    counts: { leads: 0, deals: 0, invoices: 0, products: 0, pages: 0 },
  });
  const text = chips.map((c) => `${c.label} | ${c.prompt}`).join("\n");
  assert.match(text, /Create your first lead/);
  assert.match(text, /Create a page for Fresh Start Studio/);
  assert.match(text, /Create form for Fresh Start Studio enquiries/);
  assert.match(text, /Create your first deal/);
  assert.match(text, /Show overdue invoices/);
  assert.doesNotMatch(text, /Move |hot lead|Follow up with|Sri Corp|Ramesh|Chennai/);
  // Name-less creates land in the clarify flow instead of creating
  // a record with a placeholder name.
  assert.equal(parsePrompt("Create lead").kind, "clarify");
  assert.equal(parsePrompt("Create deal").kind, "clarify");
  assert.equal(parsePrompt("Create product").kind, "clarify");
});

test("empty workspace without an org name still gets generic setup chips", () => {
  const chips = buildUrbisChips({});
  assert.ok(chips.length >= 5);
  assert.match(chips.map((c) => c.prompt).join("\n"), /Create a page for my business/);
});

test("deal at the last open stage gets a show chip, not move-to-closed", () => {
  const chips = buildUrbisChips({
    ...salon,
    topDeal: { title: "Bridal Package Renewal", stage: "Negotiation" },
  });
  assert.match(chips.map((c) => c.label).join("\n"), /Show deal Bridal Package Renewal \(Negotiation\)/);
  assert.doesNotMatch(chips.map((c) => c.prompt).join("\n"), /Closed Won/);
});

test("unknown custom next stage falls back to a show chip", () => {
  // The parser cannot set a stage it does not recognise, so a move chip
  // to "Site Visit" would silently do nothing.
  const chips = buildUrbisChips({
    ...salon,
    stageOrder: ["Discovery", "Site Visit", "Proposal"],
  });
  assert.match(chips.map((c) => c.label).join("\n"), /Show deal Bridal Package Renewal/);
  assert.doesNotMatch(chips.map((c) => c.prompt).join("\n"), /Site Visit/);
});

test("nextUrbisStage follows the workspace order with a sane default", () => {
  assert.equal(nextUrbisStage("Discovery", salon.stageOrder), "Proposal");
  assert.equal(nextUrbisStage("Quote Sent", textiles.stageOrder), "Negotiation");
  assert.equal(nextUrbisStage("Discovery"), "Proposal"); // default order
  assert.equal(nextUrbisStage("Closed Lost", salon.stageOrder), null);
  assert.equal(nextUrbisStage("No Such Stage", salon.stageOrder), null);
  assert.equal(nextUrbisStage(null), null);
});

test("every chip prompt parses into a real Urbis action", () => {
  for (const ctx of [salon, textiles, { orgName: "Fresh Start Studio" }, {}]) {
    for (const chip of buildUrbisChips(ctx)) {
      const parsed = parsePrompt(chip.prompt);
      assert.notEqual(parsed.kind, "unknown", chip.prompt);
      assert.ok(parsed.entity, chip.prompt);
    }
  }
  const move = parsePrompt('Move deal "Bridal Package Renewal" to Proposal');
  assert.equal(move.kind, "update");
  assert.equal(move.entity, "deal");
  assert.equal(move.fields.stage, "Proposal");
  assert.match(String(move.targetQuery), /Bridal Package Renewal/);

  const page = parsePrompt("Create a page for Lotus Salon with services and prices");
  assert.equal(page.kind, "generate");
  assert.equal(page.entity, "page");
  assert.equal(page.fields.name, "Lotus Salon");

  const form = parsePrompt("Create form for Hair Spa Session enquiries");
  assert.equal(form.kind, "generate");
  assert.equal(form.entity, "form");
});

test("chips are deduped and capped", () => {
  const chips = buildUrbisChips(salon, 4);
  assert.equal(chips.length, 4);
  const all = buildUrbisChips(salon);
  assert.equal(new Set(all.map((c) => c.prompt.toLowerCase())).size, all.length);
  assert.ok(all.length <= 8);
});

test("parser clarify options carry no hardcoded entities", () => {
  const parsed = parsePrompt("blah blah blah");
  assert.equal(parsed.kind, "clarify");
  assert.doesNotMatch((parsed.clarify?.options ?? []).join("\n"), /Sri Corp|Ramesh|Chennai|9876543210/);
});
