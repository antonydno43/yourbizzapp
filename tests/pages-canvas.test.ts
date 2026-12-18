import { test } from "node:test";
import assert from "node:assert/strict";
import { guidedQuestions, generateGuidedPage, detectIndustry, resolveDesign } from "../src/lib/urbis/generate.ts";
import { improveCopy, improveLayout, addSection, suggestSections, applyPagePrompt } from "../src/lib/urbis/page-ai.ts";

test("guided questions adapt to industry, any business works", () => {
  assert.equal(detectIndustry("create website for my salon"), "salon");
  assert.equal(detectIndustry("page for my gym"), "gym");
  assert.equal(detectIndustry("coaching classes website"), "coaching");
  assert.equal(detectIndustry("wedding photography page"), "wedding");
  assert.equal(detectIndustry("something totally new xyz"), "generic");
  const q = guidedQuestions("create a website for the salon");
  assert.equal(q.length, 3);
  assert.match(q[0].question, /salon/);
  assert.ok(q[0].options.some((o) => o.recommended));
  assert.match(q[1].question, /visitors/);
});

test("guided answers shape CTA, theme, order; workspace products prefill", () => {
  const draft = generateGuidedPage("website for salon", "Salonshop",
    { variant: "beauty", goal: "pricing", style: "dark" },
    { orgName: "charan test", products: [{ name: "Haircut", price: 299 }], phone: "9876543210" });
  assert.equal(draft.theme, "dark");
  assert.equal(draft.blocks[1].type, "pricing"); // pricing goal moves pricing up
  const services = draft.blocks.find((b) => b.type === "services")!;
  assert.equal((services.items as { name: string }[])[0].name, "Haircut");
  const contact = draft.blocks.find((b) => b.type === "contact")!;
  assert.equal(contact.phone, "9876543210");
  const hero = draft.blocks.find((b) => b.type === "hero")!;
  assert.match(String(hero.sub), /Beauty salon/);
});

test("improve copy/layout are previewable transforms with summaries", () => {
  const draft = generateGuidedPage("salon website", "Salonshop");
  const copy = improveCopy(draft.blocks);
  assert.ok(copy.summary.length > 0);
  assert.ok(copy.blocks.some((b) => b.heading === "Why customers choose us"));
  const layout = improveLayout(draft.blocks);
  assert.equal(layout.blocks[0].type, "hero");
  assert.equal(layout.blocks[layout.blocks.length - 1].type, "footer");
  // original untouched (preview semantics)
  assert.equal(draft.blocks.find((b) => b.type === "about")!.heading, "About us");
});

test("add section + suggestions + prompt ops", () => {
  const draft = generateGuidedPage("salon website", "Salonshop");
  assert.ok(!suggestSections(draft.blocks).includes("faq")); // already has faq
  const noFaq = draft.blocks.filter((b) => b.type !== "faq");
  assert.ok(suggestSections(noFaq).includes("faq"));
  const added = addSection(noFaq, "faq");
  assert.ok(added.blocks.some((b) => b.type === "faq"));
  const centred = applyPagePrompt(draft.blocks, "centre this section", draft.blocks[1].id);
  assert.equal(centred!.blocks[1].align, "center");
  const renamed = applyPagePrompt(draft.blocks, "change heading to Our Story", draft.blocks[1].id);
  assert.equal(renamed!.blocks[1].heading, "Our Story");
  assert.equal(applyPagePrompt(draft.blocks, "make it pop somehow"), null);
});

test("design resolution: overrides win, theme defaults otherwise", () => {
  const d = resolveDesign("cream", { bg: "#000000", radius: 8, headingFont: "serif" });
  assert.equal(d.bg, "#000000");
  assert.equal(d.radius, 8);
  assert.match(d.headingFont, /Georgia/);
  assert.equal(resolveDesign("nope", null).bg, "#FAF6EC");
});
