/**
 * Pages as an app builder — block registry data side.
 *
 * The base palette lives in src/lib/urbis/generate.ts (BLOCK_PALETTE /
 * createPaletteBlock, owned by the Urbis agent). This module adds the
 * app-builder entries that palette does not know yet, without editing
 * generate.ts:
 *
 *   custom-module  -> a custom-list block bound to a REAL custom
 *                     module: live public records (list + detail
 *                     screens) and/or a submit form that creates a
 *                     record in that module. Opt-in flags
 *                     (liveRecords / allowSubmit) are set ONLY here,
 *                     when the owner explicitly picks a module in the
 *                     palette — an old/Urbis-generated custom-list
 *                     that merely names a module stays static block
 *                     copy and never starts leaking records.
 *   app-screen     -> in-page screens/tabs (Power Apps style): named
 *                     screens inside one section, each linking to a
 *                     section anchor on the same page or carrying its
 *                     own heading/body/button. This is NOT site nav:
 *                     it never leaves the page.
 *
 * Pure data + pure helpers only, so the client palette, the public
 * renderer and node tests all share one definition.
 */

export interface AppPaletteEntry {
  key: string;
  label: string;
  group: "Embed an app";
  app: string;
  description: string;
  blockType: string;
  wiring: "live-data" | "submit" | "content";
  needsSetup?: string;
}

export const APP_PALETTE_ENTRIES: AppPaletteEntry[] = [
  { key: "custom-module", label: "Custom module (live records + form)",
    group: "Embed an app", app: "Custom modules",
    description:
      "Pick one of your custom modules: its published records show live " +
      "(list → detail, in-page screens) and visitors can submit a new " +
      "record, held for your approval. Contact/private fields never show.",
    blockType: "custom-list", wiring: "live-data",
    needsSetup: "Pick a module below — records appear once they are live/approved." },
  { key: "app-screen", label: "App screens (tabs in page)",
    group: "Embed an app", app: "Pages",
    description:
      "Power Apps-style screens inside this page: tabs that switch " +
      "between views and jump to sections (menu, order, support…) " +
      "without leaving the page.",
    blockType: "app-screen", wiring: "content" },
];

export type AppBlock = Record<string, unknown> & {
  id: string; type: string;
};

