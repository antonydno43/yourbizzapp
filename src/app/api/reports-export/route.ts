import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { toCsv } from "@/lib/csv";
import { ANALYTICS_ROW_CAP, parseDateRange } from "@/lib/analytics-range";

const ENTITIES: Record<string, { table: string; columns: string[] }> = {
  leads: { table: "leads", columns: ["first_name", "last_name", "company", "email", "phone", "source", "status", "score", "created_at"] },
  deals: { table: "deals", columns: ["title", "stage", "amount_paise", "probability", "source", "expected_close_date", "created_at"] },
  cases: { table: "cases", columns: ["subject", "status", "priority", "customer_email", "created_at"] },
};

/**
 * Analytics CSV export with the same date range as the Reports page.
 * Paginated to the analytics cap; truncation is signalled in
 * X-YourBizz-Truncated + X-YourBizz-Rows headers, never silent.
 * Cells pass through toCsv's formula-injection escaping.
 */
export async function GET(request: Request) {
  const org = await getOrgContext();
  if (!org) return NextResponse.json({ error: "not signed in" }, { status: 401 });
  const url = new URL(request.url);
  const entity = url.searchParams.get("entity") ?? "";
  const spec = ENTITIES[entity];
  if (!spec) return NextResponse.json({ error: "unknown entity" }, { status: 400 });
  const range = parseDateRange({
    from: url.searchParams.get("from"), to: url.searchParams.get("to"),
  });
  const supabase = await createClient();
  const rows: Record<string, unknown>[] = [];
  let truncated = false;
  for (let from = 0; from < ANALYTICS_ROW_CAP; from += 1000) {
    let query = supabase.from(spec.table)
      .select(spec.columns.join(", ")).eq("org_id", org.orgId)
      .order("created_at", { ascending: true });
    if (range.fromIso) query = query.gte("created_at", range.fromIso);
    if (range.toIsoExclusive) query = query.lt("created_at", range.toIsoExclusive);
    const { data, error } = await query.range(from, from + 999);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    const page = (data ?? []) as unknown as Record<string, unknown>[];
    rows.push(...page);
    if (page.length < 1000) break;
    if (from + 1000 >= ANALYTICS_ROW_CAP) truncated = true;
  }
  const csv = toCsv(spec.columns, rows.map((r) => spec.columns.map((c) => r[c])));
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition":
        `attachment; filename="yourbizz-report-${entity}${range.from ? `-${range.from}` : ""}${range.to ? `-to-${range.to}` : ""}.csv"`,
      "Cache-Control": "no-store",
      "X-YourBizz-Rows": String(rows.length),
      "X-YourBizz-Truncated": truncated ? "true" : "false",
    },
  });
}
