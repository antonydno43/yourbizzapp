import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePrompt, type UrbisEntity } from "../src/lib/urbis/parser.ts";
import {
  routePrompt, destinationFor, ENTITY_DESTINATIONS,
} from "../src/lib/urbis/route.ts";
import {
  generatePageDraft, generateGuidedPage, generateFormDraft, detectIndustry,
  inferWorkflow, PAGE_THEMES, type PageBlock, type PageDraft,
} from "../src/lib/urbis/generate.ts";
import { applyEditIntent, type EditIntentResult } from "../src/lib/urbis/edit-intents.ts";
import { applyPagePrompt } from "../src/lib/urbis/page-ai.ts";
import { extractBriefSpec } from "../src/lib/urbis/brief-spec.ts";
import { questionsForRequest } from "../src/lib/urbis/questions.ts";
import { routeDoPrompt, unavailableCapability } from "../src/lib/urbis/do-route.ts";

/**
 * Urbis MEGA trial harness (Dev E) — 1500+ generated cases.
 *
 * Ram's bar: trial-and-error over thousands of varied prompts, every
 * app integrated, a prompt landing in its destination, editor chat
 * edits that understand the section the user named ("delete the
 * catering form" on a page whose section is headed "Catering &
 * custom orders" must delete THAT section or offer it as a
 * did-you-mean choice — never delete a different form, never a
 * generic dead-end).
 *
 * Categories:
 *  A editor   — delete/hide/show/move/rename/edit/style a section by
 *               full heading / partial name / type word / fuzzy typo,
 *               ambiguity choices, unknown-section choices, compound
 *               edits, add/embed a section, add buttons, renames.
 *  B apps     — create/search/report/update/delete for all 26
 *               entities x wrappers, synonyms, Tamil/Hindi, typos,
 *               field extraction (amount/date/phone/email/city).
 *  C pages    — industries x goals x styles, seeded generation,
 *               long briefs, page+form+automation / storefront
 *               combinations, junk/negation/ambiguity, guided slots.
 *  D embeds   — "embed X into my page" prompts must land in Pages
 *               (never create a standalone ticket/appointment/
 *               campaign record), pairs of flows on one page.
 *
 * Deterministic: seeded generation (mulberry32 + pinned draft
 * seeds), no network, no live data. Assertions state the behaviour
 * a user is entitled to; a failure is a product bug report carrying
 * prompt / expected / actual. Ambiguous or fuzzy prompts may
 * clarify, but the clarification must name the candidate section(s)
 * as choices and change nothing — a generic "which section?" with
 * no candidates is a dead-end and fails.
 */
const NOW = new Date("2026-12-18T10:00:00+05:30"); // Fri, IST
const COUNTS: Record<string, number> = {};
let CASES = 0;
const trial = (cat: string, name: string, fn: () => void) => {
  CASES++; COUNTS[cat] = (COUNTS[cat] ?? 0) + 1;
  test(`[${cat}] ${name}`, fn);
};
/** Deterministic PRNG so generated combinations never flake. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(20261223);
const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)];
const BRACKET = /\[[A-Za-z][^\]]{0,60}\]/;
const heroOf = (d: PageDraft) => d.blocks.find((b) => b.type === "hero")!;
const signature = (d: PageDraft) =>
  [d.meta.layout, d.theme, String(heroOf(d).heading), String(heroOf(d).sub)].join("|");

function expectRoute(prompt: string, entity: UrbisEntity | null, kind: string,
  context?: string) {
  const r = routePrompt(prompt, context);
  assert.equal(r.entity, entity,
    `prompt=${JSON.stringify(prompt)} context=${context} expected entity=${entity} actual=${r.entity} (kind=${r.kind})`);
  assert.equal(r.kind, kind,
    `prompt=${JSON.stringify(prompt)} context=${context} expected kind=${kind} actual=${r.kind} (entity=${r.entity})`);
  return r;
}
function expectDestination(entity: UrbisEntity, prompt: string) {
  const dest = destinationFor(entity, "rec-1", { name: "Sample", slug: "sample" });
  const list = ENTITY_DESTINATIONS[entity].list;
  assert.ok(dest.startsWith(list),
    `prompt=${JSON.stringify(prompt)} expected destination under ${list} (${ENTITY_DESTINATIONS[entity].app}) actual=${dest}`);
  assert.ok(dest.includes("rec-1") || dest.includes("sample"),
    `prompt=${JSON.stringify(prompt)} destination must open/highlight the record, actual=${dest}`);
}

/* ================= A. EDITOR: section targeting ================= */
/**
 * A rich generated page: every block type a brief can emit, headed
 * the way generation heads them (functional blocks included —
 * catering / live-menu / newsletter / support / appointment are the
 * ones a type-synonym-only matcher cannot find by name).
 */
function richPage(): PageBlock[] {
  const mk = (id: string, type: string, heading: string,
    extra: Record<string, unknown> = {}): PageBlock =>
    ({ id, type, heading, sub: `${heading} — details`, align: "left", ...extra });
  return [
    mk("hero", "hero", "Bean Story", {
      cta: "View Menu", ctaHref: "#menu",
      buttons: [{ id: "b1", label: "View Menu", href: "#menu", kind: "primary" }],
    }),
    mk("about", "about", "Our story", { text: "Bean Story is family run." }),
    mk("services", "services", "What we offer",
      { items: [{ name: "Espresso", price: 99, desc: "Double shot" }] }),
    mk("menu", "live-menu", "Today's menu", { items: [], source: "inventory" }),
    mk("catering", "catering", "Catering & custom orders",
      { binding: "crm-lead", fields: [{ key: "name" }, { key: "phone" }] }),
    mk("form", "form", "Send an enquiry",
      { binding: "inline-enquiry", fields: [{ key: "name" }, { key: "phone" }] }),
    mk("gallery", "gallery", "Photo gallery", { images: [] }),
    mk("reviews", "testimonials", "Customer reviews", { items: [] }),
    mk("faq", "faq", "Questions, answered", { items: [] }),
    mk("pricing", "pricing", "Plans & pricing", { items: [] }),
    mk("contact", "contact", "Location & hours",
      { phone: "9876543210", email: "hi@beanstory.example" }),
    mk("newsletter", "newsletter", "Join our newsletter",
      { binding: "newsletter", fields: [{ key: "email" }] }),
    mk("support", "support", "Need help?",
      { binding: "support-ticket", fields: [{ key: "name" }] }),
    mk("appointment", "appointment", "Book an appointment",
      { fields: [{ key: "date" }, { key: "time" }] }),
    mk("products", "products", "Popular right now", { items: [] }),
    mk("cta", "cta", "Ready to start?", { cta: "Send an enquiry" }),
    { id: "footer", type: "footer", text: "© Bean Story", align: "left" },
  ];
}
interface SectionRef {
  id: string; heading: string;
  /** Full heading as the user reads it on the canvas. */
  full: string;
  /** Distinctive partial name ("catering", "menu", "location"). */
  partial: string;
  /** Type word / synonym phrase ("catering form", "live menu"). */
  typeRef: string;
  /** Misspelling of the distinctive word ("catring", "gallary"). */
  fuzzy: string;
  /** Partial also matches another heading ("story" in Bean Story /
   *  Our story): a did-you-mean choice is correct, a guess is not. */
  partialAmbiguous?: boolean;
}
const SECTIONS: SectionRef[] = [
  { id: "hero", heading: "Bean Story", full: "hero section", partial: "banner", typeRef: "hero", fuzzy: "herro section", partialAmbiguous: true },
  { id: "about", heading: "Our story", full: "Our story", partial: "story section", typeRef: "about section", fuzzy: "abut section", partialAmbiguous: true },
  { id: "services", heading: "What we offer", full: "What we offer", partial: "what we offer section", typeRef: "services section", fuzzy: "servces section" },
  { id: "menu", heading: "Today's menu", full: "Today's menu", partial: "menu", typeRef: "live menu", fuzzy: "mennu" },
  { id: "catering", heading: "Catering & custom orders", full: "Catering & custom orders", partial: "catering", typeRef: "catering form", fuzzy: "catring form" },
  { id: "form", heading: "Send an enquiry", full: "Send an enquiry", partial: "enquiry", typeRef: "form", fuzzy: "enqury form" },
  { id: "gallery", heading: "Photo gallery", full: "Photo gallery", partial: "photos", typeRef: "gallery", fuzzy: "gallary" },
  { id: "reviews", heading: "Customer reviews", full: "Customer reviews", partial: "reviews", typeRef: "testimonials", fuzzy: "testmonials" },
  { id: "faq", heading: "Questions, answered", full: "Questions, answered", partial: "questions", typeRef: "faq", fuzzy: "frequently asked questions" },
  { id: "pricing", heading: "Plans & pricing", full: "Plans & pricing", partial: "plans", typeRef: "pricing section", fuzzy: "pricng" },
  { id: "contact", heading: "Location & hours", full: "Location & hours", partial: "location", typeRef: "contact section", fuzzy: "locaton section" },
  { id: "newsletter", heading: "Join our newsletter", full: "Join our newsletter", partial: "newsletter", typeRef: "newsletter signup", fuzzy: "newsleter" },
  { id: "support", heading: "Need help?", full: "Need help?", partial: "need help", typeRef: "support ticket form", fuzzy: "suport section" },
  { id: "appointment", heading: "Book an appointment", full: "Book an appointment", partial: "appointment", typeRef: "booking section", fuzzy: "apointment section" },
  { id: "products", heading: "Popular right now", full: "Popular right now", partial: "popular right now section", typeRef: "products section", fuzzy: "produts" },
  { id: "cta", heading: "Ready to start?", full: "Ready to start?", partial: "ready to start", typeRef: "call to action", fuzzy: "cta section" },
  { id: "footer", heading: "", full: "footer", partial: "footer section", typeRef: "footer", fuzzy: "foter" },
];
const ids = (blocks: PageBlock[]) => blocks.map((b) => b.id);
/** "story section" + " section" must not become "story section section". */
const asSection = (ref: string) =>
  /\bsection$/.test(ref) ? ref : `${ref} section`;
const byId = (blocks: PageBlock[], id: string) => blocks.find((b) => b.id === id);

