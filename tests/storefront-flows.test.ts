import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { randomUUID } from "node:crypto";
import { extractBriefSpec } from "../src/lib/urbis/brief-spec.ts";
import {
  coherenceContextFor, generateGuidedPage, type PageBlock,
} from "../src/lib/urbis/generate.ts";
import { buildSitePlan, generateSiteFromPlan } from "../src/lib/urbis/site-plan.ts";
import { validateSite } from "../src/lib/urbis/validate-site.ts";

/**
 * Storefront integration suite.
 *
 * Part 1: Ram's integration prompt (reconstructed faithfully below)
 * must generate every functional block with the exact briefed nav.
 * Part 2: the page-flow logic (order / reservation / reviews /
 * newsletter / support tracking / QA owner gate) against an
 * in-memory fake Supabase client — no DB, no network, no real email
 * (Resend/Razorpay env is cleared, so sends fail honestly and the
 * flows must still record their core records).
 *
 * Several page-flow modules import via the "@/..." alias and
 * rate-limit imports next/headers, neither of which plain
 * `node --test` resolves. A tiny loader hook maps the alias to src/
 * (adding .ts) and stubs next/headers (headers() throws outside a
 * request, which callers already catch), so the real modules load
 * unmodified. Flow modules are therefore imported dynamically,
 * after register().
 */
delete process.env.RESEND_API_KEY;
delete process.env.RESEND_FROM_EMAIL;
delete process.env.RAZORPAY_KEY_ID;
delete process.env.RAZORPAY_KEY_SECRET;
process.env.UNSUBSCRIBE_SECRET = "storefront-test-secret-not-a-real-secret";

const SRC_ROOT = new URL("../src/", import.meta.url).href;
const loaderSource = [
  "export async function resolve(spec, ctx, next) {",
  '  if (spec === "next/headers") return { shortCircuit: true,',
  '    url: "data:text/javascript," + encodeURIComponent(',
  '      "export async function headers() { throw new Error(\\"no request\\"); }" +',
  '      "export async function cookies() { throw new Error(\\"no request\\"); }") };',
  '  if (spec.startsWith("@/"))',
  "    return next(new URL(spec.slice(2) + '.ts', " +
    JSON.stringify(SRC_ROOT) + ").href, ctx);",
  '  if ((spec.startsWith("./") || spec.startsWith("../")) &&',
  "      !/\\.[a-z]+$/.test(spec)) {",
  '    try { return await next(spec + ".ts", ctx); } catch {}',
  "  }",
  "  return next(spec, ctx);",
  "}",
].join("\n");
register("data:text/javascript," + encodeURIComponent(loaderSource));

const { getLiveMenu } = await import("../src/lib/page-flows/menu.ts");
const { submitOrder } = await import("../src/lib/page-flows/order.ts");
const { submitReservation } =
  await import("../src/lib/page-flows/reservation.ts");
const { submitReview, listApprovedReviews } =
  await import("../src/lib/page-flows/reviews.ts");
const {
  buildNewsletterConfirmToken, verifyNewsletterConfirmToken,
  requestNewsletterSignup, confirmNewsletterSignup,
} = await import("../src/lib/page-flows/newsletter.ts");
const { submitSupport, trackTicket } =
  await import("../src/lib/page-flows/support.ts");
const { assertOrgOwner } = await import("../src/lib/page-flows/qa.ts");

/* ------------------------------------------------------------------ */
/* Ram's integration prompt, reconstructed faithfully: ROLE senior     */
/* engineer, coffee shop [Shop Name] in [City], exact nav, hero /      */
/* story / live menu / gallery of 8 / reviews / location / footer      */
/* (IG, FB, newsletter), and the 10 wired flows.                       */
/* ------------------------------------------------------------------ */
const INTEGRATION_PROMPT = [
  "ROLE: You are a senior engineer. Design and build a complete, working " +
    "storefront website for a coffee shop called [Shop Name] in [City], " +
    "integrated end to end with our CRM, POS, Books, Desk, Campaigns, " +
    "Automation and Analytics — not a static brochure.",
  "Nav: Menu, Order, Reserve, Catering, Support, Reviews, Contact.",
  "Sections, in order: Hero: full-width photo, tagline \"[your tagline]\", " +
    "buttons \"View Menu\" and \"Order Online\". Our story: a short story " +
    "of the shop and where the beans come from. Live menu: the menu synced " +
    "from inventory with categories Coffee, Tea, Pastries and Seasonal " +
    "Specials, live prices, dietary badges and sold-out items marked. " +
    "Gallery: a grid of 8 photos. Customer reviews: real reviews with " +
    "star ratings. Location and opening hours: address, hours, phone and " +
    "a map. Footer: Instagram and Facebook links, newsletter signup and " +
    "copyright.",
  "Functional flows, all wired to real records: " +
    "(1) Online ordering with add to cart and checkout — the order lands " +
    "in POS, stock is deducted and a Books GST invoice is created. " +
    "(2) Table reservation with date, time and party size; parties of 8 " +
    "or more need approval before confirmation. " +
    "(3) Enquiry form — enquiries become CRM leads with UTM attribution " +
    "and enter a follow-up cadence. " +
    "(4) Catering and custom orders — creates a CRM deal and sends a quote. " +
    "(5) Support ticket with ticket tracking by code and email. " +
    "(6) Newsletter signup with double opt-in confirmation email. " +
    "(7) Submit a review with a star rating, held for approval; low " +
    "ratings raise a support ticket. " +
    "(8) WhatsApp click-to-chat button, and customers who message the " +
    "MENU keyword on WhatsApp get the live menu. " +
    "(9) Analytics events for page views and conversions on every flow. " +
    "(10) An owner QA panel to run test submissions for every flow and " +
    "delete the test data.",
  "Vibe: warm and cozy. Palette: espresso brown, cream and sage green. " +
    "Serif headings with a clean sans-serif body. Responsive, fast, " +
    "accessible, no placeholder text anywhere.",
].join("\n");

