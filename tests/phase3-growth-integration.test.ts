import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFileSync } from "node:fs";
import { toCsv, neutralizeFormulaCell } from "../src/lib/csv.ts";
import {
  campaignAudience, summarizeInsights,
} from "../src/lib/integration/insights.ts";
import {
  buildWhatsAppPayload, resolveTemplateParams, templatePlaceholderCount,
} from "../src/lib/whatsapp.ts";
import {
  parseDateRange, filterByDateRange, truncationNotice,
} from "../src/lib/analytics-range.ts";
import {
  suggestMapping, unmappedHeaders, mappedRow, importErrorCsv, parseMapping,
} from "../src/lib/import-mapping.ts";
import {
  scheduleTriggerDue, scheduleTriggerKey, istCalendar, EVENT_DEFS,
  WORKFLOW_TRIGGERS,
} from "../src/lib/integration/events-core.ts";
import { assembleCustomer360 } from "../src/lib/integration/customer360.ts";

/**
 * Phase 3-C growth + Phase 4 integration regression suite.
 * Fake DB only; Resend fetch stubbed. Covers docs/audit/
 * cross-app-test-matrix.md rows 1-17.
 */
register(
  "data:text/javascript," + encodeURIComponent(`
    import { pathToFileURL } from "node:url";
    import { join } from "node:path";
    export async function resolve(specifier, context, next) {
      if (specifier === "@/lib/supabase/server")
        return { url: "data:text/javascript," + encodeURIComponent(
          "export async function createServiceClient(){ throw new Error('no svc in test'); }" +
          "export async function createClient(){ throw new Error('no client in test'); }"),
          shortCircuit: true };
      if (specifier.startsWith("@/")) {
        let p = join(process.cwd(), "src", specifier.slice(2));
        if (!/\\.(ts|tsx|js|mjs|json)$/.test(p)) p += ".ts";
        return { url: pathToFileURL(p).href, shortCircuit: true };
      }
      if ((specifier.startsWith("./") || specifier.startsWith("../")) &&
          !/\\.(ts|tsx|js|mjs|json)$/.test(specifier))
        return next(specifier + ".ts", context);
      return next(specifier, context);
    }`),
  import.meta.url,
);
const wf = await import("../src/lib/workflows.ts");
const events = await import("../src/lib/integration/events.ts");
const campaignSend = await import("../src/lib/campaign-send.ts");

const read = (p: string) =>
  readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const ORG = "11111111-1111-4111-8111-111111111111";
type Row = Record<string, unknown>;

