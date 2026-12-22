import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const builder = src("src/components/page-builder.tsx");
const pub = src("src/app/p/[orgSlug]/[pageSlug]/page.tsx");
const editorActions = src("src/app/dashboard/pages/editor-actions.ts");
const previewBlocks = src("src/app/dashboard/pages/[id]/preview/render-blocks.tsx");
const previewPage = src("src/app/dashboard/pages/[id]/preview/page.tsx");

/**
 * Rebuild deviceVisualWidth from the constants actually in the
 * source, so the arithmetic below tests the shipped formula, not a
 * copy that can drift. (page-builder.tsx is a client component and
 * cannot be imported into node --test.)
 */
function visualWidth(device: "desktop" | "tablet" | "mobile", avail: number) {
  const tabletPct = Number(builder.match(/Math\.min\(768, Math\.round\(avail \* (0\.\d+)\)\)/)?.[1]);
  const mobilePct = Number(builder.match(/Math\.min\(390, Math\.max\(Math\.min\(300, avail\), Math\.round\(avail \* (0\.\d+)\)\)\)/)?.[1]);
  assert.ok(tabletPct > 0 && tabletPct < 1, "tablet cap parsed from source");
  assert.ok(mobilePct > 0 && mobilePct < tabletPct, "mobile cap parsed from source");
  if (device === "desktop") return avail;
  if (device === "tablet") return Math.min(768, Math.round(avail * tabletPct));
  return Math.min(390, Math.max(Math.min(300, avail), Math.round(avail * mobilePct)));
}

test("canvas device frames visibly differ at every editor column width", () => {
  // Column widths between the two 288px side panels on real screens,
  // plus wide/stacked layouts. Old code scaled tablet to fill the
  // column, making Desktop == Tablet visually.
  for (const avail of [420, 500, 560, 640, 700, 800, 1000, 1200]) {
    const desktop = visualWidth("desktop", avail);
    const tablet = visualWidth("tablet", avail);
    const mobile = visualWidth("mobile", avail);
    assert.ok(desktop - tablet >= 60,
      `avail ${avail}: desktop ${desktop} vs tablet ${tablet} must differ visibly`);
    assert.ok(tablet - mobile >= 40,
      `avail ${avail}: tablet ${tablet} vs mobile ${mobile} must differ visibly`);
    assert.ok(tablet <= 768 && mobile <= 390, "never wider than the logical device");
  }
  // Wide enough column reaches true device widths.
  assert.equal(visualWidth("tablet", 1200), 768);
  assert.equal(visualWidth("mobile", 1200), 390);
  // Logical layout widths stay 768/390 (zoom scales, layout is true).
  assert.match(builder, /tablet: 768, mobile: 390/);
  assert.match(builder, /data-canvas-device=\{device\}/);
});

test("preview overlay widths use the same distinctness rule", () => {
  assert.match(builder, /tablet: "min\(768px, 84%\)"/);
  assert.match(builder, /mobile: "min\(390px, max\(300px, 68%\)\)"/);
  assert.match(builder, /data-preview-device=\{previewDevice\}/);
  assert.doesNotMatch(builder, /style=\{\{ width: DEVICE_WIDTH\[previewDevice\]/);
});

test("canvas nav wraps on desktop and hamburgers on tablet/mobile — never clips", () => {
  // Old desktop nav was shrink-0 single-row inside overflow-hidden,
  // clipping "Location & hours"; tablet/mobile hid the nav entirely.
  assert.doesNotMatch(builder, /className="flex shrink-0 items-center gap-4/);
  assert.match(builder, /flex min-w-0 flex-1 flex-wrap items-center justify-end/);
  assert.match(builder, /whitespace-nowrap/);
  assert.match(builder, /aria-label="Site menu"/);
  assert.match(builder, /aria-expanded=\{navOpen\}/);
  assert.match(builder, /device !== "desktop" && navOpen/);
  // Deduped menu: site pages + section anchors cannot repeat a label.
  assert.match(builder, /seen\.has\(key\)/);
});

test("draft preview nav wraps below desktop width instead of clipping at 768", () => {
  assert.doesNotMatch(previewBlocks, /hidden items-center gap-5 text-sm font-medium md:flex/);
  assert.match(previewBlocks, /flex-wrap items-center justify-end[^"]*lg:flex/);
  assert.match(previewBlocks, /flex flex-wrap gap-x-4[^"]*lg:hidden/);
  assert.match(previewPage, /Preview visits do not count in Analytics/);
});

test("public view counting does not depend on the service key and never swallows RPC errors", () => {
  // Root cause: service-client-only counting threw when
  // SUPABASE_SECRET_KEY was unset and the catch hid it; rpc()
  // { error } results were ignored too. Anon/authenticated hold the
  // EXECUTE grant, so they must be tried first.
  const anonAt = pub.indexOf("anon.rpc(\"increment_page_view\"");
  const svcAt = pub.indexOf("svc.rpc(\"increment_page_view\"");
  assert.ok(anonAt > 0 && svcAt > anonAt, "anon RPC attempted before service fallback");
  assert.match(pub, /if \(first\.error\)/);
  assert.match(pub, /console\.warn\("increment_page_view failed/);
  assert.doesNotMatch(pub, /catch \{ \/\* pre-migration \*\/ \}/);
});

test("view counting excludes QA, post-submit redirects, prefetches and bots", () => {
  assert.match(pub, /sp\.qa \|\| sp\.sent \|\| sp\.error \|\| sp\.subscribed \|\| sp\.nerror/);
  assert.match(pub, /next-router-prefetch/);
  assert.match(pub, /isBot/);
  // Metadata generation must not count (it runs alongside the page).
  const meta = pub.slice(pub.indexOf("generateMetadata"), pub.indexOf("async function submitEnquiry"));
  assert.doesNotMatch(meta, /increment_page_view/);
});

test("analytics tab re-reads fresh counts including orders, and explains zero", () => {
  assert.match(editorActions, /export async function loadPageAnalytics/);
  assert.match(editorActions, /from\("leads"\)[\s\S]*?\.eq\("page_id", c\.page\.id\)/);
  assert.match(editorActions, /\.eq\("flow", "order"\)/);
  assert.match(editorActions, /\.eq\("flow", "enquiry"\)/);
  assert.match(editorActions, /viewsAvailable: "views" in/);
  assert.match(builder, /if \(tab === "analytics"\) void refreshAnalytics\(\)/);
  assert.match(builder, /Orders from this page/);
  assert.match(builder, /not published yet/);
  assert.match(builder, /Draft preview and this\s+editor never count|draft preview does not/);
});
