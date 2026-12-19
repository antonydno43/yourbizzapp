/**
 * Shared guard for user-typed titles / prompts / briefs that create
 * pages or build projects. A one-character or letter-free value ("s",
 * "123", "!!!") must never create a record — it produces a junk page
 * the user then has to clean up. Returns a friendly message to show,
 * or null when the value is usable.
 */
export function titleValidationError(
  value: string | null | undefined,
  label = "title"
): string | null {
  const v = String(value ?? "").trim();
  if (v.length < 3 || !/\p{L}/u.test(v)) {
    return `Please give a real ${label} — at least 3 characters with letters, e.g. "Sri Salon". Nothing was created.`;
  }
  return null;
}

export function isValidTitle(value: string | null | undefined): boolean {
  return titleValidationError(value) === null;
}