const EXPECTED_NAV =
  ["Menu", "Order", "Reserve", "Catering", "Support", "Reviews", "Contact"];
const FUNCTIONAL_BLOCKS = [
  "live-menu", "order", "reservation", "enquiry", "catering", "support",
  "reviews-submit", "newsletter", "whatsapp-cta", "location", "gallery",
  "reviews",
];
const CTX = {
  orgName: "Charan Coco",
  phone: "9876543210",
  email: "hello@example.com",
  address: "12 MG Road, Kochi",
};
const PLACEHOLDER_LITERALS = ["[Shop Name]", "[City]", "[your tagline]"];

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec =>
  v && typeof v === "object" ? (v as Rec) : {};
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function assertNoPlaceholders(value: unknown, where: string) {
  const json = JSON.stringify(value);
  for (const literal of PLACEHOLDER_LITERALS)
    assert.ok(!json.includes(literal), `${where} must not contain ${literal}`);
}

function assertBriefFaithful(blocks: PageBlock[], where: string) {
  const types = blocks.map((b) => b.type);
  for (const type of FUNCTIONAL_BLOCKS)
    assert.ok(types.includes(type),
      `${where}: missing functional block "${type}" (got ${types.join(",")})`);
  assert.equal(types[0], "hero", `${where}: hero first`);
  assert.equal(types[types.length - 1], "footer", `${where}: footer last`);
  assert.equal(new Set(types).size, types.length,
    `${where}: no duplicate block types (${types.join(",")})`);

  const navOf = (type: string) =>
    arr(blocks.find((b) => b.type === type)?.navLinks)
      .map((l) => String(rec(l).label));
  assert.deepEqual(navOf("hero"), EXPECTED_NAV, `${where}: hero nav exact`);
  assert.deepEqual(navOf("footer"), EXPECTED_NAV, `${where}: footer nav exact`);

  const gallery = blocks.find((b) => b.type === "gallery")!;
  assert.equal(gallery.requestedCount, 8, `${where}: gallery requestedCount`);
  assert.equal(arr(gallery.images).length, 8, `${where}: gallery photo count`);

  const liveMenu = blocks.find((b) => b.type === "live-menu")!;
  assert.equal(liveMenu.source, "inventory", `${where}: live menu bound`);
  assert.deepEqual(liveMenu.items, [],
    `${where}: live menu carries no hard-coded items`);
  const order = blocks.find((b) => b.type === "order")!;
  assert.equal(order.cart, true, `${where}: order declares cart`);
  assert.equal(order.checkout, true, `${where}: order declares checkout`);
  const support = blocks.find((b) => b.type === "support")!;
  assert.equal(support.tracking, true, `${where}: support tracking declared`);
  const newsletter = blocks.find((b) => b.type === "newsletter")!;
  assert.equal(newsletter.doubleOptIn, true,
    `${where}: newsletter double opt-in declared`);
  const reviewsSubmit = blocks.find((b) => b.type === "reviews-submit")!;
  assert.ok(arr(reviewsSubmit.fields).some((f) => rec(f).key === "stars"),
    `${where}: reviews-submit has a stars field`);
  const whatsapp = blocks.find((b) => b.type === "whatsapp-cta")!;
  assert.match(String(whatsapp.href), /^https:\/\/wa\.me\/919876543210/,
    `${where}: whatsapp click-to-chat href`);
  const footer = blocks[blocks.length - 1];
  assert.deepEqual(footer.social, ["Instagram", "Facebook"],
    `${where}: footer socials`);
  assertNoPlaceholders(blocks, `${where} blocks`);
}

function assertValidatorClean(
  blocks: PageBlock[], title: string,
  seo: { seoTitle?: string; seoDescription?: string }, where: string,
) {
  const issues = validateSite(
    [{ slug: "home", title, ...seo, blocks }],
    coherenceContextFor(INTEGRATION_PROMPT, "Charan Coco"));
  const flowNav = issues.filter((i) =>
    i.code === "missing-flow-block" || i.code === "nav-mismatch");
  assert.deepEqual(flowNav, [],
    `${where}: no missing-flow/nav errors (${JSON.stringify(flowNav)})`);
  assert.deepEqual(issues.filter((i) => i.severity === "error"), [],
    `${where}: validator errors (${JSON.stringify(issues)})`);
}

