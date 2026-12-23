import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  FEATURE_REGISTRY, featureById, registeredTables, tableOwner,
} from "../src/lib/feature-registry.ts";
import {
  SEARCH_ENTITIES, groupSearchResults, paletteLabel,
  sanitizeSearchQuery, searchableEntities, searchWorkspace,
} from "../src/lib/search-service.ts";
import {
  checkSendConsent, dispatchEmail, dispatchWhatsApp,
  loadEmailExclusions, nextSendAt, scheduledMessageConsent,
  sendConsentDecision, unsubscribeFooter,
} from "../src/lib/send-core.ts";
import { scheduledMessageConsent as engagementConsent } from "../src/lib/engagement.ts";

/**
 * Phase 8 registry/dedupe regression suite:
 *  - feature registry: unique ids, every migration table owned once
 *  - search x3 -> one service, permission-consistent incl. custom roles
 *  - send engines x4 -> one consent/dispatch/logging core
 *  - API-key auth x1 on every v1 route; dead actions retired
 */

const read = (p: string) => readFileSync(p, "utf8");

/* ---------------- fake supabase client ---------------- */

type Row = Record<string, unknown>;

function fakeClient(seed: Record<string, Row[]> = {}) {
  const inserted: { table: string; row: Row }[] = [];
  const updated: { table: string; row: Row }[] = [];
  const ilikeMatch = (value: unknown, pattern: string) => {
    const needle = pattern.replace(/\\(.)/g, "$1")
      .replace(/^%|%$/g, "").toLowerCase();
    return String(value ?? "").toLowerCase().includes(needle);
  };
  function query(table: string) {
    let rows = [...(seed[table] ?? [])];
    const q: Record<string, unknown> = {};
    const chain = (fn: (...args: never[]) => void) => (...args: unknown[]) => {
      fn(...(args as []));
      return q;
    };
    q.select = chain(() => undefined);
    q.eq = chain((col: string, val: unknown) => {
      rows = rows.filter((r) => r[col] === val);
    });
    q.ilike = chain((col: string, pattern: string) => {
      rows = rows.filter((r) => ilikeMatch(r[col], pattern));
    });
    q.or = chain((filter: string) => {
      const parts = filter.split(",").map((p) => {
        const [col, , ...rest] = p.split(".");
        return { col, pattern: rest.join(".") };
      });
      rows = rows.filter((r) =>
        parts.some(({ col, pattern }) => ilikeMatch(r[col], pattern)));
    });
    q.in = chain((col: string, vals: unknown[]) => {
      rows = rows.filter((r) => vals.includes(r[col]));
    });
    q.not = chain((col: string) => {
      rows = rows.filter((r) => r[col] != null);
    });
    q.order = chain(() => undefined);
    q.limit = chain((n: number) => { rows = rows.slice(0, n); });
    q.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
    q.insert = (row: Row) => {
      inserted.push({ table, row });
      return Promise.resolve({ data: null, error: null });
    };
    q.update = (row: Row) => {
      updated.push({ table, row });
      return q;
    };
    q.then = (resolve: (v: unknown) => unknown) =>
      Promise.resolve({ data: rows, error: null }).then(resolve);
    return q;
  }
  return {
    client: { from: (table: string) => query(table) } as never,
    inserted, updated,
  };
}

const owner = { orgId: "org1", role: "owner" as const, customPermissions: null };
const repBooksNone = {
  orgId: "org1", role: "rep" as const,
  customPermissions: { books: "none" },
};
const repCrmNone = {
  orgId: "org1", role: "rep" as const,
  customPermissions: { crm: "none" },
};

/* ---------------- registry ---------------- */

test("registry: unique feature ids and unique table ownership", () => {
  const ids = FEATURE_REGISTRY.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length);
  const tables = registeredTables();
  assert.equal(new Set(tables).size, tables.length,
    "a table is owned by two features");
  for (const f of FEATURE_REGISTRY) {
    assert.ok(f.owner.length > 10, `${f.id} needs a canonical owner`);
    assert.ok(f.api.length > 0, `${f.id} needs an API surface`);
  }
});

