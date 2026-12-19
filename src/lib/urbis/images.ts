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

export interface LiveImage {
  url: string;
  title: string;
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
const cache = new Map<string, { at: number; images: LiveImage[] }>();
export function clearImageCache() { cache.clear(); }

/* ---------------- providers ---------------- */

async function fetchJson(url: string, signal: AbortSignal, fetchImpl: typeof fetch): Promise<unknown> {
  const res = await fetchImpl(url, { signal, headers: { "User-Agent": UA, Accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

interface OpenverseResult {
  url?: string; title?: string; creator?: string; license?: string;
  license_version?: string; license_url?: string; foreign_landing_url?: string;
  width?: number; height?: number;
}
export function parseOpenverse(json: unknown): LiveImage[] {
  const results = (json as { results?: OpenverseResult[] })?.results ?? [];
  const out: LiveImage[] = [];
  for (const r of results) {
    if (!r.url || !r.license || !licenceAllowed(r.license)) continue;
    const licence = licenceLabel(r.license, r.license_version);
    out.push({
      url: r.url, title: r.title ?? "", creator: r.creator ?? "",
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
    if (!info?.url) continue;
    const meta = info.extmetadata ?? {};
    const licenceRaw = meta.LicenseShortName?.value ?? meta.License?.value ?? "";
    if (!licenceRaw || !licenceAllowed(licenceRaw)) continue;
    const licence = licenceLabel(licenceRaw);
    const creator = stripHtml(meta.Artist?.value ?? "");
    out.push({
      // thumburl is a sized rendition (1600px) — lighter than originals.
      url: info.thumburl ?? info.url,
      title: (page.title ?? "").replace(/^File:/, "").replace(/\.[a-z]+$/i, ""),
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
    q: query, page_size: "12", license_type: "commercial",
    aspect_ratio: "wide", size: "large", filter_dead: "false",
  });
  return `https://api.openverse.org/v1/images/?${p}`;
}
function wikimediaUrl(query: string): string {
  const p = new URLSearchParams({
    action: "query", format: "json", generator: "search",
    gsrsearch: `${query} filetype:bitmap`, gsrnamespace: "6", gsrlimit: "12",
    prop: "imageinfo", iiprop: "url|size|extmetadata", iiurlwidth: "1600",
  });
  return `https://commons.wikimedia.org/w/api.php?${p}`;
}

/* ---------------- ranking + verification ---------------- */

function relevance(img: LiveImage, query: string): number {
  const words = query.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  const hay = `${img.title} ${img.url}`.toLowerCase();
  let score = words.filter((w) => hay.includes(w)).length * 2;
  if (img.width >= 1200 && img.width > img.height) score += 3;      // large landscape
  else if (img.width >= 800 && img.width >= img.height) score += 1.5;
  if (img.height > img.width * 1.2) score -= 2;                       // portrait hero = bad crop
  if (/logo|icon|diagram|map|chart|poster|banner|advert/i.test(img.title)) score -= 4;
  if (img.licence === "CC0" || img.licence === "Public Domain") score += 0.5;
  return score;
}

async function verifyUrl(url: string, signal: AbortSignal, fetchImpl: typeof fetch): Promise<boolean> {
  try {
    const head = await fetchImpl(url, { method: "HEAD", signal, headers: { "User-Agent": UA } });
    if (head.ok) return (head.headers.get("content-type") ?? "image/").startsWith("image/");
    if (head.status !== 405 && head.status !== 403) return false;
  } catch { return false; }
  try {
    const get = await fetchImpl(url, {
      signal, headers: { "User-Agent": UA, Range: "bytes=0-1023" },
    });
    return get.ok && (get.headers.get("content-type") ?? "image/").startsWith("image/");
  } catch { return false; }
}

/**
 * Search live, licence-safe images for a query. Returns [] on any
 * failure (rate limit, timeout, offline) — callers keep their curated
 * fallback. Results cached per query (6h; failures 5min).
 */
export async function searchLiveImages(query: string, opts: ImageSearchOptions = {}): Promise<LiveImage[]> {
  const q = query.trim().toLowerCase().slice(0, 100);
  if (!q) return [];
  const count = opts.count ?? 4;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const cached = cache.get(q);
  if (cached && Date.now() - cached.at < (cached.images.length ? CACHE_TTL_MS : NEGATIVE_TTL_MS)) {
    return cached.images.slice(0, count);
  }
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
      .sort((a, b) => relevance(b, q) - relevance(a, q));
    let chosen = ranked.slice(0, count * 2);
    if (opts.verify !== false && chosen.length) {
      const checks = await Promise.all(
        chosen.map(async (img) => ({ img, ok: await verifyUrl(img.url, controller.signal, fetchImpl) })));
      const verified = checks.filter((c) => c.ok).map((c) => c.img);
      // If verification itself was cut short by the budget, keep the
      // ranked list rather than discarding good candidates.
      if (verified.length) chosen = verified;
    }
    const result = chosen.slice(0, count);
    if (cache.size > 100) cache.clear();
    cache.set(q, { at: Date.now(), images: result });
    return result;
  } catch {
    cache.set(q, { at: Date.now(), images: [] });
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- draft enrichment (fallback chain) ---------------- */

/**
 * Replace a generated page draft's curated images with live-searched
 * ones for its subject. Attribution rides in block data
 * (`imageCredit`, gallery `credits`) and draft meta; the public page
 * footer renders it. No live results -> draft unchanged (curated set),
 * and the renderer gradient covers load failures.
 */
export async function enrichPageDraftImages(
  draft: PageDraft, opts: ImageSearchOptions = {},
): Promise<PageDraft & { imageSource: "live" | "curated" }> {
  const query = draft.meta.imageQuery;
  const images = await searchLiveImages(query, { count: 5, ...opts });
  if (!images.length) return { ...draft, imageSource: "curated" };
  let cursor = 0;
  const next = () => images[cursor++ % images.length];
  const blocks: PageBlock[] = draft.blocks.map((b) => {
    if (b.type === "hero" || b.type === "about") {
      const img = next();
      return { ...b, image: img.url, imageCredit: img.attribution,
        imageLicence: img.licence, imageSourceUrl: img.sourceUrl };
    }
    if (b.type === "gallery") {
      const picks = images.slice(0, 4);
      return { ...b, images: picks.map((i) => i.url),
        credits: picks.map((i) => i.attribution) };
    }
    return b;
  });
  return {
    ...draft, blocks, imageSource: "live",
    meta: { ...draft.meta,
      imageAttributions: images.map((i) => i.attribution),
      imageQuery: query } as PageDraft["meta"],
  };
}

/** Same for a generated form draft's header image. */
export async function enrichFormDraftImage(
  draft: FormDraft, opts: ImageSearchOptions = {},
): Promise<FormDraft & { imageSource: "live" | "curated" }> {
  const [img] = await searchLiveImages(draft.imageQuery, { count: 1, ...opts });
  if (!img) return { ...draft, imageSource: "curated" };
  return {
    ...draft, imageSource: "live",
    theme: { ...draft.theme, image: img.url, imageCredit: img.attribution },
  };
}
