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
  statement: {
    table: "invoices",
    columns: ["number", "issue_date", "due_date", "customer_name", "total_paise", "status"],
  },
  hsn: {
    table: "invoice_items",
    columns: ["description", "qty", "unit_price_paise", "created_at"],
  },
  form_submissions: {
    table: "form_submissions",
    columns: ["name", "email", "phone", "company", "message", "score", "created_at"],
  },
  cases: {
    table: "cases",
    columns: ["subject", "status", "priority", "satisfaction_score", "tags", "created_at"],
  },
  attendance: {
    table: "attendance",
    columns: ["employee_id", "work_date", "status", "created_at"],
  },
  employees: {
    table: "employees",
    columns: ["full_name", "email", "phone", "department", "job_title", "joined_on", "status"],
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
  const url = new URL(request.url);
  const entity = url.searchParams.get("entity") ?? "";
  const customer = url.searchParams.get("customer") ?? "";
  const spec = EXPORTS[entity];
  if (!spec) return NextResponse.json({ error: "unknown entity" }, { status: 400 });

  const supabase = await createClient();

  // Accountant formats: Tally XML vouchers + GST e-invoice-ready JSON.
  if (entity === "tally" || entity === "einvoice") {
    const { data: invoices, error: invError } = await supabase
      .from("invoices")
      .select("number, customer_name, customer_email, status, subtotal_paise, tax_percent, tax_paise, total_paise, issue_date, due_date")
      .eq("org_id", org.orgId)
      .order("created_at", { ascending: true })
      .limit(10000);
    if (invError) return NextResponse.json({ error: invError.message }, { status: 500 });
    const rows = invoices ?? [];
    if (entity === "einvoice") {
      const payload = rows.map((inv) => ({
        Version: "1.1",
        TranDtls: { TaxSch: "GST", SupTyp: "B2B" },
        DocDtls: { Typ: "INV", No: inv.number, Dt: inv.issue_date },
        BuyerDtls: { LglNm: inv.customer_name, Em: inv.customer_email },
        ValDtls: {
          AssVal: inv.subtotal_paise / 100,
          CgstVal: inv.tax_paise / 200,
          SgstVal: inv.tax_paise / 200,
          TotInvVal: inv.total_paise / 100,
        },
        Status: inv.status,
      }));
      return new NextResponse(JSON.stringify(payload, null, 2), {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": 'attachment; filename="yourbizz-einvoice.json"',
          "Cache-Control": "no-store",
        },
      });
    }
    const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const vouchers = rows.map((inv) => `    <VOUCHER VCHTYPE="Sales" ACTION="Create">
      <DATE>${(inv.issue_date ?? "").replace(/-/g, "")}</DATE>
      <VOUCHERNUMBER>${esc(inv.number)}</VOUCHERNUMBER>
      <PARTYLEDGERNAME>${esc(inv.customer_name)}</PARTYLEDGERNAME>
      <AMOUNT>${(inv.total_paise / 100).toFixed(2)}</AMOUNT>
      <TAXAMOUNT>${(inv.tax_paise / 100).toFixed(2)}</TAXAMOUNT>
      <TAXPERCENT>${inv.tax_percent}</TAXPERCENT>
    </VOUCHER>`).join("\n");
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME></REQUESTDESC>
      <REQUESTDATA>
${vouchers}
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;
    return new NextResponse(xml, {
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Content-Disposition": 'attachment; filename="yourbizz-tally.xml"',
        "Cache-Control": "no-store",
      },
    });
  }
  let query = supabase
    .from(spec.table)
    .select(spec.columns.join(", "))
    .eq("org_id", org.orgId)
    .order("created_at", { ascending: true })
    .limit(10000);
  if (entity === "statement" && customer) {
    query = query.eq("customer_name", customer.slice(0, 160));
  }
  const { data, error } = await query;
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
