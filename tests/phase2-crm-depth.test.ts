import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CRM_FIELD_CATALOG,
  chooseAssignmentRule,
  findDuplicateGroups,
  hiddenFields,
  lockedFieldViolation,
  lockedFields,
  normalizePhone,
  normalizeScoringWeights,
  planMergeFill,
  resolveFieldAccess,
  stripHiddenFields,
  visibleColumns,
  withoutLockedFields,
} from "../src/lib/crm-depth.ts";
import { scoreLead } from "../src/lib/ai-engine.ts";

/**
 * Phase 2 CRM depth (audit crm-sales.md L4/L5/L6/L9, C8, D2, X5,
 * R6/R8/R9/R12): merge that repoints history, saved views incl.
 * deals + team sharing, bulk assign/edit/delete with permission +
 * zero-row honesty, field-level permissions enforced server-side,
 * lead scoring from real engagement with configurable weights,
 * assignment rules by source/territory/min-score.
 */

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

/* ---------- field-level permissions (pure) ---------- */

test("field access: owner/admin bypass, viewer readonly default, rules apply per role", () => {
  const rows = [
    { entity: "leads", field: "email", role: "rep", access: "hidden" },
    { entity: "leads", field: "phone", role: "rep", access: "readonly" },
    { entity: "leads", field: "email", role: "manager", access: "readonly" },
    { entity: "leads", field: "not_a_field", role: "rep", access: "hidden" },
    { entity: "contacts", field: "email", role: "rep", access: "hidden" },
  ];
  const rep = resolveFieldAccess(rows, "leads", "rep");
  assert.equal(rep.get("email"), "hidden");
  assert.equal(rep.get("phone"), "readonly");
  assert.equal(rep.get("company"), "edit");
  assert.equal(rep.has("not_a_field"), false);
  const manager = resolveFieldAccess(rows, "leads", "manager");
  assert.equal(manager.get("email"), "readonly");
  assert.equal(manager.get("phone"), "edit");
  for (const role of ["owner", "admin"]) {
    const access = resolveFieldAccess(rows, "leads", role);
    assert.ok([...access.values()].every((a) => a === "edit"), role);
  }
  const viewer = resolveFieldAccess([], "deals", "viewer");
  assert.ok([...viewer.values()].every((a) => a === "readonly"));
  // identity fields are never hideable
  for (const fields of Object.values(CRM_FIELD_CATALOG)) {
    for (const f of fields) {
      assert.ok(!["first_name", "last_name", "name"].includes(f.key), f.key);
    }
  }
});

test("hidden columns are excluded from queries and stripped from rows", () => {
  const hidden = hiddenFields(resolveFieldAccess(
    [{ entity: "leads", field: "score", role: "rep", access: "hidden" },
     { entity: "leads", field: "email", role: "rep", access: "hidden" }],
    "leads", "rep"
  ));
  assert.deepEqual(
    visibleColumns(["id", "first_name", "email", "score", "rating"], hidden),
    ["id", "first_name", "rating"]
  );
  const stripped = stripHiddenFields(
    { id: "1", email: "a@b.in", score: 90, rating: "hot", phone: "98" }, hidden
  );
  assert.equal(stripped.email, null);
  assert.equal(stripped.score, null);
  assert.equal(stripped.rating, null, "rating travels with score");
  assert.equal(stripped.phone, "98");
});

test("locked-field guard: unchanged resubmit ok, change/clear refused", () => {
  const locked = lockedFields(resolveFieldAccess(
    [{ entity: "contacts", field: "email", role: "rep", access: "hidden" },
     { entity: "contacts", field: "title", role: "rep", access: "readonly" }],
    "contacts", "rep"
  ));
  const current = { email: "a@b.in", title: "Owner", phone: "1" };
  assert.equal(lockedFieldViolation({ email: "a@b.in", phone: "2" }, current, locked), null);
  assert.equal(lockedFieldViolation({ phone: "2" }, current, locked), null);
  assert.equal(lockedFieldViolation({ email: "x@y.in" }, current, locked), "email");
  assert.equal(lockedFieldViolation({ email: null }, current, locked), "email");
  assert.equal(lockedFieldViolation({ title: "CEO" }, current, locked), "title");
  assert.deepEqual(
    withoutLockedFields({ email: "x@y.in", phone: "2" }, locked),
    { phone: "2" }
  );
});

