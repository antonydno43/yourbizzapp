import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import {
  buildLifecycleTrace, cadenceStopPatch, decideCustomerLink,
  enrollmentStatusLabel, likeExact, mergeCustomerLink, normalizeEmail,
  phoneSuffix, preserveLeadHistoryOnConversion, resolveCustomerLink,
  stopCadencesOnReply,
} from "../src/lib/crm-lifecycle.ts";

/**
 * Phase 2-A CRM lifecycle regression suite (audit crm-sales
 * R4/R7, S3/S4, T4/T5): canonical customer FK linking,
 * lead→qualify→deal→follow-up→quote→invoice→payment trace,
 * conversion history preservation, cadence enrollment FK +
 * stop-on-reply, email activity on the record timeline.
 */

const src = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

/* ---------- fake Supabase client (chainable, records writes) ---------- */

interface Write {
  table: string;
  patch: Record<string, unknown>;
  filters: [string, string, unknown][];
}

function fakeClient(fixtures: Record<string, Record<string, unknown>[]> = {}) {
  const writes: Write[] = [];
  const makeQuery = (table: string) => {
    const filters: [string, string, unknown][] = [];
    let patch: Record<string, unknown> | null = null;
    const rows = () => {
      let out = [...(fixtures[table] ?? [])];
      for (const [op, col, val] of filters) {
        if (op === "eq") out = out.filter((r) => r[col] === val);
        else if (op === "is") out = out.filter((r) => (r[col] ?? null) === val);
        else if (op === "in")
          out = out.filter((r) => (val as unknown[]).includes(r[col]));
        else if (op === "ilike")
          out = out.filter((r) =>
            String(r[col] ?? "").toLowerCase() ===
            String(val).replace(/\\(.)/g, "$1").toLowerCase());
      }
      return out;
    };
    const query: Record<string, unknown> = {
      select: () => query,
      update: (p: Record<string, unknown>) => { patch = p; return query; },
      eq: (c: string, v: unknown) => { filters.push(["eq", c, v]); return query; },
      is: (c: string, v: unknown) => { filters.push(["is", c, v]); return query; },
      in: (c: string, v: unknown) => { filters.push(["in", c, v]); return query; },
      ilike: (c: string, v: unknown) => { filters.push(["ilike", c, v]); return query; },
      limit: () => query,
      order: () => query,
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      then: (resolve: (r: unknown) => unknown) => {
        if (patch) {
          writes.push({ table, patch, filters });
          const hit = rows();
          for (const row of hit) Object.assign(row, patch);
          return Promise.resolve({ data: hit, error: null }).then(resolve);
        }
        return Promise.resolve({ data: rows(), error: null }).then(resolve);
      },
    };
    return query;
  };
  return {
    client: { from: (table: string) => makeQuery(table) } as never,
    writes,
  };
}

/* ---------- pure matching rules ---------- */

test("email/phone normalisation is canonical", () => {
  assert.equal(normalizeEmail("  Asha@Example.IN "), "asha@example.in");
  assert.equal(phoneSuffix("+91 98765 43210"), "9876543210");
  assert.equal(phoneSuffix("9876543210"), "9876543210");
  assert.equal(phoneSuffix("123"), "");
  assert.equal(likeExact("a_b%c\\d"), "a\\_b\\%c\\\\d");
});

test("decideCustomerLink: email beats phone, converted lead reuses contact", () => {
  const contacts = [
    { id: "c-phone", email: "other@x.in", phone: "+919876543210", account_id: "a1" },
    { id: "c-email", email: "Asha@x.in", phone: null, account_id: "a2" },
  ];
  const link = decideCustomerLink({
    email: "asha@x.in", phone: "9876543210", contacts, leads: [],
  });
  assert.equal(link.contactId, "c-email");
  assert.equal(link.accountId, "a2");

  const converted = decideCustomerLink({
    email: "asha@x.in", contacts: [],
    leads: [{
      id: "l1", email: "asha@x.in",
      converted_contact_id: "c9", converted_account_id: "a9",
    }],
  });
  assert.deepEqual(converted,
    { contactId: "c9", accountId: "a9", leadId: "l1" });

  const phoneOnly = decideCustomerLink({
    phone: "+91 98765 43210", contacts, leads: [],
  });
  assert.equal(phoneOnly.contactId, "c-phone");
  assert.deepEqual(
    decideCustomerLink({ email: "nobody@x.in", contacts, leads: [] }),
    { contactId: null, accountId: null, leadId: null });
});

