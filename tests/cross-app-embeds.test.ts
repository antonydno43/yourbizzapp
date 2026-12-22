import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyFormQuickEdit, embedSourceForBlock, embeddedFormSlugs,
  formBuilderHref, formResponsesHref, inlineFieldsToFormFields,
  pageEditorHref, pagesEmbeddingForm, pagesWithBlockTypes,
  resolveEmbeddedForm, EMBED_SOURCES,
} from "../src/lib/cross-app-embeds.ts";

/**
 * Cross-app single-source embeds: a Pages section REFERENCES the
 * owning app's record (Forms formSlug, live Inventory/Reviews/Desk/
 * Campaigns reads) — never a copied snapshot. These cover the pure
 * decisions every surface shares: which form a block renders, where
 * a form/block is embedded (back-links), link generation, and the
 * quick-edit patch written back to the same web_forms record.
 */

const page = (over: Record<string, unknown> = {}) => ({
  id: "p1", title: "Home", slug: "home", is_published: true,
  blocks: [], draft_blocks: null, connected_form_slug: null, ...over,
});

test("embeddedFormSlugs: connected first, then each block, deduped", () => {
  const blocks = [
    { type: "hero" },
    { type: "form", formSlug: "quote" },
    { type: "form", formSlug: "quote" },
    { type: "form", formSlug: "booking" },
    { type: "form", formSlug: "" },
    { type: "newsletter" },
  ];
  assert.deepEqual(embeddedFormSlugs(blocks, "enquiry"),
    ["enquiry", "quote", "booking"]);
  assert.deepEqual(embeddedFormSlugs(blocks, null), ["quote", "booking"]);
  assert.deepEqual(embeddedFormSlugs(null, null), []);
  assert.deepEqual(embeddedFormSlugs("junk", " x "), ["x"]);
});

test("resolveEmbeddedForm: a block shows its OWN form, never another", () => {
  const forms = new Map([
    ["enquiry", { slug: "enquiry", fields: [{ id: "a" }] }],
    ["quote", { slug: "quote", fields: [{ id: "b" }] }],
  ]);
  // Two blocks embedding different forms on one page (the old bug:
  // only one connected form loaded, second block fell back to a
  // stale inline snapshot).
  assert.equal(resolveEmbeddedForm(
    { type: "form", formSlug: "quote" }, forms, "enquiry")?.slug, "quote");
  assert.equal(resolveEmbeddedForm(
    { type: "form", formSlug: "enquiry" }, forms, "enquiry")?.slug, "enquiry");
  // No reference -> page-level connected form.
  assert.equal(resolveEmbeddedForm(
    { type: "form", formSlug: "" }, forms, "enquiry")?.slug, "enquiry");
  // Referenced form missing/archived -> null (inline/built-in
  // fallback), NOT silently a different form.
  assert.equal(resolveEmbeddedForm(
    { type: "form", formSlug: "gone" }, forms, "enquiry"), null);
  assert.equal(resolveEmbeddedForm(
    { type: "form" }, forms, null), null);
});

test("pagesEmbeddingForm: live vs draft, editor back-link", () => {
  const pages = [
    page({ id: "a", blocks: [{ type: "form", formSlug: "quote" }] }),
    page({ id: "b", title: "Drafty", is_published: false,
      blocks: [], draft_blocks: [{ type: "form", formSlug: "quote" }] }),
    page({ id: "c", connected_form_slug: "quote" }),
    page({ id: "d", blocks: [{ type: "form", formSlug: "other" }] }),
  ];
  const refs = pagesEmbeddingForm(pages, "quote");
  assert.deepEqual(refs.map((r) => [r.id, r.live, r.draft]),
    [["a", true, false], ["b", false, true], ["c", true, false]]);
  assert.equal(refs[0].editorHref, "/dashboard/pages/a");
  assert.deepEqual(pagesEmbeddingForm(pages, ""), []);
});

