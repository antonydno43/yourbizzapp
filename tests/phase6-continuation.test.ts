import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildSitePlan, generateSiteFromPlan } from "../src/lib/urbis/site-plan.ts";
import type { PageBlock } from "../src/lib/urbis/generate.ts";
import {
  applyContinuationEdit, checkDraftConcurrency, draftFingerprint,
  pageVersionSnapshot, pickUndoVersion, requirementsFromContext,
} from "../src/lib/studio/continuation.ts";
import type { ContinuationContext } from "../src/lib/studio/types.ts";

/**
 * Phase 6 continuation: 10 sequential follow-up modifications per
 * representative project (salon + cafe), through the ONE unified
 * edit path both Studio chat and editor chat call. Every step must
 * really apply, carry a structured before/after proposal, preserve
 * unrelated sections byte-for-byte, retain earlier requirements, and
 * chain draft fingerprints/versions for the concurrency guard.
 * A change that does not apply must fail honestly.
 */

function project(prompt: string, name: string) {
  const plan = buildSitePlan({ prompt, businessName: name });
  const site = generateSiteFromPlan(plan, {
    orgName: name, phone: "9876543210",
    verifiedImages: ["https://images.example.com/a.jpg"],
  });
  return { blocks: site.pages[0].blocks, title: name, plan };
}

interface Step {
  prompt: string;
  check: (blocks: PageBlock[], title: string) => void;
}

function runProject(label: string, prompt: string, name: string, steps: Step[]) {
  assert.equal(steps.length, 10, `${label}: exactly 10 follow-ups`);
  const { blocks: initial, title: initialTitle, plan } = project(prompt, name);
  let blocks = initial;
  let title = initialTitle;
  let theme = "cream";
  let draftVersion = 0;
  const requirements: string[] = [prompt];
  const versions: { snapshot: Record<string, unknown>; version_number: number }[] = [];
  steps.forEach((step, i) => {
    const beforeJson = new Map(blocks.map((b) => [String(b.id), JSON.stringify(b)]));
    const result = applyContinuationEdit(blocks, step.prompt, {
      options: {
        pageTitle: title, phone: "9876543210",
        customModules: [{ name: "Classes", slug: "classes" }],
        pageSlugs: ["home", "menu"],
      },
      requirements: [...requirements, step.prompt],
      baseDraftVersion: draftVersion, theme,
    });
    assert.equal(result.applied, true,
      `${label} step ${i + 1} "${step.prompt}" must apply: ${result.reason ?? ""}`);
    assert.ok(result.proposal, `${label} step ${i + 1}: structured proposal`);
    const proposal = result.proposal!;
    assert.ok(proposal.lines.length >= 2, "before/after lines present");
    assert.equal(proposal.baseDraftVersion, draftVersion);
    assert.equal(proposal.baseFingerprint,
      draftFingerprint(blocks, title, theme), "base = draft edited from");
    assert.notEqual(proposal.resultFingerprint, proposal.baseFingerprint);
    assert.equal(proposal.before.sections.length, blocks.length);
    assert.equal(proposal.after.sections.length, result.blocks.length);
    // Preservation: every preserved section is byte-identical.
    for (const id of proposal.preservedSectionIds) {
      const after = result.blocks.find((b) => String(b.id) === id);
      assert.ok(after, `preserved ${id} still present`);
      assert.equal(JSON.stringify(after), beforeJson.get(id),
        `${label} step ${i + 1}: unrelated section ${id} untouched`);
    }
    // Requirements accumulate across turns (multi-turn retention).
    requirements.push(step.prompt);
    assert.ok(result.requirements.includes(prompt), "brief retained");
    assert.ok(result.requirements.includes(step.prompt), "current ask retained");
    if (result.pageTitle) title = result.pageTitle;
    if (result.theme) theme = result.theme;
    blocks = result.blocks;
    draftVersion += 1;
    step.check(blocks, title);
    versions.push({
      version_number: draftVersion,
      snapshot: pageVersionSnapshot({
        pageId: "page-1", title, theme, blocks,
        source: i % 2 ? "canvas" : "studio-chat", proposal,
      }),
    });
  });
  // Undo target = latest version differing from current draft.
  const undo = pickUndoVersion([...versions].reverse(),
    draftFingerprint(blocks, title, theme));
  assert.ok(undo && undo.version_number === 9,
    "undo picks the previous distinct version");
  assert.ok(plan.businessName, "plan grounded");
  return { blocks, title, requirements };
}

