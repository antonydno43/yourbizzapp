import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const FLOW_FILES = [
  "src/components/page-flows/Forms.tsx",
  "src/components/page-flows/MenuOrder.tsx",
  "src/components/page-flows/FlowForm.tsx",
  "src/components/page-flows/StaticBlocks.tsx",
  "src/components/page-flows/PreviewFields.tsx",
];

test("Reveal never traps a tall form section invisible on mobile", () => {
  const reveal = src("src/components/public-page/Reveal.tsx");
  // The old ratio threshold was unreachable for sections taller than
  // ~12 viewports (single-column menu/order/catering on a phone),
  // leaving the form at opacity 0 forever.
  assert.doesNotMatch(reveal, /threshold:\s*0\.08/);
  assert.match(reveal, /threshold:\s*0[,}]/);
  assert.match(reveal, /rect\.height > window\.innerHeight/);
  // No transform: it breaks fixed (WhatsApp float) / sticky (cart bar)
  // descendants by becoming their containing block.
  assert.doesNotMatch(reveal, /translateY/);
});

test("no form/flow container is hidden at mobile or tablet widths", () => {
  for (const file of FLOW_FILES) {
    const code = src(file);
    for (const m of code.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)) {
      const cls = m[1] ?? m[2] ?? "";
      assert.doesNotMatch(cls, /(^|\s)(hidden|invisible|opacity-0)(\s|$)/,
        `${file}: hidden container class "${cls}"`);
      assert.doesNotMatch(cls, /\b(sm|md|lg|max-sm|max-md):hidden\b/,
        `${file}: breakpoint-hidden container "${cls}"`);
    }
  }
});

test("every public form grid stacks to one column on a phone", () => {
  const flowForm = src("src/components/page-flows/FlowForm.tsx");
  assert.match(flowForm, /grid grid-cols-1 gap-3 \[&>\*\]:min-w-0 sm:grid-cols-2/);
  const forms = src("src/components/page-flows/Forms.tsx");
  assert.match(forms, /grid grid-cols-1 gap-3 \[&>\*\]:min-w-0 sm:grid-cols-\[1fr_1fr_auto\]/);
  const pub = src("src/app/p/[orgSlug]/[pageSlug]/page.tsx");
  // enquiry, newsletter and block-field forms
  assert.ok((pub.match(/grid grid-cols-1 gap-3/g) ?? []).length >= 3,
    "public enquiry/newsletter/custom forms stack on mobile");
  assert.doesNotMatch(pub, /grid gap-3 sm:grid-cols/);
  const dyn = src("src/components/dynamic-form-fields.tsx");
  assert.match(dyn, /grid grid-cols-1 gap-5 \[&>\*\]:min-w-0 sm:grid-cols-2/);
});

test("public inputs are 16px and shrinkable inside a 390px column", () => {
  const fields = src("src/components/page-flows/fields.tsx");
  assert.match(fields, /inputCls =\s*\n?\s*"[^"]*min-w-0 max-w-full[^"]*text-base/);
  const dyn = src("src/components/dynamic-form-fields.tsx");
  assert.match(dyn, /min-w-0 max-w-full text-base/);
});

test("preview fields cover every flow block with real inputs", () => {
  const preview = src("src/components/page-flows/PreviewFields.tsx");
  for (const type of ["live-menu", "order", "reservation", "enquiry",
    "catering", "support", "newsletter", "reviews", "reviews-submit",
    "location", "whatsapp-cta"])
    assert.match(preview, new RegExp(`"${type}"`), `covers ${type}`);
  // Disabled so preview can never create records, but visible.
  assert.match(preview, /<fieldset disabled/);
  for (const field of ["name", "phone", "email", "date", "time", "guests",
    "event_type", "subject", "message", "review", "order_type"])
    assert.match(preview, new RegExp(`name="${field}"`), `renders ${field} input`);
  assert.match(preview, /grid-cols-1 sm:grid-cols-2/);
});

test("draft preview and editor canvas render flow forms, not placeholders", () => {
  const renderBlocks = src("src/app/dashboard/pages/[id]/preview/render-blocks.tsx");
  assert.match(renderBlocks, /FlowPreviewFields/);
  assert.doesNotMatch(renderBlocks, /Preview placeholder/);
  const builder = src("src/components/page-builder.tsx");
  assert.match(builder, /FlowPreviewFields/);
  assert.match(builder, /FLOW_PREVIEW_TYPES/);
  // Device frames are real widths and the canvas grid follows the
  // device, not the (desktop) window breakpoint.
  assert.match(builder, /tablet: "768px", mobile: "390px"/);
  assert.match(builder, /spanCls=\{device === "mobile" \? "col-span-1" : "col-span-2"\}/);
  assert.match(builder, /gridCls=\{cols2\}/);
});

test("sticky/fixed chrome cannot cover or overflow the form on mobile", () => {
  const pub = src("src/app/p/[orgSlug]/[pageSlug]/page.tsx");
  assert.match(pub, /max-w-\[calc\(100vw-2rem\)\] rounded-full bg-\[#25D366\]/);
  const nav = src("src/components/public-page/PublicNav.tsx");
  // Brand/CTA wrap instead of truncating (ram: "srii" showed as "s...");
  // width caps keep the sticky chrome inside the viewport.
  assert.match(nav, /max-w-\[52vw\][^"]*break-words/);
  assert.doesNotMatch(nav, /className="[^"]*\btruncate\b/);
  const menu = src("src/components/page-flows/MenuOrder.tsx");
  assert.match(menu, /sticky bottom-5 z-30[^"]*flex flex-wrap/);
});