/* ---------- dedupe grouping + merge fill (pure) ---------- */

test("duplicate groups: email > phone > name+company, one group per record", () => {
  assert.equal(normalizePhone("+91 98765 43210"), "9876543210");
  assert.equal(normalizePhone("09876543210"), "9876543210");
  const groups = findDuplicateGroups([
    { id: "1", name: "Asha Rao", email: "Asha@Example.in", phone: "9876543210", company: "Acme" },
    { id: "2", name: "Asha R", email: "asha@example.in", phone: null, company: null },
    { id: "3", name: "Bala", email: null, phone: "+91 90000 11111", company: "Beta" },
    { id: "4", name: "Bala Kumar", email: null, phone: "9000011111", company: "Beta" },
    { id: "5", name: "Charan Coco Pvt Ltd", email: null, phone: null, company: "Charan" },
    { id: "6", name: "Charan Coco", email: null, phone: null, company: "charan" },
    { id: "7", name: "Unique Person", email: "u@x.in", phone: "1112223334", company: "Solo" },
    { id: "8", name: "No Signals", email: null, phone: null, company: null },
    { id: "9", name: "No Signals", email: null, phone: null, company: null },
  ]);
  assert.equal(groups.length, 3);
  assert.deepEqual(groups.map((g) => g.records.map((r) => r.id)),
    [["1", "2"], ["3", "4"], ["5", "6"]]);
  assert.equal(groups[0].reason, "same email");
  assert.equal(groups[1].reason, "same phone");
});

test("merge fill: survivor blanks filled, survivor values never overwritten", () => {
  const fill = planMergeFill(
    { email: null, phone: "111", company: "", custom_values: { a: "keep" } },
    [
      { email: "dupe@x.in", phone: "222", company: "Acme", custom_values: { a: "lose", b: "new" } },
      { email: "other@x.in", phone: "333", company: "Beta", custom_values: { c: "third" } },
    ],
    ["email", "phone", "company"]
  );
  assert.equal(fill.email, "dupe@x.in");
  assert.equal(fill.company, "Acme");
  assert.ok(!("phone" in fill), "survivor phone kept");
  assert.deepEqual(fill.custom_values, { c: "third", a: "keep", b: "new" });
});

/* ---------- assignment rules (pure) ---------- */

test("assignment: specificity wins, then round-robin least-recent", () => {
  const rules = [
    { id: "any-old", source: "any", assignee_id: "u1", last_assigned_at: "2026-01-01T00:00:00Z" },
    { id: "web", source: "website", assignee_id: "u2", last_assigned_at: "2026-06-01T00:00:00Z" },
    { id: "web-chennai", source: "website", territory: "Chennai", assignee_id: "u3", last_assigned_at: "2026-06-02T00:00:00Z" },
    { id: "hot", source: "any", min_score: 70, assignee_id: "u4", last_assigned_at: null },
    { id: "off", source: "website", territory: "Chennai", assignee_id: "u5", active: false },
  ];
  assert.equal(chooseAssignmentRule(rules, { source: "website", territory: "chennai", score: 10 })?.id, "web-chennai");
  assert.equal(chooseAssignmentRule(rules, { source: "website", territory: "Madurai", score: 10 })?.id, "web");
  assert.equal(chooseAssignmentRule(rules, { source: "referral", score: 85 })?.id, "hot");
  assert.equal(chooseAssignmentRule(rules, { source: "referral", score: 10 })?.id, "any-old");
  assert.equal(chooseAssignmentRule([], { source: "website" }), null);
  // round-robin tie: least recently assigned first
  const tie = chooseAssignmentRule([
    { id: "recent", source: "any", assignee_id: "u1", last_assigned_at: "2026-06-01T00:00:00Z" },
    { id: "never", source: "any", assignee_id: "u2", last_assigned_at: null },
  ], { source: "website" });
  assert.equal(tie?.id, "never");
});

