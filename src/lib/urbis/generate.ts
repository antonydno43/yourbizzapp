/**
 * Urbis generation engine — prompt -> page/form/module/workflow drafts.
 * Deterministic own engine (zero external AI calls): the prompt is
 * analysed for industry, variant, goal, tone, location, audience and
 * named services/prices, then composed from the knowledge base with a
 * seeded PRNG. Each generation varies by seed (explicit seed =
 * reproducible; default = fresh nonce + rotation counter) — layout
 * archetype, theme shade, font pairing, copy and section variants
 * rotate while brief specifics (section order, menu, buttons,
 * palette family) are preserved. Repeating a prompt must not return
 * an identical, hardcoded-looking site.
 */
import {
  INDUSTRIES, FORM_PURPOSES, CITIES, getIndustry, detectIndustryKey, detectVariant,
  industryKeywords, inferDietary,
  unsplash, type GoalKey, type ToneKey, type IndustryKB, type FormFieldDef,
  type DietaryTag,
} from "./knowledge.ts";
export type { DietaryTag };
import { headlineCoherence, copyGibberish } from "./validate-site.ts";
import {
  extractBriefSpec, stripBracketPlaceholders, FLOW_RANK,
  type BriefSpec, type BriefFlowKey,
} from "./brief-spec.ts";
export type { BriefSpec };
export type { GoalKey, ToneKey };
import {
  ARCHETYPES, TONE_HERO_POOLS, TONE_THEME_POOLS, FONT_PAIRINGS,
  TONE_FONT_MOODS, extraCopy, GOAL_CTA_BANK, SECTION_HEADING_BANK,
  CTA_HEADING_BANK, EYEBROW_BANK, FORM_HEADING_BANK,
  stratifiedIndex, stratifiedPick, INDUSTRY_THEME_EXTRAS,
  INDUSTRY_FONT_EXTRAS, type Archetype,
} from "./variety.ts";
export { ARCHETYPES, FONT_PAIRINGS } from "./variety.ts";

export interface PageBlock { id: string; type: string; [k: string]: unknown }
let seq = 0;
export const blockId = () => `b${Date.now().toString(36)}${(seq++).toString(36)}`;
export const BLOCK_TYPES = ["hero","about","services","pricing","gallery","testimonials","faq","contact","form","products","cta","whatsapp","footer"] as const;
/**
 * Functional integration block types, emitted with these exact type
 * strings when a brief requests the flow (see brief-spec flows).
 * Legacy names map onto them — testimonials -> reviews, whatsapp ->
 * whatsapp-cta, contact -> location, form(purpose) -> enquiry /
 * newsletter, services(menu) -> live-menu — and gallery already had
 * the exact name, so it is reused as-is. Kept separate from
 * BLOCK_TYPES (the page-builder's add-section list) until the
 * renderer/builder know the new types.
 */
export const FUNCTIONAL_BLOCK_TYPES = [
  "live-menu", "order", "reservation", "enquiry", "catering",
  "support", "reviews-submit", "newsletter", "whatsapp-cta",
  "location", "gallery", "reviews",
] as const;
export const BLOCK_TYPE_ALIASES: Record<string, string> = {
  testimonials: "reviews", whatsapp: "whatsapp-cta",
  contact: "location", services: "live-menu",
};
export const PAGE_THEMES = {
  cream: { label:"Cream & green", bg:"#FAF6EC", surface:"#FFFDF7", text:"#1B1C19", muted:"#6B675C", primary:"#14532D", accent:"#FFD964" },
  dark: { label:"Dark premium", bg:"#101613", surface:"#1A211D", text:"#F4F1E8", muted:"#A8B0A6", primary:"#FFD964", accent:"#14532D" },
  minimal: { label:"Minimal white", bg:"#FFFFFF", surface:"#F7F7F5", text:"#161616", muted:"#666666", primary:"#161616", accent:"#E8E4D8" },
  sunshine: { label:"Sunshine", bg:"#FFF7D6", surface:"#FFFFFF", text:"#26220F", muted:"#7A6F45", primary:"#14532D", accent:"#FFC93C" },
  rose: { label:"Rose blush", bg:"#FFF5F6", surface:"#FFFFFF", text:"#33161D", muted:"#8A5A64", primary:"#BE185D", accent:"#FDE68A" },
  ocean: { label:"Ocean blue", bg:"#EFF6FB", surface:"#FFFFFF", text:"#0C2436", muted:"#54707F", primary:"#0369A1", accent:"#BAE6FD" },
  royal: { label:"Royal indigo", bg:"#F3F1FA", surface:"#FFFFFF", text:"#1E1B3A", muted:"#625C85", primary:"#4338CA", accent:"#F59E0B" },
  terracotta: { label:"Terracotta warmth", bg:"#FBF3EC", surface:"#FFFDF9", text:"#332015", muted:"#8A6A55", primary:"#C2410C", accent:"#FDE68A" },
  lavender: { label:"Soft lavender", bg:"#F6F3FC", surface:"#FFFFFF", text:"#2A2140", muted:"#6F6390", primary:"#7C3AED", accent:"#DDD6FE" },
  slate: { label:"Slate & steel", bg:"#F1F5F9", surface:"#FFFFFF", text:"#0F172A", muted:"#64748B", primary:"#0F766E", accent:"#99F6E4" },
  forest: { label:"Forest green", bg:"#F2F7F0", surface:"#FFFFFF", text:"#14261A", muted:"#5C7263", primary:"#166534", accent:"#DCFCE7" },
  burgundy: { label:"Burgundy", bg:"#FBF2F4", surface:"#FFFFFF", text:"#2E1218", muted:"#8A5A64", primary:"#881337", accent:"#FCE7F3" },
  navy: { label:"Deep navy", bg:"#EEF2F9", surface:"#FFFFFF", text:"#101C33", muted:"#5B6B87", primary:"#1E3A8A", accent:"#DBEAFE" },
  teal: { label:"Teal lagoon", bg:"#ECF8F7", surface:"#FFFFFF", text:"#0B2B2A", muted:"#4E7371", primary:"#115E59", accent:"#CCFBF1" },
  amber: { label:"Amber glow", bg:"#FFF8E6", surface:"#FFFFFF", text:"#2B2103", muted:"#7A6A35", primary:"#B45309", accent:"#FEF3C7" },
  mint: { label:"Fresh mint", bg:"#EFFBF3", surface:"#FFFFFF", text:"#123324", muted:"#55755F", primary:"#15803D", accent:"#BBF7D0" },
  peach: { label:"Soft peach", bg:"#FFF4EC", surface:"#FFFDF9", text:"#331E12", muted:"#8A6A55", primary:"#9A3412", accent:"#FFEDD5" },
  sky: { label:"Sky blue", bg:"#EFF8FF", surface:"#FFFFFF", text:"#0C2D48", muted:"#52748C", primary:"#0284C7", accent:"#E0F2FE" },
  plum: { label:"Plum", bg:"#F8F0FA", surface:"#FFFFFF", text:"#2A1233", muted:"#72557F", primary:"#86198F", accent:"#FAE8FF" },
  charcoal: { label:"Charcoal & gold", bg:"#17181C", surface:"#22242B", text:"#F2F2F0", muted:"#A6A8B0", primary:"#FACC15", accent:"#1C1917" },
  sand: { label:"Warm sand", bg:"#F7F1E5", surface:"#FFFDF8", text:"#2E2A20", muted:"#7D7461", primary:"#57534E", accent:"#E7E5E4" },
  coral: { label:"Coral pop", bg:"#FFF1EE", surface:"#FFFFFF", text:"#331612", muted:"#8C5F57", primary:"#EA580C", accent:"#FFF7ED" },
  matcha: { label:"Matcha", bg:"#F4F7E8", surface:"#FFFFFF", text:"#232B12", muted:"#66704C", primary:"#4D7C0F", accent:"#ECFCCB" },
  ink: { label:"Ink & sky", bg:"#0B1220", surface:"#141D30", text:"#EDF2F7", muted:"#9FB0C3", primary:"#38BDF8", accent:"#082F49" },
} as const;
export type PageTheme = keyof typeof PAGE_THEMES;

/* ---- pages.theme DB constraint safety ----
 * Generation emits all 24 themes above, but the live DB check
 * constraint may allow only the original 4 (20261218180000) or 10
 * (20261219140000 widening) if ram has not applied the widening —
 * a guided build then died with pages_theme_check (Dec 21 live bug).
 * Writes try the real theme first; on a constraint error they retry
 * with dbSafePageTheme() (nearest original-4) while the real theme
 * key + full colour tokens ride in design/draft_design jsonb, so
 * the rendered look is identical either way. Migration
 * 20261221200000 widens the constraint to all 24 for good. */
export const DB_SAFE_PAGE_THEMES = ["cream", "dark", "minimal", "sunshine"] as const;
const DB_SAFE_FALLBACK: Record<PageTheme, (typeof DB_SAFE_PAGE_THEMES)[number]> = {
  cream: "cream", dark: "dark", minimal: "minimal", sunshine: "sunshine",
  rose: "cream", ocean: "minimal", royal: "minimal", terracotta: "cream",
  lavender: "minimal", slate: "minimal", forest: "cream", burgundy: "cream",
  navy: "minimal", teal: "minimal", amber: "sunshine", mint: "cream",
  peach: "cream", sky: "minimal", plum: "minimal", charcoal: "dark",
  sand: "cream", coral: "cream", matcha: "cream", ink: "dark",
};
export function isPageTheme(v: unknown): v is PageTheme {
  return typeof v === "string" && v in PAGE_THEMES;
}
/** Nearest theme the ORIGINAL pages_theme_check accepts. */
export function dbSafePageTheme(theme: unknown): string {
  return isPageTheme(theme) ? DB_SAFE_FALLBACK[theme] : "cream";
}
export function isPageThemeConstraintError(message: string): boolean {
  return /pages_theme_check/i.test(message);
}
/**
 * Design jsonb carrying the real theme identity + colour tokens, so
 * a page stored under a DB-safe fallback theme still renders (and
 * re-opens in the editor) with its true colours. Existing design
 * values (shade variants, fonts, radius…) always win.
 */
export function pageThemeDesign(
  theme: unknown, design?: Record<string, unknown> | null,
): Record<string, unknown> {
  const key: PageTheme = isPageTheme(theme) ? theme : "cream";
  const t = PAGE_THEMES[key];
  return {
    themeKey: key,
    bg: t.bg, surface: t.surface, text: t.text, muted: t.muted,
    brand: t.primary, accent: t.accent,
    button: t.primary, buttonText: t.accent,
    ...(design ?? {}),
    // themeKey must describe THIS theme even if a stale design rode in.
    ...(design && isPageTheme(design.themeKey) && design.themeKey !== key
      ? { themeKey: key } : {}),
  };
}
/** True theme for a stored row: design.themeKey beats the column. */
export function effectivePageTheme(
  rowTheme: unknown, design?: Record<string, unknown> | null,
): PageTheme {
  if (design && isPageTheme(design.themeKey)) return design.themeKey;
  return isPageTheme(rowTheme) ? rowTheme : "cream";
}
/**
 * Write attempts for a pages row carrying theme (+ design /
 * draft_design when present): real theme first, then — only needed
 * if the DB constraint rejects it — DB-safe theme with tokens in
 * design jsonb. Callers retry the next attempt ONLY on a
 * pages_theme_check error, so post-migration writes stay exact.
 */
export function pageThemeWriteAttempts<T extends Record<string, unknown>>(row: T): T[] {
  if (!("theme" in row) || !isPageTheme(row.theme)) return [row];
  const safe = dbSafePageTheme(row.theme);
  if (safe === row.theme) return [row];
  const fallback: Record<string, unknown> = { ...row, theme: safe };
  for (const k of ["design", "draft_design"] as const)
    if (k in row)
      fallback[k] = pageThemeDesign(row.theme,
        (row[k] as Record<string, unknown> | null) ?? null);
  return [row, fallback as T];
}
const THEME_BLURB: Record<string, string> = {
  cream:"warm & friendly", dark:"dark & premium", minimal:"clean & minimal", sunshine:"bright & cheerful",
  rose:"soft blush pink", ocean:"calm blue", royal:"indigo & gold", terracotta:"earthy orange",
  lavender:"soft purple", slate:"modern grey-teal",
  forest:"deep green", burgundy:"rich wine", navy:"deep blue", teal:"teal lagoon",
  amber:"warm amber", mint:"fresh mint", peach:"soft peach", sky:"bright sky blue",
  plum:"rich plum", charcoal:"charcoal & gold", sand:"warm sand", coral:"coral pop",
  matcha:"matcha green", ink:"dark ink blue",
};

