import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parsePrompt, honestRedirect, describeUpdatePatch, type UrbisEntity,
} from "../src/lib/urbis/parser.ts";
import { routeDoPrompt } from "../src/lib/urbis/do-route.ts";
import {
  ENTITY_CONCEPTS, VERB_CONCEPTS, INDUSTRY_TERMS,
} from "../src/lib/urbis/semantics.ts";

/**
 * Urbis vocabulary/understanding harness (Dev D).
 *
 * Ram: "teach all the words... when user gives any request inside app
 * it has to fulfill the request." Every app action must either route
 * to its entity/tool or answer honestly with the owning app — never a
 * generic "what would you like to do?", never a silent wrong route.
 * Cases cross synonyms x phrasings x transliteration x typos, plus
 * the verb families (export/import/send/approve/schedule/remind…)
 * and capability/navigation answers for all 20+ apps.
 */
let CASES = 0;
const trial = (name: string, fn: () => void) => { CASES++; test(name, fn); };

/* ---- lexicon breadth floors (regression guard, not a vanity count) ---- */
trial("lexicon breadth: entities, verbs, industries", () => {
  const entityTerms = Object.values(ENTITY_CONCEPTS)
    .reduce((n, c) => n + c.terms.length + (c.phrases?.length ?? 0), 0);
  const verbTerms = Object.values(VERB_CONCEPTS).flat().length;
  const industryTerms = Object.values(INDUSTRY_TERMS).flat().length;
  assert.ok(Object.keys(ENTITY_CONCEPTS).length >= 26, "26 entities");
  assert.ok(entityTerms >= 380, `entity terms+phrases ${entityTerms} >= 380`);
  for (const fam of ["create", "delete", "update", "search", "send",
    "report", "export", "import", "approve", "schedule", "remind"])
    assert.ok((VERB_CONCEPTS[fam]?.length ?? 0) >= 5, `verb family ${fam}`);
  assert.ok(verbTerms >= 220, `verb terms ${verbTerms} >= 220`);
  assert.ok(industryTerms >= 200, `industry terms ${industryTerms} >= 200`);
});

/* ---- synonyms x phrasings: every entity, many words for it ---- */
// [entity, synonym as a user types it, record name or ""]
const SYNONYMS: [UrbisEntity, string][] = [
  ["ticket", "support ticket"], ["ticket", "support case"],
  ["ticket", "complaint"], ["ticket", "grievance"], ["ticket", "shikayat"],
  ["page", "website"], ["page", "landing page"], ["page", "online store"],
  ["page", "web store"], ["page", "microsite"], ["page", "storefront"],
  ["form", "form"], ["form", "questionnaire"], ["form", "survey"],
  ["form", "feedback survey"], ["form", "rsvp form"], ["form", "padivam"],
  ["lead", "lead"], ["lead", "prospect"], ["lead", "enquiry"],
  ["lead", "hot lead"], ["lead", "walkin"],
  ["deal", "deal"], ["deal", "opportunity"], ["deal", "sales opportunity"],
  ["contact", "contact"], ["contact", "contact person"],
  ["account", "account"], ["account", "client company"],
  ["account", "organisation"],
  ["task", "task"], ["task", "to-do"], ["task", "reminder"],
  ["task", "follow-up"], ["task", "action item"], ["task", "velai"],
  ["invoice", "invoice"], ["invoice", "gst bill"], ["invoice", "tax invoice"],
  ["product", "product"], ["product", "sku"], ["product", "stock item"],
  ["product", "goods"],
  ["employee", "employee"], ["employee", "staff member"],
  ["employee", "worker"], ["employee", "teammate"], ["employee", "joinee"],
  ["appointment", "appointment"], ["appointment", "demo"],
  ["appointment", "consultation"], ["appointment", "calendar event"],
  ["appointment", "site visit"],
  ["module", "custom module"], ["module", "tracker app"],
  ["module", "mini app"], ["module", "custom database"],
  ["workflow", "workflow"], ["workflow", "automation rule"],
  ["workflow", "trigger rule"],
  ["campaign", "campaign"], ["campaign", "marketing blast"],
  ["campaign", "newsletter"], ["campaign", "promo campaign"],
  ["project", "project"], ["project", "client project"],
  ["quote", "quote"], ["quote", "quotation"], ["quote", "estimate"],
  ["quote", "rate quote"],
  ["expense", "expense"], ["expense", "expense claim"],
  ["expense", "petty cash"], ["expense", "kharcha"],
  ["order", "order"], ["order", "sales order"], ["order", "bulk order"],
  ["supplier", "supplier"], ["supplier", "vendor"],
  ["supplier", "distributor"], ["supplier", "wholesaler"],
  ["sequence", "sequence"], ["sequence", "cadence"],
  ["sequence", "drip sequence"], ["sequence", "email cadence"],
  ["wiki", "wiki page"], ["wiki", "sop"], ["wiki", "knowledge base article"],
  ["wiki", "handbook"],
  ["attendance", "attendance"], ["pos", "pos sale"], ["pos", "counter bill"],
  ["leave", "leave request"], ["leave", "sick leave"], ["leave", "day off"],
];
const NAME = "Acme Traders";
for (const [entity, synonym] of SYNONYMS) {
  for (const prompt of [
    `create ${synonym} ${NAME} 5000 tomorrow`,
    `add a new ${synonym} called ${NAME} 5000 tomorrow`,
  ]) {
    trial(`synonym: ${prompt}`, () => {
      const r = parsePrompt(prompt);
      assert.equal(r.entity, entity,
        `prompt=${JSON.stringify(prompt)} expected ${entity} actual ${r.entity} kind=${r.kind}`);
      assert.ok(["create", "generate", "clarify"].includes(r.kind),
        `prompt=${JSON.stringify(prompt)} kind=${r.kind} must create/generate or clarify a missing field`);
    });
  }
}