/** Unambiguous edit: must apply, with a summary, input untouched. */
function expectApplied(res: EditIntentResult, prompt: string, before: PageBlock[]) {
  assert.equal(res.needsClarification, undefined,
    `prompt=${JSON.stringify(prompt)} expected applied edit, actual clarification=${JSON.stringify(res.needsClarification)} intent=${res.intent}`);
  assert.ok(res.summary.length > 0,
    `prompt=${JSON.stringify(prompt)} applied edit must summarise what changed`);
  void before; // mutation is checked in edit(), which owns the snapshot
  return res;
}
function edit(prompt: string, blocks: PageBlock[] = richPage(),
  opts: Parameters<typeof applyEditIntent>[3] = {}) {
  const beforeJson = JSON.stringify(blocks);
  const res = applyEditIntent(blocks, prompt, undefined, opts);
  assert.equal(JSON.stringify(blocks), beforeJson,
    `prompt=${JSON.stringify(prompt)} input blocks were mutated`);
  return res;
}
/**
 * Fuzzy/ambiguous edit: applying to the RIGHT section is best;
 * clarifying is acceptable ONLY if the question names the candidate
 * heading(s) as choices and nothing changed. Deleting/editing a
 * different section, or a generic dead-end, fails.
 */
function expectAppliedOrChoice(res: EditIntentResult, prompt: string,
  candidates: string[], before: PageBlock[],
  appliedCheck: (res: EditIntentResult) => void) {
  if (res.needsClarification) {
    const q = res.needsClarification.toLowerCase();
    for (const c of candidates)
      assert.ok(q.includes(c.toLowerCase()),
        `prompt=${JSON.stringify(prompt)} clarification must offer "${c}" as a choice (did-you-mean), actual=${JSON.stringify(res.needsClarification)}`);
    assert.deepEqual(ids(res.blocks), ids(before),
      `prompt=${JSON.stringify(prompt)} a clarification must change nothing`);
    assert.deepEqual(res.blocks, before,
      `prompt=${JSON.stringify(prompt)} a clarification must change nothing`);
  } else {
    assert.ok(res.summary.length > 0,
      `prompt=${JSON.stringify(prompt)} applied edit must summarise`);
    appliedCheck(res);
  }
}

SECTIONS.forEach((s, i) => {
  const others = (blocks: PageBlock[]) => ids(blocks).filter((x) => x !== s.id);
  trial("editor", `delete by full heading: delete ${s.full}`, () => {
    const before = richPage();
    const res = edit(`delete ${s.full}`, before);
    expectApplied(res, `delete ${s.full}`, before);
    assert.deepEqual(ids(res.blocks), others(before),
      `expected only ${s.id} removed, actual ids=${ids(res.blocks)}`);
  });
  trial("editor", `delete by partial name: delete the ${s.partial}`, () => {
    const before = richPage();
    const res = edit(`delete the ${s.partial}`, before);
    const check = (r: EditIntentResult) => assert.deepEqual(ids(r.blocks),
      others(before),
      `"${s.partial}" must mean ${s.id} ("${s.heading}"), actual ids=${ids(r.blocks)} summary=${r.summary}`);
    if (s.partialAmbiguous)
      expectAppliedOrChoice(res, `delete the ${s.partial}`,
        [s.heading], before, check);
    else { expectApplied(res, `delete the ${s.partial}`, before); check(res); }
  });
  trial("editor", `delete by type word: remove the ${s.typeRef}`, () => {
    const before = richPage();
    const res = edit(`remove the ${s.typeRef}`, before);
    const check = (r: EditIntentResult) => assert.deepEqual(ids(r.blocks),
      others(before),
      `"${s.typeRef}" must mean ${s.id}, actual ids=${ids(r.blocks)} summary=${r.summary}`);
    if (s.id === "appointment")
      expectAppliedOrChoice(res, `remove the ${s.typeRef}`,
        [s.heading], before, check);
    else { expectApplied(res, `remove the ${s.typeRef}`, before); check(res); }
  });
  trial("editor", `delete by fuzzy name: delete the ${s.fuzzy}`, () => {
    const before = richPage();
    const res = edit(`delete the ${s.fuzzy}`, before);
    expectAppliedOrChoice(res, `delete the ${s.fuzzy}`,
      [s.heading || s.id], before, (r) =>
        assert.deepEqual(ids(r.blocks), others(before),
          `fuzzy "${s.fuzzy}" applied to the wrong section: ids=${ids(r.blocks)} summary=${r.summary}`));
  });
  trial("editor", `hide by partial name: hide the ${s.partial}`, () => {
    const before = richPage();
    const res = edit(`hide the ${s.partial}`, before);
    const check = (r: EditIntentResult) => {
      assert.equal(byId(r.blocks, s.id)?.hidden, true,
        `expected ${s.id} hidden, summary=${r.summary}`);
      for (const b of r.blocks)
        if (b.id !== s.id)
          assert.notEqual(b.hidden, true, `hide leaked onto ${b.id}`);
      assert.deepEqual(ids(r.blocks), ids(before), "hide must not remove");
    };
    if (s.partialAmbiguous)
      expectAppliedOrChoice(res, `hide the ${s.partial}`, [s.heading], before, check);
    else { expectApplied(res, `hide the ${s.partial}`, before); check(res); }
  });
  trial("editor", `show hidden by partial name: show the ${s.partial}`, () => {
    const before = richPage();
    byId(before, s.id)!.hidden = true;
    const res = edit(`show the ${s.partial}`, before);
    const check = (r: EditIntentResult) =>
      assert.notEqual(byId(r.blocks, s.id)?.hidden, true,
        `expected ${s.id} shown again, summary=${r.summary}`);
    if (s.partialAmbiguous)
      expectAppliedOrChoice(res, `show the ${s.partial}`, [s.heading], before, check);
    else { expectApplied(res, `show the ${s.partial}`, before); check(res); }
  });
  if (s.id !== "hero" && s.id !== "footer") {
    trial("editor", `move up by partial name: move the ${s.partial} up`, () => {
      const before = richPage();
      const from = ids(before).indexOf(s.id);
      const res = edit(`move the ${s.partial} up`, before);
      expectApplied(res, `move the ${s.partial} up`, before);
      assert.equal(ids(res.blocks).indexOf(s.id), from - 1,
        `expected ${s.id} one place up, actual order=${ids(res.blocks)} summary=${res.summary}`);
    });
    const anchor = SECTIONS[Math.min(i + 3, SECTIONS.length - 1)];
    if (anchor.id !== s.id && anchor.id !== "footer") {
      trial("editor",
        `move before anchor: move ${s.partial} before ${anchor.partial}`, () => {
          const before = richPage();
          const prompt = `move the ${asSection(s.partial)} before the ${asSection(anchor.partial)}`;
          const res = edit(prompt, before);
          expectApplied(res, prompt, before);
          const order = ids(res.blocks);
          assert.ok(order.indexOf(s.id) < order.indexOf(anchor.id),
            `expected ${s.id} before ${anchor.id}, actual order=${order} summary=${res.summary}`);
          assert.deepEqual([...order].sort(), [...ids(before)].sort(),
            "move must not add/remove sections");
        });
    }
  }
  if (s.heading) {
    const newHeading = `New ${s.id} heading`;
    const templates = [
      `rename the ${s.partial} heading to ${newHeading}`,
      `change the heading of the ${asSection(s.partial)} to ${newHeading}`,
      `edit the ${asSection(s.partial)} heading to ${newHeading}`,
      `change ${s.partial} heading to ${newHeading}`,
    ];
    const prompt = templates[i % templates.length];
    trial("editor", `rename heading by partial name: ${prompt}`, () => {
      const before = richPage();
      const res = edit(prompt, before);
      expectApplied(res, prompt, before);
      assert.equal(byId(res.blocks, s.id)?.heading, newHeading,
        `expected ${s.id} heading renamed, actual=${byId(res.blocks, s.id)?.heading} summary=${res.summary}`);
      for (const b of before)
        if (b.id !== s.id)
          assert.equal(byId(res.blocks, b.id)?.heading, b.heading,
            `rename leaked onto ${b.id}`);
    });
    trial("editor", `edit text by partial name: ${s.partial}`, () => {
      const before = richPage();
      const prompt = `change the ${asSection(s.partial)} text to Fresh words for ${s.id}`;
      const res = edit(prompt, before);
      expectApplied(res, prompt, before);
      const target = byId(res.blocks, s.id)!;
      assert.ok(target.sub === `Fresh words for ${s.id}` ||
        target.text === `Fresh words for ${s.id}`,
        `expected ${s.id} text updated, actual sub=${target.sub} text=${target.text} summary=${res.summary}`);
      for (const b of before)
        if (b.id !== s.id)
          assert.equal(byId(res.blocks, b.id)?.sub, b.sub,
            `text edit leaked onto ${b.id}`);
    });
  }
  trial("editor", `centre by partial name only: centre the ${s.partial}`, () => {
    const before = richPage();
    const res = edit(`centre the ${asSection(s.partial)}`, before);
    const check = (r: EditIntentResult) => {
      assert.equal(byId(r.blocks, s.id)?.align, "center",
        `expected ${s.id} centred, summary=${r.summary}`);
      for (const b of r.blocks)
        if (b.id !== s.id)
          assert.notEqual(b.align, "center",
            `centring "${s.partial}" must not centre ${b.id} too`);
    };
    if (s.partialAmbiguous)
      expectAppliedOrChoice(res, `centre the ${asSection(s.partial)}`,
        [s.heading], before, check);
    else {
      expectApplied(res, `centre the ${asSection(s.partial)}`, before);
      check(res);
    }
  });
});

/* ---- A2. the catering-form complaint, every phrasing ---- */
// Page has BOTH an enquiry form ("Send an enquiry") and the catering
// block ("Catering & custom orders"). "Catering form" names the
// catering block; deleting the enquiry form instead is the bug.
for (const ref of ["catering form", "catering section", "catering & custom orders",
  "custom orders form", "catering enquiry", "party catering section"]) {
  for (const verb of ["delete", "remove", "hide"]) {
    trial("editor", `catering complaint: ${verb} the ${ref}`, () => {
      const before = richPage();
      const res = edit(`${verb} the ${ref}`, before);
      expectApplied(res, `${verb} the ${ref}`, before);
      if (verb === "hide") {
        assert.equal(byId(res.blocks, "catering")?.hidden, true,
          `expected catering hidden, summary=${res.summary}`);
        assert.notEqual(byId(res.blocks, "form")?.hidden, true,
          "the enquiry form must stay visible");
      } else {
        assert.ok(!byId(res.blocks, "catering"),
          `expected catering removed, ids=${ids(res.blocks)}`);
        assert.ok(byId(res.blocks, "form"),
          `the enquiry form must NOT be deleted instead, ids=${ids(res.blocks)} summary=${res.summary}`);
      }
    });
  }
  trial("editor", `catering complaint: move the ${ref} up`, () => {
    const before = richPage();
    const from = ids(before).indexOf("catering");
    const res = edit(`move the ${ref} up`, before);
    expectApplied(res, `move the ${ref} up`, before);
    assert.equal(ids(res.blocks).indexOf("catering"), from - 1,
      `expected catering moved, order=${ids(res.blocks)} summary=${res.summary}`);
  });
  trial("editor", `catering complaint: rename the ${ref} heading`, () => {
    const before = richPage();
    const prompt = `rename the ${ref} heading to Party orders`;
    const res = edit(prompt, before);
    expectApplied(res, prompt, before);
    assert.equal(byId(res.blocks, "catering")?.heading, "Party orders",
      `actual=${byId(res.blocks, "catering")?.heading} summary=${res.summary}`);
    assert.equal(byId(res.blocks, "form")?.heading, "Send an enquiry",
      "enquiry form heading untouched");
  });
}