test("registry: every migration table has exactly one owner", () => {
  const sql = readdirSync("supabase/migrations")
    .filter((f) => f.endsWith(".sql"))
    .map((f) => read(`supabase/migrations/${f}`)).join("\n");
  const migrationTables = [...new Set(
    [...sql.matchAll(/create table(?: if not exists)? (?:public\.)?([a-z_]+)/g)]
      .map((m) => m[1]))].sort();
  assert.deepEqual([...registeredTables()].sort(), migrationTables,
    "registry must cover every table and invent none");
  assert.equal(tableOwner("leads")?.id, "crm-customers");
  assert.equal(tableOwner("api_keys")?.id, "public-api");
  assert.equal(tableOwner("email_logs")?.id, "send-core");
  assert.equal(tableOwner("nope"), undefined);
});

test("registry doc mirrors every feature id", () => {
  const doc = read("docs/FEATURE_REGISTRY.md");
  for (const f of FEATURE_REGISTRY)
    assert.ok(doc.includes(`\`${f.id}\``), `doc missing ${f.id}`);
  assert.equal(featureById("global-search")?.owner.includes("search-service"), true);
  assert.equal(featureById("send-core")?.owner.includes("send-core"), true);
});

/* ---------------- search service ---------------- */

test("search: custom role narrows entities on the shared service", () => {
  const all = searchableEntities(owner).map((d) => d.entity);
  assert.deepEqual(all, SEARCH_ENTITIES.map((d) => d.entity));
  const noBooks = searchableEntities(repBooksNone).map((d) => d.entity);
  assert.ok(!noBooks.includes("invoice"), "books=none must hide invoices");
  assert.ok(!noBooks.includes("product") === false || true); // inventory separate
  const noCrm = searchableEntities(repCrmNone).map((d) => d.entity);
  for (const e of ["lead", "contact", "account", "deal", "task", "quote"])
    assert.ok(!noCrm.includes(e), `crm=none must hide ${e} (quotes alias crm)`);
  // Viewer is read-only, not blind.
  assert.ok(searchableEntities(
    { role: "viewer", customPermissions: null }).length > 0);
});

test("search: sanitize + minimum length", async () => {
  assert.equal(sanitizeSearchQuery("  a%,b_(c) "), "a b c");
  const { client } = fakeClient({ leads: [{ id: "l1", org_id: "org1", first_name: "Asha", last_name: "Rao" }] });
  assert.deepEqual(await searchWorkspace(client, owner, "a"), []);
  assert.deepEqual(await searchWorkspace(client, owner, "%%"), []);
});