/* ---------------- prompt analysis ---------------- */
export interface PromptService { name: string; price: number }
export interface PromptAnalysis {
  industry: string; variant: string | null; goal: GoalKey | null;
  tone: ToneKey; location: string | null; audience: string | null;
  services: PromptService[]; businessNameHint: string | null;
  style: PageTheme | null; seed: number;
  /** The business subject in the user's own words ("pet grooming van"),
   *  even when it matches no known industry. */
  subject: string | null;
  knownIndustry: boolean;
  /** Live-image search query derived from subject+variant+tone. */
  imageQuery: string;
}
function hashSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
function mulberry32(seed: number) {
  let a = seed;
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const GOAL_PATTERNS: [GoalKey, RegExp][] = [
  ["calls", /\b(get|more|receive|drive|increase)\b[^.]{0,24}\b(calls?|whatsapp)\b|\bcall us\b|\bphone enquir/i],
  ["booking", /\b(bookings?|appointments?|reservations?|reserve a table|book a (slot|chair|table|visit|trial|demo|session)|site visits?|free trial|demo class)\b/i],
  ["sales", /\b(sell online|online store|e-?commerce|take orders|order online|show (pricing|prices|menu|products)|view prices|shopping)\b/i],
  ["leads", /\b(leads?|enquir(?:y|ies)|sign ?ups?|demo requests?|get customers|admissions?|quote requests?)\b/i],
  ["visit", /\b(walk-?ins?|visit us|footfall|directions|find us|store visits?)\b/i],
];
const TONE_PATTERNS: [ToneKey, RegExp][] = [
  ["premium", /\b(premium|luxury|luxurious|high-?end|upscale|elegant|5-?star|exclusive)\b/i],
  ["budget", /\b(budget|affordable|cheap|low[- ]price|value for money|economical|pocket[- ]friendly)\b/i],
  ["bold", /\b(bold|vibrant|eye-?catching|striking|energetic)\b/i],
  ["traditional", /\b(traditional|heritage|old-?school|classic look)\b/i],
  ["modern", /\b(modern|contemporary|sleek|futuristic|techy)\b/i],
  ["friendly", /\b(friendly|warm|welcoming|cosy|cozy|family feel)\b/i],
];
const STYLE_WORDS: [PageTheme, RegExp][] = [
  ["dark", /\bdark (theme|look|mode)\b/i], ["minimal", /\bminimal(ist)? (theme|look|white)\b/i],
  ["cream", /\bcream\b/i], ["sunshine", /\bsunshine|bright yellow\b/i],
  ["rose", /\brose|blush|pink theme\b/i], ["ocean", /\bocean|blue theme\b/i],
  ["royal", /\broyal|indigo\b/i], ["terracotta", /\bterracotta|earthy orange\b/i],
  ["lavender", /\blavender|purple theme\b/i], ["slate", /\bslate|grey theme|gray theme\b/i],
];
const AUDIENCE_PATTERNS: [string, RegExp][] = [
  ["pregnant women", /\b(pregnant|prenatal|expecting mothers?)\b/i],
  ["hostel students", /\bhostel students?\b/i],
  ["pet owners", /\b(pet owners?|dog owners?|cat owners?)\b/i],
  ["women", /\bfor (women|ladies|girls)\b|\bwomen'?s\b|\bladies\b/i],
  ["men", /\bfor men\b|\bmen'?s\b/i],
  ["children", /\bfor (kids|children)\b|\bkids\b/i],
  ["students", /\bfor students\b|\bstudents\b/i],
  ["families", /\bfor families\b|\bfamily[- ]friendly\b/i],
  ["senior citizens", /\b(senior citizens|elderly|seniors)\b/i],
  ["startups", /\bfor startups\b|\bstartups\b/i],
  ["small businesses", /\bfor (small )?businesses\b|\bsmes?\b/i],
  ["brides", /\bfor brides\b|\bbridal\b/i],
  ["working professionals", /\bworking professionals\b|\bprofessionals\b/i],
  ["parents", /\bfor parents\b|\bparents\b/i],
  ["travellers", /\bfor (tourists|travellers|travelers)\b|\btourists\b/i],
  ["homeowners", /\bfor homeowners\b|\bhomeowners\b/i],
  ["collectors", /\b(collectors?|enthusiasts?)\b/i],
];
const DEFAULT_AUDIENCE: Record<string, string> = {
  salon:"our clients", clinic:"patients", cafe:"coffee lovers", restaurant:"food lovers",
  gym:"members", coaching:"students", school:"children", agency:"growing brands",
  software:"small businesses", trader:"smart shoppers", grocery:"families",
  realestate:"home buyers", wedding:"couples", photography:"families and brands",
  repair:"homeowners", automobile:"car owners", hotel:"travellers", jewellery:"families",
  boutique:"shoppers", construction:"homeowners", finance:"business owners", generic:"customers",
};

function detectLocation(prompt: string): string | null {
  const sorted = [...CITIES].sort((a, b) => b.length - a.length);
  for (const c of sorted) {
    if (new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(prompt))
      return c === "Bangalore" ? "Bengaluru" : c === "Gurgaon" ? "Gurugram" : c;
  }
  const m = prompt.match(/\b(?:in|at|near)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b/);
  if (m && !/^(January|February|March|April|May|June|July|August|September|October|November|December|The|My|Our|India)$/.test(m[1]))
    return m[1];
  return null;
}
const SERVICE_STOP = /^(and|with|services?|service|offerings?|menu|treatments?|prices?|pricing|for|the|a|an|our|my|include|including|like|rs|inr|only|just|at|starting|from)$/i;
function cleanServiceName(raw: string): string {
  const words = raw.replace(/[₹]/g, " ").split(/\s+/).filter(Boolean);
  while (words.length && SERVICE_STOP.test(words[0])) words.shift();
  while (words.length && SERVICE_STOP.test(words[words.length - 1])) words.pop();
  const name = words.slice(-4).join(" ").trim();
  if (name.length < 3 || /\b(create|page|website|form|business|salon|clinic|gym|restaurant|shop|store|website)\b/i.test(name) && words.length <= 2) return "";
  return name.replace(/\b\w/g, (c) => c.toUpperCase());
}
/** Services + prices named in the prompt: "haircut 300, facial ₹999", lists, bare prices. */
export function parsePromptServices(prompt: string, ind: IndustryKB): PromptService[] {
  const out: PromptService[] = [];
  const seen = new Set<string>();
  const add = (name: string, price: number) => {
    const key = name.toLowerCase();
    if (name && !seen.has(key)) { seen.add(key); out.push({ name, price }); }
  };
  // name-price pairs, comma/and separated or running text
  for (const m of prompt.matchAll(/([A-Za-z][A-Za-z&'/-]*(?:\s+[A-Za-z][A-Za-z&'/-]*){0,3})\s*(?:for|at|@|[-–—:=])?\s*(?:₹|rs\.?|inr)\s*([\d,]{2,7})\b|([A-Za-z][A-Za-z&'/-]*(?:\s+[A-Za-z][A-Za-z&'/-]*){0,3})\s*[-–—:=]\s*([\d,]{2,7})\b|([A-Za-z][A-Za-z&'/-]*(?:\s+[A-Za-z][A-Za-z&'/-]*){0,2})\s+([\d,]{2,6})\b(?=\s*(?:,|;|and\b|$|\.))/gi)) {
    const name = cleanServiceName(m[1] ?? m[3] ?? m[5] ?? "");
    const price = parseInt((m[2] ?? m[4] ?? m[6] ?? "").replace(/,/g, ""), 10);
    if (name && price >= 10 && price <= 10000000) add(name, price);
  }
  // "services include X, Y and Z" (no prices) -> catalogue price if known
  const list = prompt.match(/\b(?:services?|offerings?|treatments?|menu)\s*(?:include|includes|:|-)\s*([^.;]+)/i);
  if (list) {
    for (const part of list[1].split(/,|\band\b/i)) {
      const name = cleanServiceName(part.replace(/[\d₹,]+/g, " "));
      if (!name || name.split(" ").length > 4) continue;
      const cat = ind.services.find((s) => s.name.toLowerCase().includes(name.toLowerCase()) || name.toLowerCase().includes(s.name.toLowerCase().split(" ")[0]));
      add(cat?.name ?? name, cat?.price ?? 0);
    }
  }
  // bare ₹ prices with no names -> assign to catalogue in order (legacy behaviour)
  if (!out.length) {
    const prices = [...prompt.matchAll(/(?:₹|rs\.?)\s*([\d,]+)/gi)].map((m) => +m[1].replace(/,/g, ""));
    prices.slice(0, ind.services.length).forEach((price, i) => add(ind.services[i].name, price));
  }
  return out;
}
function detectNameHint(prompt: string): string | null {
  const quoted = prompt.match(/["“]([^"”]{2,60})["”]/);
  if (quoted) return quoted[1].trim();
  const named = prompt.match(/\b(?:named|called)\s+([A-Z][\w&'.]*(?:\s+[A-Z][\w&'.]*){0,3})/);
  if (named) return named[1].trim();
  const forName = prompt.match(/\bfor\s+([A-Z][\w&'.]+(?:\s+[A-Z][\w&'.]+){1,3})\b/);
  if (forName && !CITIES.some((c) => forName[1].includes(c))) return forName[1].trim();
  return null;
}

const SUBJECT_STRIP = /\b(create|make|build|generate|design|launch|start|prepare|draft|new|a|an|the|my|our|please|website|webpage|web page|landing page|homepage|microsite|portal|online store|page|site|form|questionnaire|survey|business|company|premium|luxury|budget|affordable|modern|traditional|friendly|bold|best|top|good|light|dark|bright|minimal|minimalist|elegant|theme|themes|mode|look|style|colour|colours|color|colors|palette|font|fonts|layout|and|with)\b/gi;
/**
 * The business subject in the user's own words. "create website for a
 * pet grooming van" -> "pet grooming van"; "tiffin subscription for
 * hostel students" -> "tiffin subscription". This is what lets Urbis
 * compose for businesses outside the knowledge base instead of
 * falling back to generic filler.
 */