/* ---- A3. ambiguity: duplicate sections must offer choices ---- */
function dupPage(type: string, h1: string, h2: string): PageBlock[] {
  return [
    { id: "hero", type: "hero", heading: "Bean Story", align: "left" },
    { id: "dup1", type, heading: h1, sub: "first", align: "left" },
    { id: "about", type: "about", heading: "Our story", align: "left" },
    { id: "dup2", type, heading: h2, sub: "second", align: "left" },
    { id: "footer", type: "footer", text: "© Bean Story", align: "left" },
  ];
}
const DUPS: [string, string, string, string][] = [
  // [block type, generic ref, heading 1, heading 2]
  ["gallery", "gallery", "Salon photos", "Team photos"],
  ["form", "form", "Admission form", "Feedback form"],
  ["pricing", "pricing section", "Monthly plans", "Yearly plans"],
  ["testimonials", "testimonials", "Google reviews", "WhatsApp reviews"],
  ["services", "services section", "Hair services", "Skin services"],
  ["faq", "faq", "Booking questions", "Payment questions"],
];
for (const [type, ref, h1, h2] of DUPS) {
  for (const prompt of [`delete the ${ref}`, `hide the ${ref}`,
    `move the ${ref} up`, `rename the ${ref} heading to New heading`]) {
    trial("editor", `ambiguous duplicate clarifies with choices: ${prompt} (${h1}/${h2})`, () => {
      const before = dupPage(type, h1, h2);
      const res = edit(prompt, before);
      // Either a choice clarification naming BOTH, or — only if the
      // engine can prove which one — never a silent guess. A silent
      // applied edit on a duplicate is a wrong-section risk.
      assert.ok(res.needsClarification,
        `prompt=${JSON.stringify(prompt)} two ${type} sections exist; expected a choice clarification, actual applied summary=${res.summary} ids=${ids(res.blocks)}`);
      const q = res.needsClarification!.toLowerCase();
      assert.ok(q.includes(h1.toLowerCase()) && q.includes(h2.toLowerCase()),
        `clarification must list both choices "${h1}" and "${h2}", actual=${JSON.stringify(res.needsClarification)}`);
      assert.deepEqual(res.blocks, before, "ambiguous edit changes nothing");
    });
  }
  // …but naming one of them disambiguates and must apply to that one.
  trial("editor", `duplicate disambiguated by heading: delete ${h1}`, () => {
    const before = dupPage(type, h1, h2);
    const res = edit(`delete ${h1}`, before);
    expectApplied(res, `delete ${h1}`, before);
    assert.ok(!byId(res.blocks, "dup1") && byId(res.blocks, "dup2"),
      `expected only "${h1}" removed, ids=${ids(res.blocks)} summary=${res.summary}`);
  });
  trial("editor", `duplicate disambiguated by heading: hide ${h2}`, () => {
    const before = dupPage(type, h1, h2);
    const res = edit(`hide ${h2}`, before);
    expectApplied(res, `hide ${h2}`, before);
    assert.equal(byId(res.blocks, "dup2")?.hidden, true);
    assert.notEqual(byId(res.blocks, "dup1")?.hidden, true);
  });
}

/* ---- A4. unknown section: offer the real sections, change nothing ---- */
for (const nonsense of ["xyzzy", "quantum flux", "purple elephant",
  "underwater basket", "rocket ship", "banana stand"]) {
  for (const prompt of [`delete the ${nonsense} section`,
    `hide the ${nonsense} section`, `move the ${nonsense} section up`,
    `rename the ${nonsense} heading to Something`]) {
    trial("editor", `unknown section offers choices: ${prompt}`, () => {
      const before = richPage();
      const res = edit(prompt, before);
      assert.ok(res.needsClarification,
        `prompt=${JSON.stringify(prompt)} no such section; expected clarification, actual summary=${res.summary}`);
      const q = res.needsClarification!.toLowerCase();
      const named = SECTIONS.filter((s) => s.heading &&
        q.includes(s.heading.toLowerCase())).length;
      assert.ok(named >= 3,
        `clarification must list actual sections to pick from (>=3 headings), named=${named} actual=${JSON.stringify(res.needsClarification)}`);
      assert.deepEqual(res.blocks, before, "unknown-section edit changes nothing");
    });
  }
}
// Vague edits clarify (choices or a concrete ask), never guess.
for (const prompt of ["delete the section", "hide it", "move it up",
  "make it pop somehow", "change that thing", "edit section"]) {
  trial("editor", `vague edit clarifies, changes nothing: ${prompt}`, () => {
    const before = richPage();
    const res = edit(prompt, before);
    assert.ok(res.needsClarification,
      `prompt=${JSON.stringify(prompt)} expected clarification, actual summary=${res.summary}`);
    assert.deepEqual(res.blocks, before);
  });
}

/* ---- A5. style changes ---- */
const THEMES: [string, string][] = [
  ["dark", "dark"], ["minimal", "minimal"], ["rose", "rose"],
  ["ocean blue", "ocean"], ["lavender", "lavender"], ["royal", "royal"],
  ["terracotta", "terracotta"], ["sunshine yellow", "sunshine"],
  ["slate grey", "slate"], ["warm cream", "cream"],
];
for (const [word, theme] of THEMES) {
  for (const prompt of [`change the theme to ${word}`, `make the page ${word}`,
    `switch to a ${word} theme`]) {
    trial("editor", `theme change: ${prompt}`, () => {
      const res = edit(prompt);
      expectApplied(res, prompt, richPage());
      assert.equal(res.theme, theme,
        `prompt=${JSON.stringify(prompt)} expected theme=${theme} actual=${res.theme} summary=${res.summary}`);
    });
  }
}
for (const id of ["gallery", "reviews", "services", "pricing", "products"]) {
  const s = SECTIONS.find((x) => x.id === id)!;
  for (const prompt of [`make the ${s.partial} a carousel`,
    `turn the ${s.typeRef} into a carousel`,
    `show the ${s.partial} as a slider`]) {
    trial("editor", `carousel style: ${prompt}`, () => {
      const before = richPage();
      const res = edit(prompt, before);
      expectApplied(res, prompt, before);
      assert.equal(byId(res.blocks, id)?.variant, "carousel",
        `expected ${id} variant=carousel actual=${byId(res.blocks, id)?.variant} summary=${res.summary}`);
      for (const b of before)
        if (b.id !== id)
          assert.equal(byId(res.blocks, b.id)?.variant, b.variant,
            `carousel leaked onto ${b.id}`);
    });
  }
}
for (const s of SECTIONS.slice(1, 13)) {
  trial("editor", `accent background scoped: ${s.partial}`, () => {
    const before = richPage();
    const prompt = `give the ${asSection(s.partial)} an accent background`;
    const res = edit(prompt, before);
    expectApplied(res, prompt, before);
    assert.equal(byId(res.blocks, s.id)?.bg, "accent",
      `expected ${s.id} bg=accent summary=${res.summary}`);
    for (const b of res.blocks)
      if (b.id !== s.id) assert.notEqual(b.bg, "accent", `bg leaked onto ${b.id}`);
  });
  trial("editor", `right align scoped: ${s.partial}`, () => {
    const before = richPage();
    const prompt = `make the ${asSection(s.partial)} right aligned`;
    const res = edit(prompt, before);
    expectApplied(res, prompt, before);
    assert.equal(byId(res.blocks, s.id)?.align, "right",
      `expected ${s.id} right aligned, summary=${res.summary}`);
    for (const b of res.blocks)
      if (b.id !== s.id) assert.notEqual(b.align, "right", `align leaked onto ${b.id}`);
  });
}
for (const prompt of ["make the hero premium", "make hero luxury",
  "make the banner elegant", "upgrade the hero to premium",
  "make the top section premium", "hero should look premium"]) {
  trial("editor", `premium hero: ${prompt}`, () => {
    const before = richPage();
    const res = edit(prompt, before);
    expectApplied(res, prompt, before);
    const hero = byId(res.blocks, "hero")!;
    assert.ok(hero.premium === true || hero.layout === "minimal" ||
      hero.layout === "banner",
      `expected premium hero treatment, actual layout=${hero.layout} premium=${hero.premium} summary=${res.summary}`);
  });
}

/* ---- A6. add / embed a section into an existing page ---- */
const minimalPage = (): PageBlock[] => [
  { id: "hero", type: "hero", heading: "Bean Story", align: "left",
    cta: "View Menu", buttons: [{ id: "b1", label: "View Menu", href: "#menu", kind: "primary" }] },
  { id: "about", type: "about", heading: "Our story", align: "left" },
  { id: "contact", type: "contact", heading: "Location & hours",
    phone: "9876543210", email: "hi@beanstory.example", align: "left" },
  { id: "footer", type: "footer", text: "© Bean Story", align: "left" },
];
const EMBEDDABLES: [string, string[]][] = [
  // [what the user asks for, acceptable resulting block types]
  ["enquiry form", ["form", "enquiry"]],
  ["feedback form", ["form", "enquiry"]],
  ["catering form", ["catering"]],
  ["newsletter signup", ["newsletter"]],
  ["support ticket form", ["support"]],
  ["appointment booking", ["appointment"]],
  ["booking form", ["appointment", "form"]],
  ["live menu", ["live-menu"]],
  ["online ordering with checkout", ["order"]],
  ["product catalogue", ["products"]],
  ["customer reviews", ["reviews", "testimonials"]],
  ["quote request form", ["quote", "form", "enquiry"]],
  ["whatsapp button", ["whatsapp"]],
  ["gallery section", ["gallery"]],
  ["pricing section", ["pricing"]],
  ["faq section", ["faq"]],
  ["testimonials section", ["testimonials", "reviews"]],
  ["services section", ["services"]],
];
for (const [what, types] of EMBEDDABLES) {
  for (const prompt of [`add a ${what} to this page`,
    `embed the ${what} in this page`, `put a ${what} on this page`,
    `insert the ${what} into the page`]) {
    trial("editor", `embed into page: ${prompt}`, () => {
      const before = minimalPage();
      const res = edit(prompt, before,
        { phone: "9876543210", email: "hi@beanstory.example" });
      expectApplied(res, prompt, before);
      const added = res.blocks.filter((b) => !ids(before).includes(b.id));
      const buttonAdded = res.blocks.some((blk) =>
        Array.isArray(blk.buttons) &&
        (blk.buttons as { href: string }[]).some((btn) => /wa\.me/.test(btn.href)));
      assert.ok(added.some((blk) => types.includes(blk.type)) ||
        (types.includes("whatsapp") && buttonAdded),
        `prompt=${JSON.stringify(prompt)} expected a new ${types.join("/")} block, actual added=${added.map((blk) => blk.type)} summary=${res.summary}`);
      assert.equal(res.blocks[res.blocks.length - 1].type, "footer",
        "footer stays last after embedding");
      assert.ok(!BRACKET.test(JSON.stringify(res.blocks)),
        "no bracket placeholders in embedded section");
    });
  }
}
// Custom module embed: named module must land as a custom list bound
// to that module, editable in its own app (same record, not a copy).
for (const prompt of ["embed my Classes module in this page",
  "add the classes custom module to this page",
  "put my Classes list on this page"]) {
  trial("editor", `embed custom module: ${prompt}`, () => {
    const before = minimalPage();
    const res = edit(prompt, before);
    expectAppliedOrChoice(res, prompt, ["Classes"], before, (r) => {
      const added = r.blocks.filter((b) => !ids(before).includes(b.id));
      assert.ok(added.some((b) => b.type === "custom-list"),
        `expected custom-list block, added=${added.map((b) => b.type)} summary=${r.summary}`);
    });
  });
}
// Adding what already exists: no duplicate, honest summary.
for (const [what, type] of [["gallery section", "gallery"],
  ["pricing section", "pricing"], ["faq section", "faq"],
  ["catering section", "catering"], ["newsletter section", "newsletter"]] as const) {
  trial("editor", `add existing section does not duplicate: ${what}`, () => {
    const before = richPage();
    const res = edit(`add a ${what}`, before);
    expectApplied(res, `add a ${what}`, before);
    assert.equal(res.blocks.filter((b) => b.type === type).length, 1,
      `expected exactly one ${type}, ids=${ids(res.blocks)} summary=${res.summary}`);
  });
}

