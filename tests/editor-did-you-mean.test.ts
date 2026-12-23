import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyEditIntent, applySectionAction, rankSectionMatches,
} from "../src/lib/urbis/edit-intents.ts";
import { applyPagePrompt } from "../src/lib/urbis/page-ai.ts";
import type { PageBlock } from "../src/lib/urbis/generate.ts";

/** ram's page shape: the catering section is a form titled
 *  "Catering & custom orders", next to a second enquiry form — the
 *  exact setup where "delete the catering form" dead-ended. */
function page(): PageBlock[] {
  return [
    { id: "hero1", type: "hero", heading: "Sri Catering", align: "left",
      sub: "Weddings and events, cooked fresh",
      cta: "Book now", ctaHref: "#enquire",
      buttons: [
        { id: "b1", label: "Book now", href: "#enquire", kind: "primary" },
        { id: "b2", label: "Book a table", href: "#enquire", kind: "anchor" },
      ] },
    { id: "svc1", type: "services", heading: "What we offer",
      items: [{ name: "Wedding catering", price: 0, desc: "" }] },
    { id: "menu1", type: "live-menu", heading: "Today's menu",
      items: [{ name: "Biryani", price: 299, desc: "" }] },
    { id: "cater1", type: "form", heading: "Catering & custom orders",
      sub: "Tell us the date and guest count", formSlug: "catering",
      bound: true, binding: "form", fields: [] },
    { id: "form1", type: "form", heading: "Get a callback in minutes",
      formSlug: "", bound: true, binding: "inline-enquiry", fields: [] },
    { id: "foot1", type: "footer", text: "© Sri Catering" },
  ];
}
const ids = (blocks: PageBlock[]) => blocks.map((b) => b.id);

test("ram verbatim: 'delete the catering form' removes Catering & custom orders only", () => {
  const blocks = page();
  const before = JSON.stringify(blocks);
  const res = applyEditIntent(blocks, "delete the catering form");
  assert.equal(res.needsClarification, undefined, JSON.stringify(res));
  assert.ok(!ids(res.blocks).includes("cater1"), ids(res.blocks).join(","));
  assert.ok(ids(res.blocks).includes("form1"), "the other form survives");
  assert.match(res.summary.join(" "), /Catering & custom orders/);
  assert.equal(JSON.stringify(blocks), before, "input never mutated");
  // Same through the editor entry point, with next-step chips.
  const viaEditor = applyPagePrompt(page(), "delete the catering form");
  assert.ok(viaEditor, "editor prompt recognised, not a dead reply");
  assert.ok(!ids(viaEditor.blocks).includes("cater1"));
  assert.ok((viaEditor.suggestions?.length ?? 0) >= 2, "next-step chips");
});

test("partial / synonym / typo names resolve to one strong section", () => {
  const cases: [string, string][] = [
    ["delete catering", "cater1"],
    ["delete the caterng form", "cater1"], // typo, edit distance
    ["hide the menu section", "menu1"],
    ["hide what we offer", "svc1"],
    ["duplicate the catering form", "cater1"],
    ["edit the catering form", "cater1"],
  ];
  for (const [prompt, targetId] of cases) {
    const res = applyEditIntent(page(), prompt);
    assert.equal(res.needsClarification, undefined,
      `${prompt}: ${res.needsClarification}`);
    assert.ok(res.changedSectionIds.includes(targetId) ||
      res.blocks.some((b) => b.id !== targetId &&
        b.heading === page().find((x) => x.id === targetId)?.heading),
      `${prompt} targeted ${targetId}: ${JSON.stringify(res.changedSectionIds)}`);
  }
  const hidden = applyEditIntent(page(), "hide the menu section");
  assert.equal(hidden.blocks.find((b) => b.id === "menu1")!.hidden, true);
  const dup = applyEditIntent(page(), "duplicate the catering form");
  assert.equal(dup.blocks.filter(
    (b) => b.heading === "Catering & custom orders").length, 2);
  const edit = applyEditIntent(page(), "edit the catering form");
  assert.equal(edit.intent, "select-section");
  assert.deepEqual(edit.changedSectionIds, ["cater1"]);
  // Fuzzy ranking puts the catering form first for ram's words.
  assert.equal(rankSectionMatches(page(), "catering form")[0].block.id, "cater1");
});

