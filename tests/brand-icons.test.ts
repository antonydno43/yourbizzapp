import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Brand/nav/icons (ram screenshots): public + canvas nav brand was
// truncated ("srii" -> "s..."), the logo rendered blue/purple against
// the deep-green/yellow/cream theme, and editor toolbar icons were
// emoji glyphs. Source-level wiring checks (no DOM in this suite).

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("public nav brand never truncates; nav scrolls/collapses first", () => {
  const nav = read("src/components/public-page/PublicNav.tsx");
  assert.doesNotMatch(nav, /min-w-0 truncate text-lg font-bold/);
  assert.match(nav, /shrink-0 text-lg font-bold leading-tight break-words \[overflow-wrap:anywhere\]/);
  assert.match(nav, /sm:max-w-\[22rem\]/);
  // Nav is the shrinkable/scrollable part; hamburger below lg.
  assert.match(nav, /min-w-0 flex-1 items-center justify-end gap-5 overflow-x-auto/);
  assert.match(nav, /lg:flex/);
  assert.match(nav, /lg:hidden/);
  // CTA wraps instead of truncating.
  assert.doesNotMatch(nav, /className="[^"]*\btruncate\b/);
});

test("editor canvas nav brand never truncates", () => {
  const pb = read("src/components/page-builder.tsx");
  assert.doesNotMatch(pb, /max-w-\[45%\] shrink truncate/);
  assert.match(pb, /max-w-full shrink-0 font-bold leading-tight break-words \[overflow-wrap:anywhere\]/);
});

test("logo + favicon are deep green / sunshine / cream, no blue-purple", () => {
  const brand = read("src/components/brand.tsx");
  assert.match(brand, /from-\[#176b3a\] to-\[#0b3820\]/);
  assert.match(brand, /stroke="#faf6ec"/);
  assert.match(brand, /stroke="#ffd964"/);
  assert.doesNotMatch(brand, /indigo|violet|cyan|#4f46e5|#7c3aed|#06b6d4|#4338ca/);
  const icon = read("src/app/icon.svg");
  assert.match(icon, /#176b3a/);
  assert.match(icon, /#ffd964/);
  assert.doesNotMatch(icon, /#4f46e5|#7c3aed|#06b6d4/);
});

test("globals remaps violet/purple (the un-remapped purple) + hex leftovers", () => {
  const css = read("src/app/globals.css");
  assert.match(css, /--color-violet-600:/);
  assert.match(css, /--color-purple-600:/);
  assert.doesNotMatch(css, /#4f46e5|#06b6d4|#6366f1|rgba\(99, 102, 241/);
});

test("shared icon set covers editor, devices, palette, card actions", () => {
  const icons = read("src/components/icons.tsx");
  for (const name of [
    "build", "design", "settings", "analytics",
    "desktop", "tablet", "mobile", "undo", "redo", "menu",
    "eyeOff", "copy", "more", "external", "pages",
    "form", "inbox", "lifebuoy", "cart", "package", "tag",
    "layout", "help", "quote", "pin", "megaphone", "footer",
    "carousel", "image", "layers",
  ]) {
    assert.match(icons, new RegExp(`^  ${name}: "`, "m"), `icon ${name}`);
  }
  assert.match(icons, /viewBox="0 0 24 24"/);
  assert.match(icons, /stroke="currentColor"/);
});

test("editor toolbar/palette/card use SVG icons, not emoji glyphs", () => {
  const pb = read("src/components/page-builder.tsx");
  assert.doesNotMatch(pb, /🔨|🎨|📈|🖥|📱|👁|🙈|🌐|☰|▭|🗂/);
  assert.match(pb, /<Icon name=\{k === "settings" \? "settings" : k\}/);
  assert.match(pb, /<Icon name=\{k\} className="h-4 w-4" \/>\{label\}/);
  const palette = read("src/components/block-palette.tsx");
  assert.match(palette, /ENTRY_ICON/);
  assert.match(palette, /GROUP_ICON/);
  const actions = read("src/components/pages-list/page-card-actions.tsx");
  assert.match(actions, /<Icon name="more"/);
  assert.doesNotMatch(actions, /⋯|↗/);
});