/* ---- A7. add buttons ---- */
const BUTTONS: [string, RegExp][] = [
  ["add a whatsapp button", /wa\.me|whatsapp/i],
  ["add a call button", /tel:|call/i],
  ["add an email button", /mailto:|email/i],
  ["add a button to pricing", /pricing/i],
  ["add a button to the gallery", /gallery/i],
  ["add a contact button", /contact/i],
  ["add a booking button", /enquire|book|appointment/i],
  ["add a directions button", /contact|direction|map/i],
];
for (const [prompt, hrefPattern] of BUTTONS) {
  for (const variant of [prompt, `please ${prompt}`, `${prompt} please`]) {
    trial("editor", `add button: ${variant}`, () => {
      const before = richPage();
      const res = edit(variant, before,
        { phone: "9876543210", email: "hi@beanstory.example" });
      expectApplied(res, variant, before);
      const allButtons = res.blocks.flatMap((b) =>
        Array.isArray(b.buttons) ? b.buttons as { label: string; href: string }[] : []);
      assert.ok(allButtons.some((b) => hrefPattern.test(`${b.label} ${b.href}`)),
        `prompt=${JSON.stringify(variant)} expected a button matching ${hrefPattern}, actual=${JSON.stringify(allButtons)} summary=${res.summary}`);
    });
  }
}

/* ---- A8. rename X to Y: names, headings, buttons, typos ---- */
const NAME_PAIRS: [string, string][] = [
  ["Bean Story", "Bean House"], ["srii", "sri"], ["Glow Studio", "Glow Parlour"],
  ["Sri Dental", "Sri Dental Care"], ["FitZone", "FitZone Gym"],
  ["Charan Coco", "Charan Cafe"],
];
for (const [from, to] of NAME_PAIRS) {
  const page = (): PageBlock[] => [
    { id: "hero", type: "hero", heading: from, sub: `Welcome to ${from}`,
      align: "left", cta: "Book now",
      buttons: [{ id: "b1", label: "Book now", href: "#enquire", kind: "primary" }] },
    { id: "about", type: "about", heading: `About ${from}`,
      text: `${from} serves customers.`, align: "left" },
    { id: "footer", type: "footer", text: `© ${from}`, align: "left" },
  ];
  const forms = [
    `rename ${from} to ${to}`,
    `change the name from ${from} to ${to}`,
    `change the name from ${from} ro ${to}`,
    `chnage the name from ${from} to ${to}`,
    `replace "${from}" with "${to}"`,
    `update the name from '${from}' to '${to}'`,
    `change ${from} into ${to}`,
    `rename the business from ${from} to ${to}`,
  ];
  for (const prompt of forms) {
    trial("editor", `rename name: ${prompt}`, () => {
      const before = page();
      const res = edit(prompt, before, { pageTitle: from });
      expectApplied(res, prompt, before);
      assert.equal(byId(res.blocks, "hero")?.heading, to,
        `expected hero heading ${to}, summary=${res.summary}`);
      assert.equal(byId(res.blocks, "footer")?.text, `© ${to}`);
      assert.equal(byId(res.blocks, "about")?.heading, `About ${to}`);
      if (!to.includes(from))
        assert.ok(!JSON.stringify(res.blocks).includes(from),
          `old name "${from}" still visible: ${JSON.stringify(res.blocks)}`);
      if (res.pageTitle !== undefined)
        assert.equal(res.pageTitle, to, "page title follows the rename");
    });
  }
  trial("editor", `rename to new name only: change name to ${to}`, () => {
    const before = page();
    const res = edit(`change the name to ${to}`, before, { pageTitle: from });
    expectApplied(res, `change the name to ${to}`, before);
    assert.equal(byId(res.blocks, "hero")?.heading, to);
    assert.equal(byId(res.blocks, "footer")?.text, `© ${to}`);
    if (!to.includes(from))
      assert.ok(!JSON.stringify(res.blocks).includes(from),
        `old name "${from}" still visible`);
  });
}
for (const [label, next] of [["Book now", "Reserve"], ["View Menu", "See Menu"],
  ["Send an enquiry", "Get a callback"], ["Call us", "Ring us"]] as const) {
  for (const prompt of [`change button text from ${label} to ${next}`,
    `rename the ${label} button to ${next}`,
    `change the button label ${label} to ${next}`]) {
    trial("editor", `rename button: ${prompt}`, () => {
      const before = richPage();
      byId(before, "hero")!.cta = label;
      (byId(before, "hero")!.buttons as { label: string }[])[0].label = label;
      const res = edit(prompt, before);
      expectApplied(res, prompt, before);
      assert.equal(byId(res.blocks, "hero")?.cta, next,
        `expected button ${next}, summary=${res.summary}`);
    });
  }
}
// Renaming text that is not on the page: honest clarify, no fake success.
for (const prompt of ["replace zzzqqq with sri", "rename Nonexistent Cafe to New Cafe",
  "change the name from Ghost Shop to Real Shop"]) {
  trial("editor", `rename missing text clarifies: ${prompt}`, () => {
    const before = richPage();
    const res = edit(prompt, before, { pageTitle: "Bean Story" });
    assert.ok(res.needsClarification,
      `prompt=${JSON.stringify(prompt)} expected clarification, actual summary=${res.summary}`);
    assert.deepEqual(res.blocks, before, "nothing changed");
  });
}

/* ---- A9. compound edits: every clause applies ---- */
{
  const movable = SECTIONS.filter((s) =>
    !["hero", "footer", "about"].includes(s.id) && s.heading);
  for (let k = 0; k < 40; k++) {
    const a = movable[k % movable.length];
    const b = movable[(k + 5) % movable.length];
    const kind = k % 4;
    const prompt =
      kind === 0 ? `hide the ${a.partial} and centre the ${asSection(b.partial)}` :
      kind === 1 ? `delete the ${a.partial} and hide the ${b.partial}` :
      kind === 2 ? `rename the ${a.partial} heading to Fresh ${a.id} and move the ${b.partial} up` :
                   `change the name from Bean Story to Bean House and hide the ${a.partial}`;
    trial("editor", `compound edit: ${prompt}`, () => {
      const before = richPage();
      const res = edit(prompt, before, { pageTitle: "Bean Story" });
      expectApplied(res, prompt, before);
      assert.ok(res.summary.length >= 2,
        `both clauses must be reported, summary=${res.summary}`);
      if (kind === 0) {
        assert.equal(byId(res.blocks, a.id)?.hidden, true, `${a.id} hidden`);
        assert.equal(byId(res.blocks, b.id)?.align, "center", `${b.id} centred`);
      } else if (kind === 1) {
        assert.ok(!byId(res.blocks, a.id), `${a.id} deleted`);
        assert.equal(byId(res.blocks, b.id)?.hidden, true, `${b.id} hidden`);
      } else if (kind === 2) {
        assert.equal(byId(res.blocks, a.id)?.heading, `Fresh ${a.id}`);
        assert.ok(ids(res.blocks).indexOf(b.id) <
          ids(before).indexOf(b.id), `${b.id} moved up, order=${ids(res.blocks)}`);
      } else {
        assert.equal(byId(res.blocks, "hero")?.heading, "Bean House");
        assert.equal(byId(res.blocks, a.id)?.hidden, true, `${a.id} hidden`);
      }
    });
  }
}

/* ---- A10. same edits through the editor entry point ---- */
// applyPagePrompt is what the Pages editor chat calls; an
// unambiguous named-section edit must not come back null (the UI
// turns null into a generic dead-end message).
for (const s of SECTIONS) {
  trial("editor", `editor entry delete by partial: delete the ${s.partial}`, () => {
    const before = richPage();
    const res = applyPagePrompt(before, `delete the ${s.partial}`);
    assert.ok(res,
      `applyPagePrompt("delete the ${s.partial}") returned null — editor dead-end for section ${s.id}`);
    const clarify = (res as { clarification?: string }).clarification;
    if (clarify) {
      assert.ok(clarify.toLowerCase().includes((s.heading || s.id).toLowerCase()),
        `editor clarification must offer "${s.heading}" as a choice, actual=${JSON.stringify(clarify)}`);
      assert.deepEqual(ids(res.blocks), ids(before),
        "a clarification must change nothing");
    } else {
      assert.ok(!byId(res.blocks, s.id),
        `expected ${s.id} removed, ids=${ids(res.blocks)} summary=${res.summary}`);
      assert.equal(res.blocks.length, before.length - 1,
        "exactly one section removed");
    }
  });
  trial("editor", `editor entry hide by partial: hide the ${s.partial}`, () => {
    const before = richPage();
    const res = applyPagePrompt(before, `hide the ${s.partial}`);
    assert.ok(res,
      `applyPagePrompt("hide the ${s.partial}") returned null — editor dead-end`);
    const clarify = (res as { clarification?: string }).clarification;
    if (clarify) {
      assert.ok(clarify.toLowerCase().includes((s.heading || s.id).toLowerCase()),
        `editor clarification must offer "${s.heading}", actual=${JSON.stringify(clarify)}`);
      assert.deepEqual(res.blocks, before, "a clarification changes nothing");
    } else {
      assert.equal(byId(res.blocks, s.id)?.hidden, true,
        `expected ${s.id} hidden, summary=${res.summary}`);
    }
  });
}