export function extractSubject(prompt: string, businessName = ""): string | null {
  let s = " " + prompt.toLowerCase() + " ";
  // Goal clauses and location tails are not the subject.
  s = s.replace(/\b(to get|to receive|for getting|so that|that gets?)\b[^.;]*/g, " ");
  s = s.replace(/\bwith (services|prices|pricing|booking|enquiry|online booking)\b[^.;]*/g, " ");
  const cityAlt = CITIES.map((c) => c.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  s = s.replace(new RegExp(`\\b(in|at|near)\\s+(${cityAlt})\\b`, "gi"), " ");
  // Prefer the segment after "for" ("website for X", "page for my X").
  const forMatch = s.match(/\bfor\s+(?:my\s+|our\s+|a\s+|an\s+|the\s+)?([^.;,]+)/);
  let seg = forMatch ? forMatch[1] : s;
  // Audience tail: "tiffin subscription for hostel students" (second for)
  seg = seg.replace(/\bfor\s+.*$/, " ");
  // Feature/style tail is never the subject: "photography studio with
  // light and dark theme" is a photography studio — treating the theme
  // clause as the subject produced "Your neighbourhood with light and
  // dark theme experts". Same for "salon with online booking".
  seg = seg.replace(/\bwith\b.*$/, " ");
  seg = seg.replace(/\b(booking|appointment|enquiry|inquiry|registration|admission|order|orders)\s*$/, " ");
  seg = seg.replace(/\b(in|at|near)\s+[a-z]+(?:\s+[a-z]+)?$/, " ");
  seg = seg.replace(SUBJECT_STRIP, " ").replace(/[^a-z\s-]/g, " ").replace(/\s+/g, " ").trim();
  // Drop the business name itself ("website for Sri Salon" -> salon).
  if (businessName) {
    const nameWords = new Set(businessName.toLowerCase().split(/\s+/));
    seg = seg.split(" ").filter((w) => !nameWords.has(w)).join(" ").trim();
  }
  const words = seg.split(" ").filter((w) => w.length > 1);
  if (!words.length) return null;
  // Keep the meaningful tail (subject nouns sit at the end).
  return words.slice(-5).join(" ");
}

/** Image search query from analysis: subject first, then variant/tone. */
export function buildImageQuery(a: Omit<PromptAnalysis, "imageQuery">): string {
  const parts: string[] = [];
  if (a.subject) parts.push(a.subject);
  else if (a.variant) parts.push(a.variant.replace(/-/g, " "));
  if (a.knownIndustry && a.subject && !a.subject.includes(a.industry)) parts.push(a.industry);
  if (a.tone === "premium") parts.push("premium interior");
  else if (a.tone === "friendly" || a.tone === "traditional") parts.push("warm welcoming");
  else if (a.goal === "booking") parts.push("interior");
  return [...new Set(parts.join(" ").split(/\s+/))].join(" ").slice(0, 80) || "small business interior";
}

export function analyzePrompt(prompt: string, businessName = ""): PromptAnalysis {
  const spec = extractBriefSpec(prompt);
  const industry = spec.industry;
  const ind = getIndustry(industry);
  const goal = GOAL_PATTERNS.find(([, re]) => re.test(prompt))?.[0] ?? null;
  const tone = (spec.tone as ToneKey | null) ??
    TONE_PATTERNS.find(([, re]) => re.test(prompt))?.[0] ?? "neutral";
  const style = STYLE_WORDS.find(([, re]) => re.test(prompt))?.[0] ??
    (spec.palette.some((c) => c.name === "cream") ? "cream" as PageTheme : null);
  const nameSlot = spec.placeholders.some((x) => /name|shop|business/i.test(x));
  const citySlot = spec.placeholders.some((x) => /city|location|town/i.test(x));
  const base = {
    industry, variant: detectVariant(ind, prompt), goal, tone,
    // Bracket slots are never literal values: [City] means "ask",
    // not a place called City.
    location: spec.city ?? (citySlot ? null : detectLocation(prompt)),
    audience: AUDIENCE_PATTERNS.find(([, re]) => re.test(prompt))?.[0] ?? null,
    services: parsePromptServices(prompt, ind),
    businessNameHint: spec.businessName ?? (nameSlot ? null : detectNameHint(prompt)),
    style,
    seed: hashSeed(`${prompt.trim().toLowerCase()}|${businessName.trim().toLowerCase()}`),
    subject: spec.explicit && spec.businessType
      ? spec.businessType : extractSubject(prompt, businessName),
    knownIndustry: industry !== "generic",
  };
  return { ...base, imageQuery: buildImageQuery(base) };
}
export function detectIndustry(prompt: string): string { return detectIndustryKey(prompt); }
export const INDUSTRY_KEYS = INDUSTRIES.map((i) => i.key);


/* ---------------- unknown / subject-specific composition ---------------- */
/**
 * When the business is outside the knowledge base ("pet grooming van",
 * "vintage watch repair"), Urbis composes from the prompt's own words:
 * subject-derived services, headlines, FAQs and questions — never the
 * generic "Basic service ₹999" filler. Known industries with a specific
 * subject ("drone photography for weddings") blend subject copy over
 * the industry catalogue.
 */
const titleCase = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());
function derivedServices(subject: string, a: PromptAnalysis, rng: () => number) {
  const S = titleCase(subject);
  const base = a.tone === "premium" ? 1999 : a.tone === "budget" ? 299 : 799;
  const price = (mult: number) => Math.round(base * mult / 100) * 100 - 1;
  const aud = a.audience ?? "customers";
  const mk = (name: string, mult: number, desc: string) =>
    ({ name, price: price(mult), desc, features: [desc, "Transparent pricing, no hidden charges"] });
  if (/subscription|monthly|tiffin|meal plan|dabba/.test(subject)) return [
    mk(`${S} — trial pack`, 0.6, `Try ${subject} for a few days before committing, made fresh for ${aud}.`),
    mk(`${S} — weekly plan`, 1.8, `A week of ${subject}, pause or skip any day on WhatsApp.`),
    mk(`${S} — monthly plan`, 6, `Best value monthly ${subject} with priority slots and free delivery where applicable.`),
    mk("Custom plan", 0, `Tell us your schedule and preferences; we build the ${subject} plan around you.`),
  ].map((s) => s.name.includes("Custom") ? { ...s, price: 0 } : s);
  if (/van|mobile|doorstep|home visit|at home/.test(subject)) return [
    mk(`${S} at your doorstep`, 1, `We come to you — fully equipped ${subject}, no travel, no waiting.`),
    mk(`${S} — complete package`, 1.8, `The full ${subject} experience in one visit, tailored to ${aud}.`),
    mk(`${S} — monthly care plan`, 3.5, `Regular scheduled visits so it is always handled, priority booking included.`),
    mk("First-visit offer", 0.7, `Introductory ${subject} visit at a special first-time price.`),
  ];
  if (/repair|restore|restoration|service|fix/.test(subject)) return [
    mk("Diagnosis & honest estimate", 0.3, `We inspect first and quote clearly before any ${subject} work begins.`),
    mk(`Standard ${subject}`, 1.2, `Careful ${subject} by experienced hands, with warranty on the work.`),
    mk(`Premium ${subject}`, 2.5, `Detailed ${subject} for valuable pieces — documented, photographed, insured handling.`),
    mk("Annual care plan", 2, `Scheduled maintenance so your ${subject.split(" ").slice(-2).join(" ")} stays in perfect shape.`),
  ];
  if (/photograph|photo|video|film|shoot|drone/.test(subject)) return [
    mk(`${S} — half day`, 4, `Half-day ${subject} coverage with edited highlights delivered in 72 hours.`),
    mk(`${S} — full day`, 7, `Full-day ${subject} coverage, two shooters where needed, complete edited gallery.`),
    mk("Edited gallery + album", 2.5, `Hand-edited photos and a premium printed album of your best moments.`),
    mk("Custom coverage", 0, `Tell us the date and venue; we quote ${subject} exactly to your plan.`),
  ].map((s) => s.name.includes("Custom") ? { ...s, price: 0 } : s);
  if (/studio|class|classes|yoga|training|coaching|tuition/.test(subject)) return [
    mk("Trial session", 0, `Experience a real ${subject} session before enrolling — no obligation.`),
    mk(`${S} — monthly membership`, 1.5, `Unlimited scheduled ${subject} sessions with personal attention.`),
    mk(`Private ${subject} session`, 1, `One-to-one ${subject} tailored to your body, level and goals.`),
    mk("Workshop / special batch", 2, `Focused ${subject} workshops for ${aud}, limited seats per batch.`),
  ].map((s) => s.name.includes("Trial") ? { ...s, price: 0 } : s);
  if (/groom|pet|dog|cat/.test(subject)) return [
    mk("Bath & basic groom", 0.8, `Gentle bath, blow-dry, nail trim and ear cleaning for your pet.`),
    mk(`Full ${subject}`, 1.4, `Complete ${subject} — bath, haircut, de-shedding and finishing touches.`),
    mk("Puppy first groom", 0.7, `A calm, positive first grooming experience for young pets.`),
    mk("Monthly care plan", 3, `Regular ${subject} visits on schedule, priority slots for members.`),
  ];
  return [
    mk(`${S} consultation`, 0, `Understand your need first; honest advice and a clear estimate, free.`),
    mk(`Standard ${subject}`, 1, `Our most chosen ${subject} option, done properly by experienced hands.`),
    mk(`Premium ${subject}`, 2, `Priority handling and extras included for ${aud} who want the best.`),
    mk(`${S} monthly plan`, 3.5, `Regular ${subject} on a predictable monthly plan, pause anytime.`),
  ].map((s) => s.name.includes("consultation") ? { ...s, price: 0 } : s);
}
function subjectCopy(subject: string, a: PromptAnalysis) {
  const S = titleCase(subject);
  return {
    headlines: [
      `${S}, done properly at {name}`,
      `{name} — ${subject}{location}`,
      `Looking for ${subject}? Start here`,
      `${S} that {audience} recommend`,
      `Book ${subject} in minutes`,
      `Honest ${subject}, clear prices`,
      `Your neighbourhood ${subject} experts`,
      `${S} without the runaround`,
    ],
    subs: [
      `Specialist ${subject} for {audience}{location} — clear pricing, easy booking, work we stand behind.`,
      `We focus on one thing, ${subject}, and do it well. Enquire in a minute; we respond within working hours.`,
      `Transparent quotes before we begin, updates on WhatsApp, and no hidden charges — ever.`,
      `Built on repeat customers{location}: ${subject} done right the first time.`,
      `Tell us what you need; we will confirm slot, price and next steps before you commit.`,
    ],
    abouts: [
      `{name} specialises in ${subject}. Instead of doing everything, we do this one thing properly — trained hands, honest quotes and follow-up after the job.`,
      `Serving {audience}{location}, {name} grew by word of mouth: fair prices for ${subject}, punctual slots and work that lasts.`,
      `When you choose {name} for ${subject}, you deal with the owner, not a call centre. That accountability shows in every job.`,
    ],
    faqs: [
      [`How do I book ${subject}?`, "Use the enquiry form below or WhatsApp us — we confirm your slot and price before you commit."],
      [`What does ${subject} cost?`, "Prices are listed on this page; your exact quote is confirmed upfront, with no hidden charges later."],
      ["Where do you operate?", "See the contact section for our location and service areas; ask us if your area is covered."],
      ["What payment methods do you accept?", "UPI, cards and cash, with GST invoice on request."],
      [`Why choose {name} for ${subject}?`, "Specialist focus, transparent pricing and repeat customers who recommend us to their neighbours."],
    ] as [string, string][],
  };
}
/** Effective KB: synthetic for unknown, subject-blended for specific. */
function effectiveIndustry(a: PromptAnalysis, rng: () => number): IndustryKB {
  const ind = getIndustry(a.industry);
  const subject = a.subject;
  if (!subject) return ind;
  // Specific = the subject names a niche the industry copy does not
  // already cover ("drone photography", "vintage watch repair").
  // Merely restating the industry ("photography studio", "hair salon")
  // must keep the industry's own headlines/services — subject-template
  // copy there is how cross-industry slot gibberish shipped.
  const vocab = new Set(industryKeywords(a.industry));
  const filler = new Set(["studio", "service", "services", "centre", "center",
    "shop", "store", "company", "business", "expert", "experts", "online",
    "near", "best", "top", "new", "local", "professional", "solutions"]);
  const nicheWords = subject.split(" ").filter((w) =>
    w.length > 2 && !vocab.has(w) && !filler.has(w));
  const specific = (a.knownIndustry && nicheWords.length > 0) ||
    Boolean(a.audience && ["pregnant women", "hostel students", "pet owners", "collectors"].includes(a.audience));
  if (!a.knownIndustry) {
    const copy = subjectCopy(subject, a);
    return {
      ...ind, key: "generic", label: subject,
      variants: [
        { value: "doorstep", label: `At customer location / doorstep` },
        { value: "studio", label: `At our place / studio` },
        { value: "online", label: `Online / remote` },
        { value: "subscription", label: `Subscription / recurring plan` },
      ],
      services: derivedServices(subject, a, rng),
      faqs: copy.faqs, headlines: copy.headlines, subs: copy.subs, abouts: copy.abouts,
      testimonials: [
        { name: "Happy customer", quote: `Booked ${subject} through this page — slot confirmed on WhatsApp, work done exactly as quoted.`, role: "Verified enquiry" },
        { name: "Regular client", quote: `We keep coming back for ${subject}. Fair price, punctual, no upselling.`, role: "Repeat customer" },
        { name: "First-time buyer", quote: `Was unsure at first, but the clear pricing for ${subject} made it easy to try.`, role: "New customer" },
      ],
      themes: Object.keys(PAGE_THEMES), fonts: ["instrument", "geometric", "rounded", "serif", "display", "humanist", "condensed"],
      layouts: ["split", "banner", "center", "left", "minimal", "grid"],
      defaultGoal: a.goal ?? "leads",
    };
  }
  if (specific) {
    const copy = subjectCopy(subject, a);
    const derived = derivedServices(subject, a, rng);
    const seen = new Set(derived.map((s) => s.name.toLowerCase()));
    return {
      ...ind,
      headlines: copy.headlines,
      subs: copy.subs,
      abouts: [...copy.abouts.slice(0, 2), ...ind.abouts],
      faqs: [...copy.faqs.slice(0, 2), ...ind.faqs],
      services: [...derived, ...ind.services.filter((s) => !seen.has(s.name.toLowerCase()))],
    };
  }
  return ind;
}

/* ---------------- guided questions (only missing slots) ---------------- */
export interface GuidedQuestion {
  id: string; question: string;
  options: { value: string; label: string; recommended?: boolean }[];
  /** True when the user may type their own answer (name/city slots). */
  freeText?: boolean;
  inputType?: "text";
}
export interface GuidedAnswers {
  variant?: string; goal?: string; style?: string;
  location?: string; audience?: string; tone?: string;
  businessName?: string;
  /** Explicit generation seed: same seed = same page. Omit for a
   *  fresh variation on every generation. */
  seed?: number | string;
}
export interface GenerationOptions { seed?: number | string }
const GOAL_GENERIC_LABELS: Record<GoalKey, string> = {
  booking: "Request an appointment / booking", sales: "View services and pricing",
  leads: "Send enquiries / get a quote", calls: "Call or WhatsApp us", visit: "Visit us in person",
};
export function guidedQuestions(prompt: string): GuidedQuestion[] {
  const spec = extractBriefSpec(prompt);
  if (spec.explicit) {
    // The brief already answered variant/goal/style (business type,
    // buttons, palette/vibe). Only bracket slots are missing.
    const questions: GuidedQuestion[] = [];
    if (spec.placeholders.some((x) => /name|shop|business/i.test(x)) && !spec.businessName)
      questions.push({ id: "businessName", freeText: true, inputType: "text",
        question: "Your brief left the shop name blank — what should the site call the business?",
        options: [{ value: "workspace", label: "Use my workspace name", recommended: true }] });
    if (spec.placeholders.some((x) => /city|location|town/i.test(x)) && !spec.city)
      questions.push({ id: "location", freeText: true, inputType: "text",
        question: "Your brief left the city blank — which city is the business in?",
        options: [{ value: "", label: "Add the city later — keep copy location-neutral for now", recommended: true }] });
    return questions;
  }
  const a = analyzePrompt(prompt);
  const ind = effectiveIndustry(a, mulberry32(a.seed));
  const questions: GuidedQuestion[] = [];
  if (!a.variant) {
    questions.push({ id: "variant",
      question: a.knownIndustry
        ? `What kind of ${ind.label} is this website for?`
        : `How will customers use your ${a.subject ?? "business"}?`,
      options: ind.variants.map((v, i) => ({ value: v.value, label: v.label, recommended: i === 0 })) });
  }
  if (!a.goal) {
    const order: GoalKey[] = [ind.defaultGoal, "booking", "leads", "sales", "calls", "visit"]
      .filter((g, i, arr) => arr.indexOf(g) === i) as GoalKey[];
    questions.push({ id: "goal", question: "What should visitors primarily do?",
      options: order.slice(0, 4).map((g, i) => ({
        value: g, label: ind.goalLabels[g] ?? GOAL_GENERIC_LABELS[g], recommended: i === 0 })) });
  }
  if (!a.style && a.tone === "neutral") {
    const themes = [...ind.themes, "dark", "minimal", "cream"]
      .filter((t, i, arr) => t in PAGE_THEMES && arr.indexOf(t) === i).slice(0, 4) as PageTheme[];
    questions.push({ id: "style", question: "What look should the page have?",
      options: themes.map((t, i) => ({
        value: t, label: `${PAGE_THEMES[t].label} — ${THEME_BLURB[t]}`, recommended: i === 0 })) });
  }
  return questions;
}

