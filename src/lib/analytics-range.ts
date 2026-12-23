/**
 * Analytics date-range + truncation honesty (Phase 3-C) — pure.
 * Reports/exports share this so a range means the same thing on
 * screen and in the CSV, and a capped result is always labelled
 * instead of silently undercounting.
 */

export interface DateRange {
  /** Inclusive ISO instant (start of `from` day, UTC) or null. */
  fromIso: string | null;
  /** Exclusive ISO instant (start of day after `to`) or null. */
  toIsoExclusive: string | null;
  from: string | null;
  to: string | null;
  label: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function parseDateRange(input: {
  from?: string | null; to?: string | null;
}): DateRange {
  let from = input.from && DAY.test(input.from) ? input.from : null;
  let to = input.to && DAY.test(input.to) ? input.to : null;
  if (from && to && from > to) [from, to] = [to, from];
  return {
    from, to,
    fromIso: from ? `${from}T00:00:00.000Z` : null,
    toIsoExclusive: to
      ? new Date(Date.parse(`${to}T00:00:00.000Z`) + 86400000).toISOString()
      : null,
    label: from || to
      ? `${from ?? "…"} to ${to ?? "today"}`
      : "all time",
  };
}

export function inDateRange(
  iso: unknown, range: DateRange,
): boolean {
  if (!range.fromIso && !range.toIsoExclusive) return true;
  if (typeof iso !== "string" || !iso) return false;
  if (range.fromIso && iso < range.fromIso) return false;
  if (range.toIsoExclusive && iso >= range.toIsoExclusive) return false;
  return true;
}

export function filterByDateRange<T extends Record<string, unknown>>(
  rows: T[], range: DateRange, field = "created_at",
): T[] {
  return rows.filter((r) => inDateRange(r[field], range));
}

/** Honest label when a query hit its row cap. */
export function truncationNotice(input: {
  shown: number; cap: number; what: string;
}): string | null {
  if (input.shown < input.cap) return null;
  return `Showing the first ${input.cap.toLocaleString("en-IN")} ${input.what} — ` +
    `there may be more. Narrow the date range for exact totals.`;
}

export const ANALYTICS_ROW_CAP = 5000;