test("move by partial name, including a fuzzy anchor", () => {
  const up = applyEditIntent(page(), "move the catering form up");
  assert.equal(up.needsClarification, undefined, up.needsClarification);
  assert.ok(ids(up.blocks).indexOf("cater1") < ids(page()).indexOf("cater1"));
  const before = applyEditIntent(page(), "move the form before the menu");
  // Two forms match "the form": choices, not a guess.
  assert.ok(before.needsClarification);
  assert.ok((before.choices?.length ?? 0) >= 2);
  const anchored = applyEditIntent(page(),
    "move the catering form above what we offer");
  assert.equal(anchored.needsClarification, undefined,
    anchored.needsClarification);
  assert.ok(ids(anchored.blocks).indexOf("cater1") <
    ids(anchored.blocks).indexOf("svc1"));
});

test("ambiguous 'delete the form' -> did-you-mean choices that apply", () => {
  const blocks = page();
  const res = applyEditIntent(blocks, "delete the form");
  assert.ok(res.needsClarification, "asks instead of guessing");
  assert.match(res.needsClarification!, /Did you mean/);
  assert.deepEqual(res.blocks, blocks, "nothing deleted yet");
  const labels = (res.choices ?? []).map((c) => c.label).join(" | ");
  assert.match(labels, /Catering & custom orders/);
  assert.match(labels, /Get a callback in minutes/);
  // Clicking a choice applies the pending delete to that section.
  const choice = res.choices!.find((c) => c.sectionId === "cater1")!;
  const applied = applySectionAction(blocks, choice.action!,
    choice.sectionId!, {}, { value: choice.value, anchorId: choice.anchorId });
  assert.ok(!ids(applied.blocks).includes("cater1"));
  assert.ok(ids(applied.blocks).includes("form1"));
  // Editor entry surfaces the choices instead of returning null.
  const viaEditor = applyPagePrompt(page(), "delete the form");
  assert.ok(viaEditor);
  assert.ok(viaEditor.clarification);
  assert.ok((viaEditor.choices?.length ?? 0) >= 2);
  assert.deepEqual(ids(viaEditor.blocks), ids(page()));
});

test("no match lists the real section names as choices, never a dead end", () => {
  const res = applyEditIntent(page(), "delete the swimming pool");
  assert.ok(res.needsClarification);
  assert.match(res.needsClarification!, /Catering & custom orders/);
  assert.match(res.needsClarification!, /What we offer/);
  const choiceIds = (res.choices ?? []).map((c) => c.sectionId);
  assert.ok(choiceIds.includes("cater1") && choiceIds.includes("svc1"),
    choiceIds.join(","));
  const viaEditor = applyPagePrompt(page(), "delete the swimming pool");
  assert.ok(viaEditor?.choices?.length, "editor gets tappable section names");
});

test("ram verbatim: 'change the what we offer name to what we' renames that heading", () => {
  const res = applyEditIntent(page(), "change the what we offer name to what we");
  assert.equal(res.needsClarification, undefined, res.needsClarification);
  assert.equal(res.blocks.find((b) => b.id === "svc1")!.heading, "what we");
  assert.equal(res.blocks.find((b) => b.id === "hero1")!.heading,
    "Sri Catering", "hero untouched");
  const viaEditor = applyPagePrompt(page(),
    "change the what we offer name to what we");
  assert.ok(viaEditor);
  assert.equal(viaEditor.blocks.find((b) => b.id === "svc1")!.heading, "what we");
  // Renaming a section by partial name works too.
  const renamed = applyEditIntent(page(),
    "rename the catering section to Catering orders");
  assert.equal(renamed.blocks.find((b) => b.id === "cater1")!.heading,
    "Catering orders");
});