/* ---------------- page composition ---------------- */
export interface WorkspaceContext {
  orgName: string;
  products?: { name: string; price: number }[];
  phone?: string; email?: string; address?: string;
  hasTestimonials?: boolean;
}
export interface PageDesign {
  [k: string]: unknown;
  headingFont?: string; bodyFont?: string;
  bg?: string; text?: string; brand?: string; button?: string; buttonText?: string;
  /** Theme-shade variants rotated per generation (palette family kept). */
  surface?: string; muted?: string; accent?: string;
  radius?: number; brandName?: string;
  /** Composition archetype + traits (variety.ts); buttonStyle/spacing
   *  are already baked into button colours/radius and block padding. */
  archetype?: string; buttonStyle?: string; spacing?: number; voice?: string;
  /** Real theme key when pages.theme holds a DB-safe fallback. */
  themeKey?: string;
}
export interface PageDraft {
  title: string; blocks: PageBlock[]; theme: PageTheme;
  design: PageDesign;
  meta: { industry: string; goal: GoalKey; tone: ToneKey; layout: string; seed: number;
          variant: string | null; location: string | null; theme: PageTheme;
          subject: string | null; knownIndustry: boolean; imageQuery: string;
          seoTitle: string; seoDescription: string; brief?: BriefSpec;
          /** Briefed nav labels, exactly as listed. */
          nav?: string[];
          /** Requested integration flow keys. */
          flows?: BriefFlowKey[];
          analytics?: { enabled: boolean; pageViews: boolean; conversions: boolean };
          /** Composition archetype id/label for this generation. */
          archetype?: string; archetypeLabel?: string; voice?: string;
          /** Honest shortfalls (gallery count, placeholder address…). */
          assumptions?: string[] };
}
const TONE_THEMES: Record<string, PageTheme[]> = {
  premium: ["dark", "royal", "rose"], budget: ["sunshine", "cream", "ocean"],
  bold: ["dark", "terracotta", "sunshine"], traditional: ["cream", "terracotta", "rose"],
  modern: ["minimal", "slate", "ocean"], friendly: ["cream", "sunshine", "rose"],
};
const GOAL_CTA_GENERIC: Record<GoalKey, string[]> = {
  booking: ["Book now", "Reserve your slot"], sales: ["See prices & order", "Shop now"],
  leads: ["Get a free quote", "Send an enquiry"], calls: ["Call / WhatsApp us"],
  visit: ["Plan your visit", "Get directions"],
};
const SECTION_HEADINGS: Record<string, string[]> = {
  services: ["What we offer", "Our services", "Services & prices", "Everything under one roof"],
  pricing: ["Transparent pricing", "Pricing", "Plans & prices", "Honest prices, no surprises"],
  gallery: ["A look inside", "Gallery", "Recent work", "See it for yourself"],
  testimonials: ["What customers say", "Loved by our customers", "Real reviews", "Word of mouth"],
  faq: ["Common questions", "FAQs", "Good to know", "Questions, answered"],
  products: ["Popular picks", "Our products", "Best sellers", "Shop favourites"],
  contact: ["Visit us", "Contact & timings", "Find us here", "Get in touch"],
};

function normalizeGoal(g?: string): GoalKey | null {
  const map: Record<string, GoalKey> = {
    booking: "booking", appointment: "booking", book: "booking",
    sales: "sales", pricing: "sales", sell: "sales",
    leads: "leads", lead: "leads", enquiry: "leads",
    calls: "calls", call: "calls", visit: "visit",
  };
  return g ? map[g.toLowerCase()] ?? null : null;
}
function fill(template: string, ctx: { name: string; location: string | null; audience: string; variant: string }) {
  return template
    .replaceAll("{name}", ctx.name)
    .replaceAll("{location}", ctx.location ? ` in ${ctx.location}` : "")
    .replaceAll("{audience}", ctx.audience)
    .replaceAll("{variant}", ctx.variant)
    .replace(/\s+/g, " ").replace(/\s+([,.])/g, "$1").trim();
}

/* Generation variation: an explicit seed reproduces a page exactly;
 * the default is a fresh nonce plus a rotation counter, so repeating
 * the same prompt rotates layout archetype / radius / copy instead of
 * returning an identical site. The counter (not just randomness)
 * guarantees consecutive generations actually differ. */
let generationCounter = 0;
/**
 * Fresh seed for a new generation (site-plan path): time + nonce
 * entropy in the high digits, with the generation counter encoded
 * in the variantIndex slot (seed % 997). Consecutive calls therefore
 * step the stratified design dimensions by one — guaranteeing the
 * next site differs in layout/theme/copy — while the stored seed
 * still reproduces that exact site at build time.
 */
