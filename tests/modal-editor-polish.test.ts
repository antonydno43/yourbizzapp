import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateGuidedPage } from "../src/lib/urbis/generate.ts";
import { findForeignIndustryTerms } from "../src/lib/urbis/knowledge.ts";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("guided modal: long/single options are full-width, badge never squeezes label", () => {
  const src = read("src/components/urbis.tsx");
  // Two columns only when every label is short; otherwise one column.
  assert.match(src, /slot\.options\.length > 1 && slot\.options\.every\(\(o\) => o\.label\.length <= 30\)/);
  assert.match(src, /flex min-h-11 w-full flex-wrap/);
  assert.match(src, /flex-1 basis-40/);
  assert.match(src, /ml-auto shrink-0 whitespace-nowrap rounded-full bg-\[#ffd964\]/);
  // Footer buttons never clip: nowrap + shrink-0, Just build wraps below.
  assert.match(src, /shrink-0 whitespace-nowrap rounded-full border[^"]*sm:ml-auto/);
});

test("preview: transient save failure retries, then opens last saved draft once", () => {
  const src = read("src/components/page-builder.tsx");
  assert.match(src, /transient\?: boolean/);
  assert.match(src, /attempt < 2/); // retries thrown fetch failures
  assert.match(src, /flushed\.transient/);
  assert.match(src, /preview shows the last saved draft/);
  // Status message rendered once (below toolbar), not duplicated in it.
  assert.doesNotMatch(src, /msg \|\| \(published \? "Live"/);
  assert.equal((src.match(/\{msg && <p role=/g) ?? []).length, 1);
});

test("hero without a verified photo is text-led in canvas, preview and public", () => {
  for (const f of [
    "src/components/page-builder.tsx",
    "src/app/p/[orgSlug]/[pageSlug]/page.tsx",
  ]) {
    const src = read(f);
    assert.match(src, /!image && !images\.length &&\s*\n?\s*\["split", "banner", "grid"\]\.includes\(picked\) \? "center"/, f);
    assert.doesNotMatch(src, /tile-\$\{i\}/, f); // no filler placeholder tiles
  }
  const preview = read("src/app/dashboard/pages/[id]/preview/render-blocks.tsx");
  assert.match(preview, /const banner = str\(b\.layout\) === "banner" && Boolean\(image\)/);
  assert.match(preview, /if \(image\) return \(/);
});

test("copy coherence: construction phrases are foreign to a café/storefront", () => {
  const foreign = findForeignIndustryTerms(
    "At jaya sri, stage-wise payments linked to progress.", "cafe");
  assert.ok(foreign.some((f) => f.industry === "construction"), JSON.stringify(foreign));
  const prompt =
    "TASK Build a published business page for a coffee shop storefront. " +
    "Wire live menu, online order checkout, table reservation, catering " +
    "and custom cake, support ticket, newsletter, reviews, WhatsApp, analytics.";
  for (let i = 0; i < 12; i++) {
    const draft = generateGuidedPage(prompt, "jaya sri", {}, undefined,
      { seed: `polish-${i}` });
    const text = JSON.stringify(draft.blocks).toLowerCase();
    assert.ok(!text.includes("stage-wise"), `run ${i} leaked construction copy`);
    assert.ok(!text.includes("per sq ft"), `run ${i} leaked construction copy`);
  }
});