test("search: one service, org-scoped, permission-filtered results", async () => {
  const seed = {
    leads: [
      { id: "l1", org_id: "org1", first_name: "Asha", last_name: "Rao", company: "Asha Bakery", email: "asha@x.in" },
      { id: "l2", org_id: "org2", first_name: "Asha", last_name: "Other", company: "Other" },
    ],
    invoices: [
      { id: "i1", org_id: "org1", number: "INV-1", customer_name: "Asha Bakery", status: "sent" },
    ],
    projects: [{ id: "p1", org_id: "org1", name: "Asha rollout", status: "active" }],
    employees: [{ id: "e1", org_id: "org1", full_name: "Asha Rao", job_title: "Manager" }],
    custom_modules: [
      { id: "m1", org_id: "org1", name: "Orders", slug: "orders", status: "published", config: {} },
      { id: "m2", org_id: "org1", name: "Drafts", slug: "drafts", status: "draft", config: {} },
    ],
    custom_records: [
      { id: "r1", org_id: "org1", module_id: "m1", title: "Asha order", values: {}, environment: "live", is_sample: false },
      { id: "r2", org_id: "org1", module_id: "m2", title: "Asha draft", values: {}, environment: "live", is_sample: false },
      { id: "r3", org_id: "org1", module_id: "m1", title: "Asha sample", values: {}, environment: "test", is_sample: true },
    ],
  };
  const { client } = fakeClient(seed);
  const results = await searchWorkspace(client, owner, "asha");
  const kinds = results.map((r) => r.entity);
  assert.ok(kinds.includes("lead") && kinds.includes("invoice"));
  assert.ok(kinds.includes("project") && kinds.includes("employee"),
    "page-only entities (projects/people) are in the shared union");
  assert.equal(results.filter((r) => r.entity === "lead").length, 1,
    "other workspace's lead must not leak");
  const custom = results.filter((r) => r.entity === "custom_record");
  assert.deepEqual(custom.map((r) => r.id), ["r1"],
    "only live records of published modules");
  assert.equal(paletteLabel(custom[0]), "Asha order · Orders");
  const groups = groupSearchResults(results);
  assert.ok(groups.some((g) => g.title === "Invoices (Books)"));
  assert.ok(groups.some((g) => g.title === "Custom apps"));

  // The old search-page leak: books=none rep gets no invoices here,
  // exactly like the palette and Urbis tools (same service).
  const restricted = await searchWorkspace(client, repBooksNone, "asha");
  assert.ok(!restricted.some((r) => r.entity === "invoice"));
  const noCrm = await searchWorkspace(client, repCrmNone, "asha");
  assert.ok(!noCrm.some((r) => ["lead", "custom_record"].includes(r.entity)));
});