/* ------------------------- generation ------------------------------ */

test("integration prompt spec: exact nav, all flows, gallery 8, placeholders are slots", () => {
  const spec = extractBriefSpec(INTEGRATION_PROMPT);
  assert.equal(spec.integration, true);
  assert.equal(spec.explicit, true);
  assert.deepEqual(spec.nav, EXPECTED_NAV);
  assert.deepEqual(spec.placeholders, ["Shop Name", "City", "your tagline"]);
  assert.equal(spec.businessName, null, "[Shop Name] is a slot, not a name");
  assert.equal(spec.city, null, "[City] is a slot, not a city");
  assert.deepEqual(spec.galleryCount, { min: 8, max: 8 });
  assert.deepEqual(spec.flows.map((f) => f.key), [
    "live-menu", "order", "reservation", "enquiry", "catering", "support",
    "reviews-submit", "newsletter", "whatsapp-cta", "location", "gallery",
    "reviews", "analytics",
  ]);
  const opt = (key: string, name: string) =>
    spec.flows.find((f) => f.key === key)?.options[name];
  assert.equal(opt("order", "cart"), true);
  assert.equal(opt("order", "checkout"), true);
  assert.equal(opt("support", "tracking"), true);
  assert.equal(opt("newsletter", "doubleOptIn"), true);
  assert.equal(opt("gallery", "count"), 8);
  assert.equal(opt("analytics", "pageViews"), true);
  assert.equal(opt("analytics", "conversions"), true);
  assert.deepEqual(spec.social, ["Instagram", "Facebook"]);
});

test("integration prompt: guided generation emits every functional block, exact nav, validator clean", () => {
  const draft = generateGuidedPage(INTEGRATION_PROMPT, "Charan Coco", {}, CTX);
  assertBriefFaithful(draft.blocks, "guided draft");
  assertValidatorClean(draft.blocks, draft.title,
    { seoTitle: draft.meta.seoTitle, seoDescription: draft.meta.seoDescription },
    "guided draft");
  assert.equal(draft.meta.analytics?.enabled, true, "analytics marker on");
  assert.equal(draft.meta.analytics?.pageViews, true);
  assert.equal(draft.meta.analytics?.conversions, true);
  assert.deepEqual(draft.meta.nav, EXPECTED_NAV);
  assertNoPlaceholders(
    { title: draft.title, seoTitle: draft.meta.seoTitle,
      seoDescription: draft.meta.seoDescription },
    "guided draft title/SEO");
  const hero = draft.blocks[0];
  assert.deepEqual(arr(hero.buttons).map((b) => rec(b).label),
    ["View Menu", "Order Online"]);
});

test("integration prompt: plan -> site generation emits every functional block, exact nav, validator clean", () => {
  const plan = buildSitePlan(
    { prompt: INTEGRATION_PROMPT, fallbackName: "Charan Coco" });
  const verified = Array.from({ length: 10 }, (_, i) =>
    `https://images.example.com/coffee-${i}.jpg`);
  const site = generateSiteFromPlan(plan, { ...CTX, verifiedImages: verified });
  const home = site.pages.find((p) => p.slug === "home")!;
  assertBriefFaithful(home.blocks, "built site");
  assert.deepEqual(
    site.validation.filter((i) =>
      i.code === "missing-flow-block" || i.code === "nav-mismatch"), [],
    "built site: no missing-flow/nav errors");
  assert.deepEqual(site.validation.filter((i) => i.severity === "error"), [],
    `built site validation errors: ${JSON.stringify(site.validation)}`);
  assertNoPlaceholders(site.pages, "built site pages");
});

test("same integration prompt twice: different design, both brief-faithful", () => {
  const a = generateGuidedPage(INTEGRATION_PROMPT, "Charan Coco", {}, CTX);
  const b = generateGuidedPage(INTEGRATION_PROMPT, "Charan Coco", {}, CTX);
  assertBriefFaithful(a.blocks, "generation 1");
  assertBriefFaithful(b.blocks, "generation 2");
  assert.notEqual(a.meta.seed, b.meta.seed, "fresh seed/nonce per generation");

  // Design signature excludes seed and block ids: layout, radius,
  // shade-rotated surface/accent, hero copy and block variants.
  const signature = (d: typeof a) => JSON.stringify({
    theme: d.theme, layout: d.meta.layout,
    radius: d.design.radius, surface: d.design.surface,
    accent: d.design.accent, muted: d.design.muted,
    heroSub: d.blocks[0].sub,
    variants: d.blocks.map((x) => `${x.type}:${String(x.variant ?? "")}`),
    subs: d.blocks.map((x) => String(x.sub ?? "")),
  });
  assert.notEqual(signature(a), signature(b),
    "consecutive generations must not be identical/hardcoded-looking");

  // Brief anchors survive the variation in both.
  for (const d of [a, b]) {
    assert.equal(d.design.bg, "#FAF3E3", "cream bg from brief palette");
    assert.equal(d.design.brand, "#3B2314", "espresso brand from brief");
    assert.equal(d.design.headingFont, "serif");
    assert.equal(d.design.bodyFont, "instrument");
    assert.deepEqual(d.blocks.map((x) => x.type),
      a.blocks.map((x) => x.type), "same block structure/order");
    assertValidatorClean(d.blocks, d.title,
      { seoTitle: d.meta.seoTitle, seoDescription: d.meta.seoDescription },
      "repeat generation");
  }
});