/* ---------- scoring config (pure) ---------- */

test("scoring weights normalize hostile input and drive scoreLead bands", () => {
  const w = normalizeScoringWeights({
    sourcePoints: { referral: 999, website: -5, bogus: 50 },
    qualifiedPoints: "30",
    hotThreshold: 50,
    warmThreshold: 80, // above hot: clamped below it
  });
  assert.equal(w.sourcePoints.referral, 60);
  assert.equal(w.sourcePoints.website, 0);
  assert.ok(!("bogus" in w.sourcePoints));
  assert.equal(w.qualifiedPoints, 30);
  assert.equal(w.hotThreshold, 50);
  assert.ok(w.warmThreshold < w.hotThreshold);
  assert.deepEqual(normalizeScoringWeights(null).sourcePoints.referral, 25);

  const signals = {
    source: "referral", status: "qualified", hasEmail: true, hasPhone: true,
    hasCompany: true, daysSinceCreated: 0, activityCount: 0, lastActivityDaysAgo: null,
  };
  assert.equal(scoreLead(signals).band, "hot");
  const strict = normalizeScoringWeights({ hotThreshold: 100, warmThreshold: 99 });
  assert.equal(scoreLead(signals, strict).band, "cold");
  // engagement moves the score (the R6 fix relies on this)
  const idle = scoreLead({ ...signals, status: "new", activityCount: 0, lastActivityDaysAgo: 40 });
  const active = scoreLead({ ...signals, status: "new", activityCount: 5, lastActivityDaysAgo: 0 });
  assert.ok(active.score > idle.score);
});

/* ---------- source contracts ---------- */

const merge = read("src/lib/crm-merge.ts");
const depthActions = read("src/app/dashboard/crm-depth-actions.ts");
const phaseActions = read("src/app/dashboard/phase-actions.ts");
const batchActions = read("src/app/dashboard/batch-actions.ts");
const actions = read("src/app/dashboard/actions.ts");
const growth = read("src/app/dashboard/growth-actions.ts");
const migration = read("supabase/migrations/20261223230000_crm_depth_phase2.sql");