/* ================= B. APP PROMPTS: every entity ================= */
interface EntityCase {
  entity: UrbisEntity; plural: string; noun: string; name: string;
  create: string; createKind: string;
}
const ENTITIES: EntityCase[] = [
  { entity: "lead", plural: "leads", noun: "lead", name: "Sneha", create: "add lead Ramesh phone 9876543210", createKind: "create" },
  { entity: "deal", plural: "deals", noun: "deal", name: "Acme", create: "create deal Acme 50000", createKind: "create" },
  { entity: "contact", plural: "contacts", noun: "contact", name: "Meena", create: "add contact Meena phone 9876543210", createKind: "create" },
  { entity: "account", plural: "accounts", noun: "account", name: "Sri Corp", create: "create account Sri Corp", createKind: "create" },
  { entity: "task", plural: "tasks", noun: "task", name: "call bank", create: "add task call bank tomorrow", createKind: "create" },
  { entity: "invoice", plural: "invoices", noun: "invoice", name: "Acme", create: "create invoice for Acme 50000", createKind: "create" },
  { entity: "ticket", plural: "tickets", noun: "ticket", name: "printer issue", create: "create ticket printer not working", createKind: "create" },
  { entity: "product", plural: "products", noun: "product", name: "Rice Bag", create: "add product Rice Bag price 1400", createKind: "create" },
  { entity: "employee", plural: "employees", noun: "employee", name: "Arun", create: "add employee Arun Kumar", createKind: "create" },
  { entity: "appointment", plural: "appointments", noun: "appointment", name: "Meena", create: "book appointment for Meena tomorrow", createKind: "create" },
  // A note must attach to a record: honest clarify, never floating.
  { entity: "note", plural: "notes", noun: "note", name: "Sneha", create: "add note for lead Sneha", createKind: "clarify" },
  { entity: "page", plural: "pages", noun: "page", name: "salon site", create: "create website for salon Glow Studio", createKind: "generate" },
  { entity: "form", plural: "forms", noun: "form", name: "feedback", create: "create feedback form for salon", createKind: "generate" },
  { entity: "module", plural: "modules", noun: "module", name: "vehicle tracker", create: "create module to track vehicle service", createKind: "generate" },
  { entity: "workflow", plural: "workflows", noun: "workflow", name: "lead follow up", create: "create workflow when lead created send whatsapp", createKind: "generate" },
  { entity: "campaign", plural: "campaigns", noun: "campaign", name: "Diwali Sale", create: "create campaign Diwali Sale budget 50000", createKind: "create" },
  { entity: "project", plural: "projects", noun: "project", name: "Website Redesign", create: "create project Website Redesign", createKind: "create" },
  { entity: "quote", plural: "quotes", noun: "quote", name: "Acme", create: "create quote for Acme 50000", createKind: "create" },
  { entity: "expense", plural: "expenses", noun: "expense", name: "rent", create: "create expense rent 15000", createKind: "create" },
  { entity: "order", plural: "orders", noun: "order", name: "Meena", create: "create order for Meena 2500", createKind: "create" },
  { entity: "supplier", plural: "suppliers", noun: "supplier", name: "Fresh Farms", create: "add supplier Fresh Farms phone 9876543210", createKind: "create" },
  { entity: "sequence", plural: "sequences", noun: "sequence", name: "Welcome Series", create: "create email sequence Welcome Series", createKind: "create" },
  { entity: "leave", plural: "leaves", noun: "leave", name: "Arun", create: "apply leave for Arun tomorrow", createKind: "create" },
  { entity: "wiki", plural: "wiki pages", noun: "wiki page", name: "refund sop", create: "create wiki page Refund SOP", createKind: "create" },
  { entity: "attendance", plural: "attendance", noun: "attendance", name: "Arun", create: "mark attendance for Arun today", createKind: "create" },
  { entity: "pos", plural: "pos sales", noun: "pos sale", name: "today", create: "record pos sale 5000 cash", createKind: "create" },
];
for (const e of ENTITIES) {
  const ops: [string, string][] = [
    [e.create, e.createKind],
    // Attendance "show" is a report by design (mark/report shaped).
    [`show ${e.plural}`, e.entity === "attendance" ? "report" : "search"],
    [`find ${e.noun} ${e.name}`, e.entity === "attendance" ? "report" : "search"],
    [`how many ${e.plural}`, "report"],
    [`update ${e.noun} ${e.name}`, "update"],
    [`delete ${e.noun} ${e.name}`, "delete"],
  ];
  for (const [prompt, kind] of ops) {
    trial("apps", `${e.entity} op: ${prompt}`, () => {
      if (e.entity === "note" && kind !== "clarify") {
        // Notes attach to records (no standalone notes app): routing
        // to note + the op, or an on-entity clarify, are both honest;
        // a wrong app or generic dead-end is not.
        const r = routePrompt(prompt);
        assert.equal(r.entity, "note",
          `prompt=${JSON.stringify(prompt)} expected entity=note actual=${r.entity} kind=${r.kind}`);
        assert.ok([kind, "clarify"].includes(r.kind),
          `prompt=${JSON.stringify(prompt)} kind=${r.kind}`);
        if (r.kind === "clarify")
          assert.match(r.parsed.clarify?.question ?? "", /note|record|lead|contact/i,
            `note clarify must explain attachment, actual=${JSON.stringify(r.parsed.clarify)}`);
      } else {
        expectRoute(prompt, e.entity, kind);
      }
      expectDestination(e.entity, prompt);
    });
  }
  // Polite wrappers must not change routing.
  const wrapped: [string, string][] = [
    [`please ${e.create}`, e.createKind],
    [`can you show ${e.plural}`, e.entity === "attendance" ? "report" : "search"],
    [`how many ${e.plural} do we have please`, "report"],
  ];
  for (const [prompt, kind] of wrapped) {
    trial("apps", `${e.entity} polite: ${prompt}`, () => {
      if (e.entity === "note" && kind !== "clarify") {
        const r = routePrompt(prompt);
        assert.equal(r.entity, "note",
          `prompt=${JSON.stringify(prompt)} expected note actual=${r.entity} kind=${r.kind}`);
        assert.ok([kind, "clarify"].includes(r.kind),
          `prompt=${JSON.stringify(prompt)} kind=${r.kind}`);
      } else {
        expectRoute(prompt, e.entity, kind);
      }
      expectDestination(e.entity, prompt);
    });
  }
  // Tamil / Hindi transliteration: show + count for every app.
  for (const [prompt, kind] of [
    [`${e.plural} kaattu`, e.entity === "attendance" ? "report" : "search"],
    [`${e.plural} dikhao`, e.entity === "attendance" ? "report" : "search"],
    [`evlo ${e.plural} irukku`, "report"],
    [`kitne ${e.plural} hai`, "report"],
  ] as [string, string][]) {
    trial("apps", `${e.entity} Tamil/Hindi: ${prompt}`, () => {
      if (e.entity === "note") {
        const r = routePrompt(prompt);
        assert.equal(r.entity, "note",
          `prompt=${JSON.stringify(prompt)} expected note actual=${r.entity} kind=${r.kind}`);
        assert.ok([kind, "clarify"].includes(r.kind),
          `prompt=${JSON.stringify(prompt)} kind=${r.kind}`);
      } else {
        expectRoute(prompt, e.entity, kind);
      }
      expectDestination(e.entity, prompt);
    });
  }
  // Typos: verb typo must still route exactly; noun typo must at
  // least land on the right entity (create or a clarify that knows
  // the entity) — never a wrong app, never a generic dead-end.
  trial("apps", `${e.entity} verb typo: creat ${e.noun}`, () => {
    const prompt = e.entity === "page"
      ? "creat a websit for my salon"
      : `creat ${e.noun} ${e.name} 5000 tomorrow`;
    const r = routePrompt(prompt);
    assert.equal(r.entity, e.entity,
      `prompt=${JSON.stringify(prompt)} expected entity=${e.entity} actual=${r.entity} kind=${r.kind}`);
    assert.ok(["create", "generate", "clarify"].includes(r.kind),
      `prompt=${JSON.stringify(prompt)} kind=${r.kind}`);
  });
  trial("apps", `${e.entity} noun typo routes to entity`, () => {
    const typo = e.noun.length > 4
      ? e.noun.slice(0, 3) + e.noun.slice(4)
      : e.noun.slice(0, 2) + e.noun.slice(3);
    const prompt = `create ${typo} ${e.name} 5000 tomorrow`;
    const r = routePrompt(prompt);
    assert.equal(r.entity, e.entity,
      `prompt=${JSON.stringify(prompt)} expected entity=${e.entity} actual=${r.entity} kind=${r.kind} clarify=${JSON.stringify(r.parsed.clarify)}`);
    assert.ok(["create", "generate", "clarify"].includes(r.kind),
      `prompt=${JSON.stringify(prompt)} kind=${r.kind} must create or clarify on the right entity`);
  });
  // Same prompt from any surface lands in the same app.
  for (const context of ["pages", "forms", "desk", "crm"]) {
    trial("apps", `${e.entity} surface=${context}: ${e.create}`, () => {
      expectRoute(e.create, e.entity, e.createKind, context);
      expectDestination(e.entity, e.create);
    });
  }
}

