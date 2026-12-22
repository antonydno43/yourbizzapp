import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { routePrompt } from "../src/lib/urbis/route.ts";
import { generateGuidedPage } from "../src/lib/urbis/generate.ts";
import { buildAiFormDraft } from "../src/lib/forms/generate-draft.ts";

/**
 * Manual-tester P0/P1 regressions:
 *  P0 clarify dead-end — "Create a ticket" → asks name → bare answer
 *     "Wifi not working" clarified again in a loop (no memory).
 *  P1 confirm card plan != built artefact — preview generated a
 *     draft without guided answers, Confirm regenerated a different
 *     design (fresh seed).
 *  P1 module/workflow result card suppressed the destination link
 *     when a build-project link existed; canvas had no project link.
 *  P1 undo failure "Try again" re-asked the create (duplicate trap);
 *     parallel confirms; bare "Create page" silently workspace-named.
 *
 * The merge/pin logic lives in the server-actions module (not
 * importable in unit tests), so wiring is asserted at source level
 * and the reconstructed prompts / seeded generation it relies on
 * are tested directly.
 */
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const actions = read("src/app/dashboard/urbis-actions.ts");
const console_ = read("src/components/urbis/console.tsx");
const panel = read("src/components/urbis.tsx");

test("clarify memory: bare answers reconstruct into the pending intent", () => {
  // The exact P0 sequence: name-less create clarifies, the bare
  // answer appended to the pending prompt is a complete create.
  const first = routePrompt("Create a ticket").parsed;
  assert.equal(first.kind, "clarify");
  assert.equal(first.entity, "ticket");
  const merged = routePrompt("Create a ticket Wifi not working").parsed;
  assert.equal(merged.kind, "create");
  assert.equal(merged.entity, "ticket");
  assert.match(String(merged.fields.name), /wifi not working/i);
  // …while the bare answer alone still clarifies (why memory matters).
  assert.equal(routePrompt("Wifi not working").parsed.kind, "clarify");

  // Capability name-less creates all complete the same way. Amount/
  // date-required entities then clarify for that field (never a ₹0 /
  // tomorrow default) and complete when it is answered.
  const cases: [string, string, string, string?][] = [
    ["Create lead", "Ramesh Kumar", "lead"],
    ["Create deal", "Sri Corp", "deal", "50000"],
    ["Create invoice", "Sri Corp", "invoice", "5000"],
    ["Create ticket", "Wifi not working", "ticket"],
    ["Create appointment", "Meena", "appointment", "tomorrow"],
    ["Create product", "Basmati Rice", "product", "499"],
    ["Create page", "Sunrise Salon", "page"],
    ["Create form", "Admission Enquiry", "form"],
  ];
  for (const [ask, answer, entity, completion] of cases) {
    assert.equal(routePrompt(ask).parsed.kind, "clarify", ask);
    const named = routePrompt(`${ask} ${answer}`).parsed;
    assert.equal(named.entity, entity, `${ask} + ${answer}`);
    if (completion) {
      assert.equal(named.kind, "clarify", `${ask} + ${answer} asks amount/date`);
      assert.ok(named.awaiting === "amount" || named.awaiting === "date");
      const done = routePrompt(`${ask} ${answer} ${completion}`).parsed;
      assert.notEqual(done.kind, "clarify", `${ask} + ${answer} + ${completion}`);
      assert.equal(done.entity, entity);
    } else {
      assert.notEqual(named.kind, "clarify", `${ask} + ${answer}`);
    }
  }
});

test("clarify memory wiring: pending carried by both surfaces, merged server-side", () => {
  // Server: preview accepts pending context, merges, returns the
  // next pending + the effective (merged) prompt to execute.
  assert.match(actions, /mergeClarifyAnswer\(pending, rawPrompt\)/);
  assert.match(actions, /effectivePrompt/);
  assert.match(actions, /pending: nextPending/);
  // Junk name answers re-clarify with memory instead of dead-ending.
  assert.match(actions, /mergedNameAnswer/);
  // Console + compact panel both carry and send the pending question,
  // execute the effective prompt, and let chips ask fresh.
  for (const src of [console_, panel]) {
    assert.match(src, /pendingClarify/);
    assert.match(src, /pending: opts && "pending" in opts \? opts\.pending : pendingClarify/);
    assert.match(src, /\{ pending: null \}/);
    assert.match(src, /Urbis is waiting on your answer/);
    assert.match(src, /Cancel question/);
  }
  assert.match(console_, /executePrompt: pv\.effectivePrompt/);
  assert.match(panel, /setAskedPrompt\(pv\.effectivePrompt \?\? p\)/);
  // Clarify option buttons carry that turn's question (no loop).
  assert.match(console_, /onAsk\(o, turn\.pending \?\? null\)/);
  assert.match(panel, /ask\(o, \{ pending: pendingClarify \}\)/);
});