export function freshGenerationSeed(): number {
  const counter = generationCounter++;
  const entropy = (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
  return ((entropy % 4000000) * 997 + (counter % 997)) >>> 0;
}
function resolveSeed(explicit: number | string | undefined, promptSeed: number):
  { seed: number; variantIndex: number } {
  if (explicit !== undefined && explicit !== null && explicit !== "") {
    const seed = typeof explicit === "number"
      ? explicit >>> 0 : hashSeed(String(explicit));
    return { seed: (seed ^ promptSeed) >>> 0, variantIndex: seed % 997 };
  }
  const variantIndex = generationCounter++;
  const nonce = (Date.now() ^ Math.floor(Math.random() * 0xffffffff) ^
    Math.imul(variantIndex + 1, 0x9e3779b1)) >>> 0;
  return { seed: (nonce ^ promptSeed) >>> 0, variantIndex };
}
/** Lighten (amt>0) or darken (amt<0) a #rrggbb colour by a fraction. */
function shadeHex(hex: string, amt: number): string {
  const m = hex.match(/^#([0-9a-f]{6})$/i);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const ch = (v: number) => Math.max(0, Math.min(255,
    Math.round(amt >= 0 ? v + (255 - v) * amt : v * (1 + amt))));
  const [r, g, b] = [ch(n >> 16 & 255), ch(n >> 8 & 255), ch(n & 255)];
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`.toUpperCase();
}

function buildPage(prompt: string, businessName: string,
  answers: GuidedAnswers, ctx?: WorkspaceContext,
  options: GenerationOptions = {}): PageDraft {
  const a = analyzePrompt(prompt, businessName);
  const spec = extractBriefSpec(prompt);
  const ind = effectiveIndustry(a, mulberry32(a.seed));
  // Brief name wins; the workspace/org name is only the fallback for
  // a [Shop Name] slot or a brief that never names the business.
  // A placeholder passed as the name ("[Shop Name]") resolves to
  // nothing and falls through to the workspace name.
  const title = [spec.businessName,
    answers.businessName && answers.businessName !== "workspace"
      ? answers.businessName : null,
    businessName, a.businessNameHint, ctx?.orgName]
    .map((candidate) => stripBracketPlaceholders((candidate ?? "").trim()))
    .find(Boolean) || "My Business";
  const variant = answers.variant && ind.variants.some((v) => v.value === answers.variant)
    ? answers.variant : a.variant;
  const variantLabel = ind.variants.find((v) => v.value === variant)?.label ?? null;
  const goal = normalizeGoal(answers.goal) ?? a.goal ?? ind.defaultGoal;
  const tone = (answers.tone && answers.tone in TONE_THEMES ? answers.tone : a.tone) as ToneKey;
  const location = answers.location?.trim() || a.location;
  const audience = answers.audience?.trim() || a.audience || DEFAULT_AUDIENCE[a.industry] || "customers";
  const { seed: generationSeed, variantIndex } =
    resolveSeed(options.seed ?? answers.seed, a.seed);
  const rng = mulberry32(hashSeed(
    `${generationSeed}|${variant ?? ""}|${goal}|${tone}|${answers.style ?? ""}`));
  const rotate = <T,>(arr: readonly T[], n: number): T[] => {
    if (!arr.length) return [];
    const start = Math.floor(rng() * arr.length);
    return Array.from({ length: Math.min(n, arr.length) }, (_, i) => arr[(start + i) % arr.length]);
  };
  /** Rotation anchored on the variant index: consecutive generations
   *  step through copy/image/testimonial variants in order. */
  const rotateFrom = <T,>(arr: readonly T[], n: number, start: number): T[] => {
    if (!arr.length) return [];
    const s = ((start % arr.length) + arr.length) % arr.length;
    return Array.from({ length: Math.min(n, arr.length) },
      (_, i) => arr[(s + i) % arr.length]);
  };
  const pickRotated = <T,>(arr: readonly T[], offset = 0): T =>
    arr[(((variantIndex + offset) % arr.length) + arr.length) % arr.length];

  // Variation rotates within the brief's constraints: an explicit
  // style/palette/font from the brief is preserved exactly,
  // everything the brief left open is stratified-sampled from the
  // expanded pools in variety.ts. Stratified = index steps by a
  // coprime stride per generation, so consecutive generations of
  // the same prompt are guaranteed different layout/theme/copy
  // (the old correlated rotation cycled with period 2-3, which is
  // why repeats looked hardcoded). The prompt offset means
  // different prompts start at different points in each pool.
  const promptOffset = a.seed % 997;
  const archetype: Archetype = stratifiedPick(
    ARCHETYPES, variantIndex, promptOffset, 1);
  const toneThemes = (TONE_THEME_POOLS[tone] ?? []) as PageTheme[];
  const themePool = [...new Set(tone !== "neutral"
    ? [...(ind.themes as PageTheme[]).filter((t) => toneThemes.includes(t)),
       ...toneThemes]
    : [...(ind.themes as PageTheme[]),
       ...((INDUSTRY_THEME_EXTRAS[a.industry] ?? []) as PageTheme[])],
  )].filter((t) => t in PAGE_THEMES);
  const theme: PageTheme =
    answers.style && answers.style in PAGE_THEMES ? (answers.style as PageTheme)
    : a.style ?? stratifiedPick(themePool, variantIndex, promptOffset + 11, 7);
  const fontMoods = TONE_FONT_MOODS[tone] ?? TONE_FONT_MOODS.neutral;
  const headingPool = [...ind.fonts,
    ...(INDUSTRY_FONT_EXTRAS[a.industry] ?? [])];
  const pairingPool = FONT_PAIRINGS.filter((f) => tone !== "neutral"
    ? fontMoods.includes(f.mood)
    : headingPool.includes(f.heading));
  const pairing = stratifiedPick(
    pairingPool.length ? pairingPool : FONT_PAIRINGS,
    variantIndex, promptOffset + 23, 5);
  const headingFont = spec.fonts.heading ?? pairing.heading;
  const bodyFont = spec.fonts.body ?? pairing.body;
  const heroPool = TONE_HERO_POOLS[tone] ?? TONE_HERO_POOLS.neutral;
  const industrySalt = [...a.industry].reduce(
    (n, c) => n + c.charCodeAt(0), 0);
  const layout: string = stratifiedPick(
    heroPool, variantIndex,
    promptOffset + industrySalt + (tone === "budget" ? 2 : 0), 1);
  const radius = archetype.radius;

  const fctx = { name: title, location, audience, variant: variantLabel ?? ind.label };
  // Subject-led pages (unknown business / niche subject) already
  // carry subject-composed copy; generic industry extras would
  // dilute it back into template filler, so they are skipped there.
  const subjectLedCopy = Boolean(a.subject &&
    ind.headlines.some((h) => h.toLowerCase().includes(a.subject!)));
  const extra = subjectLedCopy
    ? { headlines: [], subs: [], abouts: [] } : extraCopy(a.industry);
  const headlineBank = [...ind.headlines, ...extra.headlines];
  const subBank = [...ind.subs, ...extra.subs];
  const aboutBank = [...ind.abouts, ...extra.abouts];
  const ctaBank = [...new Set([
    ...(ind.ctas[goal] ?? []), ...GOAL_CTA_BANK[goal],
    ...(GOAL_CTA_GENERIC[goal] ?? [])])];
  const cta = spec.buttons[0] ??
    stratifiedPick(ctaBank, variantIndex, promptOffset + 31, 3);
  const subStart = stratifiedIndex(
    variantIndex, promptOffset + 41, subBank.length, 7);
  const baseSub = fill(subBank[subStart], fctx);
  let heroSub = spec.explicit && spec.tagline
    ? `${spec.tagline}${spec.vibe ? ` A ${spec.vibe} ${spec.businessType ?? ind.label}` : ` ${titleCase(spec.businessType ?? ind.label)}`}${location ? ` in ${location}` : ""} — ${baseSub.startsWith(title) ? baseSub : baseSub.charAt(0).toLowerCase() + baseSub.slice(1)}`
    : baseSub;
  if (variantLabel && !spec.explicit) heroSub = `${variantLabel}${location ? ` in ${location}` : ""} — ${heroSub.charAt(0).toLowerCase()}${heroSub.slice(1)}`;
  if (tone === "premium" && !spec.explicit) heroSub += " A premium experience, start to finish.";
  if (tone === "budget") heroSub += " Honest, pocket-friendly pricing — no surprises.";

  // Services: prompt-named first (exact prices), catalogue fills the rest;
  // workspace products win when present (real data over templates).
  let services: { name: string; price: number; desc: string; features: string[];
    dietary?: DietaryTag[]; category?: string }[];
  if (ctx?.products?.length) {
    services = ctx.products.slice(0, 8).map((p) => ({
      name: p.name, price: p.price, desc: "", features: ["Transparent pricing", "GST invoice available"] }));
  } else {
    const promptNames = new Set(a.services.map((s) => s.name.toLowerCase()));
    const fromPrompt = a.services.map((s) => {
      const cat = ind.services.find((c) => c.name.toLowerCase().includes(s.name.toLowerCase())
        || s.name.toLowerCase().includes(c.name.toLowerCase().split(" ")[0]));
      return { name: s.name, price: s.price, desc: cat?.desc ?? "",
        features: cat?.features ?? ["Transparent pricing", "No hidden charges"],
        ...(cat?.dietary ? { dietary: cat.dietary } : {}) };
    });
    const catalogue = ind.services.filter((s) => !promptNames.has(s.name.toLowerCase()));
    const subjectLed = Boolean(a.subject && a.subject.split(" ").length >= 2);
    const startAt = subjectLed || !catalogue.length ? 0
      : variantIndex % Math.min(3, catalogue.length);
    const rotated = [...catalogue.slice(startAt), ...catalogue.slice(0, startAt)];
    const fillers = [...rotated.filter((s) => s.price > 0), ...rotated.filter((s) => s.price === 0)]
      .map((s) => ({ name: s.name, price: s.price, desc: s.desc,
        features: s.features ?? [s.desc, "No hidden charges"],
        ...(s.dietary ? { dietary: s.dietary } : {}) }));
    services = [...fromPrompt, ...fillers].slice(0, Math.max(6, fromPrompt.length));
  }
  if (spec.menuCategories.length) {
    services = spec.menuCategories.flatMap((cat) =>
      cat.items.map((item) => ({
        name: item.name, price: item.price,
        desc: `${cat.name} · ${item.desc}`,
        features: item.features ?? [cat.name],
        category: cat.name,
        dietary: item.dietary ?? inferDietary(item.name, item.desc),
      })));
  }
  // Dietary badges on food/drink items (explicit catalogue value
  // wins; prompt-named items are inferred deterministically).
  const foodIndustry = a.industry === "cafe" || a.industry === "restaurant";
  if (foodIndustry) {
    services = services.map((item) => ({
      ...item,
      dietary: (item as { dietary?: DietaryTag[] }).dietary ??
        inferDietary(item.name, item.desc),
    })) as typeof services;
  }
  const priced = services.filter((s) => s.price > 0);

  /* Coherence gate (§32.4): every headline/sub/about must be about THIS
   * business. Candidates are tried in seeded order; incoherent ones
   * (template-slot gibberish, cross-industry mixing) are skipped, and
   * a composed fallback guarantees a coherent result — generation
   * never ships a headline the validator would reject. */
  const coherenceCtx = {
    businessName: title, industry: a.industry, subject: a.subject,
    keywords: industryKeywords(a.industry),
    serviceNames: services.map((s) => s.name),
  };
  const subjectLabel = a.subject ? titleCase(a.subject) : titleCase(ind.label);
  const pickHeadline = (): string => {
    const start = stratifiedIndex(
      variantIndex, promptOffset + 53, headlineBank.length, 11);
    for (const raw of rotateFrom(headlineBank, headlineBank.length, start)) {
      const filled = fill(raw, fctx);
      if (headlineCoherence(filled, coherenceCtx).ok) return filled;
    }
    return `${subjectLabel} at ${title}${location ? ` in ${location}` : ""}`;
  };
  const pickCopy = (bank: string[], fallback: string, exclude = "",
    start?: number): string => {
    const ordered = start === undefined
      ? rotate(bank, bank.length) : rotateFrom(bank, bank.length, start);
    for (const raw of ordered) {
      const filled = fill(raw, fctx);
      if (filled && filled !== exclude && !copyGibberish(filled)) return filled;
    }
    return fallback;
  };
  if (copyGibberish(heroSub)) {
    heroSub = pickCopy(subBank,
      `${subjectLabel} for ${audience}${location ? ` in ${location}` : ""} — clear pricing, easy booking, work we stand behind.`);
    if (variantLabel) heroSub = `${variantLabel}${location ? ` in ${location}` : ""} — ${heroSub.charAt(0).toLowerCase()}${heroSub.slice(1)}`;
  }
  const aboutText = (() => {
    let text = pickCopy(aboutBank,
      `${title} specialises in ${a.subject ?? ind.label}. Clear quotes before we begin, honest timelines, and support after — that is why customers come back and recommend us.`,
      "", stratifiedIndex(variantIndex, promptOffset + 67, aboutBank.length, 13));
    // Brief story/origin details belong in the about copy verbatim-ish,
    // not summarised away (bean origin for a café, founding story…).
    const sentence = (raw: string) => {
      const clean = raw.trim().replace(/\s+/g, " ");
      return clean.charAt(0).toUpperCase() + clean.slice(1) +
        (/[.!?]$/.test(clean) ? "" : ".");
    };
    if (spec.origin && !text.toLowerCase().includes(
        spec.origin.toLowerCase().slice(0, 24)))
      text = `${text} ${sentence(spec.origin)}`;
    if (spec.story && !text.toLowerCase().includes(
        spec.story.toLowerCase().slice(0, 24)))
      text = `${text} ${sentence(spec.story)}`;
    const explicit = answers.audience?.trim() || a.audience;
    return explicit && !text.toLowerCase().includes(explicit.toLowerCase())
      ? `${text} Especially for ${explicit}.` : text;
  })();
  const ctaSub = pickCopy(subBank,
    `Tell us what you need and we will confirm price and next steps before you commit.`,
    heroSub.replace(/^[^—]+— /, ""),
    stratifiedIndex(variantIndex, promptOffset + 71, subBank.length, 17));
  const imageAlt = `${subjectLabel} at ${title}${location ? ` in ${location}` : ""}`;
  const primaryButton = { id: "btn-primary", label: cta, href: "#enquire", kind: "primary" };

  const formDraft = generateFormDraft(prompt);
  const images = rotateFrom(ind.images, ind.images.length,
    stratifiedIndex(variantIndex, promptOffset + 83, ind.images.length, 3)).map(unsplash);
  const phone = ctx?.phone ?? spec.phone ??
    prompt.match(/(?<!\d)(?:\+91[\s-]?)?([6-9]\d{9})(?!\d)/)?.[1] ?? "";
  // spec.email is a real address only — "[owner@email]" never lands here.
  const email = ctx?.email ?? spec.email ?? "";
  // Default hours are an editable assumption, labelled as such in
  // the copy itself — never presented as the business's real hours.
  const hoursPlaceholder = !spec.hours;
  const hoursText = spec.hours ??
    "Open daily · 8:00 AM – 10:00 PM (hours to be confirmed — edit in Pages)";
  // Contact specifics: real address from workspace/brief wins; with
  // none, a clearly editable placeholder (never a fake street) so the
  // location section is complete and obviously needs the real one.
  const realAddress = ctx?.address?.trim() || spec.address || "";
  const address = realAddress ||
    `Add your street address here${location ? `, ${location}` : ""} (edit me)`;
  const mapQuery = realAddress
    ? `${title}, ${realAddress}` : [title, location].filter(Boolean).join(", ");
  const contactFields = {
    phone, email, address, location: location ?? "", hours: hoursText,
    mapQuery,
    ...(realAddress ? {} : { addressPlaceholder: true }),
    ...(hoursPlaceholder ? { hoursPlaceholder: true } : {}),
  };

  const variantFor = (type: string): string => {
    const v = archetype.variants as Record<string, string>;
    return v[type] ?? "cards";
  };
  const headingFor = (type: string) => {
    if (type === "services" && ctx?.products?.length) return "What we offer";
    const bank = SECTION_HEADING_BANK[type] ?? SECTION_HEADINGS[type] ?? [type];
    // Briefed pages keep canonical section headings (structure is
    // brief fidelity); open prompts rotate the expanded bank.
    if (spec.explicit) return bank[0];
    const salt = [...type].reduce((n, c) => n + c.charCodeAt(0), 0);
    return fill(stratifiedPick(bank, variantIndex, promptOffset + salt, 3), fctx);
  };
  const eyebrow = fill(stratifiedPick(
    EYEBROW_BANK, variantIndex, promptOffset + 97, 3), fctx);

  const mapsHref =
    `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapQuery)}`;
  const flowKeys = new Set(spec.flows.map((f) => f.key));
  const hasFlow = (k: BriefFlowKey) => flowKeys.has(k);
  const buttonHref = (label: string): string =>
    /direction|get directions|find us|locate/i.test(label) ? mapsHref
    : /reserve|book a table/i.test(label) && hasFlow("reservation")
      ? "#section-reservation"
    : /order|shop|cart/i.test(label) && hasFlow("order") ? "#section-order"
    : /menu/i.test(label) && hasFlow("live-menu") ? "#section-live-menu"
    : /menu|price|order|shop/i.test(label) ? "#section-services"
    : /visit|call|contact/i.test(label)
      ? (spec.integration ? "#section-location" : "#section-contact")
    : spec.integration && hasFlow("enquiry") ? "#section-enquiry"
    : "#enquire";
  // Briefed nav, exactly as listed — hero and footer both carry it.
  const navLinks = spec.navItems.map((n) => ({
    label: n.label, href: n.href, slug: "home",
  }));
  const specButtons = spec.buttons.map((label, i) => ({
    id: i === 0 ? "btn-primary" : `btn-${i + 1}`, label,
    href: buttonHref(label), kind: i === 0 ? "primary" : "secondary",
  }));
  const newsletterFields = [
    { id: "name", key: "name", label: "Your name", type: "name", required: false },
    { id: "email", key: "email", label: "Email for our newsletter", type: "email", required: true },
    { id: "message", key: "message", label: "Message (optional)", type: "textarea", required: false },
  ];
  // Generated testimonials are ALWAYS sample-labelled, even when the
  // workspace already has real testimonials: invented quotes must
  // never render as real reviews. The renderer shows approved real
  // reviews instead whenever they exist.
  const sampleReviews = true;

  /* Functional flow blocks. Copy rotates per generation (seed/nonce)
   * while fields/bindings stay brief-faithful. The live menu carries
   * NO hard-coded items: it is bound to inventory and renders what
   * stock holds; category names from the brief are structure, not
   * items. */
  const F = (key: string, label: string, type: string, required: boolean,
    extra: Record<string, unknown> = {}) =>
    ({ id: key, key, label, type, required, ...extra });
  const flowOpt = (k: BriefFlowKey, opt: string) =>
    spec.flows.find((f) => f.key === k)?.options[opt];
  const subFor = (variants: string[], offset: number) =>
    pickRotated(variants, offset);
  const whatsappDigits = phone.replace(/\D/g, "");
  const whatsappHref = whatsappDigits
    ? `https://wa.me/${whatsappDigits.length === 10 ? "91" : ""}${whatsappDigits}` +
      `?text=${encodeURIComponent(`Hi ${title}, I have a question.`)}`
    : "";
  const analytics = spec.analytics ? {
    enabled: true,
    pageViews: flowOpt("analytics", "pageViews") !== false,
    conversions: Boolean(flowOpt("analytics", "conversions")),
  } : undefined;

  const blocksByType: Record<string, PageBlock> = {
    hero: { id: blockId(), type: "hero",
      heading: spec.explicit ? title : pickHeadline(), sub: heroSub,
      tagline: spec.tagline ?? undefined,
      cta, ctaHref: specButtons[0]?.href ?? "#enquire",
      buttons: specButtons.length ? specButtons : [primaryButton], layout,
      image: images[0], imageAlt, eyebrow,
      ...(archetype.imageWidth < 100 ? { imageWidth: archetype.imageWidth } : {}),
      ...(layout === "grid" ? { images: images.slice(0, 4) } : {}),
      ...(navLinks.length ? { navLinks } : {}),
      ...(analytics ? { analytics } : {}),
      align: layout === "center" || layout === "banner" ? "center" : "left" },
    about: { id: blockId(), type: "about",
      heading: spec.sections.find((x) => x.type === "about")?.heading ?? "About us",
      text: aboutText, variant: archetype.variants.about,
      ...(archetype.imageWidth < 100 ? { imageWidth: archetype.imageWidth } : {}),
      image: images[1] ?? images[0], imageAlt },
    services: { id: blockId(), type: "services",
      // Categorised offerings keep the brief's own section heading
      // ("Our treatments" / "Our programs" / "Our services"); only
      // food businesses get "Our menu".
      heading: spec.menuCategories.length
        ? spec.sections.find((x) => x.type === "menu")?.heading ??
          (foodIndustry ? "Our menu" : "Our services")
        : headingFor("services"),
      variant: variantFor("services"),
      ...(spec.menuCategories.length
        ? { categories: spec.menuCategories.map((c) => ({
            name: c.name,
            items: c.items.map((i) => ({ name: i.name, price: i.price, desc: i.desc,
              dietary: i.dietary ?? inferDietary(i.name, i.desc) })),
          })) }
        : {}),
      items: services },
    pricing: { id: blockId(), type: "pricing", heading: headingFor("pricing"),
      variant: variantFor("pricing"),
      items: priced.map((s) => ({ name: s.name, price: s.price, desc: s.desc,
        features: s.features, ...(s.dietary ? { dietary: s.dietary } : {}) })) },
    products: { id: blockId(), type: "products", heading: headingFor("products"),
      variant: archetype.variants.products,
      items: (priced.length ? priced : services).slice(0, 6) },
    gallery: { id: blockId(), type: "gallery",
      heading: spec.sections.find((x) => x.type === "gallery")?.heading ?? headingFor("gallery"),
      variant: variantFor("gallery"),
      ...(archetype.imageWidth < 100 ? { imageWidth: archetype.imageWidth } : {}),
      // Brief's requested grid size ("6 to 8 photos") when it gave
      // one; live image search expands sub-topic queries to fill it
      // (images.ts), curated pool is only the fallback.
      images: images.slice(0, spec.galleryCount?.max ?? 4),
      credits: images.slice(0, spec.galleryCount?.max ?? 4).map(() => ""),
      ...(spec.galleryCount
        ? { requestedCount: spec.galleryCount.max,
            minCount: spec.galleryCount.min } : {}),
      alts: images.slice(0, spec.galleryCount?.max ?? 4)
        .map((_, i) => `${imageAlt} — photo ${i + 1}`) },
    testimonials: { id: blockId(),
      type: spec.integration ? "reviews" : "testimonials",
      ...(spec.integration ? { legacyType: "testimonials" } : {}),
      heading: sampleReviews ? "Customer reviews (sample)" : headingFor("testimonials"),
      variant: variantFor("testimonials"),
      ...(sampleReviews ? { sample: true } : {}),
      items: rotateFrom(ind.testimonials, 3,
        stratifiedIndex(variantIndex, promptOffset + 101, ind.testimonials.length, 2)).map((t) => sampleReviews
        ? { ...t, rating: 5, sample: true,
            role: "Sample review — replace with a real customer review" }
        : { ...t, rating: 5 }) },
    faq: { id: blockId(), type: "faq", heading: headingFor("faq"),
      variant: variantFor("faq"),
      items: rotateFrom(ind.faqs, 4,
        stratifiedIndex(variantIndex, promptOffset + 103, ind.faqs.length, 3)).map(([q, ans]) =>
        ({ q: fill(q, fctx), a: fill(ans, fctx) })) },
    form: { id: blockId(), type: "form",
      heading: goal === "booking" ? formDraft.headline
        : fill(stratifiedPick([...FORM_HEADING_BANK, formDraft.headline],
            variantIndex, promptOffset + 107, 3), fctx),
      sub: formDraft.description, formSlug: "", purpose: formDraft.purpose,
      fields: formDraft.fields, bound: true, binding: "inline-enquiry" },
    cta: { id: blockId(), type: "cta",
      heading: stratifiedPick(CTA_HEADING_BANK, variantIndex, promptOffset + 109, 3),
      sub: ctaSub, cta, ctaHref: "#enquire",
      buttons: [{ id: "btn-primary", label: cta, href: "#enquire", kind: "primary" }] },
    contact: { id: blockId(), type: "contact",
      heading: spec.sections.find((x) => x.type === "contact")?.heading
        ?? headingFor("contact"),
      ...contactFields,
      showForm: spec.newsletter || spec.sections.some(
        (x) => x.type === "contact" || x.type === "contact-newsletter"),
      newsletter: spec.newsletter },
    location: { id: blockId(),
      type: spec.integration ? "location" : "contact",
      ...(spec.integration ? { legacyType: "contact" } : {}),
      heading: "Location & hours",
      ...contactFields,
      ...(spec.integration ? {
        city: location ?? "",
        mapEmbedUrl: `https://www.google.com/maps?q=${encodeURIComponent(mapQuery)}&output=embed`,
        directionsHref: mapsHref, showMap: true,
      } : {}),
      // The brief's contact+newsletter ask rides on the first contact
      // block too, so the renderer shows form + signup from it.
      showForm: spec.newsletter || spec.sections.some(
        (x) => x.type === "contact" || x.type === "contact-newsletter"),
      newsletter: spec.newsletter },
    newsletter: { id: blockId(),
      type: spec.integration ? "newsletter" : "form",
      ...(spec.integration ? { legacyType: "form" } : {}),
      heading: "Join our newsletter",
      sub: `Seasonal specials, new ${spec.menuCategories.length ? "menu items" : "offers"} and events from ${title} — once in a while, never spam.`,
      formSlug: "", purpose: "newsletter",
      fields: spec.integration
        ? [F("name", "Your name", "name", false),
           F("email", "Email for our newsletter", "email", true),
           F("consent", "Email me updates and offers", "checkbox", true)]
        : newsletterFields,
      doubleOptIn: Boolean(flowOpt("newsletter", "doubleOptIn")),
      consentText: flowOpt("newsletter", "doubleOptIn")
        ? "We will email a confirmation link — click it to finish subscribing. Unsubscribe anytime."
        : "Occasional updates only. Unsubscribe anytime.",
      cta: "Subscribe",
      ...contactFields, showForm: true, newsletter: true,
      bound: true, binding: "newsletter" },
    "contact-newsletter": { id: blockId(), type: "form",
      heading: "Contact & newsletter",
      sub: `Questions, bulk orders or just hello — write to ${title}${location ? ` in ${location}` : ""}. Add your email to join the newsletter for seasonal specials and events.`,
      formSlug: "", purpose: "newsletter", fields: newsletterFields,
      ...contactFields, showForm: true, newsletter: true,
      bound: true, binding: "inline-enquiry" },
    whatsapp: { id: blockId(), type: "whatsapp", heading: "Chat on WhatsApp", phone },
    /* ---- functional integration blocks (exact type strings) ---- */
    "live-menu": { id: blockId(), type: "live-menu", heading: "Our menu",
      sub: subFor([
        `Fresh from ${title}'s kitchen — prices and availability update live from our inventory.`,
        `Today's menu at ${title}, straight from inventory. Sold-out items are badged as sold out.`,
        `Browse what is actually available right now at ${title} — the menu is live, not a photo of a board.`,
      ], 21),
      variant: pickRotated(["list", "cards", "grid"], 22),
      source: "inventory", binding: "inventory", live: true,
      showPrices: true, showAvailability: true,
      // Category structure from the brief; items come from inventory
      // at render time. Never hard-coded sample items.
      categories: spec.menuCategories.map((c) => ({ name: c.name, items: [] })),
      items: [],
      emptyState: "Our menu is being updated — please call or WhatsApp us for today's items.",
      ...(hasFlow("order") ? { orderHref: "#section-order", cta: "Order online" } : {}) },
    order: { id: blockId(), type: "order", heading: "Order online",
      sub: subFor([
        `Pick from the live menu, add to cart and check out — ${title} confirms your order right away.`,
        `Order in a minute: cart, checkout, done. We will confirm timing before you pay anything extra.`,
        `Skip the queue at ${title} — order ahead and we will have it ready.`,
      ], 23),
      variant: pickRotated(["cart", "list", "cards"], 24),
      source: "inventory", binding: "orders", live: true,
      cart: true, checkout: true,
      fulfillment: [
        ...(flowOpt("order", "pickup") || !flowOpt("order", "delivery")
          ? ["pickup"] : []),
        ...(flowOpt("order", "delivery") ? ["delivery"] : []),
      ],
      payment: flowOpt("order", "onlinePayment")
        ? ["upi", "card", "cash"] : ["upi", "cash"],
      fields: [
        F("name", "Your name", "name", true),
        F("phone", "Phone / WhatsApp", "phone", true),
        F("orderType", "Pickup or delivery?", "dropdown", true,
          { options: ["Pickup", "Delivery"] }),
        F("deliveryAddress", "Delivery address (if delivery)", "textarea", false),
        F("paymentMethod", "Payment", "dropdown", false,
          { options: ["UPI", "Card", "Cash"] }),
        F("notes", "Notes for the kitchen", "textarea", false),
      ],
      items: [], emptyState: "Ordering opens once menu items are in inventory.",
      cta: "Place order", purpose: "order", bound: true },
    reservation: { id: blockId(), type: "reservation",
      heading: "Reserve a table",
      sub: subFor([
        `Book your table at ${title} — tell us when and how many, we confirm shortly.`,
        `Reserve ahead so your table is ready when you arrive at ${title}.`,
        `Planning a visit? Reserve a table and skip the wait.`,
      ], 25),
      binding: "reservations", purpose: "reservation", bound: true,
      fields: [
        F("name", "Your name", "name", true),
        F("phone", "Phone / WhatsApp", "phone", true),
        F("date", "Date", "date", true, { width: "half" }),
        F("time", "Time", "appointment", true,
          { width: "half", options: ["9:00 AM", "11:00 AM", "1:00 PM", "4:00 PM", "6:00 PM", "8:00 PM"] }),
        F("partySize", "Guests", "number", true, { width: "half" }),
        F("notes", "Occasion / seating preference", "textarea", false),
      ],
      confirmation: "We confirm every reservation by phone or WhatsApp.",
      cta: "Reserve a table" },
    enquiry: { id: blockId(), type: "enquiry", heading: "Send an enquiry",
      sub: subFor([
        `Questions for ${title}? Send an enquiry and we reply within working hours.`,
        `Tell ${title} what you need — enquiries land straight in our CRM, nothing gets lost.`,
        `Bulk orders, events or just hello — write to ${title} here.`,
      ], 26),
      binding: "crm-lead", purpose: "enquiry", bound: true,
      destination: "crm",
      fields: [
        F("name", "Your name", "name", true),
        F("phone", "Phone / WhatsApp", "phone", true),
        F("email", "Email", "email", false),
        F("subject", "Subject", "text", false),
        F("message", "Your message", "textarea", true),
      ],
      showForm: true, cta: "Send enquiry" },
    catering: { id: blockId(), type: "catering",
      heading: "Catering & custom orders",
      sub: subFor([
        `Parties, office lunches${flowOpt("catering", "customCake") ? " and custom cakes" : ""} — tell ${title} the date and headcount, we quote honestly.`,
        `Catering from ${title}: menus built around your budget and guests.`,
        `Planning an event? ${title} handles catering end to end — ask for a quote.`,
      ], 27),
      binding: "crm-lead", purpose: "catering", bound: true,
      destination: "crm",
      fields: [
        F("name", "Your name", "name", true),
        F("phone", "Phone / WhatsApp", "phone", true),
        F("email", "Email", "email", false),
        F("eventType", "Event type", "dropdown", false,
          { options: ["Birthday", "Wedding", "Office / corporate", "House party",
            ...(flowOpt("catering", "customCake") ? ["Custom cake"] : []), "Other"] }),
        F("eventDate", "Event date", "date", true, { width: "half" }),
        F("guests", "Expected guests", "number", false, { width: "half" }),
        F("message", flowOpt("catering", "customCake")
          ? "Tell us about the event / custom cake (flavour, size, theme)"
          : "Tell us about the event and what you need", "textarea", true),
      ],
      cta: "Request catering quote" },
    support: { id: blockId(), type: "support", heading: "Support",
      sub: subFor([
        `Something not right? Raise a ticket with ${title} and track it to resolution.`,
        `Order issue, billing question or feedback — open a support ticket and follow its status.`,
        `${title} support: raise a ticket, get a tracking id, watch it move.`,
      ], 28),
      binding: "support-ticket", purpose: "support", bound: true,
      tracking: true,
      trackField: F("ticket_id", "Ticket ID / your phone", "text", false),
      fields: [
        F("name", "Your name", "name", true),
        F("phone", "Phone / WhatsApp", "phone", true),
        F("email", "Email", "email", false),
        F("issue", "Subject", "text", true),
        F("priority", "Priority", "dropdown", false,
          { options: ["low", "medium", "high", "urgent"] }),
        F("category", "Category", "dropdown", false,
          { options: ["Order issue", "Billing", "Quality", "Delivery", "Other"] }),
        F("message", "Describe the issue", "textarea", true),
      ],
      cta: "Raise a ticket" },
    "reviews-submit": { id: blockId(), type: "reviews-submit",
      heading: "Leave a review",
      sub: subFor([
        `Visited ${title}? Share how it was — reviews appear after a quick approval.`,
        `Your review helps neighbours find ${title}. It takes a minute.`,
        `Rate your experience at ${title} and tell us what stood out.`,
      ], 29),
      binding: "reviews", purpose: "review", bound: true,
      moderation: true,
      fields: [
        F("name", "Your name", "name", true),
        F("email", "Email (not published)", "email", false),
        F("stars", "Your rating", "rating", true,
          { options: ["5", "4", "3", "2", "1"] }),
        F("title", "Review title", "text", false),
        F("text", "Your review", "textarea", true),
      ],
      cta: "Submit review" },
    "whatsapp-cta": { id: blockId(), type: "whatsapp-cta",
      heading: "Chat on WhatsApp",
      sub: `Fastest way to reach ${title} — tap to start a WhatsApp chat.`,
      label: "Chat on WhatsApp", buttonLabel: "Chat on WhatsApp",
      phone, href: whatsappHref, visible: true,
      floating: true,
      message: `Hi ${title}, I have a question.`,
      ...(phone ? {} : { phonePlaceholder: true }),
      legacyType: "whatsapp" },
    footer: { id: blockId(), type: "footer",
      ...(spec.social.length
        ? { social: spec.social,
            socialLinks: spec.social.map((label) => ({ label })) }
        : {}),
      ...(navLinks.length ? { navLinks } : {}),
      ...(spec.newsletter ? { newsletter: true } : {}),
      ...(analytics ? { analytics } : {}),
      text: `© ${title}${location ? ` · ${location}` : ""}${spec.social.length ? ` · Follow us on ${spec.social.join(" & ")}` : ""}` },
  };

  const visual = ["salon","restaurant","cafe","wedding","photography","hotel","boutique","construction","realestate","gym","jewellery","cafe"].includes(a.industry);
  const showGallery = visual || archetype.include.gallery;
  const showPricing = priced.length > 0 &&
    (goal === "sales" || goal === "booking" || archetype.include.pricing);
  const showProducts = Boolean(ind.products || ctx?.products?.length) && services.length > 0;
  const showCta = goal === "leads" || goal === "calls" || archetype.include.cta;
  const orders: Record<GoalKey, string[]> = {
    booking: ["hero","services","form","gallery","testimonials","pricing","faq","about","cta","contact","whatsapp","footer"],
    sales: ["hero","pricing","products","services","testimonials","gallery","about","faq","form","cta","contact","whatsapp","footer"],
    leads: ["hero","about","services","testimonials","form","pricing","gallery","faq","cta","contact","whatsapp","footer"],
    calls: ["hero","services","contact","whatsapp","testimonials","gallery","about","faq","form","cta","footer"],
    visit: ["hero","gallery","about","services","contact","testimonials","pricing","faq","form","whatsapp","footer"],
  };
  let order = orders[goal].filter((t) =>
    (t !== "gallery" || showGallery) && (t !== "pricing" || showPricing)
    && (t !== "products" || showProducts) && (t !== "cta" || showCta));
  // Archetype middle-section composition (never hero/footer, never
  // pricing-first for sales, booking form stays early): swap pairs
  // rotate by archetype so section order itself varies visibly.
  const swap = (x: string, y: string) => {
    const i = order.indexOf(x), j = order.indexOf(y);
    if (i > 0 && j > 0) [order[i], order[j]] = [order[j], order[i]];
  };
  const ORDER_SWAPS: [string, string][][] = [
    [],
    [["about", "testimonials"]],
    [["faq", "testimonials"]],
    [["about", "gallery"], ["faq", "testimonials"]],
    [["testimonials", "gallery"]],
    [["about", "faq"], ["gallery", "testimonials"]],
  ];
  if (goal !== "sales")
    for (const [x, y] of ORDER_SWAPS[archetype.orderPattern]) swap(x, y);
  order = [...new Set(order)];
  if (spec.explicit && spec.sections.length >= 3) {
    // The brief's ordered sections ARE the page structure.
    const mapType = (t: string): string =>
      t === "menu" ? (hasFlow("live-menu") ? "live-menu" : "services")
      : spec.integration && t === "contact-newsletter" ? "newsletter"
      : spec.integration && t === "contact"
        ? (hasFlow("enquiry") ? "enquiry" : "location")
      : spec.integration && t === "form" ? "enquiry"
      : t;
    const briefOrder = [...new Set(spec.sections.map((x) => mapType(x.type)))]
      .filter((t) => blocksByType[t]);
    if (!briefOrder.includes("hero")) briefOrder.unshift("hero");
    if (!briefOrder.includes("footer")) briefOrder.push("footer");
    order = briefOrder;
  }
  if (spec.integration) {
    // Every requested flow gets its exact functional block, even when
    // it was listed in a separate flows clause rather than the
    // sections list. Display sections keep brief order; flow blocks
    // interleave by canonical rank. Legacy duplicates of a functional
    // block (services menu beside live-menu, form beside enquiry,
    // contact beside location, whatsapp beside whatsapp-cta) drop out.
    const keyForFlow = (k: BriefFlowKey): string | null =>
      k === "analytics" ? null
      : k === "reviews" ? "testimonials"
      : k;
    const wanted = spec.flows.map((f) => keyForFlow(f.key))
      .filter((t): t is string => Boolean(t));
    if (!(spec.explicit && spec.sections.length >= 3)) {
      // No explicit section list: start from the goal order, minus
      // legacy blocks the functional ones replace.
      order = order.filter((t) =>
        !(hasFlow("live-menu") && ["services", "pricing", "products"].includes(t)) &&
        !(hasFlow("enquiry") && t === "form") &&
        !(hasFlow("location") && t === "contact") &&
        !(hasFlow("whatsapp-cta") && t === "whatsapp"));
    }
    const present = new Set(order);
    for (const t of wanted) {
      if (present.has(t) || !blocksByType[t]) continue;
      const rank = FLOW_RANK[t] ?? 65;
      const at = order.findIndex((x) => (FLOW_RANK[x] ?? 65) > rank);
      if (at < 0) order.push(t); else order.splice(at, 0, t);
      present.add(t);
    }
    // Flow blocks often arrive via a separate "flows:" clause after
    // the sections list, so their extracted position is clause order,
    // not page order. Re-interleave them by rank around the display
    // sections (which keep brief order).
    const FLOW_ONLY = new Set(["order", "reservation", "catering",
      "enquiry", "support", "reviews-submit", "newsletter", "whatsapp-cta"]);
    const display = order.filter((t) => !FLOW_ONLY.has(t));
    for (const t of order.filter((x) => FLOW_ONLY.has(x))
        .sort((x, y) => (FLOW_RANK[x] ?? 65) - (FLOW_RANK[y] ?? 65))) {
      const rank = FLOW_RANK[t] ?? 65;
      const at = display.findIndex((x) => (FLOW_RANK[x] ?? 65) > rank);
      if (at < 0) display.push(t); else display.splice(at, 0, t);
    }
    order = display;
    // A briefed nav item must anchor to a real block: Menu -> the
    // menu block (live when requested, else services), Contact ->
    // location/enquiry. Add the target block if it is missing.
    for (const item of spec.navItems) {
      const key = item.target === "live-menu" && !hasFlow("live-menu")
        ? "services"
        : item.target === "reviews" ? "testimonials"
        : item.target === "location" && !hasFlow("location") && hasFlow("enquiry")
          ? "enquiry"
          : item.target;
      if (!present.has(key) && blocksByType[key]) {
        const rank = FLOW_RANK[key] ?? 65;
        const at = order.findIndex((x) => (FLOW_RANK[x] ?? 65) > rank);
        if (at < 0) order.push(key); else order.splice(at, 0, key);
        present.add(key);
      }
      // Nav href must point at the block actually placed (Menu ->
      // services when no live menu was requested, Reviews -> the
      // reviews/testimonials block, Contact -> location/enquiry).
      if (blocksByType[key] && present.has(key))
        item.href = `#section-${blocksByType[key].type}`;
    }
    if (!order.includes("hero")) order.unshift("hero");
    if (!order.includes("footer")) order.push("footer");
    // Footer last, hero first, no duplicate block types.
    const seenTypes = new Set<string>();
    order = order.filter((t) => {
      const type = blocksByType[t]?.type ?? t;
      if (seenTypes.has(type)) return false;
      seenTypes.add(type);
      return true;
    });
    order = ["hero", ...order.filter((t) => t !== "hero" && t !== "footer"), "footer"];
    // Re-sync hero/footer nav after any href fix-up above.
    const syncedNav = spec.navItems.map((n) => ({
      label: n.label, href: n.href, slug: "home",
    }));
    if (syncedNav.length) {
      blocksByType.hero.navLinks = syncedNav;
      blocksByType.footer.navLinks = syncedNav;
    }
  }
  const rawBlocks = order.map((t) => blocksByType[t]).filter(Boolean);
  // No bracket placeholder ever reaches output copy.
  const slotReplacements: Record<string, string> = {};
  for (const slot of spec.placeholders) {
    slotReplacements[slot] =
      /tagline|slogan/i.test(slot) ? (spec.tagline ?? "")
      : /city|location|town/i.test(slot) ? (location ?? "")
      : /email/i.test(slot) ? email
      : /phone|mobile/i.test(slot) ? phone
      : /address/i.test(slot) ? (realAddress || "")
      : /palette|colou?r|font|typography|theme|logo|photo|image/i.test(slot) ? ""
      : /name/i.test(slot) ? title
      : "";
  }
  const stripSlots = (v: unknown): unknown =>
    typeof v === "string" ? stripBracketPlaceholders(v, slotReplacements)
    : Array.isArray(v) ? v.map(stripSlots)
    : v && typeof v === "object"
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>)
          .map(([k, val]) => [k, stripSlots(val)]))
      : v;
  const blocks = rawBlocks.map((b) => stripSlots(b) as PageBlock);
  // Archetype composition dressing: section spacing, tinted panels
  // and heading alignment — all fields the renderer/builder honour
  // (paddingY, bg, align), applied to content sections only.
  {
    let contentIdx = 0;
    for (const b of blocks) {
      if (b.type === "hero" || b.type === "footer" || b.type === "whatsapp-cta")
        continue;
      b.paddingY = archetype.spacing;
      const panel =
        archetype.panel === "alternate" && contentIdx % 2 === 1 ? "surface"
        : archetype.panel === "surface-mid" &&
            ["services", "live-menu", "testimonials", "reviews"].includes(b.type)
          ? "surface"
        : archetype.panel === "accent-mid" &&
            ["about", "gallery", "faq"].includes(b.type) ? "accent"
        : archetype.panel === "accent-cta" &&
            ["cta", "newsletter", "form", "enquiry"].includes(b.type) ? "accent"
        : undefined;
      if (panel) b.bg = panel;
      if (archetype.align === "center" &&
          ["gallery", "testimonials", "reviews", "faq", "cta", "pricing"].includes(b.type))
        b.align = "center";
      else if (archetype.align === "mixed" &&
          ["testimonials", "reviews", "cta"].includes(b.type))
        b.align = "center";
      contentIdx++;
    }
  }

  const palette = PAGE_THEMES[theme];
  // Theme shade rotates within the palette family: surface/muted/
  // accent shift a few percent per generation while the brief's
  // bg/brand anchors stay exactly as specified.
  const shadeAmt = stratifiedPick(
    [0, 0.08, -0.08, 0.16, -0.14, 0.22, -0.2, 0.05],
    variantIndex, promptOffset + 113, 3);
  const accentBase = spec.palette.find((c) => c.role === "accent")?.hex
    ?? palette.accent;
  const assumptions: string[] = [];
  const galleryBlock = blocks.find((b) => b.type === "gallery");
  if (spec.galleryCount && galleryBlock &&
      (galleryBlock.images as string[]).length < spec.galleryCount.min) {
    assumptions.push(
      `Gallery: brief asked for ${spec.galleryCount.min}–${spec.galleryCount.max} photos; ` +
      `only ${(galleryBlock.images as string[]).length} curated photos are placed until ` +
      `live image search verifies more relevant ones.`);
  }
  if (hasFlow("live-menu")) {
    assumptions.push(
      "Live menu is bound to inventory — no sample items are hard-coded; " +
      "add products to Inventory and they appear on the menu with live prices/availability.");
  }
  if (hasFlow("order")) {
    assumptions.push(
      "Online ordering (cart + checkout) is bound to inventory/orders; " +
      "confirm fulfilment and payment options before publishing.");
  }
  if (flowOpt("newsletter", "doubleOptIn")) {
    assumptions.push("Newsletter uses double opt-in: subscribers confirm via an emailed link.");
  }
  if (analytics) {
    assumptions.push("Analytics is enabled on the published site (page views" +
      (analytics.conversions ? " and conversions" : "") + ").");
  }
  if (!phone && hasFlow("whatsapp-cta")) {
    assumptions.push(
      "WhatsApp button is placed but no phone number was given — add the " +
      "WhatsApp number so click-to-chat opens a real chat.");
  }
  if (!realAddress && blocks.some((b) => b.type === "contact" || b.type === "location")) {
    assumptions.push(
      "Street address not given — the location section shows an editable " +
      "address placeholder; replace it with the real address before publishing.");
  }
  if (!phone && blocks.some((b) => b.type === "contact" || b.type === "location")) {
    assumptions.push("Phone number not given — add it so visitors can call or WhatsApp.");
  }
  if (hoursPlaceholder && blocks.some((b) => b.type === "contact" || b.type === "location")) {
    assumptions.push(
      "Opening hours not given — showing editable placeholder hours " +
      "(8:00 AM – 10:00 PM, marked 'hours to be confirmed'); edit them in Pages.");
  }
  return {
    title, blocks, theme,
    design: { headingFont, bodyFont, bg: palette.bg, text: palette.text,
      brand: palette.primary,
      // Button style rotates solid/accent/ink (brief palette below
      // overrides these exactly when the brief named colours).
      button: archetype.buttonStyle === "accent" ? palette.accent
        : archetype.buttonStyle === "ink" ? palette.text : palette.primary,
      buttonText: archetype.buttonStyle === "accent" ? palette.primary
        : archetype.buttonStyle === "ink" ? palette.bg : palette.accent,
      // With a brief palette, surface/accent derive from the brief's
      // own colours (shaded per generation) so panels stay in-family
      // while still visibly changing between generations.
      surface: spec.palette.length
        ? shadeHex(spec.design.bg ?? palette.surface, shadeAmt)
        : shadeHex(palette.surface, shadeAmt),
      muted: shadeHex(palette.muted, -shadeAmt),
      accent: shadeHex(accentBase, shadeAmt),
      radius, brandName: title,
      archetype: archetype.id, buttonStyle: archetype.buttonStyle,
      spacing: archetype.spacing, voice: archetype.voice,
      // Brief palette/fonts override the theme defaults.
      ...spec.design,
      ...(spec.palette.length
        ? { palette: spec.palette.map((c) => ({ name: c.name, hex: c.hex, role: c.role })) }
        : {}) },
    meta: { industry: a.industry, goal, tone, layout, seed: generationSeed,
      variant, location, theme,
      subject: a.subject, knownIndustry: a.knownIndustry, imageQuery: a.imageQuery,
      seoTitle: `${title}${variantLabel ? ` — ${variantLabel}` : ""}${location ? ` in ${location}` : ""}`,
      seoDescription: stripBracketPlaceholders(heroSub, slotReplacements).slice(0, 300),
      ...(assumptions.length ? { assumptions } : {}),
      ...(spec.nav.length ? { nav: spec.nav } : {}),
      ...(spec.flows.length ? { flows: spec.flows.map((f) => f.key) } : {}),
      ...(analytics ? { analytics } : {}),
      archetype: archetype.id, archetypeLabel: archetype.label,
      voice: archetype.voice,
      ...(spec.explicit ? { brief: spec } : {}) },
  };
}
export function generatePageDraft(prompt: string, businessName: string,
  options: GenerationOptions = {}): PageDraft {
  return buildPage(prompt, businessName, {}, undefined, options);
}
export function generateGuidedPage(prompt: string, businessName: string,
  answers: GuidedAnswers = {}, ctx?: WorkspaceContext,
  options: GenerationOptions = {}): PageDraft {
  return buildPage(prompt, businessName, answers, ctx, options);
}