const blockId = () =>
  `blk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** True only for a custom-list the owner explicitly bound live. */
export const isLiveCustomList = (block: Record<string, unknown>): boolean =>
  block?.type === "custom-list" && !!str(block.moduleSlug) &&
  (block.liveRecords === true || block.allowSubmit === true);

/**
 * Turn a palette custom-list block into a live custom-module block.
 * Sample items are dropped: live records (or an honest empty state)
 * render instead of placeholder copy pretending to be data.
 */
export function bindCustomModuleBlock(
  block: AppBlock,
  module: { name: string; slug: string },
  opts: { liveRecords?: boolean; allowSubmit?: boolean } = {},
): AppBlock {
  const name = str(module.name) || str(module.slug);
  return {
    ...block,
    type: "custom-list",
    heading: name,
    sub: `Live from your ${name} module — new entries appear here once approved.`,
    source: "custom-module",
    binding: "custom-module",
    moduleName: name,
    moduleSlug: str(module.slug),
    liveRecords: opts.liveRecords !== false,
    allowSubmit: opts.allowSubmit !== false,
    submitLabel: `Add to ${name}`,
    items: [],
  };
}

export interface AppScreen {
  id: string;
  label: string;
  heading: string;
  body: string;
  /** Same-page section anchor, e.g. "#section-order". "" = none. */
  target: string;
  cta: string;
}

const slugId = (s: string, fallback: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) ||
  fallback;

/**
 * Normalise block.screens defensively: labels required, ids unique,
 * targets restricted to same-page anchors (never an off-site URL —
 * screens switch inside the page, site nav owns leaving it).
 */
export function resolveAppScreens(
  block: Record<string, unknown>,
): AppScreen[] {
  const raw = Array.isArray(block?.screens) ? block.screens : [];
  const seen = new Set<string>();
  const screens: AppScreen[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const o = entry as Record<string, unknown>;
    const label = str(o.label) || str(o.title);
    if (!label) continue;
    let id = slugId(str(o.id) || label, `screen-${screens.length + 1}`);
    while (seen.has(id)) id = `${id}-${screens.length + 1}`;
    seen.add(id);
    const targetRaw = str(o.target) || str(o.href) || str(o.anchor);
    const target = /^#[a-z0-9][a-z0-9-]*$/i.test(targetRaw) ? targetRaw : "";
    screens.push({
      id, label: label.slice(0, 60),
      heading: (str(o.heading) || label).slice(0, 120),
      body: str(o.body).slice(0, 600),
      target,
      cta: (str(o.cta) || (target ? `Go to ${label}` : "")).slice(0, 60),
    });
    if (screens.length >= 8) break;
  }
  return screens;
}

export const DEFAULT_APP_SCREENS: AppScreen[] = [
  { id: "browse", label: "Browse", heading: "Browse",
    body: "See what we offer, then jump straight to the section you need.",
    target: "#section-services", cta: "See services" },
  { id: "order", label: "Order / book", heading: "Order or book",
    body: "Place an order or reserve in a minute — we confirm right away.",
    target: "#section-order", cta: "Start an order" },
  { id: "help", label: "Help", heading: "Need help?",
    body: "Raise a support ticket and track it to resolution.",
    target: "#section-support", cta: "Get support" },
];

/** Create the block for an app-builder palette entry (null = unknown). */
export function createAppBlock(
  key: string,
  opts: {
    businessName?: string;
    moduleName?: string; moduleSlug?: string;
    align?: string; bg?: string; cardStyle?: string;
  } = {},
): AppBlock | null {
  const base: AppBlock = {
    id: blockId(), type: "app-screen",
    align: opts.align ?? "left",
    ...(opts.bg && opts.bg !== "none" ? { bg: opts.bg } : {}),
    ...(opts.cardStyle ? { cardStyle: opts.cardStyle } : {}),
  };
  if (key === "app-screen") {
    return { ...base, type: "app-screen",
      heading: "Explore", binding: "app-screens",
      screens: DEFAULT_APP_SCREENS.map((s) => ({ ...s })) };
  }
  if (key === "custom-module") {
    if (!str(opts.moduleSlug)) return null;
    return bindCustomModuleBlock(
      { ...base, type: "custom-list", variant: "cards" },
      { name: str(opts.moduleName), slug: str(opts.moduleSlug) });
  }
  return null;
}

/**
 * App-integration registry: which page block writes/reads which app
 * record, through which flow. This is the checklist the app-builder
 * tests assert against the real flow modules — a block listed here
 * with wiring "submit"/"live-data" must have a flow that creates or
 * reads that record; content blocks must not claim a destination.
 */
export interface AppIntegration {
  blockType: string;
  app: string;
  wiring: "live-data" | "submit" | "link" | "content";
  /** Flow module under src/lib/page-flows ("" for pure content). */
  flow: string;
  /** Record table(s) the flow creates/reads. */
  records: string[];
}

export const APP_INTEGRATIONS: AppIntegration[] = [
  { blockType: "enquiry", app: "CRM", wiring: "submit",
    flow: "enquiry", records: ["leads"] },
  { blockType: "quote", app: "CRM", wiring: "submit",
    flow: "enquiry", records: ["leads"] },
  { blockType: "appointment", app: "CRM", wiring: "submit",
    flow: "enquiry", records: ["leads"] },
  { blockType: "catering", app: "CRM", wiring: "submit",
    flow: "catering", records: ["contacts", "deals", "quotes"] },
  { blockType: "support", app: "Desk", wiring: "submit",
    flow: "support", records: ["cases"] },
  { blockType: "live-menu", app: "Inventory", wiring: "live-data",
    flow: "menu", records: ["products"] },
  { blockType: "products", app: "Inventory", wiring: "live-data",
    flow: "menu", records: ["products"] },
  { blockType: "order", app: "Orders/POS/Books", wiring: "submit",
    flow: "order", records: ["pos_orders", "invoices", "products"] },
  { blockType: "reservation", app: "Reservations", wiring: "submit",
    flow: "reservation", records: ["appointments"] },
  { blockType: "newsletter", app: "Campaigns", wiring: "submit",
    flow: "newsletter", records: ["contacts"] },
  { blockType: "reviews", app: "Reviews", wiring: "live-data",
    flow: "reviews", records: ["custom_records"] },
  { blockType: "reviews-submit", app: "Reviews", wiring: "submit",
    flow: "reviews", records: ["custom_records"] },
  { blockType: "custom-list", app: "Custom modules", wiring: "live-data",
    flow: "custom-module", records: ["custom_records"] },
  { blockType: "form", app: "Forms", wiring: "submit",
    flow: "", records: ["form_submissions"] },
  { blockType: "app-screen", app: "Pages", wiring: "content",
    flow: "", records: [] },
];
