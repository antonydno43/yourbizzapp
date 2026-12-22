import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  applyNavLinksToBlocks, buildStoredNav, resolveNavLinks,
  storedNavPageRows,
} from "../src/lib/page-links.ts";

/**
 * Multi-page sites + redirects + duplicate names acceptance:
 * add a sibling page with its own address, nav auto-includes it,
 * old addresses permanently redirect, duplicate names prompt with
 * numbered/dated/exact choices instead of silently duplicating.
 * Server actions need Supabase/Next runtime, so their wiring is
 * asserted from source (same style as error-hunt tests) while the
 * nav composition they rely on is exercised for real.
 */
const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const actions = read("src/app/dashboard/pages/actions.ts");
const panel = read("src/components/site-pages-panel.tsx");
const publicPage = read("src/app/p/[orgSlug]/[pageSlug]/page.tsx");
const migration = read("supabase/migrations/20261222140000_page_redirects.sql");
const menu = read("src/components/pages-list/new-page-menu.tsx");
const gallery = read("src/components/pages-list/template-gallery.tsx");

test("nav auto-include: new sibling joins every menu, anchors preserved", () => {
  // Existing home menu: Home + About section anchor. Adding /menu
  // must append the page row without dropping the anchor entry.
  const raw = [
    { label: "Home", href: "/home", slug: "home" },
    { label: "About", href: "#section-about" },
  ];
  const rows = storedNavPageRows(raw);
  rows.push({ label: "Our menu", slug: "menu" });
  const menuLinks = buildStoredNav(raw, rows);
  assert.deepEqual(menuLinks.map((l) => l.href),
    ["/home", "/menu", "#section-about"]);
  // Applied to hero+footer of a sibling, draft and live alike.
  const blocks: Record<string, unknown>[] = [
    { id: "1", type: "hero", heading: "Home" },
    { id: "2", type: "about", heading: "About" },
    { id: "3", type: "footer" },
  ];
  const applied = applyNavLinksToBlocks(blocks, menuLinks);
  assert.equal(applied.touched, true);
  assert.deepEqual(
    (applied.blocks[0].navLinks as { href: string }[]).map((l) => l.href),
    ["/home", "/menu", "#section-about"]);
  assert.equal(applied.blocks[1].navLinks, undefined);
  // Public rendering: menu row shows only once the new page is
  // published (pageSlugs = published siblings), never as a dead link.
  const draftCtx = { orgSlug: "charan", pageSlugs: ["home"],
    currentSlug: "home", blockTypes: ["hero", "about", "footer"] };
  assert.deepEqual(resolveNavLinks(menuLinks, draftCtx).map((l) => l.href),
    ["/p/charan/home", "#section-about"]);
  const liveCtx = { ...draftCtx, pageSlugs: ["home", "menu"] };
  assert.deepEqual(resolveNavLinks(menuLinks, liveCtx).map((l) => l.href),
    ["/p/charan/home", "/p/charan/menu", "#section-about"]);
});

