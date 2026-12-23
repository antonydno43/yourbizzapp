/**
 * Minimal, dependency-free CSV parse/serialize (RFC 4180 subset:
 * quoted fields, embedded commas/quotes/newlines, CRLF). Used by
 * import (browser + server validation) and export.
 */

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  const src = text.replace(/^\uFEFF/, "");

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

/**
 * Spreadsheet formula-injection guard (OWASP): a text cell starting
 * with = + - @ (or tab/CR then one of those) executes as a formula
 * when the export is opened in Excel/Sheets. Prefix such cells with
 * an apostrophe so they render as text. Genuine numbers (typed, or a
 * plain numeric string like "-42.5") are left alone.
 */
export function neutralizeFormulaCell(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value);
  if (typeof value === "number") return s;
  if (/^-?\d+(\.\d+)?$/.test(s.trim())) return s;
  return /^[\t\r ]*[=+\-@]/.test(s) ? `'${s}` : s;
}

function escapeCell(value: unknown): string {
  const s = neutralizeFormulaCell(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers, ...rows]
    .map((r) => r.map(escapeCell).join(","))
    .join("\r\n");
}

/** Normalize a CSV header for alias matching: "First Name" -> "firstname". */
export function normalizeHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, "");
}
