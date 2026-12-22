/**
 * Urbis live image search — real photos for whatever the user asked,
 * searched at generation time, not from a fixed list.
 *
 * Sources (both free, no API key, licence-aware):
 *  - Openverse (api.openverse.org) — CC-licensed images aggregated
 *    from Flickr/Wikimedia/etc. Anonymous tier is rate-limited, so
 *    results are cached and failures degrade gracefully.
 *  - Wikimedia Commons API — freely licensed media with structured
 *    licence metadata.
 *
 * Only licences that allow commercial use are accepted
 * (CC0 / Public Domain / CC BY / CC BY-SA). NC and ND licences are
 * rejected. Every chosen image carries creator + licence attribution,
 * stored in the page block and shown in the footer.
 *
 * Fallback chain: live search -> curated industry set (already in the
 * draft) -> gradient placeholder (renderer). Generation never hangs:
 * one shared ~3s budget covers search + verification in parallel.
 *
 * SERVER ONLY: import from server actions, never client components.
 */
import type { PageBlock, PageDraft, FormDraft } from "./generate.ts";
import { isPublicHttpsUrl, RATE_BUDGETS } from "../hardening.ts";

export interface LiveImage {
  url: string;
  title: string;
  tags?: string[];
  creator: string;
  licence: string;
  licenceUrl: string;
  source: "openverse" | "wikimedia";
  sourceUrl: string;
  width: number;
  height: number;
  /** Ready-to-display credit line. */
  attribution: string;
}

export interface ImageSearchOptions {
  count?: number;
  /** Total budget for search + verification, ms. Default 3000. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** Skip URL verification (tests / trusted sources). */
  verify?: boolean;
}

const UA = "YourBizz-Urbis/1.0 (https://yourbizzapp.vercel.app; page generation image search)";
/** Origin a visitor's browser sends as Referer on the public page. */
const PAGE_ORIGIN = "https://yourbizzapp.vercel.app/";

/**
 * Hosts whose images do not load when hotlinked from a visitor's
 * browser, whatever a server-side check says. StockSnap (aggregated
 * into Openverse results as cdn.stocksnap.io) is the proven case:
 * generated hero/gallery URLs from it rendered as gradient
 * initial-letter tiles in Ram's screenshots while passing checks
 * that sent no browser Referer. Never store these URLs; a relevant
 * verified replacement or an elegant placeholder beats a tile.
 */
const BLOCKED_IMAGE_HOSTS = ["stocksnap.io"];
export function isBlockedImageHost(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return BLOCKED_IMAGE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  } catch { return false; }
}

/* ---------------- licence policy ---------------- */

/** Commercial-use-safe licences only. NC/ND are rejected outright. */
export function licenceAllowed(raw: string): boolean {
  const l = raw.toLowerCase().replace(/[_\s]+/g, "-");
  if (/(^|-)(nc|nd)(-|$)|noncommercial|no-derivatives/.test(l)) return false;
  return /^(cc0|pdm|public-domain|pd|by|by-sa|cc-by|cc-by-sa)(-|$)/.test(l)
    || l.includes("creative commons attribution")
    || l === "attribution" || l.startsWith("cc by");
}
function licenceLabel(raw: string, version?: string): string {
  const l = raw.toLowerCase();
  if (l.includes("cc0")) return "CC0";
  if (l.includes("pdm") || l.includes("public")) return "Public Domain";
  const base = l.includes("by-sa") || l.includes("sharealike") ? "CC BY-SA" : "CC BY";
  return version ? `${base} ${version}` : base;
}
function attributionFor(creator: string, licence: string, source: string): string {
  const who = creator.trim() || "Unknown creator";
  return `Photo by ${who} (${licence}) via ${source === "openverse" ? "Openverse" : "Wikimedia Commons"}`;
}

/* ---------------- cache (memory, TTL) ---------------- */

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const NEGATIVE_TTL_MS = 5 * 60 * 1000;
const cache = new Map<string,
  { at: number; images: LiveImage[]; exhausted: boolean; ttlMs?: number }>();