/** Validation context for a brief — pass to validateSite() so headline
 *  coherence is judged against this business, not in the abstract. */
export function coherenceContextFor(prompt: string, businessName = "",
  serviceNames: string[] = []) {
  const a = analyzePrompt(prompt, businessName);
  const spec = extractBriefSpec(prompt);
  return {
    businessName: businessName || a.businessNameHint || undefined,
    industry: a.industry, subject: a.subject,
    keywords: industryKeywords(a.industry), serviceNames,
    ...(spec.galleryCount ? { galleryCount: spec.galleryCount } : {}),
    ...(spec.integration
      ? { requestedFlows: spec.flows.map((f) => f.blockType),
          nav: spec.nav }
      : {}),
  };
}

/* ---------------- form generation ---------------- */
export type FormDraftField = FormFieldDef & { id: string };
export interface FormDraft {
  name: string; headline: string; description: string;
  fields: FormDraftField[];
  theme: { primary: string; bg: string; image?: string; imageCredit?: string };
  successMessage: string; purpose: string;
  subject: string | null; imageQuery: string;
}
function detectFormPurpose(prompt: string): string {
  const t = prompt.toLowerCase();
  if (/\b(job|hiring|career|vacancy|resume|apply for (a )?(job|position|role)|recruitment)\b/.test(t)) return "job-application";
  if (/\b(feedback|review form|customer survey|satisfaction|nps|rating form)\b/.test(t)) return "feedback";
  if (/\b(admission|admissions)\b/.test(t) && /\b(coaching|tuition|academy|course|neet|jee)\b/.test(t)) return "coaching-enquiry";
  if (/\b(school|kindergarten|playschool|pre-?school|montessori|admissions?)\b/.test(t)) return "school-admissions";
  if (/\b(coaching|tuition|demo class|course enquiry|neet|jee|spoken english|academy)\b/.test(t)) return "coaching-enquiry";
  if (/\b(event|workshop|seminar|conference|webinar|registration|register for)\b/.test(t)) return "event-registration";
  // An order form asks WHAT to order — a bakery order form is not a
  // table reservation just because bakeries also have tables.
  if (/\border(s|ing)?\b/.test(t) && !/\b(reserve a table|table reservation)\b/.test(t)) return "order";
  if (/\b(restaurant|reserve a table|table reservation|dine-?in|cafe|café|bakery)\b/.test(t)) return "restaurant-reservation";
  if (/\b(gym|fitness|yoga|zumba|crossfit|free trial|trial session)\b/.test(t)) return "gym-trial";
  if (/\b(clinic|doctor|dental|dentist|patient|hospital|physio|ayurveda)\b/.test(t)) return "clinic-appointment";
  if (/\b(salon|spa|haircut|beauty parlou?r|bridal makeup|barber)\b/.test(t)) return "salon-booking";
  if (/\b(real ?estate|property|properties|plots?|flats?|site visit|villas?)\b/.test(t)) return "realestate-enquiry";
  return "generic-lead";
}
/** Purpose-aware form draft: fields, copy and theme fit what the form is FOR. */
export function generateFormDraft(prompt: string): FormDraft {
  const purpose = detectFormPurpose(prompt);
  const base = FORM_PURPOSES[purpose];
  const a = analyzePrompt(prompt);
  const ind = getIndustry(a.industry);
  let fields: FormFieldDef[] = base.fields.map((f) => ({ ...f, options: f.options ? [...f.options] : undefined }));

  // Salon service options follow the prompt/catalogue, not a fixed list.
  if (purpose === "salon-booking") {
    const names = a.services.length
      ? [...a.services.map((s) => s.name), "Other"]
      : [...ind.services.map((s) => s.name), "Other"];
    fields = fields.map((f) => f.key === "service" ? { ...f, options: names } : f);
  }
  if (purpose === "generic-lead") {
    const extra: FormFieldDef[] = [];
    const has = (k: string) => fields.some((f) => f.key === k);
    if (a.industry !== "generic" && ind.services.length)
      extra.push({ key: "service", label: "Service needed", type: "dropdown", required: false,
        options: [...ind.services.map((s) => s.name), "Other"] });
    if (/\b(appointment|booking|schedule|visit)\b/i.test(prompt)) {
      extra.push({ key: "preferred_date", label: "Preferred date", type: "date", required: false, width: "half" });
      extra.push({ key: "preferred_time", label: "Preferred time", type: "appointment", required: false,
        width: "half", options: ["10:00 AM","12:00 PM","3:00 PM","5:00 PM","7:00 PM"] });
    }
    if (/\b(budget|price|quote|estimate)\b/i.test(prompt))
      extra.push({ key: "budget", label: "Your budget (₹)", type: "currency", required: false });
    if (/\b(city|area|location|address|delivery)\b/i.test(prompt) && !has("city"))
      extra.push({ key: "city", label: "Your city / area", type: "text", required: false });
    if (a.subject && /van|mobile|doorstep|home|delivery|subscription|tiffin/.test(a.subject) && !has("city"))
      extra.push({ key: "city", label: "Your area / locality", type: "text", required: true });
    if (a.subject && /subscription|monthly|plan/.test(a.subject))
      extra.push({ key: "plan", label: "Plan interested in", type: "dropdown", required: false,
        options: ["Trial pack", "Weekly plan", "Monthly plan", "Custom plan"] });
    if (a.subject && a.industry === "generic") {
      const derived = derivedServices(a.subject, a, mulberry32(a.seed));
      extra.push({ key: "service", label: "What do you need?", type: "dropdown", required: false,
        options: [...derived.map((s) => s.name), "Other"] });
    }
    // Insert extras before the message field so the form still ends open-ended.
    const msgIdx = fields.findIndex((f) => f.key === "message");
    fields = [...fields.slice(0, msgIdx), ...extra, ...fields.slice(msgIdx)];
  }
  const hint = a.businessNameHint;
  const subject = a.subject;
  const subjectName = subject && purpose === "generic-lead"
    ? `${titleCase(subject)} Enquiry` : base.name;
  return {
    name: subjectName,
    headline: purpose === "generic-lead" && subject
      ? `Enquire about ${subject}`
      : hint && purpose !== "generic-lead" ? `${base.headline} — ${hint}` : base.headline,
    description: purpose === "generic-lead" && subject
      ? `Tell us what you need for ${subject} and we will call you back within working hours with slot and price.`
      : base.description,
    subject, imageQuery: a.imageQuery,
    fields: fields.map((f) => ({ ...f, id: f.key })),
    theme: { primary: base.primary, bg: base.bg, image: base.image },
    successMessage: base.successMessage,
    purpose,
  };
}
export function inferFormFields(prompt: string): FormDraftField[] {
  return generateFormDraft(prompt).fields;
}

