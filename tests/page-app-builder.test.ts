import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { randomUUID } from "node:crypto";

/**
 * Pages as an app builder.
 *
 * Part 1: custom-module block — live public read is permission-safe
 * (published module, live/approved records, private fields withheld,
 * explicit public marking is an allowlist), visitor submit creates a
 * real custom_records row held pending, with honeypot + idempotency.
 * Part 2: app screens (in-page tabs data) + palette registry.
 * Part 3: every app integration into Pages asserted at logic level
 * against the real flow modules with an in-memory fake Supabase
 * (same pattern as tests/storefront-flows.test.ts): enquiry/quote/
 * appointment -> CRM lead, support -> Desk ticket, order -> POS +
 * Books invoice + stock, reservation -> appointment, newsletter ->
 * Campaigns contact (double opt-in), custom record -> module record.
 * No DB, no network, no real email (Resend env cleared).
 */
delete process.env.RESEND_API_KEY;
delete process.env.RESEND_FROM_EMAIL;
delete process.env.RAZORPAY_KEY_ID;
delete process.env.RAZORPAY_KEY_SECRET;
process.env.UNSUBSCRIBE_SECRET = "test-unsubscribe-secret";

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

const {
  loadPublicModule, listPublicModules, submitCustomRecord,
  publicDisplayFields, normalizeModuleFields, validateCustomRecordValues,
} = await import("../src/lib/page-flows/custom-module.ts");
const {
  APP_INTEGRATIONS, APP_PALETTE_ENTRIES, bindCustomModuleBlock,
  createAppBlock, isLiveCustomList, resolveAppScreens,
} = await import("../src/lib/page-flows/app-blocks.ts");
const { submitEnquiry } = await import("../src/lib/page-flows/enquiry.ts");
const { submitSupport } = await import("../src/lib/page-flows/support.ts");
const { submitOrder } = await import("../src/lib/page-flows/order.ts");
const { getLiveMenu } = await import("../src/lib/page-flows/menu.ts");
const { submitReservation } =
  await import("../src/lib/page-flows/reservation.ts");
const {
  buildNewsletterConfirmToken, requestNewsletterSignup,
  confirmNewsletterSignup,
} = await import("../src/lib/page-flows/newsletter.ts");

/* ---------------- in-memory fake Supabase (storefront pattern) --- */

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec =>
  v && typeof v === "object" ? (v as Rec) : {};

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
  return rec(row[head])[key];
}
function ilikeRegex(pattern: string): RegExp {
  let source = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "\\" && i + 1 < pattern.length)
      source += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    else if (ch === "%") source += ".*";
    else if (ch === "_") source += ".";
    else source += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(source + "$", "is");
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
  select(_c?: string, opts?: { count?: string; head?: boolean }) {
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
        ? String(actual) === String(value) : actual === value;
    });
    return this;
  }
  ilike(column: string, pattern: string) {
    const re = ilikeRegex(pattern);
    this.filters.push((row) =>
      typeof row[column] === "string" && re.test(row[column] as string));
    return this;
  }
  in(column: string, values: unknown[]) {
    this.filters.push((row) => values.includes(row[column]));
    return this;
  }
  is(column: string, value: unknown) {
    this.filters.push((row) => (row[column] ?? null) === value);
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
        return { data: null, error: { code: "PGRST116",
          message: `JSON object requested, ${cloned.length} rows returned` } };
      return { data: cloned[0], error: null };
    }
    if (this.unwrap === "maybeSingle") {
      if (cloned.length > 1)
        return { data: null, error: { code: "PGRST116",
          message: "multiple rows returned" } };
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
            return { data: null, error: { code: "23505",
              message: `duplicate key value violates unique constraint ` +
                `"${this.table}_${fields.join("_")}_key"` } };
        }
        inserted.push(row);
      }
      table.push(...inserted);
      return this.returning ? this.finish(inserted)
        : { data: null, error: null };
    }
    if (this.op === "update") {
      const rows = this.matching();
      for (const row of rows) {
        Object.assign(row, structuredClone(this.payload as Rec));
        row.updated_at = new Date().toISOString();
      }
      return this.returning ? this.finish(rows)
        : { data: null, error: null };
    }
    const rows = this.matching();
    const keep = table.filter((row) => !rows.includes(row));
    table.splice(0, table.length, ...keep);
    return this.returning ? this.finish(rows) : { data: null, error: null };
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

