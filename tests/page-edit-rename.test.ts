import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyEditIntent, splitEditClauses,
} from "../src/lib/urbis/edit-intents.ts";
import { applyPagePrompt } from "../src/lib/urbis/page-ai.ts";
import type { PageBlock } from "../src/lib/urbis/generate.ts";

/** ram's page: name "srii" in the hero, body, items, nav and footer,
 *  plus an href containing it that must never be rewritten. */
function sriiPage(): PageBlock[] {
  return [
    { id: "hero1", type: "hero", heading: "srii", align: "left",
      sub: "Welcome to srii — best salon in town",
      cta: "Book now", ctaHref: "#enquire",
      buttons: [{ id: "b1", label: "Book now", href: "#enquire", kind: "primary" }],
      navLinks: [{ label: "srii home", href: "/srii-home" }] },
    { id: "about1", type: "about", heading: "About srii",
      text: "srii has served customers for years." },
    { id: "svc1", type: "services", heading: "Services",
      items: [{ name: "srii special haircut", price: 299, desc: "Only at srii" }] },
    { id: "faq1", type: "faq", heading: "Questions, answered",
      items: [{ q: "Where is srii?", a: "In town." }] },
    { id: "foot1", type: "footer", text: "© srii" },
  ];
}
const hero = (blocks: PageBlock[]) => blocks.find((b) => b.type === "hero")!;
const visible = (blocks: PageBlock[]) => JSON.stringify(blocks);

test("ram verbatim: 'change the name from srii ro sri' renames everywhere + title", () => {
  const blocks = sriiPage();
  const before = visible(blocks);
  const res = applyEditIntent(blocks, "change the name from srii ro sri",
    undefined, { pageTitle: "srii" });
  assert.equal(res.needsClarification, undefined, JSON.stringify(res));
  assert.equal(res.pageTitle, "sri");
  assert.equal(hero(res.blocks).heading, "sri");
  assert.match(String(hero(res.blocks).sub), /Welcome to sri —/);
  assert.equal(res.blocks.find((b) => b.type === "footer")!.text, "© sri");
  assert.match(visible(res.blocks), /sri special haircut/);
  assert.match(visible(res.blocks), /Where is sri\?/);
  // No visible "srii" left; the href slug is structural, untouched.
  assert.ok(!visible(res.blocks).replace("/srii-home", "").includes("srii"),
    visible(res.blocks));
  assert.match(visible(res.blocks), /\/srii-home/);
  assert.ok(res.changedSectionIds.length >= 4);
  assert.match(res.summary.join(" "), /srii.*sri/);
  // Input never mutated.
  assert.equal(visible(blocks), before);
  // Same through the editor entry point, even without a title passed.
  const viaEditor = applyPagePrompt(sriiPage(), "change the name from srii ro sri");
  assert.ok(viaEditor, "editor prompt recognised");
  assert.equal(hero(viaEditor.blocks).heading, "sri");
  assert.equal(viaEditor.pageTitle, "sri");
});

test("rename forms: quoted, replace-with, rename-to, into, bare change", () => {
  for (const prompt of [
    'replace "srii" with "sri"',
    "replace srii with sri",
    "rename srii to sri",
    "change srii into sri",
    "change srii to sri",
    "update the name from 'srii' to 'sri'",
    "chnage the name from srii ro sri",
  ]) {
    const res = applyEditIntent(sriiPage(), prompt);
    assert.equal(res.needsClarification, undefined, prompt);
    assert.equal(hero(res.blocks).heading, "sri", prompt);
  }
});

test("change name/title to Y (no old value) renames hero, body and title", () => {
  for (const prompt of [
    "change the name to Sri Salon",
    "change name to Sri Salon",
    "change the title to Sri Salon",
    "rename this page to Sri Salon",
    "change the page name to Sri Salon",
    "change business name to Sri Salon",
  ]) {
    const res = applyEditIntent(sriiPage(), prompt, undefined,
      { pageTitle: "srii | Home" });
    assert.equal(res.needsClarification, undefined, prompt);
    assert.equal(hero(res.blocks).heading, "Sri Salon", prompt);
    assert.equal(res.pageTitle, "Sri Salon | Home", prompt);
    assert.ok(!visible(res.blocks).replace("/srii-home", "").includes("srii"),
      `${prompt}: ${visible(res.blocks)}`);
  }
});