/* ---------------- module & workflow inference ---------------- */
export interface ModuleField { key: string; label: string; type: string; required: boolean; options?: string[] }
export function inferModuleFields(prompt: string): ModuleField[] {
  const t = prompt.toLowerCase();
  const fields: ModuleField[] = [
    { key: "name", label: "Name", type: "text", required: true },
    { key: "phone", label: "Phone", type: "phone", required: false },
    { key: "status", label: "Status", type: "select", options: ["New", "In progress", "Done"], required: false },
  ];
  const add = (...fs: ModuleField[]) => { for (const f of fs) if (!fields.some((x) => x.key === f.key)) fields.push(f); };
  if (/vehicle|car|bike|service|repair|garage/.test(t)) add(
    { key: "vehicle_number", label: "Vehicle number", type: "text", required: false },
    { key: "vehicle_model", label: "Vehicle model", type: "text", required: false },
    { key: "service_date", label: "Service date", type: "date", required: false },
    { key: "next_service_due", label: "Next service due", type: "date", required: false },
    { key: "amount", label: "Amount (₹)", type: "number", required: false });
  if (/property|rent|tenant|lease/.test(t)) add(
    { key: "property", label: "Property", type: "text", required: false },
    { key: "rent", label: "Rent (₹)", type: "number", required: false },
    { key: "deposit", label: "Deposit (₹)", type: "number", required: false },
    { key: "due_date", label: "Rent due date", type: "date", required: false });
  if (/student|course|class|coaching|school/.test(t)) add(
    { key: "course", label: "Course / class", type: "text", required: false },
    { key: "batch", label: "Batch timing", type: "text", required: false },
    { key: "fees", label: "Fees (₹)", type: "number", required: false },
    { key: "fees_due_date", label: "Fees due date", type: "date", required: false });
  if (/inventory|stock|warehouse|godown/.test(t)) add(
    { key: "sku", label: "SKU / code", type: "text", required: false },
    { key: "quantity", label: "Quantity in stock", type: "number", required: false },
    { key: "reorder_level", label: "Reorder level", type: "number", required: false },
    { key: "supplier", label: "Supplier", type: "text", required: false },
    { key: "purchase_price", label: "Purchase price (₹)", type: "number", required: false });
  if (/patient|clinic|appointment|treatment/.test(t)) add(
    { key: "age", label: "Age", type: "number", required: false },
    { key: "concern", label: "Concern / diagnosis", type: "text", required: false },
    { key: "appointment_date", label: "Appointment date", type: "date", required: false },
    { key: "doctor", label: "Doctor", type: "text", required: false });
  if (/employee|attendance|staff|leave/.test(t)) add(
    { key: "role", label: "Role", type: "text", required: false },
    { key: "joining_date", label: "Joining date", type: "date", required: false },
    { key: "salary", label: "Salary (₹)", type: "number", required: false });
  // Tracking attendance means recording it: date + present/absent,
  // not just who the employee is.
  if (/attendance/.test(t)) add(
    { key: "attendance_date", label: "Attendance date", type: "date", required: false },
    { key: "attendance_status", label: "Attendance", type: "select",
      options: ["Present", "Absent", "Half day", "On leave", "Work from home"], required: false },
    { key: "check_in", label: "Check-in time", type: "text", required: false },
    { key: "check_out", label: "Check-out time", type: "text", required: false });
  if (/leave/.test(t)) add(
    { key: "leave_type", label: "Leave type", type: "select",
      options: ["Casual", "Sick", "Earned", "Unpaid"], required: false },
    { key: "leave_from", label: "Leave from", type: "date", required: false },
    { key: "leave_to", label: "Leave to", type: "date", required: false });
  if (/order|delivery|dispatch|shipment/.test(t)) add(
    { key: "order_value", label: "Order value (₹)", type: "number", required: false },
    { key: "delivery_date", label: "Delivery date", type: "date", required: false },
    { key: "address", label: "Delivery address", type: "textarea", required: false });
  if (/expense|payment|bill/.test(t)) add(
    { key: "amount", label: "Amount (₹)", type: "number", required: false },
    { key: "category", label: "Category", type: "select", options: ["Rent", "Salary", "Utilities", "Stock", "Marketing", "Other"], required: false },
    { key: "expense_date", label: "Date", type: "date", required: false });
  add({ key: "notes", label: "Notes", type: "textarea", required: false });
  return fields;
}
export function inferWorkflow(prompt: string) {
  const t = prompt.toLowerCase();
  const trigger = /deal.*won|won/.test(t) ? "deal.won"
    : /invoice.*overdue|overdue.*invoice|payment reminder/.test(t) ? "invoice.overdue"
    : /invoice.*paid|payment (received|done)/.test(t) ? "invoice.paid"
    : /ticket|case|complaint/.test(t) ? "case.created"
    : /form/.test(t) ? "form.submitted"
    : /deal/.test(t) ? "deal.created" : "lead.created";
  const messages: Record<string, string> = {
    "lead.created": "Hello! Thanks for your enquiry. Our team will call you shortly.",
    "form.submitted": "Hello! We received your form. We will contact you shortly.",
    "deal.won": "Thank you for choosing us! Your order is confirmed and our team will share next steps.",
    "invoice.paid": "Payment received — thank you! Your receipt is on its way.",
    "invoice.overdue": "Gentle reminder: your invoice is due. Please pay at your convenience or call us.",
    "case.created": "We've received your request and assigned it to our team. Updates will follow here.",
    "deal.created": "Hello! Thanks for your interest. We will share details shortly.",
  };
  const actions: Record<string, unknown>[] = [];
  if (/whatsapp/.test(t)) actions.push({ type: "send_whatsapp", message: messages[trigger] });
  if (/email|mail/.test(t)) actions.push({ type: "send_email", subject: "Thanks for reaching out", body: messages[trigger] });
  if (/task|follow.?up|remind|call/.test(t)) actions.push({ type: "create_task", title: "Follow up", due_days: 1, priority: "high" });
  if (/notify|alert|team/.test(t)) actions.push({ type: "notify_team", message: "New activity needs attention" });
  if (!actions.length) actions.push({ type: "create_task", title: "Follow up", due_days: 1, priority: "high" });
  return { trigger, actions };
}