const CLASS_FIELDS = [
  { key: "class_name", label: "Class name", type: "text", required: true },
  { key: "timing", label: "Timing", type: "text" },
  { key: "fee", label: "Monthly fee", type: "currency" },
  { key: "level", label: "Level", type: "select",
    options: ["Beginner", "Advanced"] },
  { key: "trainer_email", label: "Trainer email", type: "email" },
  { key: "trainer_phone", label: "Trainer phone", type: "phone" },
  { key: "internal_notes", label: "Internal notes", type: "textarea" },
  { key: "cost_price", label: "Cost price", type: "currency" },
  { key: "status", label: "Status", type: "select",
    options: ["pending", "approved", "rejected"] },
];

function seededFake(): FakeSupabase {
  const fake = new FakeSupabase();
  fake.seed("organizations", [{
    id: ORG, name: "Charan Coco", slug: "charan-coco", gstin: null,
    composition_scheme: false, settings: {},
  }]);
  fake.seed("organization_members", [
    { org_id: ORG, profile_id: "owner-1", role: "owner",
      profiles: { email: "owner@example.com" } },
  ]);
  fake.seed("profiles", [{ id: "owner-1", email: "owner@example.com" }]);
  fake.seed("products", [
    { id: "prod-coffee", org_id: ORG, name: "Filter Coffee",
      description: "Strong and hot", price_paise: 19900, stock_quantity: 10,
      unit: "cup", sku: "COF-1", active: true, category: "Coffee",
      dietary_tags: [], gst_rate: 5, menu_published: true },
  ]);
  fake.seed("custom_modules", [
    { id: "mod-classes", org_id: ORG, name: "Classes", slug: "classes",
      status: "published", fields: CLASS_FIELDS },
    { id: "mod-draft", org_id: ORG, name: "Secret Draft", slug: "secret-draft",
      status: "draft", fields: CLASS_FIELDS },
    { id: "mod-other-org", org_id: "org-2", name: "Classes", slug: "classes",
      status: "published", fields: CLASS_FIELDS },
  ]);
  const record = (over: Rec): Rec => ({
    org_id: ORG, module_id: "mod-classes", environment: "live",
    is_sample: false, created_at: "2026-12-20T00:00:00Z", ...over,
  });
  fake.seed("custom_records", [
    record({ id: "rec-yoga", title: "Morning Yoga",
      values: { class_name: "Morning Yoga", timing: "6 AM", fee: 999,
        level: "Beginner", trainer_email: "trainer@example.com",
        trainer_phone: "9876543210", internal_notes: "pay trainer late",
        cost_price: 400, status: "approved" } }),
    record({ id: "rec-pending", title: "Pending Pilates",
      values: { class_name: "Pending Pilates", status: "pending" } }),
    record({ id: "rec-private", title: "Private Session",
      values: { class_name: "Private Session", status: "private" } }),
    record({ id: "rec-test", title: "Test Class", environment: "test",
      is_sample: true, values: { class_name: "Test Class", status: "approved" } }),
    record({ id: "rec-internal", title: "Staff Training",
      values: { class_name: "Staff Training", timing: "9 PM" } }),
    { id: "rec-other-org", org_id: "org-2", module_id: "mod-other-org",
      environment: "live", is_sample: false, title: "Other Org Class",
      values: { class_name: "Other Org Class", status: "approved" },
      created_at: "2026-12-20T00:00:00Z" },
  ]);
  return fake;
}

const liveBlock = (over: Rec = {}): Rec => ({
  id: "blk-1", type: "custom-list", moduleSlug: "classes",
  moduleName: "Classes", liveRecords: true, allowSubmit: true, ...over,
});

/* ---------------- Part 1: custom-module live read ---------------- */