test("change heading / button text to Y, scoped as asked", () => {
  const faqHeading = applyEditIntent(sriiPage(),
    "change the faq heading to Good to know");
  assert.equal(faqHeading.blocks.find((b) => b.type === "faq")!.heading,
    "Good to know");
  assert.equal(hero(faqHeading.blocks).heading, "srii", "hero untouched");

  const selected = applyEditIntent(sriiPage(),
    "change heading to Our Story", "about1");
  assert.equal(selected.blocks.find((b) => b.id === "about1")!.heading,
    "Our Story");

  const button = applyEditIntent(sriiPage(), "change button text to Reserve");
  assert.equal(hero(button.blocks).cta, "Reserve");
  assert.equal((hero(button.blocks).buttons as { label: string }[])[0].label,
    "Reserve");

  for (const prompt of [
    "change button text from Book now to Reserve",
    "rename the Book now button to Reserve",
  ]) {
    const res = applyEditIntent(sriiPage(), prompt);
    assert.equal(res.needsClarification, undefined, prompt);
    assert.equal(hero(res.blocks).cta, "Reserve", prompt);
  }
});

test("compound prompt applies every edit: rename + add FAQ + centre hero", () => {
  const noFaq = sriiPage().filter((b) => b.type !== "faq");
  const res = applyEditIntent(noFaq,
    "change name to Sri Salon and add FAQ and make hero centered",
    undefined, { pageTitle: "srii" });
  assert.equal(res.needsClarification, undefined, JSON.stringify(res.summary));
  assert.equal(hero(res.blocks).heading, "Sri Salon");
  assert.equal(res.pageTitle, "Sri Salon");
  assert.ok(res.blocks.some((b) => b.type === "faq"), "FAQ added");
  assert.equal(hero(res.blocks).align, "center");
  // Only the hero was centred, not every section.
  assert.ok(res.blocks.filter((b) => b.type !== "hero")
    .every((b) => b.align !== "center"));
  assert.ok(res.summary.length >= 3, res.summary.join(" | "));

  // British spelling + comma/then separators, via the editor entry.
  const viaEditor = applyPagePrompt(noFaq,
    "change the name from srii ro sri, add a pricing section then make the hero centred");
  assert.ok(viaEditor);
  assert.equal(hero(viaEditor.blocks).heading, "sri");
  assert.ok(viaEditor.blocks.some((b) => b.type === "pricing"));
  assert.equal(hero(viaEditor.blocks).align, "center");
});

test("a value containing 'and' is not torn into clauses", () => {
  assert.deepEqual(splitEditClauses("change heading to Fish and Chips"),
    ["change heading to Fish and Chips"]);
  const res = applyEditIntent(sriiPage(),
    "change heading to Fish and Chips and add a gallery section");
  assert.equal(hero(res.blocks).heading, "Fish and Chips");
  assert.ok(res.blocks.some((b) => b.type === "gallery"));
});

test("compound prompt with improve-copy clause (editor entry)", () => {
  const res = applyPagePrompt(sriiPage(),
    "change the name from srii ro sri and improve copy");
  assert.ok(res);
  assert.equal(hero(res.blocks).heading, "sri");
  assert.ok(!visible(res.blocks).replace("/srii-home", "").includes("srii"),
    visible(res.blocks));
  assert.ok(res.summary.length >= 2, res.summary.join(" | "));
});

test("honest failures: unknown old text clarifies, vague still clarifies", () => {
  const missing = applyEditIntent(sriiPage(), "replace zzzqqq with sri");
  assert.ok(missing.needsClarification);
  assert.match(missing.needsClarification!, /zzzqqq/);
  assert.deepEqual(missing.blocks, sriiPage());

  const vague = applyEditIntent(sriiPage(), "make it pop somehow");
  assert.ok(vague.needsClarification);
  assert.equal(applyPagePrompt(sriiPage(), "make it pop somehow"), null);

  // Theme words still reach the theme intent, not find-replace.
  const themed = applyEditIntent(sriiPage(), "change the theme to dark");
  assert.equal(themed.theme, "dark");
  assert.equal(hero(themed.blocks).heading, "srii");

  // Contact/text fields still reach their own handlers.
  const withContact = [...sriiPage(),
    { id: "c1", type: "contact", heading: "Contact", phone: "", email: "" }];
  const phone = applyEditIntent(withContact,
    "change phone number to 9876543210");
  assert.equal(phone.blocks.find((b) => b.type === "contact")!.phone,
    "9876543210");
  const text = applyEditIntent(sriiPage(), "change the text to Hello world",
    "about1");
  assert.equal(text.blocks.find((b) => b.id === "about1")!.text, "Hello world");
});

test("compound prompt reports the clause it could not do", () => {
  const partial = applyEditIntent(sriiPage(),
    "change the name from srii ro sri and replace zzzqqq with x");
  assert.equal(partial.needsClarification, undefined);
  assert.equal(hero(partial.blocks).heading, "sri");
  assert.match(partial.summary.join(" "), /couldn't do/);
});