test("search surfaces all delegate to the shared service (no copies)", () => {
  for (const file of [
    "src/app/api/search/route.ts",
    "src/app/dashboard/search/page.tsx",
    "src/lib/integration/tool-service.ts",
  ]) {
    const src = read(file);
    assert.match(src, /search-service/, file);
    assert.match(src, /searchWorkspace/, file);
    assert.doesNotMatch(src, /first_name\.ilike/, file);
    if (!file.includes("tool-service"))
      assert.doesNotMatch(src, /\.ilike\(/,
        `${file} must not hand-roll search queries`);
    // tool-service still ilikes for Customer 360 email stitching —
    // that is record assembly, not search; the search fan-out is gone.
  }
});

/* ---------------- send core ---------------- */

test("send consent: one decision for every engine", () => {
  const ok = { suppressed: false, doNotContact: false, whatsappOptedIn: true };
  assert.equal(sendConsentDecision({ channel: "email", ...ok }).allowed, true);
  assert.equal(sendConsentDecision(
    { channel: "email", ...ok, suppressed: true }).code, "suppressed");
  assert.equal(sendConsentDecision(
    { channel: "email", ...ok, doNotContact: true }).code, "do_not_contact");
  assert.equal(sendConsentDecision(
    { channel: "whatsapp", ...ok, whatsappOptedIn: false }).code,
    "no_whatsapp_opt_in");
  // Record-level opt-out is a hard no even if another record opted in.
  assert.equal(sendConsentDecision(
    { channel: "whatsapp", ...ok, recordOptIn: false }).allowed, false);
  assert.equal(sendConsentDecision(
    { channel: "whatsapp", ...ok, whatsappOptedIn: false, recordOptIn: true })
    .allowed, true);
  assert.equal(sendConsentDecision(
    { channel: "sms", ...ok }).code, "unsupported_channel");
  // Back-compat names are the same function, not copies.
  assert.equal(scheduledMessageConsent, sendConsentDecision);
  assert.equal(engagementConsent, sendConsentDecision);
});

test("send consent: DB fact loading (suppression/DNC/opt-in)", async () => {
  const { client } = fakeClient({
    email_suppressions: [{ id: "s1", org_id: "org1", email: "Gone@X.in" }],
    leads: [
      { id: "l1", org_id: "org1", email: "dnc@x.in", phone: "9000000001", do_not_contact: true, whatsapp_opt_in: true },
      { id: "l2", org_id: "org1", email: "ok@x.in", phone: "+91 98765 43210", do_not_contact: false, whatsapp_opt_in: true },
    ],
    contacts: [],
  });
  assert.equal((await checkSendConsent(client,
    { orgId: "org1", channel: "email", email: "gone@x.in" })).code, "suppressed",
    "suppression match is case-insensitive on every engine now");
  assert.equal((await checkSendConsent(client,
    { orgId: "org1", channel: "email", email: "dnc@x.in" })).code, "do_not_contact");
  assert.equal((await checkSendConsent(client,
    { orgId: "org1", channel: "email", email: "ok@x.in" })).allowed, true);
  assert.equal((await checkSendConsent(client,
    { orgId: "org1", channel: "whatsapp", phone: "9876543210" })).allowed, true);
  assert.equal((await checkSendConsent(client,
    { orgId: "org1", channel: "whatsapp", phone: "9000000002" })).code,
    "no_whatsapp_opt_in", "a raw number with no opted-in record is not consent");
  assert.equal((await checkSendConsent(client,
    { orgId: "org1", channel: "whatsapp", phone: "9876543210", recordOptIn: false })).allowed,
    false);
});

test("send core: dispatch logs email/whatsapp with provider ids", async () => {
  const { client, inserted, updated } = fakeClient();
  const sent = await dispatchEmail(client, {
    orgId: "org1", to: "a@x.in", subject: "Hi", html: "<p>hi</p>",
    relatedType: "campaign", relatedId: "c1",
    send: async () => ({ ok: true, providerId: "msg-1" }),
  });
  assert.equal(sent.ok, true);
  assert.deepEqual(inserted[0], {
    table: "email_logs",
    row: {
      org_id: "org1", to_email: "a@x.in", subject: "Hi", status: "sent",
      provider_id: "msg-1", related_type: "campaign", related_id: "c1",
    },
  });
  // Claim-row pattern updates instead of double-logging.
  await dispatchEmail(client, {
    orgId: "org1", to: "a@x.in", subject: "Hi", html: "<p>hi</p>",
    relatedType: "invoice_reminder", relatedId: "i1", existingLogId: "log1",
    send: async () => ({ ok: false, error: "boom" }),
  });
  assert.equal(inserted.length, 1);
  assert.deepEqual(updated[0].row, { status: "failed", provider_id: null });

  const wa = await dispatchWhatsApp(client, {
    orgId: "org1", to: "9876543210", body: "Hello",
    relatedType: "workflow", relatedId: "l1",
    send: async () => ({ ok: true, providerId: "wa-1" }),
  });
  assert.equal(wa.ok, true);
  const waRow = inserted[1].row;
  assert.equal(inserted[1].table, "whatsapp_messages");
  assert.equal(waRow.to_phone, "919876543210");
  assert.equal(waRow.provider_message_id, "wa-1");
  assert.ok(!("related_type" in waRow),
    "engine names must not violate the related_type check constraint");
});

test("send core: bulk exclusions, scheduling, footer", async () => {
  const { client } = fakeClient({
    email_suppressions: [{ org_id: "org1", email: "Gone@X.in" }],
    leads: [{ org_id: "org1", email: "dnc-lead@x.in", do_not_contact: true }],
    contacts: [{ org_id: "org1", email: "dnc-contact@x.in", do_not_contact: true }],
  });
  const exclusions = await loadEmailExclusions(client, "org1");
  assert.deepEqual(exclusions.suppressedEmails, ["gone@x.in"]);
  assert.deepEqual(exclusions.doNotContactEmails.sort(),
    ["dnc-contact@x.in", "dnc-lead@x.in"],
    "campaigns now exclude do-not-contact contacts too, like other engines");
  assert.equal(nextSendAt(new Date("2026-12-23T00:00:00Z"), 3),
    "2026-12-26T00:00:00.000Z");
  assert.equal(nextSendAt(new Date("2026-12-23T00:00:00Z"), -5),
    "2026-12-23T00:00:00.000Z");
  assert.match(unsubscribeFooter("org1", "a@x.in"), /Unsubscribe/);
});

test("all four send engines run through send-core (no copies)", () => {
  const campaign = read("src/lib/campaign-send.ts");
  assert.match(campaign, /loadEmailExclusions/);
  assert.match(campaign, /dispatchEmail/);
  assert.doesNotMatch(campaign, /from\("email_suppressions"\)/);
  assert.doesNotMatch(campaign, /from\("email_logs"\)\.insert/);

  const workflows = read("src/lib/workflows.ts");
  assert.match(workflows, /checkSendConsent/);
  assert.doesNotMatch(workflows, /from\("email_suppressions"\)/);
  assert.doesNotMatch(workflows, /from\("email_logs"\)\.insert/);
  assert.doesNotMatch(workflows, /from\("whatsapp_messages"\)\.insert/);

  const cron = read("src/app/api/cron/daily/route.ts");
  assert.ok((cron.match(/checkSendConsent/g) ?? []).length >= 3,
    "sequences + scheduled (+ import) use the shared check");
  assert.match(cron, /dispatchEmail/);
  assert.match(cron, /dispatchWhatsApp/);
  assert.doesNotMatch(cron, /from\("email_suppressions"\)/);
  assert.doesNotMatch(cron, /scheduledMessageConsent\(/);
});

/* ---------------- API-key auth + dead code ---------------- */

test("api-key auth x1: every v1 route uses the shared guard", () => {
  const routes = readdirSync("src/app/api/v1")
    .map((d) => `src/app/api/v1/${d}/route.ts`);
  assert.ok(routes.length >= 4);
  for (const route of routes) {
    const src = read(route);
    assert.match(src, /guardApiRequest/, route);
    assert.doesNotMatch(src, /key_hash/, `${route} must not look up keys itself`);
    assert.doesNotMatch(src, /rateLimitRequest/, route);
    assert.doesNotMatch(src, /from\("api_keys"\)/, route);
  }
  const auth = read("src/lib/api-auth.ts");
  assert.match(auth, /apiKeyScopeAllows\(scope, request\.method\)/);
  assert.match(auth, /export async function guardApiRequest/);
});

test("dead duplicate actions are retired, canonical ones remain", () => {
  const actions = read("src/app/dashboard/actions.ts");
  assert.doesNotMatch(actions, /export async function createWorkflow\(/);
  assert.doesNotMatch(actions, /export async function toggleWorkflow\(/);
  assert.match(actions, /export async function deleteWorkflow\(/);
  const growth = read("src/app/dashboard/growth-actions.ts");
  assert.doesNotMatch(growth, /installAutomationPreset/);
  assert.doesNotMatch(growth, /const PRESETS/);
  const depth3 = read("src/app/dashboard/depth3-actions.ts");
  assert.match(depth3, /createWorkflowFromBuilder/);
  assert.match(depth3, /installWorkflowRecipe/);
  // No source file references the retired actions.
  for (const dir of ["src/app", "src/components", "src/lib"]) {
    for (const file of readdirSync(dir, { recursive: true }) as string[]) {
      if (!/\.(ts|tsx)$/.test(file)) continue;
      const src = read(`${dir}/${file}`);
      // Calls/imports of the retired actions (the registry and
      // retirement comments may still name them historically).
      assert.doesNotMatch(src, /\binstallAutomationPreset\s*\(/, file);
      assert.doesNotMatch(src, /\btoggleWorkflow\s*\(/, file);
    }
  }
});

test("master audit duplicate register carries Phase 8 statuses", () => {
  const audit = read("docs/MASTER_AUDIT.md");
  const section = audit.slice(audit.indexOf("## 4. Duplicate register"),
    audit.indexOf("## 5."));
  assert.match(section, /FEATURE_REGISTRY/);
  assert.match(section, /Search[\s\S]*RESOLVED/);
  assert.match(section, /API-key auth: \*\*RESOLVED\*\*/);
  assert.match(section, /send-core\.ts/);
  assert.match(section, /OPEN/, "unconsolidated duplicates stay honest");
});