test("custom-module: live read shows approved/live records, withholds private fields", async () => {
  const fake = seededFake();
  const data = await loadPublicModule(fake as never, ORG, liveBlock());
  assert.equal(data.ok, true);
  assert.equal(data.module?.slug, "classes");
  assert.deepEqual(data.records.map((r) => r.id).sort(),
    ["rec-internal", "rec-yoga"],
    "pending/private/test/other-org records never leak");
  const yoga = data.records.find((r) => r.id === "rec-yoga")!;
  assert.equal(yoga.values.class_name, "Morning Yoga");
  assert.equal(yoga.values.fee, 999);
  for (const leaked of ["trainer_email", "trainer_phone",
    "internal_notes", "cost_price", "status"])
    assert.ok(!(leaked in yoga.values), `${leaked} must never render publicly`);
  assert.deepEqual(data.fields.map((f) => f.key),
    ["class_name", "timing", "fee", "level"]);
  // Submit form may collect contact fields (write-only).
  assert.ok(data.formFields.some((f) => f.key === "trainer_email"));
  assert.ok(!data.formFields.some((f) => f.key === "status"),
    "visitors can never set moderation status");
});

test("custom-module: unbound block and draft module read nothing", async () => {
  const fake = seededFake();
  const unbound = await loadPublicModule(fake as never, ORG,
    liveBlock({ liveRecords: false, allowSubmit: false }));
  assert.equal(unbound.module, null,
    "naming a module without owner opt-in stays static block copy");
  assert.equal(unbound.records.length, 0);
  const draft = await loadPublicModule(fake as never, ORG,
    liveBlock({ moduleSlug: "secret-draft" }));
  assert.equal(draft.module, null, "draft module is not public");
  const missing = await loadPublicModule(fake as never, ORG,
    liveBlock({ moduleSlug: "nope" }));
  assert.equal(missing.module, null);
  assert.ok(missing.warnings.length, "missing module is reported, not faked");
});

test("custom-module: explicit public marking is an allowlist; private stays hidden", () => {
  const fields = normalizeModuleFields([
    { key: "name", label: "Name", type: "text", public: true },
    { key: "price", label: "Price", type: "currency" },
    { key: "customer_email", label: "Customer email", type: "text",
      public: true },
    { key: "owner", label: "Owner", type: "user", public: true },
  ]);
  assert.deepEqual(publicDisplayFields(fields).map((f) => f.key), ["name"],
    "only marked fields show, and a marked email/user field still hides");
});

test("custom-module: palette can pick any published module of the org", async () => {
  const fake = seededFake();
  const modules = await listPublicModules(fake as never, ORG);
  assert.deepEqual(modules, [{ name: "Classes", slug: "classes" }],
    "draft + other-org modules excluded");
});

test("custom-module: submit creates a pending record; duplicate + honeypot safe", async () => {
  const fake = seededFake();
  const payload = {
    moduleSlug: "classes", consent: true, startedAt: startedAt(),
    idempotencyKey: "cm-1",
    values: { class_name: "Evening Zumba", timing: "7 PM", fee: "1499",
      level: "Beginner", trainer_email: "zumba@example.com",
      status: "approved", evil_unknown: "x" },
  };
  const first = await submitCustomRecord(fake as never, ORG,
    payload as never, { rateLimit: false });
  assert.equal(first.ok, true, JSON.stringify(first.error ?? first.steps));
  assert.ok(first.ids.record_id);
  const created = fake.rows("custom_records")
    .find((r) => r.id === first.ids.record_id)!;
  assert.equal(created.org_id, ORG);
  assert.equal(created.module_id, "mod-classes");
  assert.equal(created.title, "Evening Zumba");
  const v = rec(created.values);
  assert.equal(v.status, "pending",
    "visitor can never self-approve into the live list");
  assert.equal(v.fee, 1499, "currency coerced to number");
  assert.ok(!("evil_unknown" in v), "unknown keys are dropped, not stored");
  assert.equal(fake.rows("notifications").length, 1,
    "owner notified to approve");

  const again = await submitCustomRecord(fake as never, ORG,
    payload as never, { rateLimit: false });
  assert.equal(again.duplicate, true);
  assert.equal(again.ids.record_id, first.ids.record_id);
  assert.equal(fake.rows("custom_records")
    .filter((r) => r.title === "Evening Zumba").length, 1,
    "double submit creates exactly one record");

  // Pending submission does not appear in the live list.
  const data = await loadPublicModule(fake as never, ORG, liveBlock());
  assert.ok(!data.records.some((r) => r.title === "Evening Zumba"));

  const bot = await submitCustomRecord(fake as never, ORG, {
    ...payload, idempotencyKey: "cm-bot", honeypot: "spam",
    values: { class_name: "Bot Class" },
  } as never, { rateLimit: false });
  assert.equal(bot.bot, true);
  assert.ok(!fake.rows("custom_records")
    .some((r) => r.title === "Bot Class"), "honeypot creates nothing");
});