test("bare 'Create page' asks the name instead of workspace-naming it", () => {
  assert.match(actions, /pagePromptHasContext/);
  assert.match(actions, /I will not name it after the workspace without asking/);
  // A descriptive prompt may still use the workspace name (editable
  // on the card) — only the bare create asks.
  assert.equal(
    routePrompt("Create a website for my business with services and prices")
      .parsed.kind,
    "generate",
  );
});

test("confirm honesty: preview pins draft+seed+guided, execute builds exactly that", () => {
  // Preview generates with guided answers and an explicit seed, and
  // pins the draft into the confirm payload.
  assert.match(actions, /generateGuidedPage\(prompt, name, guided, ctx, \{ seed \}\)/);
  assert.match(actions, /pinned = \{ seed, guided,/);
  assert.match(actions, /formDraft: aiDraft as unknown as Record<string, unknown>/);
  assert.match(actions, /return \{ parsed, plan, pinned/);
  // Execute consumes the pinned draft; an unverifiable pin is
  // refused, never silently regenerated into a different design.
  assert.match(actions, /pinnedPageDraft\(pinned\)/);
  assert.match(actions, /pinnedFormDraft\(pinned\)/);
  assert.match(actions, /That preview could not be verified, so nothing was created/);
  // Guided/name changes re-preview with the same seed on both surfaces.
  for (const src of [console_, panel]) {
    assert.match(src, /seed: preview\.pinned\?\.seed/);
    assert.match(src, /preview\.pinned,/);
    assert.match(src, /previewStale/);
  }
});

test("seeded generation is reproducible (the pin is meaningful)", () => {
  const strip = (d: ReturnType<typeof generateGuidedPage>) =>
    JSON.stringify(d.blocks.map(({ id: _id, ...b }) => b));
  const a = generateGuidedPage("create page for my salon", "Sri Salon",
    { goal: "booking" }, { orgName: "Sri Salon" }, { seed: 4242 });
  const b = generateGuidedPage("create page for my salon", "Sri Salon",
    { goal: "booking" }, { orgName: "Sri Salon" }, { seed: 4242 });
  assert.equal(strip(a), strip(b));
  assert.equal(a.theme, b.theme);
  // Guided answers change the draft — which is why they must be in
  // the preview generation, not only at execute.
  const c = generateGuidedPage("create page for my salon", "Sri Salon",
    { goal: "sales" }, { orgName: "Sri Salon" }, { seed: 4242 });
  assert.notEqual(strip(a), strip(c));
  // Form drafts are deterministic for a prompt.
  assert.deepEqual(
    buildAiFormDraft("create form for admission enquiry").fields.map((f) => f.label),
    buildAiFormDraft("create form for admission enquiry").fields.map((f) => f.label),
  );
});

test("result card shows BOTH destination and build project; canvas links back", () => {
  // Server returns both links for every build type.
  assert.match(actions, /label: `Open in \$\{destinationLabel\(parsed\.entity!\)\}`/);
  assert.match(actions, /return \[destination,\s*\n\s*\{ label: "Open build project"/);
  for (const type of ["website", "form", "custom_app", "workflow"]) {
    assert.match(actions, new RegExp(`buildProjectLink\\("${type}"[\\s\\S]{0,200}?, dest\\)`));
  }
  // Clients merge href + links instead of suppressing the destination.
  assert.match(panel, /export function urbisResultLinks/);
  assert.match(panel, /label: "Open destination"/);
  assert.match(console_, /urbisResultLinks\(turn\.result\)/);
  assert.match(panel, /urbisResultLinks\(result\)/);
  // Canvas header links to its build project.
  const canvas = read("src/app/dashboard/pages/[id]/page.tsx");
  assert.match(canvas, /from\("builder_projects"\)/);
  assert.match(canvas, /\.eq\("page_id", id\)/);
  assert.match(canvas, /Open build project/);
});

test("undo failure retries the undo, parallel confirms are blocked", () => {
  for (const src of [console_, panel]) {
    assert.match(src, /Retry undo/);
    assert.match(src, /retries the undo only|retrying retries/);
    assert.match(src, /confirmLock/);
  }
  // Console: other cards' Confirm disables while one confirms.
  assert.match(console_, /confirmBlocked/);
  assert.match(console_, /one at a time, so nothing is created twice/);
  // The old duplicate trap is gone: no result-card Try again that
  // re-asks the original create after an undo failure.
  assert.doesNotMatch(console_, /onAsk\(turn\.prompt\)/);
});