test("explicit links always win over resolved ones", () => {
  assert.deepEqual(
    mergeCustomerLink(
      { contactId: "explicit" },
      { contactId: "resolved", accountId: "a1", leadId: "l1" }),
    { contactId: "explicit", accountId: "a1", leadId: "l1" });
});

test("resolveCustomerLink validates explicit ids in-org and fills by email", async () => {
  const { client } = fakeClient({
    contacts: [
      { id: "c1", org_id: "org1", email: "asha@x.in", phone: null, account_id: "a1" },
      { id: "c-foreign", org_id: "org2", email: "asha@x.in", phone: null, account_id: "a2" },
    ],
    accounts: [{ id: "a1", org_id: "org1" }],
    leads: [{
      id: "l1", org_id: "org1", email: "asha@x.in", phone: null,
      converted_contact_id: null, converted_account_id: null,
    }],
  });
  // Forged cross-org contact id is dropped; email match in-org wins.
  const link = await resolveCustomerLink(client, "org1", {
    email: "ASHA@x.in", contactId: "c-foreign",
  });
  assert.deepEqual(link, { contactId: "c1", accountId: "a1", leadId: "l1" });
});

/* ---------- lifecycle trace ---------- */

test("buildLifecycleTrace links lead→payment and marks gaps pending", () => {
  const steps = buildLifecycleTrace({
    lead: {
      id: "l1", first_name: "Asha", last_name: "Rao",
      status: "converted", source: "website", created_at: "2026-12-01",
    },
    contact: { id: "c1", first_name: "Asha", last_name: "Rao" },
    deals: [{ id: "d1", title: "Supply deal", stage: "Proposal", amount_paise: 500000 }],
    followUps: [{ id: "t1", title: "Call Asha", status: "open", due_at: "2026-12-05" }],
    quotes: [{ id: "q1", status: "accepted", total_paise: 590000 }],
    invoices: [{
      id: "i1", number: "INV-0001", status: "partially_paid",
      total_paise: 590000, amount_paid_paise: 200000,
    }],
    payments: [{ id: "p1", amount_paise: 200000, created_at: "2026-12-10" }],
  });
  const byKey = Object.fromEntries(steps.map((s) => [s.key, s]));
  assert.equal(byKey.lead.href, "/dashboard/leads/l1");
  assert.equal(byKey.qualify.done, true);
  assert.equal(byKey.qualify.href, "/dashboard/contacts/c1");
  assert.equal(byKey["deal-d1"].href, "/dashboard/deals/d1");
  assert.match(byKey["follow-up"].detail, /1 open/);
  assert.equal(byKey["quote-q1"].done, true);
  assert.equal(byKey["invoice-i1"].href, "/dashboard/books/i1");
  assert.match(byKey.payment.detail, /₹2,000 received/);
  assert.equal(byKey.payment.done, true);

  const empty = buildLifecycleTrace({
    lead: { id: "l2", first_name: "New", last_name: "Lead", status: "new" },
  });
  assert.equal(empty.find((s) => s.key === "deal")?.done, false);
  assert.equal(empty.find((s) => s.key === "payment")?.detail, "No payment yet");
});

/* ---------- cadence stop-on-reply ---------- */

test("cadenceStopPatch + label name the reply channel", () => {
  const patch = cadenceStopPatch("whatsapp", new Date("2026-12-23T10:00:00Z"));
  assert.equal(patch.status, "stopped");
  assert.equal(patch.stop_reason, "replied_whatsapp");
  assert.equal(
    enrollmentStatusLabel({ status: "stopped", stop_reason: "replied_email" }),
    "Stopped — they replied by email");
  assert.equal(enrollmentStatusLabel({ status: "active" }), "active");
});

