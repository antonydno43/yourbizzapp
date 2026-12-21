import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { titleValidationError, isValidTitle } from "../src/lib/title-validation.ts";

// One AI (no separate Studio nav/brand) + title/prompt validation.
// Source-level checks: these are wiring guarantees (nav contents,
// redirect target, hover-expand) that unit-testing components would
// need a DOM for; the validation helper itself is tested directly.

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("nav has no Studio item — Urbis AI is the only AI entry", () => {
  const layout = read("src/app/dashboard/layout.tsx");
  assert.doesNotMatch(layout, /label:\s*"Studio"/);
  assert.doesNotMatch(layout, /href:\s*"\/dashboard\/studio"/);
  assert.match(layout, /href:\s*"\/dashboard\/ai",\s*label:\s*"Urbis AI"/);
});

test("ai page hosts Build projects section, no Studio branding in header", () => {
  const ai = read("src/app/dashboard/ai/page.tsx");
  assert.match(ai, /id="projects"/);
  assert.match(ai, /Build projects/);
  assert.doesNotMatch(ai, /Urbis AI Studio/);
  assert.match(ai, /title="✦ Urbis AI"/);
  // Reuses the existing project APIs rather than duplicating them.
  assert.match(ai, /listProjects/);
  assert.match(ai, /providerState/);
  assert.match(ai, /createStudioProject/);
});

test("studio list route redirects to ai#projects forwarding banners", () => {
  const studio = read("src/app/dashboard/studio/page.tsx");
  assert.match(studio, /redirect\(`\/dashboard\/ai/);
  assert.match(studio, /#projects/);
  assert.match(studio, /sp\.done/);
  assert.match(studio, /sp\.error/);
});

test("studio detail back-links point at ai#projects", () => {
  const detail = read("src/app/dashboard/studio/[id]/page.tsx");
  assert.doesNotMatch(detail, /href="\/dashboard\/studio"/);
  assert.match(detail, /href="\/dashboard\/ai#projects"/);
  assert.doesNotMatch(detail, /All Studio projects/);
});

test("sidebar: Urbis AI active on studio paths, rail hover-expands as overlay", () => {
  const sidebar = read("src/components/dashboard-sidebar.tsx");
  assert.match(sidebar, /pathname\.startsWith\("\/dashboard\/studio\/"\)/);
  assert.match(sidebar, /onMouseEnter/);
  assert.match(sidebar, /onMouseLeave/);
  assert.match(sidebar, /onFocus/);
  assert.match(sidebar, /onBlur/);
  assert.match(sidebar, /absolute inset-y-0 left-0 z-40/);
  assert.match(sidebar, /w-\[72px\]/);
  assert.match(sidebar, /transition-\[width\]/);
});

test("urbis confirm goes directly to the destination app page", () => {
  // Every create/update/generate (page/form builder included) lands on
  // the server-returned record href, carrying created/updated + undo;
  // deletes and answers stay put. Both surfaces share the helper.
  const urbis = read("src/components/urbis.tsx");
  assert.match(urbis, /export function urbisDestination/);
  assert.match(urbis, /kind !== "create" && kind !== "update" && kind !== "generate"/);
  assert.match(urbis, /params\.set\("undo", result\.actionId\)/);
  assert.match(urbis, /router\.push\(dest\)/);
  const console_ = read("src/components/urbis/console.tsx");
  assert.match(console_, /urbisDestination\(r, preview\.parsed\.kind\)/);
  assert.match(console_, /router\.push\(dest\)/);
});

test("validation rejects junk titles like \"s\" and accepts real ones", () => {
  for (const junk of ["s", "", "  ", "ab", "123", "!!!", "1 2", null, undefined]) {
    assert.ok(titleValidationError(junk as string, "page title"), `rejects ${JSON.stringify(junk)}`);
    assert.equal(isValidTitle(junk as string), false);
  }
  for (const good of ["Sri Salon", "abc", "A1 Salon", "Clinic 24x7", "கடை"]) {
    assert.equal(titleValidationError(good, "page title"), null, `accepts ${good}`);
    assert.equal(isValidTitle(good), true);
  }
  assert.match(titleValidationError("s")!, /Nothing was created/);
});

test("page creation actions enforce validation before inserting", () => {
  const actions = read("src/app/dashboard/pages/actions.ts");
  // createPage, createFromTemplate, createGuidedPage all guard.
  assert.ok((actions.match(/titleValidationError\(/g) ?? []).length >= 3);
  // Title box replaced by + New page menu (blank/template/Urbis); junk-title
  // validation lives server-side in every create action.
  const menu = read("src/components/pages-list/new-page-menu.tsx");
  assert.match(menu, /Blank page/);
  assert.match(actions, /createBlankPage/);
  // Duplicate lands in the duplicated page's canvas.
  assert.match(actions, /redirect\(`\/dashboard\/pages\/\$\{copy\.id\}`\)/);
});

test("nav has exactly one Urbis AI item and no Studio item", () => {
  const layout = read("src/app/dashboard/layout.tsx");
  assert.equal((layout.match(/label:\s*"Urbis AI"/g) ?? []).length, 1);
  assert.equal((layout.match(/href:\s*"\/dashboard\/ai"/g) ?? []).length, 1);
  assert.equal((layout.match(/label:\s*"Studio"/g) ?? []).length, 0);
  assert.equal((layout.match(/href:\s*"\/dashboard\/studio"/g) ?? []).length, 0);
});

test('"s" title is rejected before any page insert (no page created)', () => {
  assert.match(titleValidationError("s", "page title")!, /Nothing was created/);
  const actions = read("src/app/dashboard/pages/actions.ts");
  // In each creation action the validation guard (and its early
  // redirect/return) must precede the pages insert, so "s" can never
  // reach the database.
  for (const fn of ["createPage", "createFromTemplate", "createGuidedPage"]) {
    const start = actions.indexOf(`export async function ${fn}`);
    assert.ok(start >= 0, fn);
    const body = actions.slice(start, actions.indexOf("\nexport ", start + 1));
    const guard = body.indexOf("titleValidationError(");
    const insert = body.search(/\.insert\(|insertPageDraft\(/);
    assert.ok(guard >= 0 && insert > guard,
      `${fn}: guard at ${guard}, insert at ${insert}`);
  }
});
