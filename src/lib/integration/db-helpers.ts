/**
 * Shared org-scoped query helpers for tool handlers (Phase 4 + 6).
 * Org scope is applied here once so no caller can forget it —
 * a record id from another workspace is simply "not found".
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { DomainEventInput } from "./events-core";

export type Row = Record<string, unknown>;
// Query-builder passthrough: callers chain filters.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Query = any;

export async function one(
  client: SupabaseClient, table: string, orgId: string, id: string,
  select = "*"
): Promise<Row | null> {
  const { data } = await client.from(table).select(select)
    .eq("id", id).eq("org_id", orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  return (data as Row | null) ?? null;
}

export async function many(
  client: SupabaseClient, table: string, orgId: string,
  build: (q: Query) => Query,
  select = "*"
): Promise<Row[]> {
  const q = client.from(table).select(select).eq("org_id", orgId);
  const { data } = await build(q)
    .then((r: { data: Row[] | null }) => r, () => ({ data: null }));
  return data ?? [];
}

export interface ToolPreview {
  tool: string;
  summary: string[];
  affected: { label: string; href: string }[];
}

export interface HandlerResult {
  summary: string;
  links: { label: string; href: string }[];
  verifyTable: string;
  verifyId: string;
  events: DomainEventInput[];
}

export interface ReadResult {
  summary: string;
  links: { label: string; href: string }[];
  data: unknown;
}