test("addSitePage: sibling insert, clean slug, explicit slug-taken", () => {
  assert.match(actions, /export async function addSitePage/);
  assert.match(actions, /export async function listSitePages/);
  // Typed address taken -> structured refusal + suggestion, no insert.
  assert.match(actions, /slugTaken: true, suggestedSlug: freeSlug\(slug\)/);
  assert.match(actions, /Every page needs its own address/);
  // Auto-derived address taken -> free variant, said out loud.
  assert.match(actions, /so this page uses \/\$\{free\}/);
  // Nav sync writes draft + live blocks of siblings, counts skipped.
  assert.match(actions, /for \(const key of \["blocks", "draft_blocks"\] as const\)/);
  assert.match(actions, /navUpdated/);
  assert.match(actions, /no hero\/footer section to carry a menu/);
  // Inherits theme/design from the source page; starter types exist.
  assert.match(actions, /effectivePageTheme\(source\.theme/);
  for (const t of ["standard", "about", "services", "contact", "blank"])
    assert.match(actions, new RegExp(`"${t}"`));
});

test("duplicate names: structured warning, numbered/dated/exact", () => {
  assert.match(actions, /export async function checkDuplicateName/);
  assert.match(actions, /needsDuplicateDecision: true/);
  // Pages AND build projects are checked (the duplicate "Charan").
  assert.match(actions, /from\("builder_projects"\)/);
  assert.match(actions, /suggestions: \{ numbered, dated \}/);
  assert.match(actions, /already exists in this workspace/);
  // Every creator path is guarded, none creates silently.
  for (const fn of ["createPage", "createBlankPage", "createFromTemplate",
    "createGuidedPage", "addSitePage"])
    assert.match(actions, new RegExp(`export async function ${fn}`));
  assert.equal((actions.match(/resolveDuplicateTitle\(/g) ?? []).length >= 6, true);
  assert.match(actions, /duplicate_mode/);
  // Guided build cannot prompt mid-wizard: distinguishing name +
  // warning returned, never a silent second copy.
  assert.match(actions, /duplicateModeOf\(opts\?\.duplicateNameMode\) \?\? "numbered"/);
  // Repeated duplicates get distinct copy titles too.
  assert.match(actions, /copy copy|copy \(2\)|X copy/);
});

test("redirects: slug change records, chains collapse, reclaim works", () => {
  assert.match(actions, /export async function createPageRedirect/);
  assert.match(actions, /export async function deletePageRedirect/);
  assert.match(actions, /export async function listPageRedirects/);
  // Both save paths record old -> new for published pages.
  assert.equal((actions.match(/slugChangeNote\(supabase/g) ?? []).length, 2);
  assert.match(actions, /Only a published page had a public old address/);
  // Chain collapse + live-page reclaim + upsert on (org_id, from_slug).
  assert.match(actions, /\.eq\("to_slug", fromSlug\)/);
  assert.match(actions, /onConflict: "org_id,from_slug"/);
  assert.match(actions, /a live page always wins/);
  // Pre-migration degradation is explicit, not a thrown save failure.
  assert.match(actions, /20261222140000_page_redirects\.sql/);
  assert.match(actions, /available: false/);
});

test("public route: permanent redirect only to a published target", () => {
  assert.match(publicPage, /permanentRedirect/);
  assert.match(publicPage, /findRedirectTarget\(orgSlug, pageSlug\)/);
  assert.match(publicPage, /from\("page_redirects"\)/);
  // Target verified published + not deleted; self-redirect refused.
  assert.match(publicPage, /toSlug === pageSlug/);
  assert.match(publicPage, /\.eq\("slug", toSlug\)\.eq\("is_published", true\)/);
  // Live page wins: redirect lookup runs only when loadPage failed.
  const loadAt = publicPage.indexOf("const data = await loadPage(orgSlug, pageSlug);");
  const redirectAt = publicPage.indexOf("findRedirectTarget(orgSlug, pageSlug)");
  assert.ok(loadAt > -1 && redirectAt > loadAt);
});

test("migration: additive, RLS + grants + notify, unique old address", () => {
  assert.match(migration, /create table if not exists public\.page_redirects/);
  assert.match(migration, /unique \(org_id, from_slug\)/);
  assert.match(migration, /check \(from_slug <> to_slug\)/);
  assert.match(migration, /enable row level security/);
  assert.match(migration, /can_edit_org\(org_id\)/);
  assert.match(migration, /grant select, insert, update, delete on public\.page_redirects to authenticated/);
  assert.match(migration, /grant select on public\.page_redirects to anon/);
  assert.match(migration, /grant all on public\.page_redirects to service_role/);
  assert.match(migration, /notify pgrst, 'reload schema'/);
  assert.doesNotMatch(migration, /drop table|alter table public\.pages/);
});

test("panel + list UI: prompt flows and slug-uniqueness copy", () => {
  assert.match(panel, /export function SitePagesPanel/);
  assert.match(panel, /Add a page to this website/);
  assert.match(panel, /needsDuplicateDecision/);
  assert.match(panel, /Keep exact same name/);
  assert.match(panel, /every page needs\s*\n?\s*its own address|Every page|own address/);
  assert.match(panel, /Old-address redirects/);
  assert.match(panel, /listSitePages\(\)/);
  assert.match(menu, /Add page to website/);
  assert.match(menu, /already exists/);
  assert.match(gallery, /checkDuplicateName\(orgName\)/);
  assert.match(gallery, /duplicate_mode/);
});