/* ---- B2. synonyms: many words for the same app ---- */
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
  ["wiki", "wiki page"], ["wiki", "sop"],
  ["wiki", "knowledge base article"], ["wiki", "handbook"],
  ["attendance", "attendance"], ["pos", "pos sale"], ["pos", "counter bill"],
  ["leave", "leave request"], ["leave", "sick leave"], ["leave", "day off"],
];
for (const [entity, synonym] of SYNONYMS) {
  trial("apps", `synonym create: create ${synonym}`, () => {
    const prompt = `create ${synonym} Acme Traders 5000 tomorrow`;
    const r = parsePrompt(prompt, NOW);
    assert.equal(r.entity, entity,
      `prompt=${JSON.stringify(prompt)} expected ${entity} actual ${r.entity} kind=${r.kind}`);
    assert.ok(["create", "generate", "clarify"].includes(r.kind),
      `prompt=${JSON.stringify(prompt)} kind=${r.kind} must create/generate or clarify a missing field`);
    expectDestination(entity, prompt);
  });
  trial("apps", `synonym delete: delete ${synonym}`, () => {
    const prompt = `delete ${synonym} Acme Traders`;
    const r = parsePrompt(prompt, NOW);
    assert.equal(r.entity, entity,
      `prompt=${JSON.stringify(prompt)} expected ${entity} actual ${r.entity} kind=${r.kind}`);
    assert.equal(r.kind, "delete",
      `prompt=${JSON.stringify(prompt)} expected kind=delete actual=${r.kind}`);
  });
  trial("apps", `synonym Tamil/Hindi create: ${synonym} uruvakku/banao`, () => {
    const prompt = pick([`${synonym} uruvakku Acme Traders`,
      `${synonym} banao Acme Traders`]);
    const r = parsePrompt(prompt, NOW);
    assert.equal(r.entity, entity,
      `prompt=${JSON.stringify(prompt)} expected ${entity} actual ${r.entity} kind=${r.kind}`);
    assert.ok(["create", "generate", "clarify"].includes(r.kind),
      `prompt=${JSON.stringify(prompt)} kind=${r.kind}`);
  });
}

/* ---- B3. field extraction combinations ---- */
const AMOUNTS: [string, number][] = [
  ["50000", 50000], ["50k", 50000], ["1.5 lakh", 150000],
  ["₹1,50,000", 150000], ["Rs 40000", 40000], ["2 crore", 20000000],
];
for (const [entity, template] of [
  ["deal", "create deal Acme {a}"], ["invoice", "create invoice Acme {a}"],
  ["quote", "create quote Acme {a}"], ["expense", "create expense rent {a}"],
  ["order", "create order for Meena {a}"],
  ["campaign", "create campaign Diwali Sale budget {a}"],
] as [UrbisEntity, string][]) {
  for (const [text, value] of AMOUNTS) {
    const prompt = template.replace("{a}", text);
    trial("apps", `amount extraction: ${prompt}`, () => {
      const p = parsePrompt(prompt, NOW);
      assert.equal(p.entity, entity, `prompt=${prompt} entity=${p.entity}`);
      assert.equal(p.fields.amount, value,
        `prompt=${JSON.stringify(prompt)} expected amount=${value} actual=${p.fields.amount} fields=${JSON.stringify(p.fields)}`);
    });
  }
}
const DATES: [string, string][] = [
  ["today", "2026-12-18"], ["tomorrow", "2026-12-19"],
  ["day after tomorrow", "2026-12-20"], ["in 3 days", "2026-12-21"],
  ["in 7 days", "2026-12-25"], ["on 25 Dec", "2026-12-25"],
];
for (const [text, value] of DATES) {
  trial("apps", `date extraction task: ${text}`, () => {
    const prompt = `add task pay rent ${text}`;
    const p = parsePrompt(prompt, NOW);
    assert.equal(p.fields.date, value,
      `prompt=${JSON.stringify(prompt)} expected date=${value} actual=${p.fields.date}`);
  });
  trial("apps", `date extraction appointment: ${text}`, () => {
    const prompt = `book appointment for Meena ${text}`;
    const p = parsePrompt(prompt, NOW);
    assert.equal(p.entity, "appointment", `prompt=${prompt} entity=${p.entity}`);
    assert.equal(p.fields.date, value,
      `prompt=${JSON.stringify(prompt)} expected date=${value} actual=${p.fields.date}`);
  });
}
for (const [prompt, field, value] of [
  ["add lead Ramesh phone 9876543210", "phone", "9876543210"],
  ["add lead Ramesh +91 98765 43210", "phone", "9876543210"],
  ["add contact Meena phone 9000011111", "phone", "9000011111"],
  ["add lead Priya email priya@x.com", "email", "priya@x.com"],
  ["add contact Meena email meena@example.com", "email", "meena@example.com"],
  ["add lead Deepa from Coimbatore", "city", "Coimbatore"],
  ["add lead Harini from Trichy", "city", "Trichy"],
  ["add lead Kavitha from Madurai phone 9000011111", "city", "Madurai"],
  ["create deal Sri Corp 1 lakh stage Proposal", "stage", "Proposal"],
  ["move deal Acme to Negotiation", "stage", "Negotiation"],
  ["create ticket printer issue high priority", "priority", "high"],
  ["create ticket printer issue urgent", "priority", "urgent"],
  ["create invoice Acme 50000 with 18% gst", "gst", 18],
  ["create invoice Acme 50000 plus gst", "gst", 18],
  ["book appointment for Meena tomorrow 11am", "time", "11:00"],
  ["rename project Alpha to Beta", "newName", "Beta"],
] as [string, string, string | number][]) {
  trial("apps", `field extraction: ${prompt} -> ${field}`, () => {
    const p = parsePrompt(prompt, NOW);
    assert.equal(p.fields[field], value,
      `prompt=${JSON.stringify(prompt)} expected ${field}=${value} actual=${p.fields[field]} fields=${JSON.stringify(p.fields)}`);
  });
}

/* ================= C. PAGE BUILDS ================= */
const INDUSTRIES: [string, string, string][] = [
  ["salon", "Glow Studio", "salon"],
  ["dental clinic", "Sri Dental", "clinic"],
  ["coffee shop", "Bean Story", "cafe"],
  ["restaurant", "Annapoorna", "restaurant"],
  ["gym", "FitZone", "gym"],
  ["NEET coaching institute", "Rank Academy", "coaching"],
  ["school", "Sunrise School", "school"],
  ["marketing agency", "PixelWorks", "agency"],
  ["saas software company", "CloudDesk", "software"],
  ["wholesale trader", "Metro Traders", "trader"],
  ["kirana grocery store", "FreshMart", "grocery"],
  ["real estate agency", "Prime Plots", "realestate"],
  ["wedding planner", "Dream Day", "wedding"],
  ["photography studio", "Lens Craft", "photography"],
  ["appliance repair service", "FixIt", "repair"],
  ["car service workshop", "AutoCare", "automobile"],
  ["resort hotel", "Palm Resort", "hotel"],
  ["gold jewellery showroom", "Sri Gold", "jewellery"],
  ["women boutique", "Style Nest", "boutique"],
  ["home interiors company", "Nest Interiors", "construction"],
  ["chartered accountant firm", "Ledger Pro", "finance"],
  ["pet grooming service", "Pawsome", "generic"],
];
const GOALS = ["to get enquiries", "to book appointments", "to get orders",
  "to get phone calls", "so customers visit us"];
for (const [phrase, name, key] of INDUSTRIES) {
  for (const goal of GOALS) {
    const prompt = `create website for my ${phrase} called ${name} in Chennai ${goal}`;
    trial("pages", `industry x goal route: ${phrase} ${goal}`, () => {
      expectRoute(prompt, "page", "generate");
      expectDestination("page", prompt);
      assert.equal(detectIndustry(prompt), key,
        `prompt=${JSON.stringify(prompt)} expected industry=${key} actual=${detectIndustry(prompt)}`);
    });
  }
}
const STYLES = ["warm", "premium", "minimal"];
INDUSTRIES.forEach(([phrase, name], i) => {
  for (const style of STYLES) {
    const prompt =
      `create ${style} website for my ${phrase} called ${name} in Chennai to get enquiries`;
    trial("pages", `industry x style generation: ${style} ${phrase}`, () => {
      const d = generatePageDraft(prompt, name, { seed: 1000 + i * 17 });
      const json = JSON.stringify(d.blocks);
      assert.equal(d.blocks[0].type, "hero",
        `${phrase}: first block hero, got ${d.blocks.map((b) => b.type)}`);
      assert.equal(d.blocks[d.blocks.length - 1].type, "footer",
        `${phrase}: last block footer, got ${d.blocks.map((b) => b.type)}`);
      assert.ok(d.blocks.length >= 6,
        `${phrase}: >=6 sections, got ${d.blocks.length} (${d.blocks.map((b) => b.type)})`);
      assert.ok(json.includes(name), `${phrase}: business name ${name} in output`);
      assert.ok(!BRACKET.test(json),
        `${phrase}: bracket placeholder leaked: ${json.match(BRACKET)?.[0]}`);
      assert.ok(d.theme in PAGE_THEMES,
        `${phrase}: theme ${d.theme} must be a real page theme`);
      const services = d.blocks.find((b) => b.type === "services");
      assert.ok(services && (services.items as unknown[]).length >= 3,
        `${phrase}: services/menu block with >=3 items, blocks=${d.blocks.map((b) => b.type)}`);
    });
  }
  trial("pages", `seeded generation is reproducible: ${phrase}`, () => {
    const prompt = `create website for my ${phrase} called ${name} in Chennai`;
    const a = generateGuidedPage(prompt, name, {}, { orgName: name }, { seed: 42 });
    const b = generateGuidedPage(prompt, name, {}, { orgName: name }, { seed: 42 });
    assert.equal(signature(a), signature(b),
      "pinned seed must reproduce the planned design");
    assert.deepEqual(a.blocks.map((x) => x.type), b.blocks.map((x) => x.type));
    assert.deepEqual(a.blocks.map((x) => x.heading), b.blocks.map((x) => x.heading));
  });
  if (i % 2 === 0) {
    trial("pages", `regeneration varies design: ${phrase}`, () => {
      const prompt = `create website for my ${phrase} called ${name} in Chennai to get enquiries`;
      const sigs = [1, 2, 3].map(() => signature(generatePageDraft(prompt, name)));
      assert.equal(new Set(sigs).size, 3,
        `prompt=${JSON.stringify(prompt)} expected 3 distinct designs actual=${sigs}`);
    });
  }
});