/* ---------------- fake supabase ---------------- */
function fakeDb(seed: Record<string, Row[]> = {}, opts: {
  unique?: Record<string, string[]>;
} = {}) {
  const tables = new Map<string, Row[]>(
    Object.entries(seed).map(([k, v]) => [k, v.map((r) => ({ ...r }))]));
  let seq = 0;
  const rows = (t: string) => {
    if (!tables.has(t)) tables.set(t, []);
    return tables.get(t)!;
  };
  class Q {
    op = "select"; filters: ((r: Row) => boolean)[] = [];
    payload: Row | Row[] | null = null; singleFlag = false;
    limitN = Infinity; rangeFrom = 0; ignoreDup = false;
    countHead = false; table: string;
    constructor(table: string) { this.table = table; }
    select(_cols?: string, o?: { count?: string; head?: boolean }) {
      if (o?.head) this.countHead = true;
      return this;
    }
    insert(p: Row | Row[]) { this.op = "insert"; this.payload = p; return this; }
    upsert(p: Row | Row[], o: { ignoreDuplicates?: boolean } = {}) {
      this.op = "upsert"; this.payload = p;
      this.ignoreDup = !!o.ignoreDuplicates; return this;
    }
    update(p: Row) { this.op = "update"; this.payload = p; return this; }
    delete() { this.op = "delete"; return this; }
    eq(k: string, v: unknown) { this.filters.push((r) => r[k] === v); return this; }
    is(k: string, v: unknown) { this.filters.push((r) => (r[k] ?? null) === v); return this; }
    in(k: string, vs: unknown[]) { this.filters.push((r) => vs.includes(r[k])); return this; }
    not() { return this; }
    or(expr: string) {
      // Minimal PostgREST or(): comma parts col.eq.val (no nested and()).
      if (expr.includes("status.eq.queued")) {
        this.filters.push((r) =>
          r.status === "queued" || r.status === "sending");
      } else if (!expr.includes("and(")) {
        const parts = expr.split(",").map((part) => {
          const [col, , ...rest] = part.split(".");
          return (r: Row) => String(r[col]) === rest.join(".");
        });
        this.filters.push((r) => parts.some((f) => f(r)));
      }
      return this;
    }
    ilike(k: string, pat: string) {
      const s = pat.replaceAll("%", "").toLowerCase();
      this.filters.push((r) =>
        String(r[k] ?? "").toLowerCase().includes(s));
      return this;
    }
    contains() { return this; }
    gte(k: string, v: string) { this.filters.push((r) => String(r[k]) >= v); return this; }
    lt(k: string, v: string) { this.filters.push((r) => String(r[k]) < v); return this; }
    lte(k: string, v: string) { this.filters.push((r) => String(r[k]) <= v); return this; }
    order() { return this; }
    limit(n: number) { this.limitN = n; return this; }
    range(from: number, to: number) {
      this.rangeFrom = from; this.limitN = to - from + 1; return this;
    }
    maybeSingle() { this.singleFlag = true; return this.exec(); }
    single() { this.singleFlag = true; return this.exec(); }
    then(res: (v: unknown) => void, rej?: (e: unknown) => void) {
      return this.exec().then(res, rej);
    }
    async exec() {
      const match = (r: Row) => this.filters.every((f) => f(r));
      if (this.op === "insert" || this.op === "upsert") {
        const list = Array.isArray(this.payload) ? this.payload : [this.payload!];
        const out: Row[] = [];
        for (const item of list) {
          const uq = opts.unique?.[this.table];
          if (uq && item[uq[0]] != null &&
              rows(this.table).some((r) => uq.every((k) => r[k] === item[k]))) {
            if (this.op === "upsert" && this.ignoreDup) continue;
            return { data: null, error: {
              message: `duplicate key value violates unique constraint "${this.table}_uidx"` } };
          }
          const row = {
            id: `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`,
            correlation_id: `corr-${seq}`,
            created_at: new Date().toISOString(),
            ...(this.table === "event_outbox" ? {
              attempts: 0, locked_at: null,
              next_attempt_at: new Date().toISOString(),
            } : {}),
            ...item };
          rows(this.table).push(row); out.push(row);
        }
        return { data: this.singleFlag ? (out[0] ?? null) : out, error: null };
      }
      if (this.op === "update") {
        const hit = rows(this.table).filter(match);
        for (const r of hit) Object.assign(r, this.payload);
        return { data: this.singleFlag ? (hit[0] ?? null) : hit, error: null };
      }
      if (this.op === "delete") {
        const keep = rows(this.table).filter((r) => !match(r));
        tables.set(this.table, keep);
        return { data: null, error: null };
      }
      const hit = rows(this.table).filter(match);
      if (this.countHead) return { data: null, count: hit.length, error: null };
      const page = hit.slice(this.rangeFrom, this.rangeFrom + this.limitN);
      return { data: this.singleFlag ? (page[0] ?? null) : page,
               count: hit.length, error: null };
    }
  }
  return { tables, from: (t: string) => new Q(t) };
}

/* ---------------- CSV formula injection ---------------- */

