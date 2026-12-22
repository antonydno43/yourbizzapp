import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeQuery, matchesQuery, filterByQuery, countBy, distinctValues,
  sortBy, dueState, expiryState, stockState, ageDays, ageLabel, isFiltered,
} from "../src/lib/list-enhance.ts";

// Dev E all-apps enhancement: shared list search/filter/sort helpers.

test("normalizeQuery trims, lower-cases and caps length", () => {
  assert.equal(normalizeQuery("  AcMe  "), "acme");
  assert.equal(normalizeQuery(undefined), "");
  assert.equal(normalizeQuery(null), "");
  assert.equal(normalizeQuery("x".repeat(200)).length, 80);
});

test("matchesQuery is tokenised AND across visible fields", () => {
  assert.equal(matchesQuery("", ["anything"]), true);
  assert.equal(matchesQuery("acme renewal", ["Acme Corp", "Renewal quote"]), true);
  assert.equal(matchesQuery("acme missing", ["Acme Corp", "Renewal quote"]), false);
  assert.equal(matchesQuery("INV-1042", ["inv-1042", null, undefined]), true);
  assert.equal(matchesQuery("500", [500, "paid"]), true);
});

test("filterByQuery returns all rows for an empty query, matches otherwise", () => {
  const rows = [{ n: "Alpha" }, { n: "Beta" }];
  assert.equal(filterByQuery(rows, "", (r) => [r.n]).length, 2);
  assert.deepEqual(filterByQuery(rows, "alp", (r) => [r.n]), [{ n: "Alpha" }]);
  assert.equal(filterByQuery(rows, "zzz", (r) => [r.n]).length, 0);
});

test("countBy and distinctValues feed filter options", () => {
  const rows = [{ s: "pending", d: "Sales" }, { s: "pending", d: "Ops" }, { s: "approved", d: "Sales" }, { s: "approved", d: null }];
  const counts = countBy(rows, (r) => r.s);
  assert.equal(counts.get("pending"), 2);
  assert.equal(counts.get("approved"), 2);
  assert.deepEqual(distinctValues(rows, (r) => r.d), ["Ops", "Sales"]);
});

test("sortBy sorts numbers/strings with nulls last in both directions", () => {
  const rows = [{ v: 3 }, { v: null }, { v: 1 }];
  assert.deepEqual(sortBy(rows, (r) => r.v).map((r) => r.v), [1, 3, null]);
  assert.deepEqual(sortBy(rows, (r) => r.v, "desc").map((r) => r.v), [3, 1, null]);
  assert.deepEqual(
    sortBy([{ n: "b" }, { n: "a" }], (r) => r.n).map((r) => r.n),
    ["a", "b"],
  );
  // does not mutate the input
  assert.deepEqual(rows.map((r) => r.v), [3, null, 1]);
});

test("dueState buckets overdue/today/soon/later/none", () => {
  const now = new Date(2026, 11, 22, 15, 0, 0);
  assert.equal(dueState(null, now), "none");
  assert.equal(dueState("not-a-date", now), "none");
  assert.equal(dueState(new Date(2026, 11, 21).toISOString(), now), "overdue");
  assert.equal(dueState(new Date(2026, 11, 22, 9).toISOString(), now), "today");
  assert.equal(dueState(new Date(2026, 11, 24).toISOString(), now), "soon");
  assert.equal(dueState(new Date(2027, 0, 20).toISOString(), now), "later");
});

test("expiryState buckets expired/expiring/valid/none", () => {
  const now = new Date(2026, 11, 22, 15, 0, 0);
  assert.equal(expiryState(undefined, now), "none");
  assert.equal(expiryState(new Date(2026, 11, 1).toISOString(), now), "expired");
  assert.equal(expiryState(new Date(2026, 11, 28).toISOString(), now), "expiring");
  assert.equal(expiryState(new Date(2027, 2, 1).toISOString(), now), "valid");
});

test("stockState respects each item's reorder level", () => {
  assert.equal(stockState(0, 5), "out");
  assert.equal(stockState(-2, 5), "out");
  assert.equal(stockState(5, 5), "low");
  assert.equal(stockState(3, null), "low"); // default reorder level 5
  assert.equal(stockState(50, 5), "ok");
  assert.equal(stockState(null, null), "out");
});

test("ageDays/ageLabel for waiting queues", () => {
  const now = new Date(2026, 11, 22, 15, 0, 0);
  assert.equal(ageDays(new Date(2026, 11, 16, 15).toISOString(), now), 6);
  assert.equal(ageLabel(new Date(2026, 11, 16, 15).toISOString(), now), "6d waiting");
  assert.equal(ageLabel(now.toISOString(), now), "today");
  assert.equal(ageDays(null, now), 0);
});

test("isFiltered detects any active filter value", () => {
  assert.equal(isFiltered("", undefined, null), false);
  assert.equal(isFiltered("", "pending"), true);
  assert.equal(isFiltered("  "), false);
});
