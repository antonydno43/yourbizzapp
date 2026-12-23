/**
 * CSV import column mapping + error-file rows (Phase 3-C) — pure.
 * One field/alias catalogue shared by the mapping UI (suggestions)
 * and the server import (applying the user's chosen mapping), so
 * what the user maps is exactly what the server reads. Unmapped
 * columns are reported, never silently dropped.
 */
import { normalizeHeader, toCsv } from "./csv.ts";

export type ImportEntity = "leads" | "contacts" | "accounts" | "products";

export const IMPORT_FIELDS: Record<ImportEntity, {
  field: string; label: string; aliases: string[];
}[]> = {
  leads: [
    { field: "first_name", label: "First name", aliases: ["firstname", "first", "givenname"] },
    { field: "last_name", label: "Last name", aliases: ["lastname", "last", "surname", "familyname"] },
    { field: "name", label: "Full name", aliases: ["name", "fullname", "customername", "clientname", "contactname"] },
    { field: "email", label: "Email", aliases: ["email", "emailaddress", "mail"] },
    { field: "phone", label: "Phone", aliases: ["phone", "mobile", "phonenumber", "contactnumber", "whatsapp"] },
    { field: "company", label: "Company", aliases: ["company", "companyname", "organisation", "organization", "business"] },
  ],
  contacts: [
    { field: "first_name", label: "First name", aliases: ["firstname", "first", "givenname"] },
    { field: "last_name", label: "Last name", aliases: ["lastname", "last", "surname", "familyname"] },
    { field: "name", label: "Full name", aliases: ["name", "fullname", "customername", "clientname", "contactname"] },
    { field: "email", label: "Email", aliases: ["email", "emailaddress", "mail"] },
    { field: "phone", label: "Phone", aliases: ["phone", "mobile", "phonenumber", "contactnumber", "whatsapp"] },
    { field: "title", label: "Job title", aliases: ["title", "jobtitle", "designation", "role"] },
  ],
  accounts: [
    { field: "name", label: "Company name", aliases: ["name", "fullname", "company", "companyname", "accountname"] },
    { field: "industry", label: "Industry", aliases: ["industry", "sector"] },
    { field: "website", label: "Website", aliases: ["website", "url", "site"] },
    { field: "phone", label: "Phone", aliases: ["phone", "mobile", "phonenumber", "contactnumber", "whatsapp"] },
    { field: "city", label: "City", aliases: ["city", "billingcity", "location"] },
  ],
  products: [
    { field: "name", label: "Product name", aliases: ["name", "product", "productname", "item", "itemname"] },
    { field: "sku", label: "SKU", aliases: ["sku", "code", "itemcode"] },
    { field: "price", label: "Price", aliases: ["price", "rate", "amount", "unitprice"] },
    { field: "stock", label: "Stock", aliases: ["stock", "quantity", "qty", "stockquantity", "inventory"] },
  ],
};

/** field -> header index (or -1 unmapped). */
export type ColumnMapping = Record<string, number>;

export function suggestMapping(
  headers: string[], entity: ImportEntity,
): ColumnMapping {
  const normalized = headers.map(normalizeHeader);
  const mapping: ColumnMapping = {};
  const used = new Set<number>();
  for (const { field, aliases } of IMPORT_FIELDS[entity]) {
    const idx = normalized.findIndex(
      (h, i) => !used.has(i) && aliases.includes(h));
    mapping[field] = idx;
    if (idx >= 0) used.add(idx);
  }
  return mapping;
}

/** Headers no field maps to — surfaced in the UI, not dropped silently. */
export function unmappedHeaders(
  headers: string[], mapping: ColumnMapping,
): string[] {
  const used = new Set(Object.values(mapping).filter((i) => i >= 0));
  return headers.filter((_, i) => !used.has(i));
}

/** Parse a submitted mapping (map_<field>=index) defensively. */
export function parseMapping(
  get: (name: string) => unknown, entity: ImportEntity, headerCount: number,
): ColumnMapping | null {
  const mapping: ColumnMapping = {};
  let any = false;
  for (const { field } of IMPORT_FIELDS[entity]) {
    const raw = get(`map_${field}`);
    if (raw === null || raw === undefined || raw === "") {
      mapping[field] = -1;
      continue;
    }
    any = true;
    const idx = Number(raw);
    mapping[field] = Number.isInteger(idx) && idx >= 0 && idx < headerCount
      ? idx : -1;
  }
  return any ? mapping : null;
}

/** One data row -> field values via the mapping (alias fallback). */
export function mappedRow(
  cells: string[], headers: string[], entity: ImportEntity,
  mapping: ColumnMapping | null,
): Record<string, string> {
  const effective = mapping ?? suggestMapping(headers, entity);
  const out: Record<string, string> = {};
  for (const { field } of IMPORT_FIELDS[entity]) {
    const idx = effective[field];
    out[field] = idx >= 0 ? (cells[idx] ?? "").trim() : "";
  }
  return out;
}

export interface ImportRowError {
  /** 1-based data row number (header excluded). */
  row: number;
  reason: string;
  cells: string[];
}

/** Downloadable error file: original columns + why each row failed. */
export function importErrorCsv(
  headers: string[], errors: ImportRowError[],
): string {
  return toCsv(
    ["row", "error", ...headers],
    errors.map((e) => [e.row, e.reason, ...e.cells]),
  );
}