test("stopCadencesOnReply stops live enrollments by FK and email, org-scoped", async () => {
  const enrollments = [
    { id: "e1", org_id: "org1", lead_id: "l1", contact_id: null, email: "asha@x.in", status: "active" },
    { id: "e2", org_id: "org1", lead_id: null, contact_id: null, email: "asha@x.in", status: "paused" },
    { id: "e3", org_id: "org1", lead_id: "l1", contact_id: null, email: "asha@x.in", status: "completed" },
    { id: "e4", org_id: "org2", lead_id: "l1", contact_id: null, email: "asha@x.in", status: "active" },
    { id: "e5", org_id: "org1", lead_id: "other", contact_id: null, email: "other@x.in", status: "active" },
  ];
  const { client } = fakeClient({ sequence_enrollments: enrollments });
  const stopped = await stopCadencesOnReply(client, {
    orgId: "org1", channel: "email", email: "Asha@X.in", leadId: "l1",
  });
  assert.equal(stopped, 2);
  assert.equal(enrollments[0].status, "stopped");
  assert.equal((enrollments[0] as Record<string, unknown>).stop_reason, "replied_email");
  assert.equal(enrollments[1].status, "stopped");
  assert.equal(enrollments[2].status, "completed");
  assert.equal(enrollments[3].status, "active"); // other org untouched
  assert.equal(enrollments[4].status, "active"); // other person untouched
});

/* ---------- conversion history preservation ---------- */

test("preserveLeadHistoryOnConversion repoints history and links records", async () => {
  const fixtures: Record<string, Record<string, unknown>[]> = {
    notes: [{ id: "n1", org_id: "org1", related_type: "lead", related_id: "l1" }],
    activities: [{ id: "a1", org_id: "org1", related_type: "lead", related_id: "l1" }],
    whatsapp_messages: [{ id: "w1", org_id: "org1", related_type: "lead", related_id: "l1" }],
    email_logs: [{ id: "e1", org_id: "org1", related_type: "lead", related_id: "l1" }],
    tasks: [
      { id: "t1", org_id: "org1", related_type: "lead", related_id: "l1", status: "open" },
      { id: "t2", org_id: "org1", related_type: "lead", related_id: "l1", status: "done" },
    ],
    sequence_enrollments: [
      { id: "s1", org_id: "org1", lead_id: "l1", contact_id: null },
    ],
    deals: [
      { id: "d1", org_id: "org1", lead_id: "l1", source: "lead:l1", contact_id: null, account_id: null },
    ],
    invoices: [
      { id: "i1", org_id: "org1", customer_email: "asha@x.in", contact_id: null, account_id: null, lead_id: null },
      { id: "i2", org_id: "org2", customer_email: "asha@x.in", contact_id: null, account_id: null, lead_id: null },
    ],
    quotes: [], cases: [], appointments: [], pos_orders: [], pos_sales: [],
  };
  const { client } = fakeClient(fixtures);
  const counts = await preserveLeadHistoryOnConversion(client, {
    orgId: "org1", leadId: "l1", contactId: "c1", accountId: "a1",
    email: "asha@x.in",
  });
  assert.equal(counts.notes, 1);
  assert.equal(fixtures.notes[0].related_type, "contact");
  assert.equal(fixtures.notes[0].related_id, "c1");
  assert.equal(fixtures.tasks[0].related_id, "c1"); // open task moves
  assert.equal(fixtures.tasks[1].related_id, "l1"); // done task stays
  assert.equal(fixtures.sequence_enrollments[0].contact_id, "c1");
  assert.equal(fixtures.sequence_enrollments[0].lead_id, "l1"); // origin kept
  assert.equal(fixtures.deals[0].contact_id, "c1");
  assert.equal(fixtures.invoices[0].contact_id, "c1");
  assert.equal(fixtures.invoices[0].lead_id, "l1");
  assert.equal(fixtures.invoices[1].contact_id, null); // other org untouched
});

/* ---------- migration contract ---------- */