test("pagesWithBlockTypes: inventory/desk/campaigns/reviews back-links", () => {
  const pages = [
    page({ id: "a", blocks: [{ type: "live-menu" }, { type: "newsletter" }] }),
    page({ id: "b", blocks: [], draft_blocks: [{ type: "support" }] }),
    page({ id: "c", blocks: [{ type: "faq" }, { type: "testimonials" }] }),
  ];
  assert.deepEqual(
    pagesWithBlockTypes(pages, EMBED_SOURCES.inventory.blockTypes)
      .map((r) => r.id), ["a"]);
  assert.deepEqual(
    pagesWithBlockTypes(pages, EMBED_SOURCES.desk.blockTypes)
      .map((r) => [r.id, r.live, r.draft]),
    [["b", false, true], ["c", true, false]]);
  assert.deepEqual(
    pagesWithBlockTypes(pages, EMBED_SOURCES.campaigns.blockTypes)
      .map((r) => r.id), ["a"]);
  assert.deepEqual(
    pagesWithBlockTypes(pages, EMBED_SOURCES.reviews.blockTypes)
      .map((r) => r.id), ["c"]);
});

test("link generation: both directions, ids encoded", () => {
  assert.equal(formBuilderHref("f 1"), "/dashboard/forms/f%201/builder");
  assert.equal(formResponsesHref("f1"), "/dashboard/forms/f1/responses");
  assert.equal(pageEditorHref("p1"), "/dashboard/pages/p1");
  assert.equal(embedSourceForBlock("live-menu")?.href, "/dashboard/inventory");
  assert.equal(embedSourceForBlock("order")?.app, "Inventory");
  assert.equal(embedSourceForBlock("products")?.app, "Inventory");
  assert.equal(embedSourceForBlock("reviews")?.href, "/dashboard/modules/reviews");
  assert.equal(embedSourceForBlock("support")?.href, "/dashboard/cases");
  assert.equal(embedSourceForBlock("newsletter")?.href, "/dashboard/campaigns");
  // Page copy, not owned records — no fake sync link.
  assert.equal(embedSourceForBlock("services"), null);
  assert.equal(embedSourceForBlock("pricing"), null);
  assert.equal(embedSourceForBlock("hero"), null);
});

test("applyFormQuickEdit: edits the same record's fields, input untouched", () => {
  const fields = [
    { id: "name", label: "Your name", type: "name", required: true },
    { id: "phone", label: "Phone", type: "phone" },
    { id: "notes", label: "Notes", type: "textarea" },
  ];
  const r = applyFormQuickEdit(fields, {
    fieldEdits: [
      { id: "phone", label: "WhatsApp number", required: true },
      { id: "ghost", label: "Changed in Forms meanwhile" },
    ],
    addFields: [{ label: "City" }, { label: "City" }],
    removeFieldIds: ["notes"],
  });
  assert.ok(r.ok);
  assert.deepEqual(r.fields.map((f) => [f.id, f.label, !!f.required]), [
    ["name", "Your name", true],
    ["phone", "WhatsApp number", true],
    ["city", "City", false],
    ["city_2", "City", false],
  ]);
  // Original (the Forms record as loaded) is never mutated.
  assert.equal(fields[1].label, "Phone");
  assert.equal(fields.length, 3);
});

test("applyFormQuickEdit: refuses empty labels and empty forms", () => {
  const fields = [{ id: "name", label: "Name", type: "name" }];
  assert.equal(applyFormQuickEdit(fields,
    { fieldEdits: [{ id: "name", label: "  " }] }).ok, false);
  assert.equal(applyFormQuickEdit(fields,
    { removeFieldIds: ["name"] }).ok, false);
  assert.equal(applyFormQuickEdit(fields,
    { addFields: [{ label: "" }] }).ok, false);
});

test("inlineFieldsToFormFields: snapshot becomes the Forms record", () => {
  const fields = inlineFieldsToFormFields([
    { key: "name", label: "Your name", type: "name", required: true },
    { id: "msg", label: "Message", type: "message" },
    { label: "Budget", type: "dropdown", options: ["<₹10k", "₹10k+"] },
    { label: "Your name", type: "text" },
    { nope: true },
  ]);
  assert.deepEqual(fields.map((f) => [f.id, f.type]), [
    ["name", "name"], ["msg", "textarea"],
    ["budget", "dropdown"], ["your_name", "text"],
  ]);
  assert.deepEqual(fields[2].options, ["<₹10k", "₹10k+"]);
  // Built-in enquiry (no inline fields) converts to what it showed.
  const builtin = inlineFieldsToFormFields([]);
  assert.deepEqual(builtin.map((f) => f.id),
    ["name", "phone", "email", "message"]);
});