test("export CSV neutralizes spreadsheet formulas, keeps numbers", () => {
  assert.equal(neutralizeFormulaCell("=cmd|' /C calc'!A0"), "'=cmd|' /C calc'!A0");
  assert.equal(neutralizeFormulaCell("+2+2"), "'+2+2");
  assert.equal(neutralizeFormulaCell("@SUM(A1:A9)"), "'@SUM(A1:A9)");
  assert.equal(neutralizeFormulaCell("-2+3"), "'-2+3");
  assert.equal(neutralizeFormulaCell("\t=1+1"), "'\t=1+1");
  assert.equal(neutralizeFormulaCell("-42.5"), "-42.5");
  assert.equal(neutralizeFormulaCell(-42.5), "-42.5");
  assert.equal(neutralizeFormulaCell("Priya Sharma"), "Priya Sharma");
  const csv = toCsv(["name", "amount"], [["=HYPERLINK(x)", 100], ["Acme, Inc", -5]]);
  assert.match(csv, /'=HYPERLINK/);
  assert.match(csv, /"Acme, Inc",-5/);
});

/* ---------------- campaign audience ---------------- */

test("campaign audience: subscribers need recorded opt-in; all dedupes", () => {
  const leads = [
    { id: "l1", email: "asha@example.com", source: "website", status: "new", score: 80 },
    { id: "l2", email: "blocked@example.com", source: "website", status: "new", score: 90 },
  ];
  const contacts = [
    { id: "c1", email: "asha@example.com", lifecycle_stage: "customer", email_opt_in: true },
    { id: "c2", email: "sub@example.com", lifecycle_stage: "lead", email_opt_in: true },
    { id: "c3", email: "noopt@example.com", lifecycle_stage: "lead", email_opt_in: false },
    { id: "c4", email: "cust@example.com", lifecycle_stage: "customer", email_opt_in: false },
  ];
  const base = { leads, contacts, suppressedEmails: ["blocked@example.com"],
    doNotContactEmails: [] as string[] };
  const subs = campaignAudience({ ...base, segment: { audience: "subscribers" } });
  assert.deepEqual(subs.eligible.map((r) => r.email).sort(),
    ["asha@example.com", "sub@example.com"]);
  const all = campaignAudience({ ...base, segment: { audience: "all" } });
  // asha once (lead wins), blocked excluded, everyone else in.
  assert.equal(all.eligible.filter((r) => r.email === "asha@example.com").length, 1);
  assert.equal(all.eligible.find((r) => r.email === "asha@example.com")?._kind, "lead");
  assert.equal(all.excluded, 1);
  assert.equal(all.byKind.lead, 1);
  const legacy = campaignAudience({ ...base, segment: {} });
  assert.deepEqual(legacy.eligible.map((r) => r.id), ["l1"]); // leads-only default
  const saved = campaignAudience({ ...base,
    segment: { audience: "contacts", lifecycle: "customer" } });
  assert.deepEqual(saved.eligible.map((r) => r.id).sort(), ["c1", "c4"]);
});

test("campaign chunked send queues, resumes, never double-mails", async () => {
  process.env.RESEND_API_KEY = "test-key";
  process.env.RESEND_FROM_EMAIL = "hello@example.com";
  const sentTo: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as
      { to?: string | string[] };
    sentTo.push(...(Array.isArray(body.to) ? body.to : body.to ? [body.to] : []));
    return new Response(JSON.stringify({ id: `re-${sentTo.length}` }),
      { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  try {
    const people = Array.from({ length: 5 }, (_, i) => ({
      id: `lead-${i}`, org_id: ORG, first_name: `P${i}`,
      email: `p${i}@example.com`, source: "website", status: "new",
      score: 50, do_not_contact: false, created_at: `2026-12-0${i + 1}`,
    }));
    const db = fakeDb({
      organizations: [{ id: ORG, name: "Acme", slug: "acme", settings: {} }],
      campaigns: [{ id: "camp-1", org_id: ORG, name: "Festive",
        subject: "Hi", blocks: [], segment: { audience: "leads" },
        ab_split_percent: 50, sent_at: null, sent_count: 0 }],
      leads: people, contacts: [], email_suppressions: [],
    });
    const first = await campaignSend.sendCampaignCore(db as never, {
      orgId: ORG, orgName: "Acme", campaignId: "camp-1", chunkSize: 2 });
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.sent, 2);
    assert.equal(first.remaining, 3);
    assert.equal(first.audience, 5);
    const second = await campaignSend.sendCampaignCore(db as never, {
      orgId: ORG, orgName: "Acme", campaignId: "camp-1", chunkSize: 2 });
    assert.equal(second.ok && second.resumed, true);
    assert.equal(second.ok && second.remaining, 1);
    const third = await campaignSend.sendCampaignCore(db as never, {
      orgId: ORG, orgName: "Acme", campaignId: "camp-1", chunkSize: 2 });
    assert.equal(third.ok && third.remaining, 0);
    assert.equal(new Set(sentTo).size, 5); // nobody twice
    const fourth = await campaignSend.sendCampaignCore(db as never, {
      orgId: ORG, orgName: "Acme", campaignId: "camp-1" });
    assert.equal(fourth.ok, false);
    assert.equal(!fourth.ok && fourth.code, "already_sent");
    const members = db.tables.get("campaign_members") ?? [];
    assert.equal(members.filter((m) => m.status === "sent").length, 5);
  } finally {
    globalThis.fetch = realFetch;
  }
});

/* ---------------- forms funnel ---------------- */

test("forms funnel counts all submissions, not latest 20", () => {
  const page = read("src/app/dashboard/forms/page.tsx");
  assert.match(page, /count: "exact", head: true/);
  assert.match(page, /completionCounts/);
  assert.doesNotMatch(page, /subs\.filter\(\(x\) => x\.form_id/);
});

/* ---------------- WhatsApp ---------------- */

test("whatsapp template params resolve and build Meta payload", () => {
  assert.equal(templatePlaceholderCount("Hi {{1}}, order {{2}}"), 2);
  assert.deepEqual(
    resolveTemplateParams({ body: "Hi {{1}}, order {{2}} ships {{3}}",
      values: ["", "A-9", "today"], record: { first_name: "Asha" } }),
    ["Asha", "A-9", "today"]);
  assert.equal(resolveTemplateParams({ body: "Hi {{1}} {{2}}",
    values: [], record: { first_name: "Asha" } }), null);
  const payload = buildWhatsAppPayload({
    to: "919876543210", body: "x", templateName: "order_update",
    templateParams: ["Asha", "A-9"], templateLanguage: "en" }) as {
      template: { language: { code: string };
        components: { parameters: { text: string }[] }[] } };
  assert.equal(payload.template.language.code, "en");
  assert.deepEqual(
    payload.template.components[0].parameters.map((p) => p.text),
    ["Asha", "A-9"]);
  const hook = read("src/app/api/webhooks/whatsapp/route.ts");
  assert.match(hook, /captured unknown sender/);
  assert.match(hook, /source: "whatsapp"/);
  assert.match(hook, /isWhatsAppOptOutKeyword\(text\)/);
});

/* ---------------- automation branching / schedule / delay ---------------- */

test("branch markers expand nested; decision picks a side", () => {
  const expanded = wf.expandBranches([
    { type: "branch", field: "status", operator: "eq", value: "qualified" },
    { type: "create_task", title: "hot" },
    { type: "else" },
    { type: "branch", field: "score", operator: "gt", value: "50" },
    { type: "create_task", title: "warm" },
    { type: "end_branch" },
    { type: "end_branch" },
    { type: "log_activity", subject: "always" },
  ]);
  assert.equal(expanded.length, 2);
  assert.equal((expanded[0].then as Row[]).length, 1);
  assert.equal((expanded[0].else as Row[])[0].type, "branch");
  assert.equal(wf.branchDecision(expanded[0], { status: "qualified" }).take, "then");
  assert.equal(wf.branchDecision(expanded[0], { status: "new" }).take, "else");
});

test("branch live run executes only the matching side + tail", async () => {
  const db = fakeDb({});
  const results = await wf.runWorkflowActions(db as never, ORG, [
    { type: "branch", field: "status", operator: "eq", value: "qualified" },
    { type: "create_task", title: "Hot follow-up" },
    { type: "else" },
    { type: "create_task", title: "Nurture" },
    { type: "end_branch" },
    { type: "log_activity", subject: "branched" },
  ], { id: "lead-1", status: "new", name: "Asha" },
  { triggerEvent: "lead.created", workflowId: "wf-branch" });
  const titles = (db.tables.get("tasks") ?? []).map((t) => t.title);
  assert.deepEqual(titles, ["Nurture"]);
  assert.match(results.join(" "), /did not match/);
  assert.equal((db.tables.get("activities") ?? []).length, 1);
});

test("delay granularity: minutes, until-time IST, cap", () => {
  const now = new Date("2026-12-23T00:00:00.000Z"); // 05:30 IST
  assert.equal(wf.delayRunAt({ type: "delay", minutes: 15 }, now).toISOString(),
    "2026-12-23T00:15:00.000Z");
  assert.equal(wf.delayRunAt({ type: "delay", hours: 2 }, now).toISOString(),
    "2026-12-23T02:00:00.000Z");
  // 09:00 IST today = 03:30Z.
  assert.equal(wf.delayRunAt({ type: "delay", until_time: "09:00" }, now).toISOString(),
    "2026-12-23T03:30:00.000Z");
  // 04:00 IST already passed -> tomorrow.
  assert.equal(wf.delayRunAt({ type: "delay", until_time: "04:00" }, now).toISOString(),
    "2026-12-23T22:30:00.000Z");
  assert.ok(wf.delayRunAt({ type: "delay", days: 90 }, now).getTime()
    <= now.getTime() + 30 * 86400000);
});

test("schedule triggers: daily always, weekly Monday IST, keyed", () => {
  assert.ok((WORKFLOW_TRIGGERS as readonly string[]).includes("schedule.daily"));
  assert.ok(EVENT_DEFS["schedule.weekly"].workflowEvent);
  const monday = new Date("2026-12-21T04:00:00.000Z"); // Mon 09:30 IST
  const tuesday = new Date("2026-12-22T04:00:00.000Z");
  assert.equal(istCalendar(monday).weekday, 1);
  assert.equal(scheduleTriggerDue("schedule.weekly", monday), true);
  assert.equal(scheduleTriggerDue("schedule.weekly", tuesday), false);
  assert.equal(scheduleTriggerDue("schedule.daily", tuesday), true);
  assert.equal(scheduleTriggerKey("schedule.daily", ORG, "2026-12-21"),
    `schedule-daily:${ORG}:2026-12-21`);
  const tick = read("src/app/api/cron/tick/route.ts");
  assert.match(tick, /CRON_SECRET is not set/);
  assert.match(tick, /processDueDelayedRuns/);
  assert.match(tick, /sendCampaignCore/);
});

/* ---------------- analytics ---------------- */

test("analytics date range + truncation honesty", () => {
  const range = parseDateRange({ from: "2026-12-01", to: "2026-12-23" });
  assert.equal(range.fromIso, "2026-12-01T00:00:00.000Z");
  assert.equal(range.toIsoExclusive, "2026-12-24T00:00:00.000Z");
  const rows = [
    { created_at: "2026-11-30T23:59:59.000Z" },
    { created_at: "2026-12-23T23:59:59.000Z" },
    { created_at: "2026-12-24T00:00:00.000Z" },
  ];
  assert.equal(filterByDateRange(rows, range).length, 1);
  assert.equal(parseDateRange({ from: "junk" }).label, "all time");
  assert.equal(truncationNotice({ shown: 10, cap: 5000, what: "deals" }), null);
  assert.match(truncationNotice({ shown: 5000, cap: 5000, what: "deals" }) ?? "",
    /may be more/);
  const page = read("src/app/dashboard/reports/page.tsx");
  assert.match(page, /parseDateRange/);
  assert.match(page, /reports-export/);
  assert.match(page, /truncationNotes/);
});

/* ---------------- import mapping / error file ---------------- */

test("import mapping suggests, applies user mapping, reports ignored", () => {
  const headers = ["Customer Name", "E-mail Address", "Mobile No", "Internal Notes"];
  const suggested = suggestMapping(headers, "leads");
  assert.equal(suggested.name, 0);
  assert.equal(suggested.email, 1);
  const mapping = parseMapping(
    (n) => ({ map_name: "0", map_email: "1", map_phone: "2" })[n] ?? "",
    "leads", headers.length)!;
  assert.deepEqual(unmappedHeaders(headers, mapping), ["Internal Notes"]);
  const row = mappedRow(["Asha", "asha@example.com", "98765", "vip"],
    headers, "leads", mapping);
  assert.equal(row.email, "asha@example.com");
  const csv = importErrorCsv(headers, [
    { row: 3, reason: "duplicate email: =bad@example.com",
      cells: ["=Evil", "x@y.z", "1", ""] },
  ]);
  assert.match(csv, /row,error,Customer Name/);
  assert.match(csv, /3,duplicate email/);
  assert.match(csv, /'=Evil/); // error file is formula-safe too
});

/* ---------------- customer 360 FK-only ---------------- */

test("customer 360 joins by FK only, never email strings", () => {
  const svc = read("src/lib/integration/tool-service.ts");
  const start = svc.indexOf("export async function fetchCustomer360");
  const body = svc.slice(start, svc.indexOf("Urbis customer search", start));
  assert.match(body, /lead_id\.eq/);
  assert.match(body, /contact_id\.eq/);
  assert.doesNotMatch(body, /ilike\("customer_email"/);
  assert.doesNotMatch(body, /source\.eq\.lead:/);
  const profile = assembleCustomer360({
    kind: "lead",
    identity: { id: "l1", first_name: "Asha", last_name: "Verma" },
    deals: [{ id: "d1", title: "Supply", stage: "Qualification",
      amount_paise: 100000, created_at: "2026-12-20T00:00:00Z" }],
    tickets: [{ id: "t1", subject: "Help", status: "open",
      created_at: "2026-12-21T00:00:00Z" }],
  });
  assert.equal(profile.totals.openDealPaise, 100000);
  assert.equal(profile.totals.openTickets, 1);
  assert.equal(profile.timeline[0].app, "Desk");
});

/* ---------------- cross-app chain (fake DB) ---------------- */

test("chain: enquiry event -> CRM task + ticket -> timeline -> analytics, idempotent", async () => {
  const LEAD = "33333333-3333-4333-8333-333333333333";
  const db = fakeDb({
    web_forms: [{ id: "form-1", org_id: ORG, name: "Enquiry" }],
    leads: [{ id: LEAD, org_id: ORG, first_name: "Asha",
      last_name: "Verma", email: "asha@example.com", phone: "9876543210",
      status: "new", source: "website", created_at: "2026-12-23T00:00:00Z" }],
    workflows: [{
      id: "wf-chain", org_id: ORG, name: "Enquiry follow-up",
      trigger_event: "form.submitted", is_active: true, conditions: {},
      actions: [
        { type: "create_task", title: "Call {{first_name}}" },
        { type: "create_case", subject: "Enquiry from {{first_name}}" },
      ],
    }],
  }, { unique: {
    domain_events: ["org_id", "idempotency_key"],
    event_outbox: ["event_id", "consumer"],
    workflow_runs: ["event_id", "workflow_id"],
  } });
  const input = {
    orgId: ORG, eventType: "form.submitted",
    aggregateType: "form", aggregateId: "form-1",
    idempotencyKey: "form-submitted:submission-1",
    payload: { lead_id: LEAD, form_name: "Enquiry" },
  };
  const first = await events.emitAndProcess(db as never, input);
  assert.ok(first && !first.duplicate);
  assert.equal((db.tables.get("tasks") ?? []).length, 1);
  assert.match(String((db.tables.get("tasks") ?? [])[0].title), /Call Asha/);
  const cases = db.tables.get("cases") ?? [];
  assert.equal(cases.length, 1);
  assert.equal(cases[0].org_id, ORG);
  assert.ok((db.tables.get("activities") ?? []).length >= 1); // timeline
  // Replay: same idempotency key -> no second task/ticket.
  const replay = await events.emitAndProcess(db as never, input);
  assert.equal(replay?.duplicate, true);
  assert.equal((db.tables.get("tasks") ?? []).length, 1);
  assert.equal((db.tables.get("cases") ?? []).length, 1);
  // Analytics sees the CRM side of the chain.
  const summary = summarizeInsights({
    invoices: [], deals: [],
    leads: db.tables.get("leads") ?? [],
  });
  assert.equal(summary.funnel.leads, 1);
});

test("schedule producer emits once per org per day", async () => {
  const db = fakeDb({
    workflows: [{ id: "wf-sched", org_id: ORG, name: "Daily digest",
      trigger_event: "schedule.daily", is_active: true, conditions: {},
      actions: [{ type: "create_task", title: "Daily check" }] }],
  }, { unique: {
    domain_events: ["org_id", "idempotency_key"],
    event_outbox: ["event_id", "consumer"],
    workflow_runs: ["event_id", "workflow_id"],
  } });
  const now = new Date("2026-12-23T04:00:00.000Z");
  const first = await events.emitScheduleTriggers(db as never, now);
  assert.equal(first.emitted, 1);
  assert.equal((db.tables.get("tasks") ?? []).length, 1);
  const second = await events.emitScheduleTriggers(db as never, now);
  assert.equal(second.emitted, 0);
  assert.equal(second.duplicates, 1);
  assert.equal((db.tables.get("tasks") ?? []).length, 1);
});

/* ---------------- migration / registry / audit ---------------- */

test("migration is additive with grants+notify; registry owns import_jobs", () => {
  const mig = read(
    "supabase/migrations/20261223250000_phase3_growth_integration.sql");
  assert.match(mig, /email_opt_in boolean not null default false/);
  assert.match(mig, /create table if not exists public\.import_jobs/);
  assert.match(mig, /grant select, insert, update, delete on public\.import_jobs to authenticated/);
  assert.match(mig, /grant all on public\.import_jobs to service_role/);
  assert.match(mig, /notify pgrst, 'reload schema'/);
  assert.match(mig, /schedule\.daily/);
  const registry = read("src/lib/feature-registry.ts");
  assert.match(registry, /"import_jobs"/);
  const audit = read("src/lib/audit.ts");
  assert.match(audit, /idempotencyKey/);
  assert.match(audit, /duplicate\|unique/);
  const matrix = read("docs/audit/cross-app-test-matrix.md");
  assert.match(matrix, /Enquiry → CRM/);
  assert.match(matrix, /Customer 360/);
});
