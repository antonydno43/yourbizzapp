import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildSendPayload, businessNameFromPageTitle, emailShell,
  formatFromHeader, resolveSenderIdentity,
} from "../src/lib/email.ts";
import { loadSenderIdentity } from "../src/lib/email-identity.ts";

/**
 * Email sender identity (ram, Dec 22 2026): mail from a page/form/flow
 * must show the website/business name as the From display name — not
 * the workspace name, slug or test-workspace label — and replies must
 * go to the owner/business inbox.
 */

const ENV_FROM = "YourBizz <hello@yourbizzapp.example>";

test("page title wins over workspace/test name for From + shell brand", () => {
  const sender = resolveSenderIdentity({
    pageTitle: "Charan Coco",
    orgName: "charan test",
    ownerEmail: "owner@example.com",
  });
  assert.equal(sender.name, "Charan Coco");
  assert.equal(sender.replyTo, "owner@example.com");
  const payload = buildSendPayload(
    { to: "guest@example.com", subject: "Thanks", html: "<p>hi</p>", sender },
    ENV_FROM);
  assert.equal(payload.from, '"Charan Coco" <hello@yourbizzapp.example>');
  assert.equal(payload.replyTo, "owner@example.com");
  const html = emailShell("Thanks", "<p>hi</p>", sender);
  assert.match(html, />Charan Coco</);
  assert.match(html, /Sent by Charan Coco via YourBizz/);
  assert.doesNotMatch(html, /charan test/);
  assert.doesNotMatch(html, /do not reply/);
});

test("subpage titles resolve to the business segment", () => {
  assert.equal(businessNameFromPageTitle("About — Charan Coco"), "Charan Coco");
  assert.equal(businessNameFromPageTitle("Pricing at Charan Coco"), "Charan Coco");
  assert.equal(businessNameFromPageTitle("Charan Coco — Fresh coconut products"),
    "Charan Coco");
  assert.equal(businessNameFromPageTitle("Home | Charan Coco"), "Charan Coco");
  assert.equal(businessNameFromPageTitle("Contact us"), "");
});

test("precedence: brand name beats workspace, slug/test never raw", () => {
  assert.equal(resolveSenderIdentity({
    brandName: "Coco Fresh", orgName: "charan test",
  }).name, "Coco Fresh");
  assert.equal(resolveSenderIdentity({ orgName: "charan-coco" }).name,
    "Charan Coco");
  assert.equal(resolveSenderIdentity({ orgName: "charan test" }).name,
    "YourBizz");
  assert.equal(resolveSenderIdentity({ orgName: "My Workspace" }).name,
    "YourBizz");
  // A real business containing the word is not a test workspace.
  assert.equal(resolveSenderIdentity({ orgName: "Test Kitchen" }).name,
    "Test Kitchen");
  assert.equal(resolveSenderIdentity({
    formName: "Enquiry form", orgName: "Coco Fresh",
  }).name, "Coco Fresh");
});

test("reply-to precedence: explicit > business > notify > owner", () => {
  assert.equal(resolveSenderIdentity({
    replyTo: "guest@example.com", businessEmail: "hi@biz.example",
    notifyEmail: "notify@biz.example", ownerEmail: "owner@example.com",
  }).replyTo, "guest@example.com");
  assert.equal(resolveSenderIdentity({
    businessEmail: "hi@biz.example", notifyEmail: "notify@biz.example",
    ownerEmail: "owner@example.com",
  }).replyTo, "hi@biz.example");
  assert.equal(resolveSenderIdentity({
    notifyEmail: "notify@biz.example", ownerEmail: "owner@example.com",
  }).replyTo, "notify@biz.example");
  assert.equal(resolveSenderIdentity({
    notifyEmail: "not-an-email", ownerEmail: "owner@example.com",
  }).replyTo, "owner@example.com");
});