/* ---- typos never silently wrong-route: correct entity or clarify ---- */
const TYPO_BASE: [UrbisEntity, string][] = [
  ["invoice", "invoice"], ["ticket", "ticket"], ["campaign", "campaign"],
  ["project", "project"], ["quotation" as never, "quotation"],
  ["product", "product"], ["employee", "employee"], ["supplier", "supplier"],
  ["expense", "expense"], ["workflow", "workflow"], ["website" as never, "website"],
  ["appointment", "appointment"], ["sequence", "sequence"],
];
const typoOf = (w: string) => w.slice(0, 2) + w[3] + w[2] + w.slice(4); // swap
for (const [entity, word] of TYPO_BASE) {
  const expected = (word === "quotation" ? "quote"
    : word === "website" ? "page" : entity) as UrbisEntity;
  for (const prompt of [
    `create ${typoOf(word)} ${NAME} 5000 tomorrow`,
    `delete the ${typoOf(word)} ${NAME}`,
    `show ${typoOf(word)}s`,
  ]) {
    trial(`typo: ${prompt}`, () => {
      const r = parsePrompt(prompt);
      assert.ok(r.entity === expected || r.kind === "clarify",
        `prompt=${JSON.stringify(prompt)} typo must route to ${expected} or clarify, actual entity=${r.entity} kind=${r.kind}`);
    });
  }
}
for (const [prompt, entity] of [
  ["add a led Ramesh", "lead"], ["delete the taks Call Bank", "task"],
  ["create a formm for feedback", "form"], ["creat a websiet for salon", "page"],
] as [string, UrbisEntity][]) {
  trial(`short typo: ${prompt}`, () => {
    assert.equal(parsePrompt(prompt).entity, entity, prompt);
  });
}

/* ---- verb families: routable or honest capability answer ---- */
const REDIRECTS: [string, string][] = [
  ["export all leads to excel", "Import & export"],
  ["download contacts as csv", "Import & export"],
  ["import leads from csv file", "Import & export"],
  ["upload products excel", "Import & export"],
  ["export data", "Import & export"],
  ["send email to Priya saying offer ends today", "Campaigns"],
  ["mail the quotation to Acme", "Quotes"],
  ["share quotation on whatsapp", "Quotes"],
  ["download invoice INV-1234 as pdf", "Books"],
  ["print bill for table 5", "POS"],
  ["create proforma invoice for Acme 50000", "Books"],
  ["create a purchase bill for 5000", "Books"],
  ["approve leave request of Priya", "Approvals"],
  ["reject expense claim", "Approvals"],
  ["show pending approvals", "Approvals"],
  ["invite priya@acme.in to workspace", "Team & Billing"],
  ["add a new user to team", "Team & Billing"],
  ["create a new pipeline", "CRM"],
  ["create an email template for welcome", "Templates"],
  ["create a whatsapp template", "Templates"],
  ["upgrade my plan", "Team & Billing"],
  ["change billing details", "Team & Billing"],
  ["connect google calendar", "Settings"],
  ["enable two factor authentication", "Settings"],
  ["set up razorpay payments", "Settings"],
  ["change my password", "Settings"],
  ["create a discount coupon", "Books"],
  ["add a tax rate", "Books"],
  ["create a warehouse", "Inventory"],
  ["add a branch office", "Inventory"],
  ["create vertical record for school", "Verticals"],
  ["open whatsapp", "WhatsApp"],
  ["open settings", "Settings"],
  ["go to inventory", "Inventory"],
  ["take me to books", "Books"],
  ["show approvals", "Approvals"],
  ["show templates", "Templates"],
  ["show verticals", "Verticals"],
  ["show my notifications", "Notifications"],
  ["show recent activities", "Activities"],
  ["show reports", "Reports"],
  ["analytics dashboard", "Reports"],
  ["whats new today", "Reports"],
  ["what can you do", "Urbis AI"],
  ["help", "Urbis AI"],
  ["hello", "Urbis AI"],
  ["thanks", "Urbis AI"],
  ["who are you", "Urbis AI"],
];
for (const [prompt, app] of REDIRECTS) {
  trial(`capability/navigation: ${prompt}`, () => {
    const r = honestRedirect(prompt);
    assert.ok(r, `prompt=${JSON.stringify(prompt)} must answer honestly, not generic-clarify`);
    assert.equal(r.app, app, `prompt=${JSON.stringify(prompt)} app`);
    assert.ok(r.href.startsWith("/dashboard/"), `href ${r.href}`);
    assert.ok(r.message.length > 40, "message explains where/how");
  });
}
// Navigation must not swallow record commands/searches.
for (const prompt of [
  "show overdue invoices", "show hot leads", "open a ticket for wifi issue",
  "create website for my salon", "show tasks due today",
]) {
  trial(`no nav hijack: ${prompt}`, () => {
    assert.equal(honestRedirect(prompt), null, prompt);
  });
}

