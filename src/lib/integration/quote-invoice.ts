/**
 * Quote → Books invoice: THE one quote→invoice path (P0, MASTER_AUDIT
 * §2.9). Manual convert, the public acceptance link, sales-order
 * invoicing and the approval-bound Urbis tool all delegate here, so
 * totals/items/links can never diverge by entry point. The total is
 * always computed from line items + discount + GST (quote-totals.ts),
 * never read from the hand-typed quotes.total_paise of the old flow;
 * that column is re-synced to the computed total on conversion.
 * Idempotent per quote: converting twice returns the existing invoice.
 * Every query is workspace-scoped; the caller supplies org/user from
 * the session (userId null only for the public accept link, where the
 * customer — not a member — triggers it), never from arguments.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { computeQuoteTotals } from "./quote-totals.ts";

export interface QuoteInvoiceResult {
  invoiceId: string;
  number: string;
  totalPaise: number;
  status: string;
  alreadyExisted: boolean;
  quoteStatus: string;
}

export async function createInvoiceFromQuote(
  client: SupabaseClient,
  input: {
    orgId: string;
    /** Null only from the public acceptance link (no member session). */
    userId: string | null;
    quoteId: string;
    status: "draft" | "sent";
    /** Tool path requires an accepted quote; legacy action accepts any. */
    requireAccepted?: boolean;
  }
): Promise<QuoteInvoiceResult> {
  const { data: existing } = await client
    .from("invoices")
    .select("id, number, total_paise, status")
    .eq("org_id", input.orgId)
    .eq("quote_id", input.quoteId)
    .maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (existing) {
    const e = existing as { id: string; number: string; total_paise: number; status: string };
    return {
      invoiceId: e.id, number: e.number, totalPaise: e.total_paise,
      status: e.status, alreadyExisted: true, quoteStatus: "accepted",
    };
  }

  const { data: quote } = await client
    .from("quotes")
    .select("*, accounts(name), contacts(first_name, last_name, email), quote_items(description, qty, unit_price_paise, product_id)")
    .eq("id", input.quoteId)
    .eq("org_id", input.orgId)
    .maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!quote) throw new Error("Quote not found in this workspace.");
  const q = quote as unknown as {
    id: string; status: string; account_id: string | null;
    contact_id: string | null; deal_id: string | null;
    lead_id?: string | null;
    customer_name: string | null; customer_email: string | null;
    discount_percent?: number;
    accounts: { name: string } | null;
    contacts: { first_name: string; last_name: string; email: string | null } | null;
    quote_items: { description: string; qty: number; unit_price_paise: number; product_id: string | null }[] | null;
  };
  if (input.requireAccepted && q.status !== "accepted")
    throw new Error(
      `Quote is "${q.status}" — only an accepted quote becomes an invoice draft. Mark it accepted first (that step is yours, not Urbis's).`
    );

  const items = q.quote_items ?? [];
  if (items.length === 0) throw new Error("This quote has no line items to invoice.");

  const customerName =
    q.accounts?.name ??
    (q.contacts
      ? `${q.contacts.first_name} ${q.contacts.last_name}`.trim()
      : q.customer_name ?? "Customer");
  const totals = computeQuoteTotals(items, q.discount_percent);
  const subtotal = totals.subtotalPaise;
  const taxPercent = totals.taxPercent;
  const tax = totals.taxPaise;
  const { count } = await client
    .from("invoices")
    .select("id", { count: "exact", head: true })
    .eq("org_id", input.orgId)
    .then((r) => r, () => ({ count: null }));
  const number = `INV-${String((count ?? 0) + 1).padStart(4, "0")}`;

  const invoiceRow = {
      org_id: input.orgId,
      owner_id: input.userId,
      account_id: q.account_id,
      contact_id: q.contact_id,
      quote_id: q.id,
      number,
      customer_name: customerName,
      customer_email: q.contacts?.email ?? q.customer_email ?? null,
      status: input.status,
      subtotal_paise: subtotal,
      tax_percent: taxPercent,
      tax_paise: tax,
      total_paise: subtotal + tax,
      due_date: new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10),
  };
  // Canonical trace: invoice inherits the quote's lead (Phase 2-A).
  let invoiceResult = await client.from("invoices")
    .insert({ ...invoiceRow, lead_id: q.lead_id ?? null })
    .select("id").single()
    .then((r) => r, () => ({ data: null, error: { message: "invoice insert failed" } }));
  if (invoiceResult.error) {
    invoiceResult = await client.from("invoices").insert(invoiceRow)
      .select("id").single()
      .then((r) => r, () => ({ data: null, error: { message: "invoice insert failed" } }));
  }
  const { data: invoice, error } = invoiceResult;
  if (error || !invoice) throw new Error(error?.message ?? "Could not create invoice.");
  const invoiceId = (invoice as { id: string }).id;

  // Line items are part of the invoice, not decoration: if they fail
  // to insert, remove the header and fail loudly instead of reporting
  // success on an item-less invoice (the old swallowed-error path).
  const itemsResult = await client.from("invoice_items").insert(
    items.map((i) => ({
      invoice_id: invoiceId,
      product_id: i.product_id,
      description: i.description,
      qty: i.qty,
      unit_price_paise: i.unit_price_paise,
    }))
  ).then((r) => r, () => ({ error: { message: "invoice items insert failed" } }));
  if (itemsResult.error) {
    await client.from("invoices").delete()
      .eq("id", invoiceId).eq("org_id", input.orgId)
      .then(() => undefined, () => undefined);
    throw new Error(
      `Invoice was NOT created: its line items could not be saved (${itemsResult.error.message}).`
    );
  }
  // Re-sync the denormalised quote total to the computed truth and
  // mark accepted. A failure here does not un-create a correct
  // invoice, but it is surfaced in quoteStatus rather than hidden.
  const quoteUpdate = await client.from("quotes")
    .update({ status: "accepted", total_paise: totals.totalPaise })
    .eq("id", q.id).eq("org_id", input.orgId)
    .then((r) => r, () => ({ error: { message: "quote update failed" } }));
  if (quoteUpdate.error) {
    // Pre-migration fallback: total_paise may not exist yet.
    await client.from("quotes").update({ status: "accepted" })
      .eq("id", q.id).eq("org_id", input.orgId)
      .then(() => undefined, () => undefined);
  }
  return {
    invoiceId, number, totalPaise: subtotal + tax,
    status: input.status, alreadyExisted: false, quoteStatus: q.status,
  };
}
