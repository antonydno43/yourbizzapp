/**
 * Affected-row checking for Supabase/PostgREST writes.
 *
 * PostgREST reports an update/delete that matched zero rows (record
 * missing, in another workspace, or blocked by RLS) as success:
 * `{ error: null, data: null }` unless the caller chains `.select()`,
 * in which case `data` is the array of rows actually changed.
 * Treating "no error" as "saved" is therefore a false success.
 *
 * Every update/delete server action must chain `.select("id")` (or
 * another column that exists on the table) and pass the result here.
 * `writeFailure` returns a user-facing error string, or null only
 * when at least the expected number of rows really changed.
 */

export interface WriteResult {
  error: { message: string } | null;
  data?: unknown[] | null;
  count?: number | null;
}

export interface WriteCheckOptions {
  /**
   * Rows the caller expected to change (bulk actions). When fewer
   * rows changed, the result is a partial failure, not a success.
   * Defaults to 1.
   */
  expected?: number;
  /** Noun for the partial message, e.g. "contacts". */
  noun?: string;
}

/** Rows actually changed, or null when the result cannot prove any. */
export function changedRows(result: WriteResult): number | null {
  if (Array.isArray(result.data)) return result.data.length;
  if (typeof result.count === "number") return result.count;
  return null;
}

/**
 * Error text for a failed, zero-row, partial, or unprovable write;
 * null only when the expected rows really changed.
 */
export function writeFailure(
  result: WriteResult,
  what: string,
  options: WriteCheckOptions = {}
): string | null {
  if (result.error) return `${what}: ${result.error.message}`;
  const changed = changedRows(result);
  if (changed === null)
    return `${what}: the change could not be confirmed, so it was not reported as saved. Please retry.`;
  const expected = Math.max(1, options.expected ?? 1);
  if (changed === 0)
    return `${what}: nothing was changed (record not found, or your role cannot change it).`;
  if (changed < expected) {
    const noun = options.noun ?? "records";
    return `${what}: only ${changed} of ${expected} ${noun} were changed — the rest were not found, or your role cannot change them.`;
  }
  return null;
}

/** Throwing variant for actions whose error surface is an exception. */
export function assertWrite(
  result: WriteResult,
  what: string,
  options: WriteCheckOptions = {}
): void {
  const failure = writeFailure(result, what, options);
  if (failure) throw new Error(failure);
}
