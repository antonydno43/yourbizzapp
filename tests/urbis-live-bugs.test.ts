import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  PAGE_THEMES, DB_SAFE_PAGE_THEMES, dbSafePageTheme, effectivePageTheme,
  generateGuidedPage, guidedQuestions, isPageThemeConstraintError,
  pageThemeDesign, pageThemeWriteAttempts, resolveDesign,
} from "../src/lib/urbis/generate.ts";
import { isBuildBrief, parsePrompt } from "../src/lib/urbis/parser.ts";
import { routeDoPrompt, unavailableCapability } from "../src/lib/urbis/do-route.ts";
import { routePrompt } from "../src/lib/urbis/route.ts";

/**
 * Dec 21 live bugs (ram's screenshots):
 * 1. Guided page build died: pages_theme_check — generation emits 24
 *    themes, DB constraint allowed 4/10.
 * 2. TASK/F1-F10 storefront brief in Urbis AI answered with a CRM
 *    funnel report instead of building the website.
 */

test("every generated theme maps to a DB-safe theme with look preserved", () => {
  const keys = Object.keys(PAGE_THEMES);
  assert.equal(keys.length, 24);
  for (const key of keys) {
    const safe = dbSafePageTheme(key);
    assert.ok((DB_SAFE_PAGE_THEMES as readonly string[]).includes(safe),
      `${key} -> ${safe} must pass the original constraint`);
    // Write attempts: exact theme first, safe fallback second.
    const attempts = pageThemeWriteAttempts(
      { theme: key, design: {}, draft_design: {} });
    assert.equal(attempts[0].theme, key);
    const last = attempts[attempts.length - 1];
    assert.equal(last.theme, safe);
    // Fallback row renders identically via design tokens + themeKey.
    const design = (last.design ?? pageThemeDesign(key)) as never;
    assert.deepEqual(resolveDesign(safe, design), resolveDesign(key),
      `${key} fallback must render the same colours`);
    assert.equal(effectivePageTheme(safe, pageThemeDesign(key)), key);
  }
  assert.ok(isPageThemeConstraintError(
    'new row for relation "pages" violates check constraint "pages_theme_check"'));
  assert.equal(dbSafePageTheme("nonsense"), "cream");
});

test("widening migration lists every code theme", () => {
  const sql = readFileSync(new URL(
    "../supabase/migrations/20261221200000_pages_theme_widen.sql",
    import.meta.url), "utf8");
  for (const key of Object.keys(PAGE_THEMES))
    assert.ok(sql.includes(`'${key}'`), `migration missing theme ${key}`);
});

test("generation only emits themes the insert mapping covers", () => {
  for (let seed = 0; seed < 60; seed++) {
    const draft = generateGuidedPage(
      "Create a website for my coffee shop in Chennai", "Sri Coffee",
      {}, undefined, { seed });
    assert.ok(draft.theme in PAGE_THEMES, `seed ${seed}: ${draft.theme}`);
    const attempts = pageThemeWriteAttempts(
      { theme: draft.theme, design: draft.design, draft_design: draft.design });
    assert.ok((DB_SAFE_PAGE_THEMES as readonly string[])
      .includes(String(attempts[attempts.length - 1].theme)));
  }
});

const TASK_BRIEF = `TASK You are the YourBizz website builder. Build a published business page in YourBizz Pages for a coffee shop called [Shop Name] in [City]. The page is a working storefront. Nav: Menu, Order, Reserve, Catering, Support, Reviews, Contact. Sections: hero, our story, live menu, gallery (8 photos), reviews, location, footer with newsletter.
F1 MENU. Live menu from Inventory with dietary tags and Sold out labels.
F2 ORDER. Cart and checkout creating POS order, Books invoice, deduct stock, send emails.
F3 RESERVE. Table reservation creating Calendar event and staff task.
F4 ENQUIRY. Create CRM lead with UTM, follow-up task, cadence.
F5 CATERING. Deal in Catering pipeline plus draft Quote.
F6 SUPPORT. Desk ticket with SLA. Also: show the ticket ID on screen and in the email, a "Track my ticket" box (ID + email), and a Help Center FAQ list from Desk articles.
F7 SUBSCRIBE. Fields: email, consent. Must create: Contact tagged Newsletter, with a double opt-in email. On confirmation, add them to a Campaigns segment and run an Automation: welcome email now, 10% coupon after 1 day.
F8 REVIEW. Fields: stars, text, name. Must create: a record in a "Reviews" custom module. Four or five stars show on the page after approval. Three stars or fewer also create a Desk ticket and alert the owner.
F9 CHAT. WhatsApp click-to-chat button with prefilled text. Test the keyword auto-reply: sending "MENU" returns the menu link.
F10 TRACKING. Send page views, UTM values and events (view_menu, add_to_cart, checkout_start, order_paid, form_submit) to Analytics. Add a funnel and KPI tiles.
EVERY FORM Client and server validation, honeypot plus rate limit, consent checkbox, an idempotency key so a double-click never makes duplicates, hidden fields (page URL, UTM, submission ID).`;

test("TASK/F1-F10 brief builds a page — never a funnel report", () => {
  assert.equal(isBuildBrief(TASK_BRIEF), true);
  assert.equal(routeDoPrompt(TASK_BRIEF), null,
    "Do-router must not hijack a build brief");
  assert.equal(unavailableCapability(TASK_BRIEF), null);
  const parsed = parsePrompt(TASK_BRIEF);
  assert.equal(parsed.entity, "page");
  assert.equal(parsed.kind, "generate");
  // Guided basic questions (name/city) like the Pages modal.
  const qids = guidedQuestions(TASK_BRIEF).map((q) => q.id);
  assert.ok(qids.includes("businessName") && qids.includes("location"),
    `guided questions: ${qids.join(",")}`);
});

test("same build brief, every surface, same behaviour", () => {
  for (const surface of ["pages", "ai", "forms", "desk", "floating", undefined]) {
    const r = routePrompt(TASK_BRIEF, surface);
    assert.equal(r.entity, "page", `surface ${surface}`);
    assert.equal(r.kind, "generate", `surface ${surface}`);
    assert.equal(r.needsGuided, true, `surface ${surface}`);
  }
});

test("long briefs with report keywords still build; reports still report", () => {
  const roleBrief = `ROLE You are a senior engineer. Design and build a responsive single-page website for a bakery in Madurai with sections hero, menu, gallery, reviews, contact and footer, a newsletter form, WhatsApp button, analytics funnel events and a support ticket form with fields name, phone, message and consent.`;
  assert.equal(isBuildBrief(roleBrief), true);
  assert.equal(routeDoPrompt(roleBrief), null);
  assert.equal(parsePrompt(roleBrief).entity, "page");

  // Genuine report asks keep routing to insights.
  assert.equal(routeDoPrompt("show me the funnel")?.tool, "analytics.insights");
  assert.equal(routeDoPrompt("how is the business doing?")?.tool,
    "analytics.insights");
  const longReport = "Show me the funnel report for our website performance this month with revenue, conversion, pipeline and deals summary numbers in detail, and compare it against last month please.";
  assert.equal(isBuildBrief(longReport), false);
  assert.equal(routeDoPrompt(longReport)?.tool, "analytics.insights");
  // Short creates are untouched.
  assert.equal(isBuildBrief("create a ticket for wifi not working"), false);
  assert.equal(routeDoPrompt("create a ticket for wifi not working")?.tool,
    "desk.create_ticket");
});