let searchWindowStart = 0;
let searchWindowCount = 0;
/** Process-wide live-search budget; cache hits never count. */
function imageSearchBudgetOk(now: number = Date.now()): boolean {
  if (now - searchWindowStart >= RATE_BUDGETS.imageSearch.windowMs) {
    searchWindowStart = now;
    searchWindowCount = 0;
  }
  searchWindowCount += 1;
  return searchWindowCount <= RATE_BUDGETS.imageSearch.limit;
}
export function clearImageCache() { cache.clear(); }

/* ---------------- providers ---------------- */

async function fetchJson(url: string, signal: AbortSignal, fetchImpl: typeof fetch): Promise<unknown> {
  const res = await fetchImpl(url, { signal, headers: { "User-Agent": UA, Accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

interface OpenverseResult {
  url?: string; title?: string; creator?: string; license?: string;
  tags?: { name?: string }[];
  license_version?: string; license_url?: string; foreign_landing_url?: string;
  width?: number; height?: number;
}
export function parseOpenverse(json: unknown): LiveImage[] {
  const results = (json as { results?: OpenverseResult[] })?.results ?? [];
  const out: LiveImage[] = [];
  for (const r of results) {
    if (!r.url || !isPublicHttpsUrl(r.url) || isBlockedImageHost(r.url) || !r.license || !licenceAllowed(r.license)) continue;
    const licence = licenceLabel(r.license, r.license_version);
    out.push({
      url: r.url, title: r.title ?? "",
      tags: (r.tags ?? []).map((t) => t.name ?? "").filter(Boolean),
      creator: r.creator ?? "",
      licence, licenceUrl: r.license_url ?? "",
      source: "openverse", sourceUrl: r.foreign_landing_url ?? r.url,
      width: r.width ?? 0, height: r.height ?? 0,
      attribution: attributionFor(r.creator ?? "", licence, "openverse"),
    });
  }
  return out;
}

interface WikiPage {
  title?: string;
  imageinfo?: {
    url?: string; thumburl?: string; width?: number; height?: number;
    descriptionurl?: string;
    extmetadata?: Record<string, { value?: string }>;
  }[];
}
const stripHtml = (s: string) => s.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
export function parseWikimedia(json: unknown): LiveImage[] {
  const pages = (json as { query?: { pages?: Record<string, WikiPage> } })?.query?.pages ?? {};
  const out: LiveImage[] = [];
  for (const page of Object.values(pages)) {
    const info = page.imageinfo?.[0];
    if (!info?.url || !isPublicHttpsUrl(info.thumburl ?? info.url) || isBlockedImageHost(info.thumburl ?? info.url)) continue;
    const meta = info.extmetadata ?? {};
    const licenceRaw = meta.LicenseShortName?.value ?? meta.License?.value ?? "";
    if (!licenceRaw || !licenceAllowed(licenceRaw)) continue;
    const licence = licenceLabel(licenceRaw);
    const creator = stripHtml(meta.Artist?.value ?? "");
    out.push({
      // thumburl is a sized rendition (1600px) — lighter than originals.
      url: info.thumburl ?? info.url,
      title: (page.title ?? "").replace(/^File:/, "").replace(/\.[a-z]+$/i, ""),
      tags: (meta.Categories?.value ?? "").split("|").filter(Boolean),
      creator, licence,
      licenceUrl: meta.LicenseUrl?.value ?? "",
      source: "wikimedia", sourceUrl: info.descriptionurl ?? info.url,
      width: info.width ?? 0, height: info.height ?? 0,
      attribution: attributionFor(creator, licence, "wikimedia"),
    });
  }
  return out;
}

function openverseUrl(query: string): string {
  const p = new URLSearchParams({
    q: query, page_size: "20", license_type: "commercial",
    aspect_ratio: "wide", size: "large", filter_dead: "false",
  });
  return `https://api.openverse.org/v1/images/?${p}`;
}
function wikimediaUrl(query: string): string {
  const p = new URLSearchParams({
    action: "query", format: "json", generator: "search",
    gsrsearch: `${query} filetype:bitmap`, gsrnamespace: "6", gsrlimit: "20",
    prop: "imageinfo", iiprop: "url|size|extmetadata", iiurlwidth: "1600",
  });
  return `https://commons.wikimedia.org/w/api.php?${p}`;
}

/* ---------------- ranking + verification ---------------- */

const GENERIC_QUERY_TERMS = new Set([
  "small", "business", "interior", "premium", "warm", "welcoming",
  "photo", "photos", "image", "images", "picture", "pictures",
  "the", "and", "for", "with", "near", "best", "top", "new",
]);
const stemTerm = (w: string) =>
  w.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/(ies)$/, "y")
    .replace(/(sses|shes|ches|xes|zes)$/, "s").replace(/s$/, "")
    .replace(/e$/, "");
/** Meaningful subject terms of a query (generic filler removed). */
export function imageQueryTerms(query: string): string[] {
  return [...new Set(query.toLowerCase().split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !GENERIC_QUERY_TERMS.has(w))
    .map(stemTerm).filter((w) => w.length > 2))];
}
/**
 * Relevance FLOOR: at least one query term must match the image title
 * or tags. Ranking alone let a large landscape cocktail photo win a
 * coffee-shop query on size bonus — irrelevant-but-big is still
 * irrelevant, and curated/text-led beats a wrong photo.
 */
export function imageMatchesQuery(img: LiveImage, query: string): boolean {
  const terms = imageQueryTerms(query);
  if (!terms.length) return false;
  const hay = `${img.title} ${(img.tags ?? []).join(" ")}`
    .toLowerCase().split(/[^a-z0-9]+/).map(stemTerm);
  return terms.some((t) => hay.some((h) =>
    h === t || (t.length >= 5 && h.startsWith(t.slice(0, 5))) ||
    (h.length >= 5 && t.startsWith(h.slice(0, 5)))));
}
export function imageRelevance(img: LiveImage, query: string): number {
  if (!imageMatchesQuery(img, query)) return -Infinity;
  const words = imageQueryTerms(query);
  const hay = `${img.title} ${(img.tags ?? []).join(" ")}`.toLowerCase();
  let score = words.filter((w) => hay.includes(w)).length * 2;
  if (img.width >= 1200 && img.width > img.height) score += 3;      // large landscape
  else if (img.width >= 800 && img.width >= img.height) score += 1.5;
  if (img.height > img.width * 1.2) score -= 2;                       // portrait hero = bad crop
  if (/logo|icon|diagram|map|chart|poster|banner|advert/i.test(img.title)) score -= 4;
  if (img.licence === "CC0" || img.licence === "Public Domain") score += 0.5;
  return score;
}
const relevance = imageRelevance;

/**
 * Verification outcome. "broken" is definitive (404/410, forbidden, or
 * a non-image response) — the browser would show the letter-tile
 * fallback, so the URL must be pruned. "unknown" (offline, timeout,
 * 5xx) proves nothing, so callers keep the URL rather than stripping
 * a page bare because the network hiccuped.
 */
export type ImageCheck = "ok" | "broken" | "unknown";
/**
 * Fetch following redirects MANUALLY (max 3 hops), re-validating every
 * hop as a public https URL — a provider result or curated URL that
 * redirects to localhost/metadata/LAN is never followed (SSRF, §15).
 */
async function fetchPublic(
  url: string, init: RequestInit, fetchImpl: typeof fetch
): Promise<Response> {
  let current = url;
  for (let hop = 0; hop <= 3; hop++) {
    if (!isPublicHttpsUrl(current)) throw new Error("NON_PUBLIC_URL");
    const res = await fetchImpl(current, { ...init, redirect: "manual" });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) return res;
      current = new URL(location, current).toString();
      continue;
    }
    return res;
  }
  throw new Error("too many redirects");
}