test("merge repoints history before deleting, checked delete, audit note", () => {
  for (const table of ["notes", "activities", "tasks", "record_files"]) {
    assert.ok(merge.includes(`"${table}"`), table);
  }
  for (const fk of ["sequence_enrollments", "campaign_members", "form_submissions",
    "deals", "quotes", "invoices", "cases", "custom_records", "contacts",
    "projects", "converted_contact_id", "converted_account_id", "parent_account_id"]) {
    assert.ok(merge.includes(fk), fk);
  }
  // repoint happens before the delete in source order
  assert.ok(merge.indexOf("repoint(table, \"related_id\"") < merge.indexOf("const deleted = await supabase"));
  assert.match(merge, /deleted\.data\.length !== dupes\.length/);
  assert.match(merge, /Nothing was merged/);
  assert.match(merge, /Merged \$\{dupes\.length\} duplicate/);
  assert.match(depthActions, /canDelete\(org\.role\)/);
  assert.match(depthActions, /logAudit/);
  // old destructive merge is gone: phase merge delegates to the core
  assert.match(phaseActions, /mergeCrmRecords\(/);
  assert.ok(!phaseActions.includes('from("leads").delete()\n      .eq("org_id", org.orgId).in("id", dupes)'));
});

test("bulk: assign-to-teammate validated, locked fields refused, zero-row honest", () => {
  for (const [name, src] of [["leads", phaseActions], ["contacts", batchActions],
    ["deals/accounts", depthActions]] as const) {
    assert.match(src, /assign_to/, name);
    assert.match(src, /isOrgMember/, name);
    assert.match(src, /writeFailure\(result!?, "Bulk action failed", \{ ?\n?\s*expected: ids\.length/, name);
    assert.match(src, /NOT all changed/, name);
    assert.match(src, /canDelete\(org\.role\)/, name);
    assert.match(src, /viewer/i, name);
  }
  assert.match(phaseActions, /LEAD_SOURCES\.includes\(source\)/, "bulk source validated");
  assert.match(phaseActions, /lockedError\("status"/);
  assert.match(batchActions, /locked\.has\("lifecycle_stage"\)/);
  assert.match(depthActions, /locked\.has\("forecast_category"\)/);
  assert.match(depthActions, /locked\.has\("type"\)/);
});

test("field permissions enforced in queries, detail strip, update guards, settings UI", () => {
  const leadsPage = read("src/app/dashboard/leads/page.tsx");
  const contactsPage = read("src/app/dashboard/contacts/page.tsx");
  const accountsPage = read("src/app/dashboard/accounts/page.tsx");
  const dealsPage = read("src/app/dashboard/deals/page.tsx");
  for (const [name, src] of [["leads", leadsPage], ["contacts", contactsPage],
    ["accounts", accountsPage], ["deals", dealsPage]] as const) {
    assert.match(src, /loadFieldAccess/, name);
    assert.match(src, /visibleColumns/, `${name}: hidden columns excluded from query`);
    assert.match(src, /SavedViewsBar/, `${name}: saved views`);
  }
  assert.match(read("src/app/dashboard/leads/[id]/page.tsx"), /stripHiddenFields/);
  for (const entity of ["leads", "contacts", "accounts", "deals"]) {
    assert.ok(actions.includes(`fieldGuard(supabase, org, "${entity}"`), entity);
  }
  const settings = read("src/app/dashboard/settings/page.tsx");
  assert.match(settings, /Field permissions \(CRM\)/);
  assert.match(settings, /saveFieldPermissions/);
  assert.match(depthActions, /\["owner", "admin"\]\.includes\(org\.role\)/);
});

test("saved views: deals wired, shared views, sanitised filter params", () => {
  assert.match(read("src/app/dashboard/deals/page.tsx"), /entity="deals"/);
  assert.match(read("src/components/saved-views-bar.tsx"), /is_shared/);
  assert.match(read("src/components/saved-views-bar.tsx"), /Share with team/);
  assert.match(growth, /is_shared: isShared/);
  assert.match(growth, /allowed\.has\(k\)/, "only filter params persist");
  // leads page no longer duplicates the views bar inline
  assert.ok(!read("src/app/dashboard/leads/page.tsx").includes('from("saved_views")'));
});

test("scoring/assignment gaps: real engagement, weights, territory/min-score, manual leads", () => {
  assert.match(actions, /refreshLeadScore\(supabase, org\.orgId, \{/);
  assert.match(actions, /pickAssignee\(org\.orgId, source, \{ score \}\)/);
  assert.match(actions, /refreshScoreIfLead/);
  assert.ok(!actions.includes("activityCount: 0, lastActivityDaysAgo: null,\n  });\n  const result"),
    "updateLead no longer scores with zero activity");
  const perms = read("src/lib/crm-permissions.ts");
  assert.match(perms, /from\("activities"\)/);
  assert.match(perms, /from\("notes"\)/);
  assert.match(perms, /lead_score_history/);
  const assignment = read("src/lib/assignment.ts");
  assert.match(assignment, /chooseAssignmentRule/);
  assert.match(assignment, /territory, min_score/);
  assert.match(depthActions, /recalculateLeadScores/);
  assert.match(depthActions, /saveScoringSettings/);
  // one number on lead detail: badge uses live breakdown
  assert.match(read("src/app/dashboard/leads/[id]/page.tsx"), /Score \{breakdown\.score\}/);
});

test("migration is additive with grants, RLS and notify", () => {
  for (const needle of [
    "create table if not exists public.crm_field_permissions",
    "add column if not exists is_shared",
    "add column if not exists territory",
    "add column if not exists min_score",
    "create table if not exists public.lead_scoring_settings",
    "create table if not exists public.lead_score_history",
    "enable row level security",
    "revoke all on public.%I from anon",
    "grant select, insert, update, delete on public.%I to authenticated",
    "grant all on public.%I to service_role",
    "notify pgrst, 'reload schema'",
  ]) {
    assert.ok(migration.includes(needle), needle);
  }
  assert.ok(!/drop table|drop column/i.test(migration), "no destructive DDL");
});
