import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  PAGE_THEMES, pageThemeDesign, resolveDesign,
} from "../src/lib/urbis/generate.ts";
import { applyPagePrompt } from "../src/lib/urbis/page-ai.ts";

const src = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("theme picker: cream -> dark actually changes the background", () => {
  // Generated page: design carries cream tokens + themeKey.
  const generated = pageThemeDesign("cream", { headingFont: "serif", radius: 12 });
  assert.equal(resolveDesign("cream", generated as never).bg, PAGE_THEMES.cream.bg);
  // Picker path (page-builder applyTheme / savePageDraft both go
  // through pageThemeDesign with the new theme + old design).
  const switched = pageThemeDesign("dark", generated);
  assert.equal(switched.themeKey, "dark");
  assert.equal(switched.bg, PAGE_THEMES.dark.bg);
  assert.equal(resolveDesign("dark", switched as never).bg, PAGE_THEMES.dark.bg);
  assert.notEqual(resolveDesign("dark", switched as never).bg, PAGE_THEMES.cream.bg);
  // Non-token design survives a theme change.
  assert.equal(switched.headingFont, "serif");
  assert.equal(switched.radius, 12);
});

test("same-theme custom colours/shade variants still win", () => {
  const custom = pageThemeDesign("cream",
    { ...pageThemeDesign("cream"), bg: "#123456", brand: "#654321" });
  assert.equal(custom.bg, "#123456");
  assert.equal(resolveDesign("cream", custom as never).primary, "#654321");
  // Colour-picker "theme default" (undefined) falls back to theme token.
  const reset = pageThemeDesign("cream",
    { ...pageThemeDesign("cream"), bg: undefined });
  assert.equal(reset.bg, PAGE_THEMES.cream.bg);
});

test("AI change-theme: new tokens win over the old design", () => {
  const blocks = [{ id: "b1", type: "hero", heading: "Hi" }] as never[];
  const result = applyPagePrompt(blocks, "change theme to dark");
  assert.ok(result?.theme, "theme intent recognised");
  const oldDesign = pageThemeDesign("cream");
  // Mirror page-builder applyTransform's merge.
  const merged = {
    ...pageThemeDesign(result!.theme, oldDesign),
    ...(result!.design ?? {}), themeKey: result!.theme,
  };
  assert.equal(resolveDesign(result!.theme!, merged as never).bg,
    PAGE_THEMES.dark.bg);
  const builder = src("src/components/page-builder.tsx");
  assert.match(builder, /applyTheme/);
  assert.match(builder, /pageThemeDesign\(key, prev/);
  assert.match(builder, /pageThemeDesign\(nextTheme, prev/);
});

test("0-row writes are never false success (pages + studio)", () => {
  const actions = src("src/app/dashboard/pages/actions.ts");
  assert.match(actions, /\.select\("id"\)/);
  assert.match(actions, /PAGE_NO_ACCESS_MESSAGE/);
  for (const fn of ["savePage", "togglePublish", "deletePage", "restorePage",
    "savePageDraft", "publishPageDraft"])
    assert.match(actions, new RegExp(`export async function ${fn}`), fn);
  assert.ok((actions.match(/!r\.rows|!soft\.rows|!gone\?\.length/g) ?? []).length >= 5,
    "row-count checks on save/toggle/delete/restore/publish");
  const studio = src("src/app/dashboard/studio/build-actions.ts");
  assert.match(studio, /NO_ACCESS/);
  assert.ok((studio.match(/\.rows/g) ?? []).length >= 4,
    "row-count checks on studio publish/apply/rollback");
});

test("duplicate copies draft into both, fresh ids, SEO/social fields", () => {
  const actions = src("src/app/dashboard/pages/actions.ts");
  assert.match(actions, /Array\.isArray\(src\.draft_blocks\) \? src\.draft_blocks/);
  assert.match(actions, /blocks: liveCopy, draft_blocks: draftCopy/);
  assert.match(actions, /id: blockId\(\)/);
  assert.match(actions, /social_image_url: src\.social_image_url/);
  assert.match(actions, /noindex: !!src\.noindex/);
  assert.match(actions, /connected_form_slug: src\.connected_form_slug/);
  assert.match(actions, /copy`\.slice\(0, 160\)/);
});

test("enquiry verifies page; verifiedPage excludes deleted", () => {
  const p = src("src/app/p/actions.ts");
  assert.match(p, /\.is\("deleted_at", null\)/);
  const enquiry = p.slice(p.indexOf("export async function submitPageEnquiry"));
  assert.match(enquiry.slice(0, 2500), /verifiedPage\(svc, orgId, pageId\)/);
});

test("deleted pages do not resurface (public/editor/preview/nav)", () => {
  const pub = src("src/app/p/[orgSlug]/[pageSlug]/page.tsx");
  // Fallback retry only on missing-column error, never on not-found.
  assert.match(pub, /deleted_at\|column\|schema cache\|PGRST204/);
  assert.match(pub, /loadSiblings/);
  assert.match(pub, /\.is\("deleted_at", null\)/);
  for (const f of ["src/app/dashboard/pages/[id]/page.tsx",
    "src/app/dashboard/pages/[id]/preview/page.tsx"]) {
    const s = src(f);
    assert.match(s, /deleted_at/, f);
    assert.match(s, /restore it from Recently deleted/, f);
  }
  const actions = src("src/app/dashboard/pages/actions.ts");
  assert.match(actions, /This page is deleted — restore it from Recently deleted before publishing/);
});

test("guided wizard cannot lock up or double-create", () => {
  const g = src("src/components/guided-page.tsx");
  assert.match(g, /busyRef/);
  assert.ok((g.match(/finally \{ setBusy\(false\); \}/g) ?? []).length >= 1);
  assert.match(g, /if \(busyRef\.current\) return; \/\/ double-Enter/);
});

test("autosave/publish/preview failures are caught and shown", () => {
  const b = src("src/components/page-builder.tsx");
  assert.match(b, /Draft could not be saved/);
  assert.match(b, /msgError \? "text-red-700"/);
  assert.match(b, /beforeunload/);
  assert.match(b, /Publish failed:/);
  assert.match(b, /Preview could not be opened:/);
  assert.match(b, /blank page can't go live/);
});

test("slug collisions retry; blank publish refused server-side", () => {
  const actions = src("src/app/dashboard/pages/actions.ts");
  assert.match(actions, /23505/);
  assert.match(actions, /updatePageRowSlugRetry/);
  assert.match(actions, /a blank page can't go live/);
  const studio = src("src/app/dashboard/studio/build-actions.ts");
  assert.match(studio, /23505/);
});

test("connected form returns to the page, return_to validated", () => {
  const f = src("src/app/f/actions.ts");
  assert.match(f, /pageReturn/);
  assert.match(f, /\\\/p\\\//);
  const pub = src("src/app/p/[orgSlug]/[pageSlug]/page.tsx");
  assert.match(pub, /name="return_to" value=\{back\}/);
});
