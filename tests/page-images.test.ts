import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateGuidedPage } from "../src/lib/urbis/generate.ts";
import {
  clearImageCache, enrichFormDraftImage, isBlockedImageHost,
  isPlaceholderImageUrl, parseOpenverse, pruneDraftImages,
  searchLiveImages, verifyImageUrls,
} from "../src/lib/urbis/images.ts";

/**
 * Ram's screenshots: hero/gallery showed a blue gradient with the
 * letter "S" — cdn.stocksnap.io URLs (aggregated via Openverse)
 * that do not load hotlinked in a browser, rendered over an
 * initial-letter placeholder. These tests pin: blocked hosts are
 * never stored, verification mimics the browser (Referer, range
 * GET, image content-type, magic bytes), broken URLs are dropped
 * even in mixed batches, broken hero images get a verified
 * replacement, and the shared placeholder has no letter.
 */

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
const imgResponse = (bytes: Uint8Array = JPEG, ct = "image/jpeg") =>
  new Response(bytes as BodyInit, { status: 200, headers: { "content-type": ct } });

test("stocksnap is a blocked host everywhere, incl. subdomains", async () => {
  assert.equal(isBlockedImageHost("https://cdn.stocksnap.io/img-thumbs/960w/X.jpg"), true);
  assert.equal(isBlockedImageHost("https://stocksnap.io/photo.jpg"), true);
  assert.equal(isBlockedImageHost("https://images.unsplash.com/photo-1"), false);
  assert.equal(isPlaceholderImageUrl("https://cdn.stocksnap.io/a.jpg"), true);
  // Stored stocksnap URL is pruned without any network call.
  let fetched = false;
  const checks = await verifyImageUrls(["https://cdn.stocksnap.io/a.jpg"], {
    fetchImpl: (async () => { fetched = true; return imgResponse(); }) as typeof fetch,
  });
  assert.equal(checks.get("https://cdn.stocksnap.io/a.jpg"), "broken");
  assert.equal(fetched, false);
  // Provider results on blocked hosts never enter the pool.
  const parsed = parseOpenverse({ results: [
    { url: "https://cdn.stocksnap.io/coffee.jpg", license: "cc0",
      title: "coffee shop", width: 1600, height: 900 },
    { url: "https://upload.wikimedia.org/coffee.jpg", license: "cc0",
      title: "coffee shop", width: 1600, height: 900 },
  ] });
  assert.deepEqual(parsed.map((i) => i.url),
    ["https://upload.wikimedia.org/coffee.jpg"]);
});

test("verification mimics the browser: Referer, range, content-type, magic bytes", async () => {
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = String(url);
    seen.push({ url: u, headers: (init?.headers ?? {}) as Record<string, string> });
    if (u.includes("hotlink-blocked")) {
      // Passes a bare server check, 403s when the page is Referer.
      const ref = (init?.headers as Record<string, string>)?.Referer ?? "";
      return ref.includes("yourbizzapp")
        ? new Response("forbidden", { status: 403 }) : imgResponse();
    }
    if (u.includes("html-error")) {
      // HEAD refused; GET answers 200 image/jpeg but HTML bytes.
      if (seen[seen.length - 1] && (init as RequestInit)?.method === "HEAD")
        return new Response(null, { status: 405 });
      return new Response("<html>blocked</html>",
        { status: 200, headers: { "content-type": "image/jpeg" } });
    }
    if (u.includes("no-content-type")) {
      return new Response(JPEG as BodyInit, { status: 200 });
    }
    return imgResponse();
  }) as typeof fetch;
  const urls = [
    "https://cdn.example.com/good.jpg",
    "https://cdn.example.com/hotlink-blocked.jpg",
    "https://cdn.example.com/html-error.jpg",
    "https://cdn.example.com/no-content-type.jpg",
  ];
  const checks = await verifyImageUrls(urls, { fetchImpl });
  assert.equal(checks.get(urls[0]), "ok");
  assert.equal(checks.get(urls[1]), "broken", "hotlink block caught via Referer");
  assert.equal(checks.get(urls[2]), "broken", "HTML body is not an image");
  assert.equal(checks.get(urls[3]), "broken", "missing content-type is not proof");
  assert.ok(seen.every((s) => s.headers.Referer?.includes("yourbizzapp")));
  assert.ok(seen.some((s) => s.headers.Range === "bytes=0-1023"),
    "inconclusive HEAD falls through to a range GET");
});