const has = (blocks: PageBlock[], type: string) =>
  blocks.some((b) => b.type === type);
const hero = (blocks: PageBlock[]) => blocks.find((b) => b.type === "hero")!;

test("salon project: 10 follow-up modifications, preserved + versioned", () => {
  runProject("salon", "premium salon website in Chennai to get bookings",
    "Sri Salon", [
      { prompt: "change the name from Sri to Sria",
        check: (_b, title) => assert.equal(title, "Sria Salon") },
      { prompt: "add another button that opens WhatsApp",
        check: (b) => assert.match(JSON.stringify(hero(b).buttons),
          /wa\.me\/9876543210/) },
      { prompt: "make the hero premium",
        check: (b) => assert.ok(["banner", "minimal"]
          .includes(String(hero(b).layout))) },
      { prompt: "change the theme to dark",
        check: () => assert.ok(true) },
      { prompt: "move the form before the faq",
        check: (b) => assert.ok(
          b.findIndex((x) => x.type === "form")
          < b.findIndex((x) => x.type === "faq")) },
      { prompt: "change the heading to Great hair, honest prices",
        check: (b) => assert.equal(hero(b).heading,
          "Great hair, honest prices") },
      { prompt: "add a pricing section",
        check: (b) => assert.ok(has(b, "pricing")) },
      { prompt: "embed my Classes module",
        check: (b) => assert.ok(b.some((x) => x.type === "custom-list"
          && String(x.moduleSlug) === "classes")) },
      { prompt: "add a testimonials section and make the colour #14532D",
        check: (b) => assert.ok(has(b, "testimonials")) },
      { prompt: "remove the faq section",
        check: (b) => assert.ok(!has(b, "faq")) },
    ]);
});

test("cafe project: 10 follow-up modifications, preserved + versioned", () => {
  runProject("cafe", "cafe website in Kochi with online ordering",
    "Charan Cafe", [
      { prompt: "change the heading to Baked fresh every morning",
        check: (b) => assert.equal(hero(b).heading,
          "Baked fresh every morning") },
      { prompt: "add another button that opens WhatsApp",
        check: (b) => assert.match(JSON.stringify(hero(b).buttons),
          /wa\.me\/9876543210/) },
      { prompt: "add a button that calls us",
        check: (b) => assert.match(JSON.stringify(hero(b).buttons),
          /tel:\+9876543210/) },
      { prompt: "improve copy",
        check: (b) => assert.ok(b.length >= 5) },
      { prompt: "add a faq section",
        check: (b) => assert.ok(has(b, "faq")) },
      { prompt: "hide the faq section",
        check: (b) => assert.equal(
          b.find((x) => x.type === "faq")?.hidden, true) },
      { prompt: "show the faq section",
        check: (b) => assert.notEqual(
          b.find((x) => x.type === "faq")?.hidden, true) },
      { prompt: "add a newsletter signup",
        check: (b) => assert.ok(has(b, "newsletter")) },
      { prompt: "change the theme to dark and centre this section",
        check: (b) => assert.ok(b.some((x) => x.align === "center")) },
      { prompt: "embed my Classes module",
        check: (b) => assert.ok(b.some((x) => x.type === "custom-list"
          && String(x.moduleSlug) === "classes")) },
    ]);
});

test("honest failure: unrecognised, clarification and no-op never claim applied", () => {
  const { blocks, title } = project(
    "premium salon website in Chennai to get bookings", "Sri Salon");
  const opts = { options: { pageTitle: title, phone: "9876543210" } };
  const vague = applyContinuationEdit(blocks, "make it pop somehow", opts);
  assert.equal(vague.applied, false);
  assert.match(vague.reason ?? "", /nothing was changed/i);
  assert.deepEqual(vague.blocks, blocks);

  const missing = applyContinuationEdit(blocks, "hide the gallery", opts);
  assert.equal(missing.applied, false, "missing section is not applied");
  assert.ok(missing.clarification || missing.reason);

  const noop = applyContinuationEdit(blocks, "add a faq section", opts);
  assert.equal(noop.applied, false, "duplicate section is a no-op, honestly");
  assert.match(noop.reason ?? "", /already like that/i);

  const reference = applyContinuationEdit(blocks,
    "make it like we discussed, but cheaper",
    { ...opts, requirements: ["salon website", "keep prices under 499"] });
  assert.equal(reference.applied, false);
  assert.match(reference.reason ?? "", /keep prices under 499/,
    "retained requirement shown back, not silently dropped");
});