/* ---- named actions + Do-tools in new phrasings ---- */
const ROUTES: [string, UrbisEntity, string][] = [
  ["schedule a call with Acme tomorrow", "appointment", "create"],
  ["set reminder for GST filing", "task", "create"],
  ["remind me to call bank tomorrow", "task", "create"],
  ["add follow-up for tomorrow", "task", "create"],
  ["create a to-do to follow up with Sneha", "task", "create"],
  ["log a complaint about delivery delay", "ticket", "create"],
  ["record a credit note for Acme 2000", "invoice", "update"],
  ["start a counter bill for table 3 amount 850", "pos", "create"],
  ["write a knowledge base article on returns", "wiki", "create"],
  ["create a marketing blast for Diwali", "campaign", "create"],
  ["add worker Ramesh to team", "employee", "create"],
  ["kitne leads aaye is mahine", "lead", "report"],
  ["evlo invoice pending iruku", "invoice", "report"],
  ["naalaikku appointments kaattu", "appointment", "search"],
  ["kal ke liye meeting rakho Acme ke saath", "appointment", "create"],
  ["lead add pannunga Ramesh", "lead", "create"],
  ["invoice podunga Acme ku 5000", "invoice", "create"],
  ["ticket podunga wifi problem", "ticket", "create"],
  ["form bana do admission ke liye", "form", "generate"],
  ["oru website venum salon ku", "page", "generate"],
  ["mujhe ek website chahiye bakery ke liye", "page", "generate"],
  ["search for Acme in accounts", "account", "search"],
  ["which products are low in stock", "product", "report"],
  ["show todays appointments", "appointment", "search"],
  ["what tasks are due today", "task", "report"],
  ["mark task Call Bank as done", "task", "update"],
  ["unpublish form Feedback", "form", "update"],
];
for (const [prompt, entity, kind] of ROUTES) {
  trial(`route: ${prompt}`, () => {
    const r = parsePrompt(prompt);
    assert.equal(r.entity, entity, `prompt=${JSON.stringify(prompt)} entity`);
    assert.equal(r.kind, kind, `prompt=${JSON.stringify(prompt)} kind`);
  });
}
trial("names are clean (no verb/transliteration pollution)", () => {
  assert.equal(parsePrompt("lead add pannunga Ramesh").fields.name, "Ramesh");
  assert.equal(parsePrompt("invoice podunga Acme ku 5000").fields.name, "Acme");
  assert.equal(parsePrompt("form bana do admission ke liye").fields.name, "Admission");
  assert.equal(parsePrompt("add worker Ramesh to team").fields.name, "Ramesh");
  assert.equal(parsePrompt("create a quotation for Acme worth 75000").fields.name, "Acme");
  assert.equal(parsePrompt("remind me to call bank tomorrow").fields.name, "Call Bank");
  assert.equal(parsePrompt("mark task Call Bank as done").targetQuery, "Call Bank");
  assert.equal(parsePrompt("delete the taks Call Bank").targetQuery, "Call Bank");
  assert.equal(parsePrompt("search for Acme in accounts").targetQuery, "Acme");
});
trial("form publish/unpublish is a real patch, page publish is not", () => {
  assert.equal(describeUpdatePatch(parsePrompt("unpublish form Feedback")).patchable, true);
  assert.equal(describeUpdatePatch(parsePrompt("publish form Feedback")).patchable, true);
  assert.equal(describeUpdatePatch(parsePrompt("publish page Salon")).patchable, false);
});
for (const [prompt, tool] of [
  ["priya ko whatsapp bhejo order ready hai", "whatsapp.send_message"],
  ["stock check karo coconut oil ka", "inventory.stock_lookup"],
  ["add milestone Design Done to project Website Redesign", "projects.create_milestone"],
] as [string, string][]) {
  trial(`do-tool: ${prompt}`, () => {
    assert.equal(routeDoPrompt(prompt)?.tool, tool, prompt);
  });
}

/* ---- ambiguity clarifies; junk creates nothing ---- */
for (const prompt of [
  "create a customer", "add a visitor", "create lead and deal for Acme",
  "s", "asdfgh", "create", "make something nice", "delete all leads",
  "dont delete lead Sneha",
]) {
  trial(`clarify, never guess: ${prompt}`, () => {
    const r = parsePrompt(prompt);
    assert.equal(r.kind, "clarify", `prompt=${JSON.stringify(prompt)} kind=${r.kind}`);
    assert.ok(r.clarify?.question, "clarify asks a question");
  });
}

test("vocabulary harness case count", () => {
  assert.ok(CASES >= 300, `cases=${CASES}`);
});