test("ambiguous record edit: 'rename the Book button' suggests both buttons", () => {
  const res = applyEditIntent(page(), "rename the Book button to Reserve");
  assert.ok(res.needsClarification);
  const labels = (res.choices ?? []).map((c) => c.label).join(" | ");
  assert.match(labels, /Book now/);
  assert.match(labels, /Book a table/);
  // A choice prompt re-runs unambiguously.
  const applied = applyEditIntent(page(), res.choices![0].prompt!);
  assert.equal(applied.needsClarification, undefined);
  assert.match(JSON.stringify(applied.blocks), /Reserve/);
});

test("vague style asks answer with suggestion chips that really apply", () => {
  const font = applyEditIntent(page(), "change the font");
  assert.ok(font.needsClarification);
  assert.ok((font.suggestions?.length ?? 0) >= 3, "font pairing chips");
  for (const chip of font.suggestions!) {
    const applied = applyEditIntent(page(), chip.prompt);
    assert.equal(applied.needsClarification, undefined, chip.prompt);
    assert.ok(applied.design?.headingFont, chip.prompt);
  }
  const colour = applyPagePrompt(page(), "change the colour");
  assert.ok(colour?.clarification, "not a dead reply");
  assert.ok((colour.suggestions?.length ?? 0) >= 3, "theme colour chips");
  for (const chip of colour.suggestions!) {
    const applied = applyPagePrompt(page(), chip.prompt);
    assert.ok(applied?.theme, chip.prompt);
  }
  const align = applyEditIntent(page(), "change the alignment");
  assert.deepEqual((align.suggestions ?? []).map((s) => s.label),
    ["Align left", "Centre it", "Align right"]);
  for (const chip of align.suggestions!) {
    const applied = applyEditIntent(page(), chip.prompt, "svc1");
    assert.equal(applied.needsClarification, undefined, chip.prompt);
    assert.ok(["left", "center", "right"].includes(
      String(applied.blocks.find((b) => b.id === "svc1")!.align)), chip.prompt);
  }
  const style = applyPagePrompt(page(), "change the style");
  assert.ok((style?.suggestions?.length ?? 0) >= 3, "style chips");
  const text = applyPagePrompt(page(), "change the text");
  assert.ok((text?.suggestions?.length ?? 0) >= 2, "text chips");
});

test("specific style asks apply and still offer alternative chips", () => {
  const font = applyEditIntent(page(), "change the font to elegant serif");
  assert.equal(font.needsClarification, undefined, font.needsClarification);
  assert.equal(font.design?.headingFont, "serif");
  assert.ok((font.suggestions?.length ?? 0) >= 3);
  const theme = applyEditIntent(page(), "change the colour to blue");
  assert.equal(theme.theme, "ocean");
  assert.ok((theme.suggestions?.length ?? 0) >= 2, "other theme chips");
  const centred = applyEditIntent(page(), "centre the catering form");
  assert.equal(centred.blocks.find((b) => b.id === "cater1")!.align, "center");
  assert.notEqual(centred.blocks.find((b) => b.id === "form1")!.align, "center",
    "only the named form is centred, not every form");
  assert.ok((centred.suggestions?.length ?? 0) >= 2, "alignment chips");
});

test("successful edits offer 2-3 next-step chips whose prompts work", () => {
  const res = applyPagePrompt(page(), "hide the menu section");
  assert.ok(res);
  assert.ok((res.suggestions?.length ?? 0) >= 2);
  assert.ok((res.suggestions?.length ?? 0) <= 3);
  for (const chip of res.suggestions!) {
    const applied = applyPagePrompt(res.blocks, chip.prompt);
    assert.ok(applied, `chip prompt runs: ${chip.prompt}`);
    assert.equal(applied.clarification, undefined, chip.prompt);
  }
});