test("custom-module: submit validation rejects bad select/email/missing required", async () => {
  const fake = seededFake();
  const bad = await submitCustomRecord(fake as never, ORG, {
    moduleSlug: "classes", consent: true, startedAt: startedAt(),
    idempotencyKey: "cm-bad",
    values: { level: "Expert", trainer_email: "not-an-email" },
  } as never, { rateLimit: false });
  assert.equal(bad.ok, false);
  assert.equal(bad.error?.code, "validation");
  assert.ok(bad.error?.fields?.class_name, "required field enforced");
  assert.ok(bad.error?.fields?.level, "select options enforced");
  assert.ok(bad.error?.fields?.trainer_email, "email format enforced");
  const { errors } = validateCustomRecordValues(
    normalizeModuleFields(CLASS_FIELDS), { fee: "lots" });
  assert.ok(errors.fee, "non-numeric currency rejected");
});

/* ---------------- Part 2: screens + palette registry ------------- */

test("app screens: resolveAppScreens dedupes, anchors only, caps count", () => {
  const screens = resolveAppScreens({ screens: [
    { label: "Browse", target: "#section-services" },
    { label: "Browse", target: "https://evil.example.com" },
    { label: "", body: "no label" },
    { id: "help", label: "Help", target: "#section-support", cta: "Get help" },
  ] });
  assert.equal(screens.length, 3);
  assert.equal(new Set(screens.map((s) => s.id)).size, 3, "ids unique");
  assert.equal(screens[0].target, "#section-services");
  assert.equal(screens[1].target, "",
    "off-page URL dropped — screens never leave the page");
  assert.equal(screens[2].cta, "Get help");
});

test("palette registry: app entries create real bound blocks", () => {
  assert.deepEqual(APP_PALETTE_ENTRIES.map((e) => e.key),
    ["custom-module", "app-screen"]);
  const bound = createAppBlock("custom-module",
    { moduleName: "Classes", moduleSlug: "classes" })!;
  assert.equal(bound.type, "custom-list");
  assert.equal(isLiveCustomList(bound), true);
  assert.deepEqual(bound.items, [], "no sample items pretending to be data");
  assert.equal(createAppBlock("custom-module", {}), null,
    "live entry without a module creates nothing");
  const screens = createAppBlock("app-screen", {})!;
  assert.equal(screens.type, "app-screen");
  assert.ok(resolveAppScreens(screens).length >= 3);
  const rebound = bindCustomModuleBlock(
    { id: "x", type: "custom-list", items: [{ name: "Sample" }] },
    { name: "Classes", slug: "classes" });
  assert.equal(rebound.liveRecords, true);
  assert.deepEqual(rebound.items, []);
  assert.equal(isLiveCustomList(
    { type: "custom-list", moduleSlug: "classes" }), false,
    "legacy/Urbis block naming a module is not live until owner opts in");
});

/* ---------------- Part 3: per-app integration verdicts ----------- */

test("integration registry: every submit/live block names its flow + records", () => {
  for (const entry of APP_INTEGRATIONS) {
    if (entry.wiring === "content") {
      assert.deepEqual(entry.records, [],
        `${entry.blockType} is content and must not claim a destination`);
    } else {
      assert.ok(entry.records.length,
        `${entry.blockType} must name the record it creates/reads`);
    }
  }
  const byType = new Map(APP_INTEGRATIONS.map((e) => [e.blockType, e]));
  assert.deepEqual(byType.get("order")?.records,
    ["pos_orders", "invoices", "products"]);
  assert.deepEqual(byType.get("custom-list")?.records, ["custom_records"]);
});