/** Image magic bytes (JPEG/PNG/GIF/WebP/AVIF/BMP/SVG). A hotlink
 *  block often answers 200 with an HTML/text error page; headers
 *  alone cannot tell, the first bytes can. */
function looksLikeImageBytes(b: Uint8Array): boolean {
  if (b.length < 4) return false;
  const ascii = (from: number, to: number) =>
    String.fromCharCode(...b.slice(from, to));
  return (b[0] === 0xff && b[1] === 0xd8)                       // JPEG
    || ascii(0, 4) === "\x89PNG" || ascii(0, 3) === "GIF"
    || (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP")
    || ascii(4, 8) === "ftyp"                                    // AVIF/HEIC
    || ascii(0, 2) === "BM"
    || ascii(0, Math.min(b.length, 256)).trimStart().startsWith("<svg")
    || ascii(0, Math.min(b.length, 256)).trimStart().startsWith("<?xml");
}

async function verifyUrl(url: string, signal: AbortSignal, fetchImpl: typeof fetch): Promise<ImageCheck> {
  if (!isPublicHttpsUrl(url) || isBlockedImageHost(url)) return "broken";
  // Verify the way a visitor's browser loads it: requests carry the
  // public page as Referer and an image Accept header. A bare
  // server check (no Referer) passed hotlink-blocked URLs that
  // then failed in the browser and rendered as letter tiles.
  // HEAD first (cheap); when HEAD is refused (403/405) or its
  // content-type does not prove image/*, fall through to a range
  // GET and sniff the first bytes — a hotlink block often answers
  // 200 with an HTML error page. A missing content-type is never
  // treated as proof of an image.
  const headers = {
    "User-Agent": UA, Referer: PAGE_ORIGIN,
    Accept: "image/avif,image/webp,image/png,image/jpeg,image/*",
  };
  const isImageCt = (res: Response) =>
    (res.headers.get("content-type") ?? "").toLowerCase().startsWith("image/");
  try {
    const head = await fetchPublic(url, { method: "HEAD", signal, headers }, fetchImpl);
    if (head.ok && isImageCt(head)) return "ok";
    if (head.status === 404 || head.status === 410) return "broken";
    if (head.ok || head.status === 403 || head.status === 405) {
      // Inconclusive HEAD: prove it with real bytes.
      for (const range of [true, false]) {
        const get = await fetchPublic(url, {
          signal,
          headers: { ...headers, ...(range ? { Range: "bytes=0-1023" } : {}) },
        }, fetchImpl);
        if (!get.ok) {
          if (range && (get.status === 405 || get.status === 416)) continue;
          return get.status >= 500 ? "unknown" : "broken";
        }
        if (!isImageCt(get)) return "broken";
        try {
          const reader = get.body?.getReader();
          if (reader) {
            const { value } = await reader.read();
            await reader.cancel().catch(() => {});
            if (value?.length && !looksLikeImageBytes(value)) return "broken";
          }
        } catch { /* body unreadable: headers already proved image/* */ }
        return "ok";
      }
      return "broken";
    }
    return head.status >= 500 ? "unknown" : "broken";
  } catch (e) {
    // Redirecting to a private/metadata host is definitive, not a
    // network hiccup — the URL must be pruned, never kept as unknown.
    return e instanceof Error && e.message === "NON_PUBLIC_URL" ? "broken" : "unknown";
  }
}

/** Placeholder/non-HTTPS URLs are never loadable gallery material. */
export const isPlaceholderImageUrl = (url: string): boolean =>
  !url || !/^https:\/\//i.test(url) || isBlockedImageHost(url) ||
  /(placehold\.co|placeholder|dummyimage|loremflickr|lorempixel|picsum\.photos|fakeimg|unsplash\.source)/i.test(url);

/**
 * Verify a set of image URLs (deduped, parallel, one shared budget).
 * Returns a Map url -> outcome; placeholder URLs are "broken" without
 * a network call. Use before putting URLs into generated gallery/hero
 * data — only "ok" (or, offline, "unknown" curated) URLs may ship.
 */
export async function verifyImageUrls(
  urls: string[], opts: ImageSearchOptions = {},
): Promise<Map<string, ImageCheck>> {
  const unique = [...new Set(urls.filter(Boolean))];
  const out = new Map<string, ImageCheck>();
  const fetchImpl = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 3000);
  try {
    await Promise.all(unique.map(async (url) => {
      out.set(url, isPlaceholderImageUrl(url)
        ? "broken"
        : opts.verify === false ? "ok"
        : await verifyUrl(url, controller.signal, fetchImpl));
    }));
  } finally { clearTimeout(timer); }
  return out;
}