test("From header keeps the verified address, sanitises the name", () => {
  assert.equal(formatFromHeader("Coco Fresh", "hello@yourbizzapp.example"),
    '"Coco Fresh" <hello@yourbizzapp.example>');
  assert.equal(formatFromHeader('Evil" <x@y.z>\r\nBcc: a@b.c', ENV_FROM),
    '"Evil x@y.z Bcc: a@b.c" <hello@yourbizzapp.example>');
  assert.equal(formatFromHeader(null, ENV_FROM), ENV_FROM);
  const payload = buildSendPayload(
    { to: "a@b.c", subject: "s", html: "h" }, ENV_FROM);
  assert.equal(payload.from, ENV_FROM);
  assert.equal("replyTo" in payload, false);
});

/* Minimal fake Supabase honouring eq/in filters, so tenant scoping
 * in loadSenderIdentity is actually exercised. */
function fakeClient(tables: Record<string, Record<string, unknown>[]>) {
  return {
    from(table: string) {
      const filters: [string, unknown][] = [];
      const inFilters: [string, unknown[]][] = [];
      const query = {
        select: () => query,
        eq: (col: string, val: unknown) => { filters.push([col, val]); return query; },
        in: (col: string, vals: unknown[]) => { inFilters.push([col, vals]); return query; },
        limit: () => query,
        maybeSingle: async () => {
          const rows = (tables[table] ?? []).filter((row) =>
            filters.every(([c, v]) => row[c] === v) &&
            inFilters.every(([c, vs]) => vs.includes(row[c])));
          return { data: rows[0] ?? null };
        },
        then: (resolve: (r: { data: unknown }) => unknown) => {
          const rows = (tables[table] ?? []).filter((row) =>
            filters.every(([c, v]) => row[c] === v) &&
            inFilters.every(([c, vs]) => vs.includes(row[c])));
          return Promise.resolve({ data: rows }).then(resolve);
        },
      };
      return query;
    },
  } as never;
}

const TABLES = {
  organizations: [
    { id: "org1", name: "charan test", slug: "charan-test",
      custom_brand_name: null, settings: {} },
    { id: "org2", name: "Other Biz", slug: "other",
      custom_brand_name: "Other Brand", settings: {} },
  ],
  pages: [
    { id: "page1", org_id: "org1", title: "About — Charan Coco",
      connected_form_slug: "enquire" },
    { id: "page2", org_id: "org2", title: "Other Website",
      connected_form_slug: "enquire" },
  ],
  organization_members: [
    { org_id: "org1", profile_id: "u1", role: "admin" },
    { org_id: "org1", profile_id: "u2", role: "owner" },
  ],
  profiles: [
    { id: "u1", email: "admin@example.com" },
    { id: "u2", email: "owner@example.com" },
  ],
};

test("page-flow email: page title is From name, owner is reply-to", async () => {
  const sender = await loadSenderIdentity(
    fakeClient(TABLES), "org1", { pageId: "page1" });
  assert.equal(sender.businessName, "Charan Coco");
  assert.equal(sender.replyTo, "owner@example.com");
  const payload = buildSendPayload(
    { to: "guest@example.com", subject: "Order confirmed", html: "h", sender },
    ENV_FROM);
  assert.equal(payload.from, '"Charan Coco" <hello@yourbizzapp.example>');
  assert.equal(payload.replyTo, "owner@example.com");
});

test("form notification: connected page name wins, tenant-scoped", async () => {
  // org1's form slug also exists in org2 — only org1's page may name it.
  const sender = await loadSenderIdentity(
    fakeClient(TABLES), "org1",
    { formName: "Enquiry form", formSlug: "enquire",
      notifyEmail: "notify@charancoco.example" });
  assert.equal(sender.businessName, "Charan Coco");
  assert.equal(sender.replyTo, "notify@charancoco.example");
  // Owner alert replies to the submitter instead.
  const alert = await loadSenderIdentity(
    fakeClient(TABLES), "org1",
    { formSlug: "enquire", replyTo: "guest@example.com" });
  assert.equal(alert.businessName, "Charan Coco");
  assert.equal(alert.replyTo, "guest@example.com");
});

test("no page: brand name, then org name; test workspace falls back", async () => {
  const branded = await loadSenderIdentity(fakeClient(TABLES), "org2");
  assert.equal(branded.businessName, "Other Brand");
  const testWs = await loadSenderIdentity(fakeClient(TABLES), "org1");
  assert.equal(testWs.businessName, "YourBizz");
  assert.equal(testWs.replyTo, "owner@example.com");
});