/* ---- C2. long briefs: buttons, categories, sections preserved ---- */
interface BriefIndustry {
  phrase: string; name: string; buttons: [string, string];
  menuLabel: string; categories: [string, string, string];
}
const BRIEF_INDUSTRIES: BriefIndustry[] = [
  { phrase: "coffee shop", name: "Bean Story", buttons: ["View Menu", "Visit Us"], menuLabel: "Menu", categories: ["Coffee", "Tea", "Pastries"] },
  { phrase: "beauty salon", name: "Glow Studio", buttons: ["Book Appointment", "View Services"], menuLabel: "Services", categories: ["Hair", "Skin", "Bridal"] },
  { phrase: "dental clinic", name: "Sri Dental", buttons: ["Book Visit", "Call Us"], menuLabel: "Treatments", categories: ["Dental", "Orthodontics", "Cosmetic"] },
  { phrase: "gym", name: "FitZone", buttons: ["Start Free Trial", "View Plans"], menuLabel: "Programs", categories: ["Strength", "Cardio", "Yoga"] },
  { phrase: "restaurant", name: "Annapoorna", buttons: ["View Menu", "Reserve a Table"], menuLabel: "Menu", categories: ["Starters", "Mains", "Desserts"] },
  { phrase: "bakery", name: "Crumb House", buttons: ["Order Cakes", "View Menu"], menuLabel: "Menu", categories: ["Cakes", "Breads", "Snacks"] },
  { phrase: "NEET coaching institute", name: "Rank Academy", buttons: ["Book Free Demo", "View Courses"], menuLabel: "Courses", categories: ["NEET", "JEE", "Foundation"] },
  { phrase: "resort hotel", name: "Palm Resort", buttons: ["Book Your Stay", "Explore Rooms"], menuLabel: "Rooms", categories: ["Deluxe", "Suite", "Villa"] },
  { phrase: "women boutique", name: "Style Nest", buttons: ["Shop Now", "Visit Store"], menuLabel: "Collections", categories: ["Sarees", "Kurtis", "Western"] },
  { phrase: "car service workshop", name: "AutoCare", buttons: ["Book Service", "Get Quote"], menuLabel: "Services", categories: ["General Service", "Denting", "AC Repair"] },
  { phrase: "photography studio", name: "Lens Craft", buttons: ["Book a Shoot", "View Portfolio"], menuLabel: "Packages", categories: ["Wedding", "Portrait", "Product"] },
  { phrase: "real estate agency", name: "Prime Plots", buttons: ["View Plots", "Book Site Visit"], menuLabel: "Listings", categories: ["Plots", "Flats", "Villas"] },
];
for (const b of BRIEF_INDUSTRIES) {
  const brief = (namePart: string, extra = "") =>
    `Design and build a responsive, single-page website for a ${b.phrase} called ${namePart} in Chennai. ` +
    `Vibe: warm and cozy. Sections, in order: Hero: a full-width photo, the tagline "[your tagline]", ` +
    `and two buttons, "${b.buttons[0]}" and "${b.buttons[1]}". About: a short story of the business. ` +
    `${b.menuLabel}: categories for ${b.categories[0]}, ${b.categories[1]} and ${b.categories[2]}, ` +
    `each item with a name, short description and price. Gallery: a grid of 6 to 8 photos. ` +
    `Reviews: 3 customer testimonials. Location and hours: address, opening hours, phone. ` +
    `Contact and newsletter: simple form and email signup. Footer: social media links ` +
    `(Instagram, Facebook) and copyright.${extra}`;
  const variants: [string, string][] = [
    ["named brief", brief(b.name)],
    ["placeholder brief", brief("[Shop Name]")],
    ["brief with flows", brief(b.name,
      " Also add online ordering, whatsapp button and a support ticket form.")],
    ["brief with nav", brief(b.name, " Nav: Home, Services, Gallery, Contact.")],
  ];
  for (const [label, prompt] of variants) {
    trial("pages", `long brief ${b.phrase} ${label}: fidelity`, () => {
      expectRoute(prompt, "page", "generate");
      assert.equal(routeDoPrompt(prompt), null,
        "a build brief must fall through to generation, never a Do tool");
      assert.equal(unavailableCapability(prompt), null);
      const d = generateGuidedPage(prompt, b.name, {},
        { orgName: b.name, phone: "9876543210", address: "12 MG Road" },
        { seed: 7 });
      const types = d.blocks.map((x) => x.type);
      assert.equal(types[0], "hero", `${b.phrase} types=${types}`);
      assert.equal(types[types.length - 1], "footer", `${b.phrase} types=${types}`);
      const labels = (heroOf(d).buttons as { label: string }[]).map((x) => x.label);
      assert.deepEqual(labels, [...b.buttons],
        `${b.phrase} ${label} expected buttons=${b.buttons} actual=${labels}`);
      const svc = d.blocks.find((x) => x.type === "services");
      assert.ok(svc, `${b.phrase} services block missing, types=${types}`);
      const cats = ((svc.categories as { name: string }[] | undefined) ?? [])
        .map((c) => c.name);
      for (const want of b.categories)
        assert.ok(cats.some((c) => c.toLowerCase().includes(want.toLowerCase())),
          `${b.phrase} ${label} expected category ${want} actual=${cats}`);
      assert.ok(types.includes("gallery"), `${b.phrase} gallery missing: ${types}`);
      assert.ok(types.some((t) => ["testimonials", "reviews"].includes(t)),
        `${b.phrase} reviews missing: ${types}`);
      assert.ok(!BRACKET.test(JSON.stringify(d.blocks)),
        `${b.phrase} ${label} placeholder leaked: ${JSON.stringify(d.blocks).match(BRACKET)?.[0]}`);
      assert.ok(JSON.stringify(d.blocks).includes(b.name),
        `${b.phrase} business name missing`);
    });
  }
}

/* ---- C3. combinations: page + flows + automation / storefront ---- */
const COMBOS: [string, string, string, string[]][] = [
  // [industry phrase, name, flow phrase, expected flow keys]
  ["coffee shop", "Bean Story",
    "online ordering and checkout, enquiry form that creates a CRM lead, newsletter signup, whatsapp button",
    ["order", "enquiry", "newsletter", "whatsapp-cta"]],
  ["kirana grocery store", "FreshMart",
    "checkout, products, order tracking, newsletter signup",
    ["order", "products", "newsletter"]],
  ["restaurant", "Annapoorna",
    "table reservation, live menu, catering enquiry, reviews, location and hours",
    ["reservation", "live-menu", "catering", "reviews", "location"]],
  ["salon", "Glow Studio",
    "appointment booking form, gallery, reviews, enquiry form",
    ["appointment", "gallery", "reviews", "enquiry"]],
  ["dental clinic", "Sri Dental",
    "appointment booking, support ticket form, enquiry form, whatsapp button",
    ["appointment", "support", "enquiry", "whatsapp-cta"]],
  ["bakery", "Crumb House",
    "catering and custom cake orders, online ordering, newsletter signup",
    ["catering", "order", "newsletter"]],
  ["NEET coaching institute", "Rank Academy",
    "demo class enquiry form, newsletter signup, gallery, reviews",
    ["enquiry", "newsletter", "gallery", "reviews"]],
  ["marketing agency", "PixelWorks",
    "quote request form, support ticket form, newsletter signup",
    ["quote", "support", "newsletter"]],
];
for (const [phrase, name, flows, flowKeys] of COMBOS) {
  const prompts = [
    `Create a website for a ${phrase} called ${name} in Chennai with ${flows}.`,
    `Build a site for ${name}, a ${phrase}, including ${flows}.`,
    `Design a landing page for my ${phrase} ${name} with ${flows}, gallery and contact section.`,
    `Website for ${phrase} ${name}: hero, about, ${flows}, footer.`,
  ];
  for (const prompt of prompts) {
    trial("pages", `combo route+flows: ${phrase} :: ${flows.slice(0, 40)}`, () => {
      expectRoute(prompt, "page", "generate");
      assert.equal(routeDoPrompt(prompt), null,
        "combination brief hijacked by a Do tool");
      const spec = extractBriefSpec(prompt);
      const got = spec.flows.map((f) => f.key);
      for (const want of flowKeys)
        assert.ok(got.includes(want as never),
          `prompt=${JSON.stringify(prompt)} expected flow=${want} actual flows=${got}`);
    });
    trial("pages", `combo generation blocks: ${phrase} :: ${flows.slice(0, 40)}`, () => {
      const d = generateGuidedPage(prompt, name, {},
        { orgName: name, phone: "9876543210", address: "12 MG Road" },
        { seed: 11 });
      const types = d.blocks.map((x) => x.type);
      const spec = extractBriefSpec(prompt);
      for (const want of flowKeys) {
        const flow = spec.flows.find((f) => f.key === want);
        assert.ok(flow, `flow ${want} not extracted, flows=${spec.flows.map((f) => f.key)}`);
        const acceptable = want === "enquiry"
          ? ["enquiry", "form"] : [flow.blockType];
        assert.ok(acceptable.some((t) => types.includes(t)),
          `prompt=${JSON.stringify(prompt)} expected block=${acceptable.join("/")} for flow=${want} actual blocks=${types}`);
      }
      assert.equal(types[0], "hero");
      assert.equal(types[types.length - 1], "footer");
      assert.ok(!BRACKET.test(JSON.stringify(d.blocks)), "placeholder leaked");
      assert.ok(JSON.stringify(d.blocks).includes(name), "business name missing");
    });
  }
}
// Page + automation in one prompt still builds the page (automation
// is a flow on it, not a hijack to the Automation app alone).
for (const prompt of [
  "create website for salon Glow Studio with enquiry form, when lead created send whatsapp",
  "build online store for grocery FreshMart with checkout, when order placed send whatsapp and create invoice",
  "website for clinic Sri Dental with appointment booking, reminder workflow before appointment",
  "create coffee shop website Bean Story with newsletter, when someone subscribes send welcome email",
  "build restaurant website Annapoorna with reservation, when booking made send email confirmation",
  "create coaching website Rank Academy with enquiry form, when form submitted create lead and send whatsapp",
]) {
  trial("pages", `page+automation routes to page: ${prompt.slice(0, 60)}`, () => {
    expectRoute(prompt, "page", "generate");
    expectDestination("page", prompt);
  });
}
// Storefront / flow automation recipes inferred from the same words.
const RECIPES: [string, string, string[]][] = [
  ["when order placed send whatsapp confirmation and create invoice", "pos.order_created", ["send_whatsapp", "create_invoice_draft"]],
  ["when order placed notify team and create task", "pos.order_created", ["notify_team", "create_task"]],
  ["when booking made send whatsapp and create task", "booking.created", ["send_whatsapp", "create_task"]],
  ["when newsletter subscriber joins send welcome email", "subscriber.subscribed", ["send_email"]],
  ["when enquiry form submitted send whatsapp and create task", "form.submitted", ["send_whatsapp", "create_task"]],
  ["when support ticket created notify team", "case.created", ["notify_team"]],
  ["when invoice overdue send whatsapp payment reminder", "invoice.overdue", ["send_whatsapp"]],
  ["when lead created assign to Arun and send email", "lead.created", ["send_email", "assign_owner"]],
  ["when deal won create project and invoice", "deal.won", ["create_project", "create_invoice_draft"]],
  ["when stock low create task", "inventory.low_stock", ["create_task"]],
  ["when payment received send receipt email", "invoice.paid", ["send_email"]],
  ["when form submitted create ticket", "form.submitted", ["create_case"]],
];
for (const [prompt, trigger, actions] of RECIPES) {
  trial("pages", `automation recipe: ${prompt}`, () => {
    expectRoute(prompt, "workflow", "generate");
    const w = inferWorkflow(prompt);
    assert.equal(w.trigger, trigger,
      `prompt=${JSON.stringify(prompt)} expected trigger=${trigger} actual=${w.trigger}`);
    for (const a of actions)
      assert.ok(w.actions.some((x) => x.type === a),
        `prompt=${JSON.stringify(prompt)} expected action=${a} actual=${w.actions.map((x) => x.type)}`);
  });
}