/* ---------------- design resolution ---------------- */
export const FONT_CHOICES = [
  { key: "instrument", label: "Instrument Sans (modern)", stack: "'Instrument Sans',system-ui,sans-serif" },
  { key: "serif", label: "Elegant serif", stack: "Georgia,'Times New Roman',serif" },
  { key: "display", label: "Display serif (premium)", stack: "'Playfair Display',Didot,Georgia,serif" },
  { key: "rounded", label: "Friendly rounded", stack: "'Trebuchet MS','Segoe UI',system-ui,sans-serif" },
  { key: "geometric", label: "Geometric sans", stack: "Poppins,Montserrat,'Segoe UI',system-ui,sans-serif" },
  { key: "humanist", label: "Humanist sans", stack: "'Source Sans 3','Segoe UI',system-ui,sans-serif" },
  { key: "condensed", label: "Bold condensed", stack: "'Archivo Narrow','Arial Narrow',Arial,sans-serif" },
  { key: "mono", label: "Tech mono", stack: "'Space Grotesk',ui-monospace,'SF Mono',monospace" },
  { key: "book", label: "Book serif", stack: "'Iowan Old Style',Palatino,Georgia,serif" },
  { key: "classic", label: "Classic sans", stack: "Arial,Helvetica,sans-serif" },
  { key: "editorial", label: "Editorial serif", stack: "Didot,'Bodoni MT',Georgia,serif" },
  { key: "slab", label: "Slab serif", stack: "Rockwell,'Courier Bold',Georgia,serif" },
  { key: "grotesk", label: "Neo-grotesk", stack: "'Helvetica Neue',Helvetica,Arial,sans-serif" },
  { key: "avenir", label: "Avenir sans", stack: "Avenir,'Segoe UI',system-ui,sans-serif" },
  { key: "open", label: "Open sans", stack: "'Open Sans','Segoe UI',system-ui,sans-serif" },
  { key: "lato", label: "Lato", stack: "Lato,'Segoe UI',system-ui,sans-serif" },
  { key: "merriweather", label: "Merriweather serif", stack: "Merriweather,Georgia,serif" },
  { key: "oswald", label: "Oswald condensed", stack: "Oswald,'Arial Narrow',Arial,sans-serif" },
] as const;
export function resolveDesign(themeKey: string, design?: PageDesign | null) {
  // design.themeKey is the true theme when the DB column had to hold
  // a constraint-safe fallback (see dbSafePageTheme).
  const effective = design && isPageTheme(design.themeKey) ? design.themeKey
    : themeKey in PAGE_THEMES ? themeKey : "cream";
  const theme = PAGE_THEMES[effective as PageTheme];
  const font = (k?: string) => FONT_CHOICES.find((f) => f.key === k)?.stack ?? FONT_CHOICES[0].stack;
  return {
    bg: design?.bg || theme.bg, surface: design?.surface || theme.surface,
    text: design?.text || theme.text, muted: design?.muted || theme.muted,
    primary: design?.brand || theme.primary,
    accent: design?.accent || theme.accent,
    button: design?.button || theme.primary,
    buttonText: design?.buttonText || theme.accent,
    radius: typeof design?.radius === "number" ? Math.min(40, Math.max(0, design.radius)) : 999,
    headingFont: font(design?.headingFont), bodyFont: font(design?.bodyFont),
    brandName: design?.brandName || "",
  };
}