/* ------------------------------------------------------------------ */
/* Minimal chainable fake Supabase client (in-memory tables).          */
/* Supports the surface the page flows use: select/insert/update/      */
/* delete, eq/ilike/like/in, order/limit, single/maybeSingle,          */
/* count-exact head, json-path eq ("values->>status"), unique          */
/* constraints the flows rely on for idempotency, and storage stub.    */
/* ------------------------------------------------------------------ */

const UNIQUE: Record<string, string[][]> = {
  page_flow_submissions: [["org_id", "flow", "idempotency_key"]],
  pos_orders: [["org_id", "idempotency_key"], ["org_id", "order_number"]],
  appointments: [["org_id", "idempotency_key"]],
  invoices: [["org_id", "number"]],
  custom_modules: [["org_id", "slug"]],
  contacts: [["org_id", "email"]],
};
const INSERT_DEFAULTS: Record<string, Rec> = {
  cases: { status: "open" },
  contacts: { custom_values: {} },
};

function jsonPathValue(row: Rec, column: string): unknown {
  if (!column.includes("->>")) return row[column];
  const [head, key] = column.split("->>");
  const nested = rec(row[head]);
  return nested[key];
}

function ilikeRegex(pattern: string, caseInsensitive: boolean): RegExp {
  let source = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "\\" && i + 1 < pattern.length) {
      source += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    } else if (ch === "%") source += ".*";
    else if (ch === "_") source += ".";
    else source += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(source + "$", caseInsensitive ? "is" : "s");
}

interface FakeResult {
  data: unknown;
  error: { code?: string; message: string } | null;
  count?: number | null;
}

class FakeQuery implements PromiseLike<FakeResult> {
  private op: "select" | "insert" | "update" | "delete" = "select";
  private payload: Rec | Rec[] | null = null;
  private filters: ((row: Rec) => boolean)[] = [];
  private returning = false;
  private countExact = false;
  private headOnly = false;
  private orderBy: { column: string; ascending: boolean } | null = null;
  private limitN: number | null = null;
  private unwrap: "single" | "maybeSingle" | null = null;
  private executed: Promise<FakeResult> | null = null;

  private db: FakeSupabase;
  private table: string;
  constructor(db: FakeSupabase, table: string) {
    this.db = db;
    this.table = table;
  }

  select(_columns?: string, opts?: { count?: string; head?: boolean }) {
    if (this.op === "select") {
      this.countExact = opts?.count === "exact";
      this.headOnly = opts?.head === true;
    } else this.returning = true;
    return this;
  }
  insert(rows: Rec | Rec[]) { this.op = "insert"; this.payload = rows; return this; }
  update(patch: Rec) { this.op = "update"; this.payload = patch; return this; }
  delete() { this.op = "delete"; return this; }
  eq(column: string, value: unknown) {
    this.filters.push((row) => {
      const actual = jsonPathValue(row, column);
      return column.includes("->>")
        ? String(actual) === String(value)
        : actual === value;
    });
    return this;
  }
  ilike(column: string, pattern: string) {
    const re = ilikeRegex(pattern, true);
    this.filters.push((row) =>
      typeof row[column] === "string" && re.test(row[column] as string));
    return this;
  }
  like(column: string, pattern: string) {
    const re = ilikeRegex(pattern, false);
    this.filters.push((row) =>
      typeof row[column] === "string" && re.test(row[column] as string));
    return this;
  }
  in(column: string, values: unknown[]) {
    this.filters.push((row) => values.includes(row[column]));
    return this;
  }
  order(column: string, opts?: { ascending?: boolean }) {
    this.orderBy = { column, ascending: opts?.ascending !== false };
    return this;
  }
  limit(n: number) { this.limitN = n; return this; }
  single() { this.unwrap = "single"; return this; }
  maybeSingle() { this.unwrap = "maybeSingle"; return this; }