/* ---- C4. junk / negation / ambiguity: create nothing ---- */
const JUNK: string[] = [
  "s", "", "asdf", "😀😀", "hi", "hello", "ok", "create something",
  "make it", "delete Sneha", "add Ramesh", "create", "website", "form",
  "ticket", "12345", "????", "update it", "show me", "how many",
  "what can you do", "xyzzy plugh", "a", "....", "ok build it",
  "🔥🔥🔥", "please do the needful", "make money", "'; DROP TABLE leads; --",
  "drop table users",
];
for (const prompt of JUNK) {
  trial("pages", `junk clarifies: ${JSON.stringify(prompt)}`, () => {
    const r = routePrompt(prompt);
    assert.equal(r.kind, "clarify",
      `prompt=${JSON.stringify(prompt)} expected clarify actual=${r.kind} entity=${r.entity} — junk must create nothing`);
    assert.ok(r.parsed.clarify?.question,
      `prompt=${JSON.stringify(prompt)} clarify must ask a question`);
  });
}
for (const e of ENTITIES.slice(0, 12)) {
  trial("pages", `negation creates/deletes nothing: don't delete ${e.noun}`, () => {
    const prompt = `don't delete ${e.noun} ${e.name}`;
    const r = routePrompt(prompt);
    assert.equal(r.kind, "clarify",
      `prompt=${JSON.stringify(prompt)} expected clarify actual=${r.kind} entity=${r.entity}`);
  });
  trial("pages", `delete-all clarifies: delete all ${e.plural}`, () => {
    const prompt = `delete all ${e.plural}`;
    const r = routePrompt(prompt);
    assert.equal(r.kind, "clarify",
      `prompt=${JSON.stringify(prompt)} expected clarify actual=${r.kind} entity=${r.entity} — bulk delete must never run from chat`);
  });
}
const AMBIGUOUS_PAIRS: [string, string, string][] = [
  ["create lead and deal for Sri Corp", "lead", "deal"],
  ["create page and form for salon", "page", "form"],
  ["create invoice and quote for Acme", "invoice", "quote"],
  ["add contact and account for Meena", "contact", "account"],
  ["create ticket and task for printer issue", "ticket", "task"],
  ["create campaign and sequence for Diwali", "campaign", "sequence"],
  ["add product and supplier for Rice Bag", "product", "supplier"],
  ["create project and workflow for Website Redesign", "project", "workflow"],
];
for (const [prompt, a, b] of AMBIGUOUS_PAIRS) {
  trial("pages", `ambiguous join clarifies with choices: ${prompt}`, () => {
    const r = routePrompt(prompt);
    assert.equal(r.kind, "clarify",
      `prompt=${JSON.stringify(prompt)} expected clarify actual=${r.kind} entity=${r.entity} — must not half-create`);
    const q = `${r.parsed.clarify?.question ?? ""} ${(r.parsed.clarify?.options ?? []).join(" ")}`.toLowerCase();
    assert.ok(q.includes(a) && q.includes(b),
      `clarification must offer both choices (${a} / ${b}), actual=${JSON.stringify(r.parsed.clarify)}`);
  });
}

/* ---- C5. guided questions: only missing slots, customised ---- */
for (const [phrase, name] of INDUSTRIES.slice(0, 12)) {
  trial("pages", `guided slots unnamed ${phrase}`, () => {
    const qs = questionsForRequest({
      entity: "page", kind: "generate", prompt: `create website for my ${phrase}` });
    assert.ok(qs.length >= 1 && qs.length <= 5,
      `expected 1-5 questions, got ${qs.map((q) => q.id)}`);
    assert.equal(qs[0].id, "businessName",
      `first question must ask the business name, got ${qs.map((q) => q.id)}`);
    for (const q of qs)
      assert.ok(q.question.length > 5, `slot ${q.id} asks a real question`);
  });
  trial("pages", `guided slots fully briefed ${phrase} asks nothing`, () => {
    const prompt = `create warm website for ${name} in Chennai to book appointments ` +
      `with hero services gallery contact sections`;
    const qs = questionsForRequest({ entity: "page", kind: "generate", prompt });
    assert.deepEqual(qs.map((q) => q.id), [],
      `fully briefed prompt must not be re-interrogated, got ${qs.map((q) => q.id)}`);
  });
}

/* ================= D. INTEGRATIONS INTO PAGES ================= */
// "Embed X into my page" — the destination is Pages. Creating a
// standalone ticket / appointment / campaign record instead, or a
// generic dead-end clarify, is the wrong-app bug ram keeps hitting.
const PAGE_EMBEDS: [string, string][] = [
  // [embeddable phrase, industry phrase]
  ["feedback form", "salon"], ["enquiry form", "clinic"],
  ["live menu", "restaurant"], ["support ticket form", "software company"],
  ["appointment booking", "dental clinic"], ["newsletter signup", "coffee shop"],
  ["catering form", "restaurant"], ["online ordering with checkout", "grocery store"],
  ["product catalogue", "boutique"], ["customer reviews", "salon"],
  ["quote request form", "interiors company"],
  ["custom module for classes", "coaching institute"],
  ["whatsapp button", "gym"], ["photo gallery", "photography studio"],
];
for (const [what, industry] of PAGE_EMBEDS) {
  const prompts = [
    `embed the ${what} into my ${industry} page`,
    `add a ${what} to my website`,
    `put the ${what} on my ${industry} website`,
    `create website for ${industry} with ${what}`,
    `build a page for my ${industry} including ${what}`,
    `my ${industry} website needs a ${what}`,
  ];
  for (const prompt of prompts) {
    trial("embeds", `embed into page routes to Pages: ${prompt}`, () => {
      const r = routePrompt(prompt);
      assert.equal(r.entity, "page",
        `prompt=${JSON.stringify(prompt)} expected entity=page (embed into the page) actual=${r.entity} kind=${r.kind} clarify=${JSON.stringify(r.parsed.clarify)}`);
      assert.ok(["generate", "clarify"].includes(r.kind),
        `prompt=${JSON.stringify(prompt)} kind=${r.kind} must build/edit the page or clarify`);
      if (r.kind === "clarify")
        assert.ok(r.parsed.clarify?.question,
          "clarify must ask a concrete question, not dead-end");
      expectDestination("page", prompt);
    });
  }
}
// Pairs of integrations on one page: still one page build, both flows.
const EMBED_PAIRS: [string, string, string, string[]][] = [
  ["coffee shop", "Bean Story", "enquiry form and newsletter signup", ["enquiry", "newsletter"]],
  ["restaurant", "Annapoorna", "live menu and table reservation", ["live-menu", "reservation"]],
  ["salon", "Glow Studio", "appointment booking and customer reviews", ["appointment", "reviews"]],
  ["grocery store", "FreshMart", "online ordering and product catalogue", ["order", "products"]],
  ["bakery", "Crumb House", "catering form and whatsapp button", ["catering", "whatsapp-cta"]],
  ["dental clinic", "Sri Dental", "appointment booking and support ticket form", ["appointment", "support"]],
  ["coaching institute", "Rank Academy", "enquiry form and gallery", ["enquiry", "gallery"]],
  ["marketing agency", "PixelWorks", "quote request form and newsletter signup", ["quote", "newsletter"]],
];
for (const [industry, name, pair, flowKeys] of EMBED_PAIRS) {
  for (const prompt of [
    `create website for ${industry} called ${name} with ${pair}`,
    `build a page for my ${industry} ${name} including ${pair}`,
    `embed ${pair} into my ${industry} page for ${name}`,
  ]) {
    trial("embeds", `embed pair into page: ${prompt.slice(0, 70)}`, () => {
      const r = routePrompt(prompt);
      assert.equal(r.entity, "page",
        `prompt=${JSON.stringify(prompt)} expected page actual=${r.entity} kind=${r.kind}`);
      const spec = extractBriefSpec(prompt);
      const got = spec.flows.map((f) => f.key);
      for (const want of flowKeys)
        assert.ok(got.includes(want as never),
          `prompt=${JSON.stringify(prompt)} expected flow=${want} actual flows=${got}`);
    });
  }
}
// Form purposes embedded / standalone: real fields, phone included.
const FORM_PURPOSES: [string, string][] = [
  ["admission enquiry form for school", "school-admissions"],
  ["appointment form for dental clinic", "clinic-appointment"],
  ["job application form with resume upload", "job-application"],
  ["customer feedback form", "feedback"],
  ["table reservation form for restaurant", "restaurant-reservation"],
  ["free trial form for gym", "gym-trial"],
  ["salon booking form", "salon-booking"],
  ["enquiry form for real estate plots", "realestate-enquiry"],
  ["demo class enquiry form for coaching", "coaching-enquiry"],
  ["event registration form for workshop", "event-registration"],
];
for (const [prompt, purpose] of FORM_PURPOSES) {
  trial("embeds", `form purpose fields: ${prompt}`, () => {
    expectRoute(prompt, "form", "generate");
    const f = generateFormDraft(prompt);
    assert.equal(f.purpose, purpose,
      `prompt=${JSON.stringify(prompt)} expected purpose=${purpose} actual=${f.purpose}`);
    assert.ok(f.fields.length >= 4, `${prompt}: >=4 fields`);
    assert.ok(f.fields.some((x) => /phone|mobile/.test(x.key)),
      `${prompt}: phone field expected, keys=${f.fields.map((x) => x.key)}`);
    assert.ok(!BRACKET.test(JSON.stringify(f)), "placeholder leak");
  });
  trial("embeds", `form purpose embedded in page: ${prompt}`, () => {
    const embedded = `create website with ${prompt} embedded in the page`;
    const r = routePrompt(embedded);
    assert.equal(r.entity, "page",
      `prompt=${JSON.stringify(embedded)} expected page actual=${r.entity} kind=${r.kind}`);
  });
}

/* ================= case count ================= */
test(`mega trial case count >= 1500 (actual ${CASES}) ` +
  Object.entries(COUNTS).map(([k, v]) => `${k}=${v}`).join(" "), () => {
  assert.ok(CASES >= 1500, `only ${CASES} cases generated`);
  assert.ok((COUNTS.editor ?? 0) >= 400, `editor cases ${COUNTS.editor}`);
  assert.ok((COUNTS.apps ?? 0) >= 400, `apps cases ${COUNTS.apps}`);
  assert.ok((COUNTS.pages ?? 0) >= 300, `pages cases ${COUNTS.pages}`);
  assert.ok((COUNTS.embeds ?? 0) >= 100, `embeds cases ${COUNTS.embeds}`);
});