test("migration adds FKs, backfills in-org, trigger, grants, notify", () => {
  const path = "supabase/migrations/20261223231000_phase2_crm_lifecycle.sql";
  assert.ok(existsSync(new URL(`../${path}`, import.meta.url)));
  const sql = src(path);
  for (const col of [
    "alter table public.deals", "add column if not exists lead_id",
    "alter table public.appointments", "alter table public.pos_sales",
    "add column if not exists customer_email",
    "add column if not exists enrolled_by",
    "add column if not exists stopped_at",
    "'stopped'", "add column if not exists direction",
  ]) assert.ok(sql.includes(col), `migration missing: ${col}`);
  // Backfill is org-scoped and fills nulls only.
  assert.match(sql, /c\.org_id = i\.org_id/);
  assert.match(sql, /lower\(c\.email\) = lower\(i\.customer_email\)/);
  assert.match(sql, /source ~ '\^lead:/);
  // Canonical-link trigger on every customer-record door.
  assert.match(sql, /create or replace function public\.link_customer_record\(\)/);
  for (const table of [
    "deals", "invoices", "quotes", "cases", "appointments",
    "pos_orders", "pos_sales", "sequence_enrollments", "email_logs",
  ]) assert.ok(sql.includes(`'${table}'`), `trigger missing ${table}`);
  assert.match(sql, /grant select, insert, update, delete on public\.deals to authenticated/);
  assert.match(sql, /grant all on public\.sequence_enrollments to service_role/);
  assert.match(sql, /notify pgrst, 'reload schema'/);
  // Additive only: no drops of tables/columns.
  assert.doesNotMatch(sql, /drop table|drop column/i);
});

/* ---------- wiring contracts ---------- */

test("enrollment carries record FK and validates sequence org", () => {
  const growth = src("src/app/dashboard/growth-actions.ts");
  assert.match(growth, /resolveCustomerLink\(supabase, org\.orgId/);
  assert.match(growth, /lead_id: link\.leadId, contact_id: link\.contactId/);
  assert.match(growth, /enrolled_by: org\.userId/);
  assert.match(growth, /from\("sequences"\)\s*\n?\s*\.select\("id"\)\.eq\("id", sequenceId\)\.eq\("org_id", org\.orgId\)/);
});

test("inbound email + WhatsApp replies stop cadences", () => {
  const inbound = src("src/app/api/inbound/email/route.ts");
  assert.match(inbound, /stopCadencesOnReply\(svc/);
  assert.match(inbound, /channel: "email"/);
  assert.match(inbound, /direction: "inbound"/);
  const whatsapp = src("src/app/api/webhooks/whatsapp/route.ts");
  assert.match(whatsapp, /stopCadencesOnReply\(svc/);
  assert.match(whatsapp, /channel: "whatsapp"/);
});

test("conversion preserves history; deal/quote/case/appointment/POS link", () => {
  const actions = src("src/app/dashboard/actions.ts");
  assert.match(actions, /preserveLeadHistoryOnConversion\(supabase/);
  assert.match(actions, /lead_id: id, source: `lead:\$\{id\}`/);
  assert.match(actions, /resolveCustomerLink/);
  const desk = src("src/lib/desk-ticket.ts");
  assert.match(desk, /resolveCustomerLink\(client, input\.orgId/);
  const batch5 = src("src/app/dashboard/batch5-actions.ts");
  assert.match(batch5, /contact_id: link\.contactId, account_id: link\.accountId/);
  assert.match(batch5, /contact_id: saleLink\.contactId/);
  const depth3 = src("src/app/dashboard/depth3-actions.ts");
  assert.match(depth3, /contact_id: orderLink\.contactId/);
  assert.match(depth3, /lead_id: orderRow\.lead_id/);
  const quoteInvoice = src("src/lib/integration/quote-invoice.ts");
  assert.match(quoteInvoice, /lead_id: q\.lead_id/);
  const toolService = src("src/lib/integration/tool-service.ts");
  assert.match(toolService, /lead_id\.eq\.\$\{lead\.id\},source\.eq\.\$\{marker\}/);
});

test("trace, cadence card and email timeline render on record pages", () => {
  for (const page of [
    "src/app/dashboard/leads/[id]/page.tsx",
    "src/app/dashboard/contacts/[id]/page.tsx",
    "src/app/dashboard/deals/[id]/page.tsx",
  ]) {
    const code = src(page);
    assert.match(code, /LifecycleTraceCard/, page);
    assert.match(code, /RecordTimeline/, page);
  }
  assert.match(src("src/app/dashboard/leads/[id]/page.tsx"), /CadenceCard/);
  assert.match(src("src/app/dashboard/contacts/[id]/page.tsx"), /CadenceCard/);
  const timeline = src("src/components/record-timeline.tsx");
  assert.match(timeline, /from\("email_logs"\)/);
  assert.match(timeline, /converted_contact_id/); // conversion alias
  assert.match(timeline, /Email received/);
  const cadence = src("src/components/cadence-card.tsx");
  assert.match(cadence, /enrollInSequence/);
  assert.match(cadence, /stops automatically/);
});

test("cron: stopped never sends, failed send does not advance, mail on timeline", () => {
  const cron = src("src/app/api/cron/daily/route.ts");
  assert.match(cron, /\.eq\("status", "active"\)/);
  assert.match(cron, /A failed send must not advance/);
  assert.match(cron, /enrollment\.lead_id \? "lead"/);
  assert.match(cron, /enrolled_by/);
});