  then<TResult1 = FakeResult, TResult2 = never>(
    onfulfilled?: ((value: FakeResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    this.executed ??= Promise.resolve().then(() => this.execute());
    return this.executed.then(onfulfilled, onrejected);
  }

  private matching(): Rec[] {
    let rows = this.db.rows(this.table)
      .filter((row) => this.filters.every((f) => f(row)));
    if (this.orderBy) {
      const { column, ascending } = this.orderBy;
      rows = [...rows].sort((x, y) => {
        const cmp = String(x[column] ?? "").localeCompare(String(y[column] ?? ""));
        return ascending ? cmp : -cmp;
      });
    }
    if (this.limitN != null) rows = rows.slice(0, this.limitN);
    return rows;
  }

  private finish(rows: Rec[]): FakeResult {
    const cloned = structuredClone(rows);
    if (this.unwrap === "single") {
      if (cloned.length !== 1)
        return { data: null, error: {
          code: "PGRST116",
          message: `JSON object requested, ${cloned.length} rows returned`,
        } };
      return { data: cloned[0], error: null };
    }
    if (this.unwrap === "maybeSingle") {
      if (cloned.length > 1)
        return { data: null, error: {
          code: "PGRST116", message: "multiple rows returned" } };
      return { data: cloned[0] ?? null, error: null };
    }
    return { data: cloned, error: null };
  }

  private execute(): FakeResult {
    const table = this.db.table(this.table);
    if (this.op === "select") {
      const rows = this.matching();
      if (this.headOnly)
        return { data: null, error: null,
                 count: this.countExact ? rows.length : null };
      const result = this.finish(rows);
      if (this.countExact) result.count = rows.length;
      return result;
    }
    if (this.op === "insert") {
      const incoming = (Array.isArray(this.payload)
        ? this.payload : [this.payload ?? {}]) as Rec[];
      const inserted: Rec[] = [];
      for (const raw of incoming) {
        const now = new Date().toISOString();
        const row: Rec = {
          ...(INSERT_DEFAULTS[this.table] ?? {}),
          ...structuredClone(raw),
          id: raw.id ?? randomUUID(),
          created_at: raw.created_at ?? now,
          updated_at: raw.updated_at ?? now,
        };
        for (const fields of UNIQUE[this.table] ?? []) {
          if (fields.some((f) => row[f] == null)) continue;
          const clash = [...table, ...inserted].some((existing) =>
            fields.every((f) => existing[f] === row[f]));
          if (clash)
            return { data: null, error: {
              code: "23505",
              message: `duplicate key value violates unique constraint ` +
                `"${this.table}_${fields.join("_")}_key" (${fields.join(",")})`,
            } };
        }
        inserted.push(row);
      }
      table.push(...inserted);
      return this.returning
        ? this.finish(inserted)
        : { data: null, error: null };
    }
    if (this.op === "update") {
      const rows = this.matching();
      for (const row of rows) {
        Object.assign(row, structuredClone(this.payload as Rec));
        row.updated_at = new Date().toISOString();
      }
      return this.returning
        ? this.finish(rows)
        : { data: null, error: null };
    }
    // delete
    const rows = this.matching();
    const keep = table.filter((row) => !rows.includes(row));
    table.splice(0, table.length, ...keep);
    return this.returning
      ? this.finish(rows)
      : { data: null, error: null };
  }
}

class FakeSupabase {
  private tables = new Map<string, Rec[]>();
  storage = {
    from: (_bucket: string) => ({
      upload: async () => ({ data: { path: "fake" }, error: null }),
    }),
  };
  table(name: string): Rec[] {
    if (!this.tables.has(name)) this.tables.set(name, []);
    return this.tables.get(name)!;
  }
  rows(name: string): Rec[] { return this.table(name); }
  seed(name: string, rows: Rec[]) { this.table(name).push(...rows); return this; }
  from(name: string) { return new FakeQuery(this, name); }
}

const ORG = "org-1";
const startedAt = () => String(Date.now() - 10_000);

function seededFake(): FakeSupabase {
  const fake = new FakeSupabase();
  fake.seed("organizations", [{
    id: ORG, name: "Charan Coco", slug: "charan-coco", gstin: null,
    composition_scheme: false, settings: {},
  }]);
  fake.seed("organization_members", [
    { org_id: ORG, profile_id: "owner-1", role: "owner",
      profiles: { email: "owner@example.com" } },
    { org_id: ORG, profile_id: "admin-1", role: "admin",
      profiles: { email: "admin@example.com" } },
    { org_id: ORG, profile_id: "member-1", role: "member",
      profiles: { email: "member@example.com" } },
  ]);
  fake.seed("profiles", [
    { id: "owner-1", email: "owner@example.com" },
    { id: "admin-1", email: "admin@example.com" },
    { id: "member-1", email: "member@example.com" },
  ]);
  fake.seed("products", [
    { id: "prod-coffee", org_id: ORG, name: "Filter Coffee",
      description: "Strong and hot", price_paise: 19900, stock_quantity: 10,
      unit: "cup", sku: "COF-1", active: true, category: "Coffee",
      dietary_tags: ["vegan"], gst_rate: 5, menu_published: true },
    { id: "prod-cake", org_id: ORG, name: "Banana Cake",
      description: "Sold out today", price_paise: 14900, stock_quantity: 0,
      unit: "slice", sku: "CAK-1", active: true, category: "Pastries",
      dietary_tags: [], gst_rate: 5, menu_published: true },
    { id: "prod-hidden", org_id: ORG, name: "Secret Blend",
      description: null, price_paise: 29900, stock_quantity: 5,
      unit: "cup", sku: null, active: true, category: "Coffee",
      dietary_tags: [], gst_rate: 5, menu_published: false },
    { id: "prod-inactive", org_id: ORG, name: "Old Roast",
      description: null, price_paise: 9900, stock_quantity: 5,
      unit: "cup", sku: null, active: false, category: "Coffee",
      dietary_tags: [], gst_rate: 5, menu_published: true },
  ]);
  return fake;
}

/* ------------------------- flow logic ------------------------------ */

test("live menu: soldOut flag from stock, unpublished/inactive hidden", async () => {
  const fake = seededFake();
  const menu = await getLiveMenu(fake as never, ORG);
  assert.equal(menu.ok, true);
  assert.deepEqual(menu.items.map((i) => i.id).sort(),
    ["prod-cake", "prod-coffee"]);
  const cake = menu.items.find((i) => i.id === "prod-cake")!;
  assert.equal(cake.soldOut, true, "stock 0 => soldOut");
  assert.equal(menu.soldOutCount, 1);
  const coffee = menu.items.find((i) => i.id === "prod-coffee")!;
  assert.equal(coffee.soldOut, false);
  assert.equal(coffee.pricePaise, 19900);
  assert.deepEqual(coffee.dietaryTags, ["vegan"]);
});

const orderPayload = (over: Rec = {}) => ({
  name: "Asha Rao", phone: "9876543210", email: "asha@example.com",
  orderType: "pickup", paymentMethod: "cod",
  items: [{ productId: "prod-coffee", qty: 2 }],
  idempotencyKey: "order-key-1", startedAt: startedAt(), ...over,
});
const orderOptions = { rateLimit: false, baseUrl: "https://example.com" };

test("order: double submit with same idempotency key dedupes (one POS order, one invoice, stock once)", async () => {
  const fake = seededFake();
  const first = await submitOrder(
    fake as never, ORG, orderPayload() as never, orderOptions);
  assert.equal(first.ok, true, JSON.stringify(first.error ?? first.steps));
  assert.ok(first.ids.pos_order_id, "POS order created");
  assert.ok(first.ids.invoice_id, "Books invoice created");
  assert.ok(first.ids.contact_id, "contact created");
  assert.equal(first.data?.subtotalPaise, 39800);
  assert.equal(first.data?.taxPaise, 1990, "5% GST");
  assert.equal(first.data?.totalPaise, 41790);
  assert.equal(fake.rows("products")
    .find((p) => p.id === "prod-coffee")?.stock_quantity, 8,
    "stock deducted once (10 -> 8)");

  const second = await submitOrder(
    fake as never, ORG, orderPayload() as never, orderOptions);
  assert.equal(second.ok, true);
  assert.equal(second.duplicate, true, "second submit recognised as duplicate");
  assert.equal(second.ids.pos_order_id, first.ids.pos_order_id,
    "duplicate returns the original order");
  assert.equal(second.data?.orderNumber, first.data?.orderNumber);
  assert.equal(fake.rows("pos_orders").length, 1, "exactly one POS order");
  assert.equal(fake.rows("invoices").length, 1, "exactly one Books invoice");
  assert.equal(fake.rows("products")
    .find((p) => p.id === "prod-coffee")?.stock_quantity, 8,
    "stock not deducted twice");
  assert.equal(fake.rows("page_flow_submissions").length, 1,
    "exactly one submission claim");
});

test("order: sold-out item is rejected, no order record, stock untouched", async () => {
  const fake = seededFake();
  const soldOut = await submitOrder(fake as never, ORG, orderPayload({
    idempotencyKey: "order-key-soldout",
    items: [{ productId: "prod-cake", qty: 1 }],
  }) as never, orderOptions);
  assert.equal(soldOut.ok, false);
  assert.equal(soldOut.error?.code, "sold_out");
  assert.match(soldOut.error?.message ?? "", /Banana Cake/);
  assert.equal(fake.rows("pos_orders").length, 0);
  assert.equal(fake.rows("invoices").length, 0);

  const tooMany = await submitOrder(fake as never, ORG, orderPayload({
    idempotencyKey: "order-key-toomany",
    items: [{ productId: "prod-coffee", qty: 11 }],
  }) as never, orderOptions);
  assert.equal(tooMany.ok, false);
  assert.equal(tooMany.error?.code, "sold_out");
  assert.equal(fake.rows("products")
    .find((p) => p.id === "prod-coffee")?.stock_quantity, 10,
    "stock untouched by rejected orders");
});

test("reservation: party of 8 creates approval (pending), party of 7 does not (confirmed)", async () => {
  const fake = seededFake();
  const date = new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
  const base = {
    name: "Asha Rao", phone: "9876543210", email: "asha@example.com",
    date, time: "19:00", startedAt: startedAt(),
  };
  const large = await submitReservation(fake as never, ORG,
    { ...base, partySize: 8, idempotencyKey: "res-8" } as never,
    { rateLimit: false, baseUrl: "https://example.com" });
  assert.equal(large.ok, true, JSON.stringify(large.error ?? large.steps));
  assert.equal(large.data?.confirmationState, "pending_approval");
  assert.ok(large.data?.approvalId, "approval id returned for party >= 8");
  assert.equal(fake.rows("approvals").length, 1);
  assert.equal(fake.rows("approvals")[0].status, "pending");
  assert.match(String(fake.rows("approvals")[0].title), /party of 8/);

  const small = await submitReservation(fake as never, ORG,
    { ...base, partySize: 7, idempotencyKey: "res-7" } as never,
    { rateLimit: false, baseUrl: "https://example.com" });
  assert.equal(small.ok, true, JSON.stringify(small.error ?? small.steps));
  assert.equal(small.data?.confirmationState, "confirmed");
  assert.equal(small.data?.approvalId, null);
  assert.equal(fake.rows("approvals").length, 1,
    "no approval created below the threshold");
  assert.equal(fake.rows("appointments").length, 2,
    "both reservations booked on the calendar");
});

test("reviews: 5 stars pending with no ticket; 3 stars private with Desk ticket", async () => {
  const fake = seededFake();
  const five = await submitReview(fake as never, ORG, {
    stars: 5, text: "Best filter coffee in town.", name: "Asha Rao",
    email: "asha@example.com", idempotencyKey: "rev-5",
    startedAt: startedAt(),
  });
  assert.equal(five.ok, true, JSON.stringify(five.warnings));
  assert.equal(five.status, "pending", "5-star review held for approval");
  assert.equal(five.ids.ticketId, undefined, "no ticket for a 5-star review");
  assert.equal(fake.rows("cases").length, 0);

  const three = await submitReview(fake as never, ORG, {
    stars: 3, text: "Coffee was cold and service slow.", name: "Vikram Nair",
    email: "vikram@example.com", idempotencyKey: "rev-3",
    startedAt: startedAt(),
  });
  assert.equal(three.ok, true, JSON.stringify(three.warnings));
  assert.equal(three.status, "private", "<=3 stars never published");
  assert.ok(three.ids.ticketId, "low review auto-creates a Desk ticket");
  assert.equal(fake.rows("cases").length, 1);
  assert.match(String(fake.rows("cases")[0].subject), /Low review \(3/);

  const statuses = fake.rows("custom_records")
    .map((r) => rec(r.values).status).sort();
  assert.deepEqual(statuses, ["pending", "private"]);
  const approved = await listApprovedReviews(fake as never, ORG);
  assert.equal(approved.count, 0,
    "pending/private reviews never leak into the public list");
});

test("newsletter token: verifies, expires, rejects tamper/wrong org/wrong email", () => {
  const now = Date.now();
  const token = buildNewsletterConfirmToken(ORG, "asha@example.com", now);
  assert.ok(token, "token issued when secret configured");
  assert.equal(verifyNewsletterConfirmToken(ORG, "asha@example.com", token!, now), true);
  assert.equal(
    verifyNewsletterConfirmToken(ORG, "ASHA@example.com", token!, now), true,
    "email match is case-insensitive");

  const expired = buildNewsletterConfirmToken(
    ORG, "asha@example.com", now - 8 * 86400_000);
  assert.equal(
    verifyNewsletterConfirmToken(ORG, "asha@example.com", expired!, now),
    false, "token older than the 7-day TTL is expired");

  const tampered = token!.slice(0, -2) +
    (token!.endsWith("00") ? "11" : "00");
  assert.equal(
    verifyNewsletterConfirmToken(ORG, "asha@example.com", tampered, now),
    false, "tampered signature rejected");
  assert.equal(
    verifyNewsletterConfirmToken("other-org", "asha@example.com", token!, now),
    false, "token is bound to the org");
  assert.equal(
    verifyNewsletterConfirmToken(ORG, "other@example.com", token!, now),
    false, "token is bound to the email");
  assert.equal(verifyNewsletterConfirmToken(ORG, "asha@example.com", "", now),
    false);
  assert.equal(
    verifyNewsletterConfirmToken(ORG, "asha@example.com", "not-a-token", now),
    false);
});

test("newsletter double opt-in: request stays pending, expired link rejected, confirm subscribes once", async () => {
  const fake = seededFake();
  fake.seed("email_suppressions",
    [{ org_id: ORG, email: "asha@example.com" }]);

  const request = await requestNewsletterSignup(fake as never, ORG, {
    email: "asha@example.com", name: "Asha Rao", consent: true,
    confirmUrlBase: "https://example.com/newsletter/confirm",
    startedAt: startedAt(),
  });
  // Resend is unconfigured in tests, so the opt-in email honestly
  // fails — the contract under test is that nobody is subscribed yet.
  assert.equal(request.ok, false);
  assert.match(request.error ?? "", /opt_in_email_failed/);
  const contact = fake.rows("contacts")
    .find((c) => c.email === "asha@example.com")!;
  assert.equal(rec(contact.custom_values).newsletter_status, "pending",
    "request alone does not subscribe (double opt-in)");
  assert.equal(fake.rows("email_suppressions").length, 1,
    "prior opt-out not cleared before confirmation");

  const expired = buildNewsletterConfirmToken(
    ORG, "asha@example.com", Date.now() - 8 * 86400_000)!;
  const rejected = await confirmNewsletterSignup(fake as never, ORG,
    { email: "asha@example.com", token: expired });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error, "invalid_or_expired_token");
  assert.equal(rec(contact.custom_values).newsletter_status, "pending",
    "expired link does not subscribe");

  const token = buildNewsletterConfirmToken(ORG, "asha@example.com")!;
  const confirmed = await confirmNewsletterSignup(fake as never, ORG,
    { email: "asha@example.com", token });
  assert.equal(confirmed.ok, true, JSON.stringify(confirmed.warnings));
  assert.equal(rec(contact.custom_values).newsletter_status, "confirmed");
  assert.equal(fake.rows("email_suppressions").length, 0,
    "opt-out cleared only after the confirm click");
  assert.ok(confirmed.ids.segmentId, "Newsletter segment ensured");
  assert.ok(confirmed.ids.leadId, "Campaigns lead ensured");
  assert.equal(confirmed.couponScheduled, true,
    "+24h welcome coupon scheduled");
  assert.equal(fake.rows("workflow_delayed_runs").length, 1);

  const again = await confirmNewsletterSignup(fake as never, ORG,
    { email: "asha@example.com", token });
  assert.equal(again.ok, true);
  assert.equal(again.alreadyConfirmed, true);
  assert.equal(fake.rows("workflow_delayed_runs").length, 1,
    "re-confirm does not schedule a second coupon");
});

test("trackTicket: unknown code, wrong email and bad email all return the identical generic error", async () => {
  const fake = seededFake();
  const submitted = await submitSupport(fake as never, ORG, {
    name: "Asha Rao", email: "asha@example.com",
    issue: "Order never arrived", message: "Waited 40 minutes, nothing came.",
    idempotencyKey: "sup-1", startedAt: startedAt(),
  });
  assert.equal(submitted.ok, true, JSON.stringify(submitted.warnings));
  const code = submitted.ids.ticketCode!;
  assert.match(code, /^SUP-[A-Z0-9]{6}$/);

  const found = await trackTicket(fake as never, ORG,
    { ticketId: code, email: "asha@example.com" });
  assert.equal(found.ok, true);
  assert.equal(found.ticket?.ticketCode, code);
  assert.equal(found.ticket?.status, "open");

  const wrongEmail = await trackTicket(fake as never, ORG,
    { ticketId: code, email: "someone-else@example.com" });
  const unknownCode = await trackTicket(fake as never, ORG,
    { ticketId: "SUP-ZZZZZZ", email: "asha@example.com" });
  const badEmail = await trackTicket(fake as never, ORG,
    { ticketId: code, email: "not-an-email" });
  const wrongEmailById = await trackTicket(fake as never, ORG,
    { ticketId: submitted.ids.ticketId!, email: "someone-else@example.com" });

  // Enumeration-safe: byte-identical failures, no ticket payload, and
  // the error never says whether the code or the email was wrong.
  for (const miss of [wrongEmail, unknownCode, badEmail, wrongEmailById]) {
    assert.equal(miss.ok, false);
    assert.equal(miss.ticket, undefined);
    assert.deepEqual(miss, unknownCode);
  }
  assert.match(unknownCode.error ?? "", /could not find a ticket matching/);
});

test("QA gate: assertOrgOwner accepts owner, rejects member/admin/unknown/other-org", async () => {
  const fake = seededFake();
  const owner = await assertOrgOwner(fake as never, ORG, "owner-1");
  assert.equal(owner.ok, true);
  assert.equal(owner.role, "owner");

  for (const [label, orgId, userId] of [
    ["member", ORG, "member-1"],
    ["admin (default)", ORG, "admin-1"],
    ["unknown user", ORG, "nobody-1"],
    ["owner of another org", "other-org", "owner-1"],
    ["no user", ORG, ""],
  ] as const) {
    const gate = await assertOrgOwner(fake as never, orgId, userId);
    assert.equal(gate.ok, false, `${label} must be rejected`);
    assert.match(gate.error ?? "", /forbidden/, label);
  }

  const adminAllowed = await assertOrgOwner(
    fake as never, ORG, "admin-1", { allowAdmin: true });
  assert.equal(adminAllowed.ok, true, "allowAdmin admits admin explicitly");
  const memberAllowed = await assertOrgOwner(
    fake as never, ORG, "member-1", { allowAdmin: true });
  assert.equal(memberAllowed.ok, false, "allowAdmin still rejects members");
});