/**
 * Search live, licence-safe images for a query. Returns [] on any
 * failure (rate limit, timeout, offline) — callers keep their curated
 * fallback. Results cached per query (6h; failures 5min).
 */
export async function searchLiveImages(query: string, opts: ImageSearchOptions = {}): Promise<LiveImage[]> {
  const q = query.trim().toLowerCase().slice(0, 100);
  // No subject/industry terms -> no live search at all; a generic
  // "small business interior" hunt only returns irrelevant stock.
  if (!q || !imageQueryTerms(q).length) return [];
  const count = opts.count ?? 4;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const cached = cache.get(q);
  if (cached && Date.now() - cached.at < (cached.ttlMs ?? (cached.images.length ? CACHE_TTL_MS : NEGATIVE_TTL_MS))) {
    // A cached list truncated by an earlier smaller `count` must not
    // cap a later larger request (gallery 6-8 after a hero search).
    if (cached.exhausted || cached.images.length >= count)
      return cached.images.slice(0, count);
  }
  if (!imageSearchBudgetOk()) return []; // curated fallback beats hammering providers
  const budget = opts.timeoutMs ?? 3000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budget);
  try {
    const [openverse, wikimedia] = await Promise.allSettled([
      fetchJson(openverseUrl(q), controller.signal, fetchImpl).then(parseOpenverse),
      fetchJson(wikimediaUrl(q), controller.signal, fetchImpl).then(parseWikimedia),
    ]);
    const pool = [
      ...(openverse.status === "fulfilled" ? openverse.value : []),
      ...(wikimedia.status === "fulfilled" ? wikimedia.value : []),
    ];
    const seen = new Set<string>();
    const ranked = pool
      .filter((i) => !seen.has(i.url) && seen.add(i.url))
      .filter((i) => imageMatchesQuery(i, q))
      .sort((a, b) => relevance(b, q) - relevance(a, q));
    let chosen = ranked.slice(0, count * 2);
    let unverified = false;
    if (opts.verify !== false && ranked.length) {
      // Verify in ranked batches until `count` loadable images are
      // found or the pool (capped) is exhausted: the first batch
      // being broken must not end the search while later relevant
      // candidates would load. Definitively-broken URLs are ALWAYS
      // dropped — a mixed broken+unknown batch previously kept the
      // broken ones, which is how dead URLs reached hero/gallery.
      const cap = Math.min(ranked.length, Math.max(count * 4, count + 8));
      const ok: LiveImage[] = [];
      const unknown: LiveImage[] = [];
      for (let at = 0; at < cap && ok.length < count; at += Math.max(count, 4)) {
        const batch = ranked.slice(at, Math.min(cap, at + Math.max(count, 4)));
        const checks = await Promise.all(batch.map(async (img) =>
          ({ img, check: await verifyUrl(img.url, controller.signal, fetchImpl) })));
        for (const c of checks) {
          if (c.check === "ok") ok.push(c.img);
          else if (c.check === "unknown") unknown.push(c.img);
        }
      }
      // Verified first; unknowns only top up (offline/budget proves
      // nothing) and are cached briefly so a dead URL is rechecked
      // soon instead of being served from cache for 6 hours.
      chosen = [...ok, ...unknown];
      unverified = unknown.length > 0 && ok.length < count;
    }
    // Cache every verified candidate, not just this call's slice.
    if (cache.size > 100) cache.clear();
    cache.set(q, { at: Date.now(), images: chosen,
      exhausted: ranked.length <= count * 2,
      ...(unverified ? { ttlMs: NEGATIVE_TTL_MS } : {}) });
    return chosen.slice(0, count);
  } catch {
    cache.set(q, { at: Date.now(), images: [], exhausted: true });
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- expanded (sub-topic) search ---------------- */

/**
 * Sub-topic queries for a gallery that asks for more photos than one
 * query reliably yields relevant, verified results for. Topics come
 * from the brief (menu categories, space/drinks/people mentions);
 * industry defaults fill the rest. The primary query stays first.
 */
export function gallerySubtopicQueries(
  baseQuery: string,
  opts: { industry?: string; subject?: string | null;
          topics?: string[]; menuCategories?: string[] } = {},
): string[] {
  const queries: string[] = [];
  const add = (q: string) => {
    const clean = q.trim().toLowerCase().replace(/\s+/g, " ");
    if (clean && imageQueryTerms(clean).length && !queries.includes(clean))
      queries.push(clean);
  };
  add(baseQuery);
  const subject = (opts.subject ?? "").trim().toLowerCase();
  for (const topic of opts.topics ?? []) {
    // A bare category ("pastries") searches better with its subject.
    add(subject && !topic.toLowerCase().includes(subject.split(" ")[0])
      ? `${subject} ${topic}` : topic);
  }
  for (const cat of opts.menuCategories ?? [])
    add(subject ? `${subject} ${cat}` : cat);
  if (opts.industry === "cafe") {
    add("coffee shop interior");
    add("barista pouring latte art");
    add("coffee cup cafe table");
    add("fresh pastries bakery counter");
    add("coffee beans roasting");
    add("cafe seating customers");
  } else if (subject) {
    add(`${subject} interior`);
    add(`${subject} details`);
    add(`${subject} customers`);
  }
  return queries.slice(0, 6);
}

/**
 * Search across sub-topic queries until `count` distinct, relevant,
 * verified images are collected. Each query's results must pass the
 * same relevance floor + load verification as a single search
 * (searchLiveImages); merging is round-robin so the gallery shows
 * the space, the drinks and the people — not eight near-duplicates
 * from one query. Sequential on purpose: provider courtesy + the
 * process-wide search budget.
 */
export async function searchLiveImagesExpanded(
  queries: string[], opts: ImageSearchOptions = {},
): Promise<LiveImage[]> {
  const count = opts.count ?? 4;
  const uniqueQueries = [...new Set(
    queries.map((q) => q.trim().toLowerCase()).filter(Boolean))].slice(0, 6);
  if (!uniqueQueries.length) return [];
  const perQuery: LiveImage[][] = [];
  const seen = new Set<string>();
  let collected = 0;
  for (const q of uniqueQueries) {
    if (collected >= count) break;
    const results = await searchLiveImages(q,
      { ...opts, count: Math.max(count, 4) });
    const fresh = results.filter((i) => !seen.has(i.url));
    for (const i of fresh) seen.add(i.url);
    if (fresh.length) { perQuery.push(fresh); collected += fresh.length; }
  }
  const merged: LiveImage[] = [];
  for (let round = 0; merged.length < count; round++) {
    let progressed = false;
    for (const list of perQuery) {
      if (list[round]) { merged.push(list[round]); progressed = true; }
      if (merged.length >= count) break;
    }
    if (!progressed) break;
  }
  return merged.slice(0, count);
}

/* ---------------- draft enrichment (fallback chain) ---------------- */

/**
 * Prune definitively-broken images from a draft so generated data
 * never produces letter-placeholder tiles:
 *  - gallery keeps only loadable URLs; with <2 left the gallery
 *    section is removed entirely (the public renderer returns null
 *    for an empty gallery, and an omitted section beats fake tiles);
 *  - hero/about lose a broken image, and a hero whose layout needs an
 *    image (split/banner/grid) falls back to a centred text hero.
 * "Unknown" checks (offline/timeout) keep the URL — see ImageCheck.
 * Returns the draft unchanged (same blocks) when nothing is broken.
 */
export async function pruneDraftImages(
  draft: PageDraft, opts: ImageSearchOptions = {},
): Promise<PageDraft> {
  const urls: string[] = [];
  const urlOf = (v: unknown): string =>
    typeof v === "string" ? v
    : v && typeof v === "object"
      ? String((v as Record<string, unknown>).src
          ?? (v as Record<string, unknown>).url ?? "")
      : "";
  for (const b of draft.blocks) {
    if (typeof b.image === "string" && b.image) urls.push(b.image);
    if (Array.isArray(b.images))
      for (const u of b.images) { const url = urlOf(u); if (url) urls.push(url); }
    if (Array.isArray(b.items))
      for (const item of b.items as Record<string, unknown>[])
        if (item && typeof item.image === "string" && item.image)
          urls.push(item.image);
  }
  if (!urls.length) return draft;
  const checks = await verifyImageUrls(urls, opts);
  const broken = (url: string) => checks.get(url) === "broken";
  if (!urls.some(broken)) return draft;
  // Replacement pool: this draft's own verified-loadable photos
  // (same business, already relevant). A broken hero/about takes a
  // verified sibling photo before giving up its image layout.
  const verifiedPool = [...new Set(urls.filter((u) => checks.get(u) === "ok"))];
  const usedAsReplacement = new Set<string>();
  const replacementFor = (exclude: string): string | undefined => {
    const pick = verifiedPool.find((u) => u !== exclude && !usedAsReplacement.has(u));
    if (pick) usedAsReplacement.add(pick);
    return pick;
  };
  const assumptions = [...(draft.meta.assumptions ?? [])];
  const blocks: PageBlock[] = [];
  for (const b of draft.blocks) {
    let block = b;
    // Item-level images (services/products/menu cards): drop broken.
    if (Array.isArray(block.items)
        && (block.items as Record<string, unknown>[]).some(
          (i) => i && typeof i.image === "string" && broken(i.image))) {
      block = { ...block, items: (block.items as Record<string, unknown>[]).map(
        (i) => i && typeof i.image === "string" && broken(i.image)
          ? { ...i, image: undefined } : i) };
    }
    if (block.type === "gallery" && Array.isArray(block.images)) {
      const keep = (block.images as unknown[])
        .map((entry, i) => ({ entry, i, url: urlOf(entry) }))
        .filter(({ url }) => url && !broken(url));
      if (keep.length < 2) {
        const want = draft.meta.brief?.galleryCount;
        if (want) assumptions.push(
          `Gallery: brief asked for ${want.min}–${want.max} photos, but fewer ` +
          `than 2 verified relevant photos were available, so the gallery is ` +
          `omitted until photos are uploaded or verified.`);
        continue; // omit gallery, never fake tiles
      }
      const want = draft.meta.brief?.galleryCount;
      if (want && keep.length < want.min) assumptions.push(
        `Gallery: brief asked for ${want.min}–${want.max} photos; ` +
        `${keep.length} verified relevant photos are placed. Add or upload ` +
        `more photos to reach ${want.min}.`);
      const pick = <T,>(v: unknown): T[] | undefined =>
        Array.isArray(v) ? keep.map(({ i }) => (v as T[])[i]).filter(Boolean) : undefined;
      blocks.push({ ...block, images: keep.map(({ entry }) => entry),
        alts: pick<string>(block.alts), credits: pick<string>(block.credits) });
      continue;
    }
    // Non-gallery image arrays (hero grid): keep only loadable ones.
    if (Array.isArray(block.images)
        && (block.images as unknown[]).some((u) => broken(urlOf(u)))) {
      block = { ...block, images: (block.images as unknown[])
        .filter((u) => urlOf(u) && !broken(urlOf(u))) };
    }
    if (typeof block.image === "string" && block.image && broken(block.image)) {
      const replacement = replacementFor(block.image);
      if (replacement) {
        blocks.push({ ...block, image: replacement,
          imageCredit: undefined, imageLicence: undefined,
          imageSourceUrl: undefined });
        continue;
      }
      const { image: _image, imageCredit: _c, ...rest } = block;
      if (block.type === "hero" && ["split", "banner", "grid"].includes(String(block.layout))) {
        blocks.push({ ...rest, layout: "center", align: "center", images: [] });
      } else blocks.push(rest);
      continue;
    }
    blocks.push(block);
  }
  return { ...draft, blocks,
    meta: { ...draft.meta,
      ...(assumptions.length ? { assumptions } : {}) } };
}

/**
 * Replace a generated page draft's curated images with live-searched
 * ones for its subject, expanding sub-topic queries (space / drinks /
 * baristas / menu categories) until the brief's gallery count is met
 * with verified relevant photos — or saying so honestly in
 * meta.assumptions when it cannot be. Attribution rides in block data
 * (`imageCredit`, gallery `credits`) and draft meta; the public page
 * footer renders it. Live images are verified loadable in search;
 * with no live results the curated set is kept but pruned of any
 * definitively-broken URLs (gallery omitted rather than letter
 * tiles). Offline, verification is "unknown" and curated data ships
 * unchanged.
 */
export async function enrichPageDraftImages(
  draft: PageDraft, opts: ImageSearchOptions = {},
): Promise<PageDraft & { imageSource: "live" | "curated" }> {
  const query = draft.meta.imageQuery;
  const brief = draft.meta.brief;
  const galleryWant = brief?.galleryCount?.max ?? 4;
  const galleryMin = brief?.galleryCount?.min ?? 0;
  const hasGallery = draft.blocks.some((b) => b.type === "gallery");
  // Hero + about take photos first; the gallery then needs its full
  // requested count on top — searching for a fixed 5 and slicing the
  // gallery to 4 is how a "6 to 8 photos" brief shipped 4.
  const needed = hasGallery ? galleryWant + 2 : 2;
  const queries = gallerySubtopicQueries(query, {
    industry: draft.meta.industry, subject: draft.meta.subject,
    topics: brief?.galleryTopics,
    menuCategories: brief?.menuCategories.map((c) => c.name),
  });
  const images = !draft.meta.subject && !draft.meta.knownIndustry
    ? [] : await searchLiveImagesExpanded(queries, { count: needed, ...opts });
  if (!images.length) {
    const pruned = await pruneDraftImages(draft, opts);
    return { ...pruned, imageSource: "curated" };
  }
  // Rotate the pool by generation seed so repeated generations do not
  // lead with the identical hero photo.
  const offset = images.length ? draft.meta.seed % images.length : 0;
  const pool = [...images.slice(offset), ...images.slice(0, offset)];
  let cursor = 0;
  const next = () => pool[cursor++ % pool.length];
  const assumptions = [...(draft.meta.assumptions ?? [])]
    .filter((a) => !/^Gallery: brief asked/.test(a));
  const blocks: PageBlock[] = [];
  for (const b of draft.blocks) {
    if (b.type === "hero" || b.type === "about") {
      const img = next();
      blocks.push({ ...b, image: img.url, imageCredit: img.attribution,
        imageLicence: img.licence, imageSourceUrl: img.sourceUrl,
        imageAlt: img.title || b.imageAlt,
        ...(b.type === "hero" && b.layout === "grid"
          ? { images: pool.slice(0, 4).map((i) => i.url) } : {}) });
    } else if (b.type === "gallery") {
      // Distinct verified photos after hero/about; top up from the
      // pool only when the search came back short.
      const distinct = pool.slice(cursor, cursor + galleryWant);
      const picks = distinct.length >= 3 ? distinct
        : pool.slice(0, Math.min(galleryWant, pool.length));
      if (picks.length < 3) {
        if (galleryMin) assumptions.push(
          `Gallery: brief asked for ${galleryMin}–${galleryWant} photos, but ` +
          `only ${picks.length} verified relevant photos were found, so the ` +
          `gallery is omitted until more photos are uploaded or verified.`);
        continue;
      }
      if (galleryMin && picks.length < galleryMin) assumptions.push(
        `Gallery: brief asked for ${galleryMin}–${galleryWant} photos; ` +
        `${picks.length} verified relevant photos were found and placed. ` +
        `Upload more photos to reach ${galleryMin}.`);
      blocks.push({ ...b, images: picks.map((i) => i.url),
        credits: picks.map((i) => i.attribution),
        alts: picks.map((i) => i.title || String(b.heading ?? "Gallery photo")) });
    } else blocks.push(b);
  }
  // Blocks live search did not replace (services/products/items…)
  // still carry curated URLs — prune any definitively broken ones
  // so no stored URL can render as a placeholder tile.
  const pruned = await pruneDraftImages({ ...draft, blocks }, opts);
  return {
    ...pruned, blocks: pruned.blocks, imageSource: "live",
    meta: { ...draft.meta,
      imageAttributions: images.map((i) => i.attribution),
      imageQuery: query,
      ...((pruned.meta.assumptions?.length || assumptions.length)
        ? { assumptions: [...new Set(
            [...assumptions, ...(pruned.meta.assumptions ?? [])])] } : {}) } as PageDraft["meta"],
  };
}

/** Same for a generated form draft's header image. */
export async function enrichFormDraftImage(
  draft: FormDraft, opts: ImageSearchOptions = {},
): Promise<FormDraft & { imageSource: "live" | "curated" }> {
  const [img] = !draft.subject
    ? [] : await searchLiveImages(draft.imageQuery, { count: 1, ...opts });
  if (!img) {
    // Curated header image ships only if it actually loads.
    if (draft.theme.image) {
      const checks = await verifyImageUrls([draft.theme.image], opts);
      if (checks.get(draft.theme.image) === "broken")
        return { ...draft, imageSource: "curated",
          theme: { ...draft.theme, image: undefined, imageCredit: undefined } };
    }
    return { ...draft, imageSource: "curated" };
  }
  return {
    ...draft, imageSource: "live",
    theme: { ...draft.theme, image: img.url, imageCredit: img.attribution },
  };
}