test("enquiry/quote/appointment -> CRM lead (extra fields in message)", async () => {
  for (const [label, message] of [
    ["enquiry", "Subject: Enquiry\nNeed details"],
    ["quote", "Subject: Quote request\nservice: Deep cleaning\nbudget: 5000"],
    ["appointment", "Subject: Appointment request\nservice: Haircut\ndate: 2026-12-28\ntime: 10:00"],
  ] as const) {
    const fake = seededFake();
    const res = await submitEnquiry(fake as never, ORG, {
      name: "Asha Rao", phone: "9876543210", email: "asha@example.com",
      message, consent: true, startedAt: startedAt(),
      idempotencyKey: `enq-${label}`,
    } as never, { rateLimit: false });
    assert.equal(res.ok, true, `${label}: ${JSON.stringify(res.error ?? res.steps)}`);
    assert.equal(fake.rows("leads").length, 1, `${label} creates one CRM lead`);
    const lead = fake.rows("leads")[0];
    assert.equal(lead.org_id, ORG);
    assert.equal(lead.source, "website");
    assert.equal(lead.email, "asha@example.com");
  }
});

test("support -> Desk ticket (cases row, ticket code returned)", async () => {
  const fake = seededFake();
  const res = await submitSupport(fake as never, ORG, {
    name: "Asha Rao", email: "asha@example.com", phone: "9876543210",
    issue: "Order never arrived", category: "order", priority: "high",
    message: "Waited 40 minutes, nothing came.",
    idempotencyKey: "sup-app-1", startedAt: startedAt(),
  } as never);
  assert.equal(res.ok, true, JSON.stringify(res.warnings));
  assert.equal(fake.rows("cases").length, 1, "Desk ticket created");
  assert.match(String(fake.rows("cases")[0].subject), /Order never arrived/);
  assert.equal(fake.rows("cases")[0].priority, "high",
    "visitor-chosen priority reaches the Desk ticket");
  assert.match(String(res.ids.ticketCode), /^SUP-[A-Z0-9]{6}$/);
});

test("inventory menu live + order -> POS order, Books invoice, stock deducted", async () => {
  const fake = seededFake();
  const menu = await getLiveMenu(fake as never, ORG);
  assert.equal(menu.ok, true);
  assert.deepEqual(menu.items.map((i) => i.id), ["prod-coffee"],
    "live menu reads Inventory products");
  const res = await submitOrder(fake as never, ORG, {
    name: "Asha Rao", phone: "9876543210", email: "asha@example.com",
    orderType: "pickup", paymentMethod: "cod",
    items: [{ productId: "prod-coffee", qty: 2 }],
    idempotencyKey: "ord-app-1", startedAt: startedAt(),
  } as never, { rateLimit: false, baseUrl: "https://example.com" });
  assert.equal(res.ok, true, JSON.stringify(res.error ?? res.steps));
  assert.equal(fake.rows("pos_orders").length, 1, "POS order created");
  assert.equal(fake.rows("invoices").length, 1, "Books GST invoice created");
  assert.equal(fake.rows("products")[0].stock_quantity, 8,
    "Inventory stock deducted 10 -> 8");
});

test("reservation -> appointment booking record", async () => {
  const fake = seededFake();
  const date = new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
  const res = await submitReservation(fake as never, ORG, {
    name: "Asha Rao", phone: "9876543210", email: "asha@example.com",
    date, time: "19:00", partySize: 4,
    idempotencyKey: "res-app-1", startedAt: startedAt(),
  } as never, { rateLimit: false, baseUrl: "https://example.com" });
  assert.equal(res.ok, true, JSON.stringify(res.error ?? res.steps));
  assert.equal(fake.rows("appointments").length, 1,
    "reservation lands on the calendar/appointments");
});

test("newsletter -> Campaigns contact only after double opt-in confirm", async () => {
  const fake = seededFake();
  const request = await requestNewsletterSignup(fake as never, ORG, {
    email: "asha@example.com", name: "Asha Rao", consent: true,
    confirmUrlBase: "https://example.com/newsletter/confirm",
    startedAt: startedAt(),
  } as never);
  assert.equal(request.ok, false,
    "Resend unconfigured in tests: opt-in email honestly fails");
  const contact = fake.rows("contacts")
    .find((c) => c.email === "asha@example.com")!;
  assert.ok(contact, "Campaigns contact created pending");
  assert.equal(rec(contact.custom_values).newsletter_status, "pending");
  const token = buildNewsletterConfirmToken(ORG, "asha@example.com")!;
  const confirmed = await confirmNewsletterSignup(fake as never, ORG,
    { email: "asha@example.com", token });
  assert.equal(confirmed.ok, true, JSON.stringify(confirmed.warnings));
  assert.equal(rec(contact.custom_values).newsletter_status, "confirmed",
    "confirm click subscribes the contact Campaigns sends to");
});