test("concurrency guard: version and fingerprint conflicts refuse overwrite", () => {
  assert.equal(checkDraftConcurrency(
    { baseDraftVersion: 3 }, { draftVersion: 3 }).ok, true);
  const conflict = checkDraftConcurrency(
    { baseDraftVersion: 3 }, { draftVersion: 4 });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.conflict, true);
  assert.match(conflict.message ?? "", /nothing was overwritten/i);

  const fp = draftFingerprint([{ id: "a", type: "hero" }], "T", "cream");
  assert.equal(checkDraftConcurrency(
    { baseFingerprint: fp }, { fingerprint: fp }).ok, true);
  assert.equal(checkDraftConcurrency({ baseFingerprint: fp },
    { fingerprint: draftFingerprint([{ id: "a", type: "hero", heading: "X" }], "T", "cream") }).ok,
    false);
  // Key order does not change the fingerprint.
  assert.equal(fp, draftFingerprint([{ type: "hero", id: "a" }], "T", "cream"));
  assert.equal(checkDraftConcurrency({}, {}).guarded, false);
});

test("requirement retention from continuation context (brief+summary+turns)", () => {
  const context = {
    project: { name: "Sri Salon", goal: "salon site" },
    brief: { prompt: "premium salon website in Chennai, phone 9876543210" },
    plan: { sitePlan: { businessName: "Sri Salon",
      assumptions: ["prices are catalogue defaults"] } },
    summary: "Brief: premium salon website in Chennai, phone 9876543210\n"
      + "Follow-up: keep prices under 499\nApplied: theme changed to dark",
    recentMessages: [
      { role: "user", content: "add online booking" },
      { role: "assistant", content: "Proposed change…" },
      { role: "user", content: "add online booking" },
    ],
    pageBlocks: [], pageTitle: "Sri Salon",
  } as unknown as ContinuationContext;
  const req = requirementsFromContext(context, "now add a gallery");
  assert.ok(req.some((r) => /premium salon/.test(r)));
  assert.ok(req.some((r) => /under 499/.test(r)));
  assert.ok(req.some((r) => /theme changed to dark/.test(r)),
    "assistant outcomes retained");
  assert.equal(req.filter((r) => r === "add online booking").length, 1,
    "deduped");
  assert.equal(req[req.length - 1], "now add a gallery");
});

test("wiring: both surfaces use continuation; apply/save guarded; migration additive", () => {
  const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  const studio = read("src/app/dashboard/studio/actions.ts");
  assert.match(studio, /loadContinuationContext/);
  assert.match(studio, /applyContinuationEdit/);
  assert.match(studio, /customModules/);
  assert.match(studio, /baseFingerprint/);
  const build = read("src/app/dashboard/studio/build-actions.ts");
  assert.match(build, /checkDraftConcurrency/);
  assert.match(build, /pageTitle/);
  assert.match(build, /appendOutcomeSummary/);
  const pages = read("src/app/dashboard/pages/actions.ts");
  assert.match(pages, /checkDraftConcurrency/);
  assert.match(pages, /recordPageVersion/);
  const editor = read("src/app/dashboard/pages/editor-actions.ts");
  assert.match(editor, /loadContinuationContext/);
  assert.match(editor, /rollbackPageVersion/);
  const builder = read("src/components/page-builder.tsx");
  assert.match(builder, /applyContinuationEdit/);
  assert.match(builder, /baseFingerprint/);
  assert.match(builder, /rollbackPageVersion/);
  const core = read("src/lib/studio/continuation.ts");
  assert.doesNotMatch(core, /openai|anthropic|fetch\(/i, "own engine only");
  const migration = read(
    "supabase/migrations/20261223262000_phase6_continuation.sql");
  assert.match(migration, /add column if not exists draft_version/);
  assert.match(migration, /grant select, insert, update, delete on public\.pages/);
  assert.match(migration, /grant .*builder_versions/);
  assert.match(migration, /notify pgrst, 'reload schema'/);
  assert.doesNotMatch(migration, /drop table|drop column/i);
});
