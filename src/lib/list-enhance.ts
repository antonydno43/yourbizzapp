/**
 * Shared list-enhancement helpers (Dev E all-apps pass).
 *
 * Most app list pages already fetch a bounded, org-scoped set of rows
 * (limit 50–500) but offered no way to search, filter or sort them, and
 * their empty state said "No X yet" even when a search simply matched
 * nothing. These pure helpers give every list the same honest behaviour
 * without a migration or a duplicate per-app implementation:
 * tokenised search over the fields the user can see, status counts for
 * filter options, and derived due/expiry/stock states for badges.
 * Filtering is over the rows the page already loaded — pages must say
 * "Showing X of Y" (ListToolbar does) so a bounded fetch is never
 * presented as a whole-database search.
 */

export type SearchField = string | number | null | undefined;

/** Trim, lower-case and cap a user query so it is safe to match/display. */
export function normalizeQuery(q: string | undefined | null): string {
  return (q ?? "").trim().toLowerCase().slice(0, 80);
}

/**
 * Tokenised AND match: every word in the query must appear somewhere in
 * the visible fields ("acme renewal" matches title+account combined).
 * An empty query matches everything.
 */
export function matchesQuery(q: string, fields: SearchField[]): boolean {
  const query = normalizeQuery(q);
  if (!query) return true;
  const haystack = fields
    .filter((f) => f !== null && f !== undefined)
    .join(" ")
    .toLowerCase();
  return query.split(/\s+/).every((token) => haystack.includes(token));
}

export function filterByQuery<T>(
  rows: T[],
  q: string,
  fieldsOf: (row: T) => SearchField[],
): T[] {
  if (!normalizeQuery(q)) return rows;
  return rows.filter((r) => matchesQuery(q, fieldsOf(r)));
}

/** Count rows per key — feeds "Pending (3)" style filter options. */
export function countBy<T>(rows: T[], keyOf: (row: T) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const r of rows) {
    const k = keyOf(r);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}

/** Sorted distinct non-empty values — feeds department/type dropdowns. */
export function distinctValues<T>(
  rows: T[],
  valueOf: (row: T) => string | null | undefined,
): string[] {
  const seen = new Set<string>();
  for (const r of rows) {
    const v = valueOf(r)?.trim();
    if (v) seen.add(v);
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}

/** Stable sort by a numeric or string key; nulls always last. */
export function sortBy<T>(
  rows: T[],
  keyOf: (row: T) => string | number | null | undefined,
  dir: "asc" | "desc" = "asc",
): T[] {
  const sign = dir === "desc" ? -1 : 1;
  return [...rows].sort((a, b) => {
    const ka = keyOf(a);
    const kb = keyOf(b);
    if (ka === null || ka === undefined || ka === "") return 1;
    if (kb === null || kb === undefined || kb === "") return -1;
    if (typeof ka === "number" && typeof kb === "number") return sign * (ka - kb);
    return sign * String(ka).localeCompare(String(kb));
  });
}

export type DueState = "overdue" | "today" | "soon" | "later" | "none";

/** Due-date urgency for tasks/projects/vertical records. */
export function dueState(
  due: string | null | undefined,
  now: Date = new Date(),
): DueState {
  if (!due) return "none";
  const t = new Date(due).getTime();
  if (!Number.isFinite(t)) return "none";
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = 86_400_000;
  if (t < startOfToday) return "overdue";
  if (t < startOfToday + day) return "today";
  if (t < startOfToday + 4 * day) return "soon";
  return "later";
}

export type ExpiryState = "expired" | "expiring" | "valid" | "none";

/** Quote/invite validity: expired, expiring within 7 days, or valid. */
export function expiryState(
  validUntil: string | null | undefined,
  now: Date = new Date(),
): ExpiryState {
  if (!validUntil) return "none";
  const t = new Date(validUntil).getTime();
  if (!Number.isFinite(t)) return "none";
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (t < startOfToday) return "expired";
  if (t < startOfToday + 8 * 86_400_000) return "expiring";
  return "valid";
}

export type StockState = "out" | "low" | "ok";

/** Inventory stock health against the item's own reorder level. */
export function stockState(
  quantity: number | null | undefined,
  reorderLevel: number | null | undefined,
): StockState {
  const qty = quantity ?? 0;
  if (qty <= 0) return "out";
  if (qty <= (reorderLevel ?? 5)) return "low";
  return "ok";
}

/** Whole days since a timestamp (for "waiting 6d" approval ageing). */
export function ageDays(createdAt: string | null | undefined, now: Date = new Date()): number {
  if (!createdAt) return 0;
  const t = new Date(createdAt).getTime();
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.floor((now.getTime() - t) / 86_400_000));
}

/** Human age label: "today", "1d waiting", "6d waiting". */
export function ageLabel(createdAt: string | null | undefined, now: Date = new Date()): string {
  const d = ageDays(createdAt, now);
  return d === 0 ? "today" : `${d}d waiting`;
}

/** True when any filter value is set — drives Clear + no-results copy. */
export function isFiltered(...values: (string | undefined | null)[]): boolean {
  return values.some((v) => (v ?? "").trim() !== "");
}
