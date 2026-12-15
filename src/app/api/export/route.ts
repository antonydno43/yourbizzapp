import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { toCsv } from "@/lib/csv";

const EXPORTS: Record<string, { table: string; columns: string[] }> = {
  leads: {
    table: "leads",
    columns: ["first_name", "last_name", "company", "email", "phone", "source", "status", "rating", "score", "created_at"],
  },
  contacts: {
    table: "contacts",
    columns: ["first_name", "last_name", "email", "phone", "title", "lifecycle_stage", "created_at"],
  },
  accounts: {
    table: "accounts",
    columns: ["name", "type", "industry", "website", "phone", "billing_city", "created_at"],
  },
  products: {
    table: "products",
    columns: ["name", "sku", "price_paise", "stock_quantity", "reorder_level", "unit"],
  },
  audit: {
    table: "audit_events",
    columns: ["created_at", "action", "target_type", "target_id", "actor_id"],
  },
  gstr1: {
    table: "invoices",
    columns: ["number", "issue_date", "customer_name", "customer_email", "subtotal_paise", "tax_percent", "tax_paise", "total_paise", "status"],
  },
  invoices: {
    table: "invoices",
    columns: ["number", "customer_name", "customer_email", "status", "subtotal_paise", "tax_percent", "tax_paise", "total_paise", "amount_paid_paise", "issue_date", "due_date"],
  },
};

/** CSV export of the active workspace. Auth + RLS scoped. */
export async function GET(request: Request) {
  const org = await getOrgContext();
  if (!org) return NextResponse.json({ error: "not signed in" }, { status: 401 });
  const entity = new URL(request.url).searchParams.get("entity") ?? "";
  const spec = EXPORTS[entity];
  if (!spec) return NextResponse.json({ error: "unknown entity" }, { status: 400 });

  const supabase = await createClient();
  const { data, error } = await supabase
    .from(spec.table)
    .select(spec.columns.join(", "))
    .eq("org_id", org.orgId)
    .order("created_at", { ascending: true })
    .limit(10000);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const rows = ((data ?? []) as unknown as Record<string, unknown>[]).map((r) =>
    spec.columns.map((c) => r[c])
  );
  const csv = toCsv(spec.columns, rows);
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="yourbizz-${entity}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
