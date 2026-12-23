import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { toCsv } from "@/lib/csv";
import { resolvePlaceOfSupply, splitGst } from "@/lib/gst";
import { gstr1Rows, gstr3bSummary, hsnSummary } from "@/lib/finance-ops";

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
  gstr3b: {
    table: "invoices",
    columns: ["number", "issue_date", "subtotal_paise", "tax_paise", "total_paise", "status"],
  },
  statement: {
    table: "invoices",
    columns: ["number", "issue_date", "due_date", "customer_name", "total_paise", "status"],
  },
  // invoice_items has no org_id/created_at (and no HSN column is
  // stored anywhere yet): the handler below joins invoices for the
  // workspace scope instead of querying non-existent columns.
  hsn: {
    table: "invoice_items",
    columns: ["description", "qty", "unit_price_paise", "gst_rate"],
  },
  // Accountant formats handled by dedicated branches below; they must
  // be in this map or the unknown-entity 400 fires first and the
  // Books Tally/e-invoice buttons can never work (MASTER_AUDIT §2.4).
  tally: {
    table: "invoices",
    columns: ["number", "customer_name", "customer_email", "status", "subtotal_paise", "tax_percent", "tax_paise", "total_paise", "issue_date", "due_date"],
  },
  einvoice: {
    table: "invoices",
    columns: ["number", "customer_name", "customer_email", "status", "subtotal_paise", "tax_percent", "tax_paise", "total_paise", "issue_date", "due_date"],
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

  // GSTR-1 / 3B working files (Phase 3-A): ?period=YYYY-MM filters the
  // return period; draft/cancelled/proforma excluded; B2B/B2C split and
  // CGST/SGST/IGST heads by place of supply. Working sheet for the CA /
  // GST portal — not a portal JSON upload.
  if (entity === "gstr1" || entity === "gstr3b") {
    const periodParam = url.searchParams.get("period") ?? "";
    const period = /^\d{4}-\d{2}$/.test(periodParam) ? periodParam : undefined;
    const cols = "number, customer_name, status, subtotal_paise, tax_percent, tax_paise, total_paise, issue_date";
    let { data: invRows, error: gErr } = await supabase.from("invoices")
      .select(`${cols}, customer_gstin, customer_state, doc_type`)
      .eq("org_id", org.orgId).order("issue_date", { ascending: true }).limit(10000);
    if (gErr) {
      ({ data: invRows, error: gErr } = await supabase.from("invoices").select(cols)
        .eq("org_id", org.orgId).order("issue_date", { ascending: true }).limit(10000) as { data: typeof invRows; error: typeof gErr });
    }
    if (gErr) return NextResponse.json({ error: gErr.message }, { status: 500 });
    const { data: orgRow } = await supabase.from("organizations")
      .select("gstin").eq("id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    const sellerGstin = (orgRow as { gstin?: string | null } | null)?.gstin ?? null;
    const invoices = (invRows ?? []) as unknown as Parameters<typeof gstr1Rows>[0];
    if (entity === "gstr3b") {
      const usePeriod = period ?? new Date().toISOString().slice(0, 7);
      const { data: bills } = await supabase.from("vendor_bills")
        .select("bill_date, tax_paise").eq("org_id", org.orgId).limit(10000)
        .then((r) => r, () => ({ data: null }));
      const sum = gstr3bSummary(invoices, bills ?? [], { period: usePeriod, sellerGstin });
      const csv = toCsv(
        ["period", "invoices", "b2b", "b2c", "outward_taxable_paise", "cgst_paise", "sgst_paise", "igst_paise", "output_tax_paise", "itc_paise", "net_payable_paise", "itc_carried_forward_paise"],
        [[sum.period, sum.invoiceCount, sum.b2bCount, sum.b2cCount, sum.outwardTaxablePaise, sum.cgstPaise, sum.sgstPaise, sum.igstPaise, sum.outputTaxPaise, sum.itcPaise, sum.netPayablePaise, sum.itcCarriedForwardPaise]]);
      return new NextResponse(csv, { headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="yourbizz-gstr3b-${usePeriod}.csv"`,
        "Cache-Control": "no-store",
      } });
    }
    const rows = gstr1Rows(invoices, { period, sellerGstin });
    const csv = toCsv(
      ["section", "invoice_number", "issue_date", "customer_name", "customer_gstin", "place_of_supply", "taxable_paise", "rate_percent", "cgst_paise", "sgst_paise", "igst_paise", "total_paise"],
      rows.map((r) => [r.section, r.number, r.issueDate, r.customerName, r.customerGstin, r.placeOfSupply, r.taxablePaise, r.ratePercent, r.cgstPaise, r.sgstPaise, r.igstPaise, r.totalPaise]));
    return new NextResponse(csv, { headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="yourbizz-gstr1${period ? `-${period}` : ""}.csv"`,
      "Cache-Control": "no-store",
    } });
  }
  // Accountant formats: Tally XML vouchers + GST e-invoice-ready JSON.
  if (entity === "tally" || entity === "einvoice") {
    const baseCols = "number, customer_name, customer_email, status, subtotal_paise, tax_percent, tax_paise, total_paise, issue_date, due_date";
    let { data: invoices, error: invError } = await supabase
      .from("invoices")
      .select(`${baseCols}, customer_gstin, customer_state`)
      .eq("org_id", org.orgId)
      .order("created_at", { ascending: true })
      .limit(10000);
    if (invError) {
      // customer_gstin/customer_state arrive with batches E-N; degrade
      // to the base columns (place of supply unknown -> CGST/SGST).
      ({ data: invoices, error: invError } = await supabase
        .from("invoices").select(baseCols)
        .eq("org_id", org.orgId)
        .order("created_at", { ascending: true })
        .limit(10000) as typeof invoices extends never ? never : { data: typeof invoices; error: typeof invError });
    }
    if (invError) return NextResponse.json({ error: invError.message }, { status: 500 });
    const { data: orgRow } = await supabase.from("organizations")
      .select("gstin").eq("id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    const sellerGstin = (orgRow as { gstin?: string | null } | null)?.gstin ?? null;
    const rows = (invoices ?? []) as unknown as {
      number: string; customer_name: string; customer_email: string | null;
      status: string; subtotal_paise: number; tax_percent: number;
      tax_paise: number; total_paise: number; issue_date: string | null;
      due_date: string | null; customer_gstin?: string | null;
      customer_state?: string | null;
    }[];
    const splitFor = (inv: (typeof rows)[number]) => {
      const pos = resolvePlaceOfSupply({
        sellerGstin, buyerGstin: inv.customer_gstin, buyerState: inv.customer_state,
      });
      return { pos, gst: splitGst(inv.tax_paise, pos.interState) };
    };
    if (entity === "einvoice") {
      const payload = rows.map((inv) => {
        const { pos, gst } = splitFor(inv);
        return {
          Version: "1.1",
          TranDtls: { TaxSch: "GST", SupTyp: inv.customer_gstin ? "B2B" : "B2C" },
          DocDtls: { Typ: "INV", No: inv.number, Dt: inv.issue_date },
          SellerDtls: { Gstin: sellerGstin, Stcd: pos.sellerStateCode },
          BuyerDtls: {
            LglNm: inv.customer_name, Em: inv.customer_email,
            Gstin: inv.customer_gstin ?? null,
            // Place of supply: IGST applies when this differs from
            // the seller state (MASTER_AUDIT §2.3).
            Pos: pos.placeOfSupplyCode,
          },
          ValDtls: {
            AssVal: inv.subtotal_paise / 100,
            CgstVal: gst.cgstPaise / 100,
            SgstVal: gst.sgstPaise / 100,
            IgstVal: gst.igstPaise / 100,
            TotInvVal: inv.total_paise / 100,
          },
          Status: inv.status,
        };
      });
      return new NextResponse(JSON.stringify(payload, null, 2), {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": 'attachment; filename="yourbizz-einvoice.json"',
          "Cache-Control": "no-store",
        },
      });
    }
    const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const vouchers = rows.map((inv) => {
      const { gst } = splitFor(inv);
      const taxHeads = gst.igstPaise > 0
        ? `      <IGSTAMOUNT>${(gst.igstPaise / 100).toFixed(2)}</IGSTAMOUNT>`
        : `      <CGSTAMOUNT>${(gst.cgstPaise / 100).toFixed(2)}</CGSTAMOUNT>
      <SGSTAMOUNT>${(gst.sgstPaise / 100).toFixed(2)}</SGSTAMOUNT>`;
      return `    <VOUCHER VCHTYPE="Sales" ACTION="Create">
      <DATE>${(inv.issue_date ?? "").replace(/-/g, "")}</DATE>
      <VOUCHERNUMBER>${esc(inv.number)}</VOUCHERNUMBER>
      <PARTYLEDGERNAME>${esc(inv.customer_name)}</PARTYLEDGERNAME>${inv.customer_gstin ? `
      <PARTYGSTIN>${esc(inv.customer_gstin)}</PARTYGSTIN>` : ""}
      <AMOUNT>${(inv.total_paise / 100).toFixed(2)}</AMOUNT>
      <TAXAMOUNT>${(inv.tax_paise / 100).toFixed(2)}</TAXAMOUNT>
${taxHeads}
      <TAXPERCENT>${inv.tax_percent}</TAXPERCENT>
    </VOUCHER>`;
    }).join("\n");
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
  if (entity === "hsn") {
    // invoice_items carries no org_id/created_at: scope through the
    // parent invoice. gst_rate may pre-date its migration — retry
    // without it rather than erroring the whole export.
    type HsnRow = {
      description: string; qty: number; unit_price_paise: number;
      gst_rate?: number | null; hsn_code?: string | null;
      invoices: { number: string } | { number: string }[] | null;
    };
    let { data: items, error: hsnError } = await supabase
      .from("invoice_items")
      .select("description, qty, unit_price_paise, gst_rate, hsn_code, invoices!inner(number, org_id)")
      .eq("invoices.org_id", org.orgId)
      .limit(10000);
    if (hsnError) {
      ({ data: items, error: hsnError } = await supabase
        .from("invoice_items")
        .select("description, qty, unit_price_paise, invoices!inner(number, org_id)")
        .eq("invoices.org_id", org.orgId)
        .limit(10000) as { data: typeof items; error: typeof hsnError });
    }
    if (hsnError) return NextResponse.json({ error: hsnError.message }, { status: 500 });
    const hsnRows = ((items ?? []) as unknown as HsnRow[]).map((r) => {
      const inv = Array.isArray(r.invoices) ? r.invoices[0] : r.invoices;
      return [inv?.number ?? "", r.hsn_code ?? "", r.description, r.qty, r.unit_price_paise,
        r.gst_rate ?? "", r.qty * r.unit_price_paise];
    });
    // No HSN/SAC code is stored on invoice lines yet, so none is
    // fabricated here; this is the line-level GST summary by invoice.
    const summary = hsnSummary((items ?? []) as unknown as Parameters<typeof hsnSummary>[0]);
    const csv = toCsv(
      ["invoice_number", "hsn_code", "description", "qty", "unit_price_paise", "gst_rate", "taxable_paise"],
      [...hsnRows,
       ["HSN SUMMARY", "", "", "", "", "", ""],
       ...summary.map((r) => ["", r.hsn, r.description, r.qty, "", r.ratePercent, r.taxablePaise])]);
    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="yourbizz-hsn.csv"',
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