test("live search drops broken in mixed batches and verifies deeper", async () => {
  clearImageCache();
  const results = Array.from({ length: 10 }, (_, i) => ({
    url: `https://cdn.example.com/salon-${i}.jpg`, license: "cc0",
    title: `salon interior ${i}`, width: 1600, height: 900,
  }));
  const fetchImpl = (async (url: string) => {
    const u = String(url);
    if (u.includes("openverse")) return Response.json({ results });
    if (u.includes("wikimedia")) return Response.json({ query: { pages: {} } });
    // First six candidates are dead; later ones load.
    const n = Number(u.match(/salon-(\d)/)?.[1] ?? 99);
    return n < 6 ? new Response(null, { status: 404 }) : imgResponse();
  }) as typeof fetch;
  const images = await searchLiveImages("salon interior pageimages",
    { fetchImpl, count: 3 });
  assert.equal(images.length, 3);
  assert.ok(images.every((i) => Number(i.url.match(/salon-(\d)/)?.[1]) >= 6),
    images.map((i) => i.url).join(","));
});

test("prune: broken hero gets verified sibling replacement; item/grid broken dropped", async () => {
  const draft = generateGuidedPage("website for a coffee shop", "Sri Coffee", {});
  const hero = draft.blocks.find((b) => b.type === "hero")!;
  const gallery = draft.blocks.find((b) => b.type === "gallery")!;
  const good = "https://images.example.com/verified-coffee.jpg";
  const dead = "https://cdn.stocksnap.io/dead.jpg";
  const rigged = {
    ...draft,
    blocks: draft.blocks.map((b) => {
      if (b === hero) return { ...b, layout: "split", image: dead,
        images: [dead, good] };
      if (b === gallery) return { ...b, images: [good,
        "https://images.example.com/verified-2.jpg", dead] };
      if (b.type === "services") return { ...b, items: [
        { name: "Espresso", image: dead }, { name: "Latte", image: good }] };
      return b;
    }),
  };
  const fetchImpl = (async () => imgResponse()) as unknown as typeof fetch;
  const pruned = await pruneDraftImages(rigged as never, { fetchImpl });
  const allUrls = JSON.stringify(pruned.blocks);
  assert.ok(!allUrls.includes("stocksnap"), "no blocked URL survives pruning");
  const newHero = pruned.blocks.find((b) => b.type === "hero")!;
  assert.equal(newHero.image, good, "hero replaced with verified photo");
  assert.equal(newHero.layout, "split", "image layout kept with replacement");
  const services = pruned.blocks.find((b) => b.type === "services")!;
  const items = services.items as { name: string; image?: string }[];
  assert.equal(items[0].image, undefined);
  assert.equal(items[1].image, good);
});

test("form header: broken curated image is removed, not shipped", async () => {
  const draft = {
    name: "Enquiry", headline: "Hi", description: "", fields: [],
    theme: { primary: "#111", bg: "#fff",
      image: "https://cdn.stocksnap.io/form.jpg" },
    successMessage: "ok", subject: null, imageQuery: "",
  };
  const out = await enrichFormDraftImage(draft as never, {
    fetchImpl: (async () => imgResponse()) as unknown as typeof fetch,
  });
  assert.equal(out.theme.image, undefined);
});

test("shared PageImg placeholder: gradient + icon, never an initial letter", () => {
  const src = readFileSync(
    new URL("../src/components/public-page/PageImg.tsx", import.meta.url), "utf8");
  assert.ok(!/trim\(\)\[0\]|charAt\(0\)/.test(src), "no initial-letter rendering");
  assert.match(src, /linear-gradient/);
  assert.match(src, /<svg/);
  assert.match(src, /onError/);
  assert.match(src, /naturalWidth === 0/);
});

test("generated gallery does not lead with the hero photo", () => {
  const draft = generateGuidedPage("website for a coffee shop", "Sri Coffee", {});
  const hero = draft.blocks.find((b) => b.type === "hero")!;
  const gallery = draft.blocks.find((b) => b.type === "gallery");
  if (gallery && Array.isArray(gallery.images) && gallery.images.length > 2) {
    assert.notEqual(gallery.images[0], hero.image);
  }
});
