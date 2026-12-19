/**
 * Quote → Books invoice, one shared service (Phase 4).
 *
 * Extracted verbatim from suite-actions.convertQuoteToInvoice so the
 * existing one-click action (status "sent") and the approval-bound
 * tool (status "draft", never sent) run identical pricing/tax logic.
 * Idempotent per quote: converting twice returns the existing invoice.
 * Every query is workspace-scoped; the caller supplies org/user from
 * the session, never from arguments.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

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
    userId: string;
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
    .select("id, status, account_id, contact_id, discount_percent, accounts(name), contacts(first_name, last_name, email), quote_items(description, qty, unit_price_paise, product_id)")
    .eq("id", input.quoteId)
    .eq("org_id", input.orgId)
    .maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!quote) throw new Error("Quote not found in this workspace.");
  const q = quote as unknown as {
    id: string; status: string; account_id: string | null;
    contact_id: string | null; discount_percent?: number;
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
      : "Customer");
  const grossSubtotal = items.reduce((sum, i) => sum + i.qty * i.unit_price_paise, 0);
  const discountPercent = Math.min(90, Math.max(0, Number(q.discount_percent ?? 0) || 0));
  const subtotal = Math.round(grossSubtotal * (1 - discountPercent / 100));
  const taxPercent = 18;
  const tax = Math.round((subtotal * taxPercent) / 100);
  const { count } = await client
    .from("invoices")
    .select("id", { count: "exact", head: true })
    .eq("org_id", input.orgId)
    .then((r) => r, () => ({ count: null }));
  const number = `INV-${String((count ?? 0) + 1).padStart(4, "0")}`;

  const { data: invoice, error } = await client
    .from("invoices")
    .insert({
      org_id: input.orgId,
      owner_id: input.userId,
      account_id: q.account_id,
      contact_id: q.contact_id,
      quote_id: q.id,
      number,
      customer_name: customerName,
      customer_email: q.contacts?.email ?? null,
      status: input.status,
      subtotal_paise: subtotal,
      tax_percent: taxPercent,
      tax_paise: tax,
      total_paise: subtotal + tax,
      due_date: new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10),
    })
    .select("id")
    .single()
    .then((r) => r, () => ({ data: null, error: { message: "invoice insert failed" } }));
  if (error || !invoice) throw new Error(error?.message ?? "Could not create invoice.");
  const invoiceId = (invoice as { id: string }).id;

  await client.from("invoice_items").insert(
    items.map((i) => ({
      invoice_id: invoiceId,
      product_id: i.product_id,
      description: i.description,
      qty: i.qty,
      unit_price_paise: i.unit_price_paise,
    }))
  ).then(() => undefined, () => undefined);
  if (q.status !== "accepted") {
    await client.from("quotes").update({ status: "accepted" })
      .eq("id", q.id).eq("org_id", input.orgId)
      .then(() => undefined, () => undefined);
  }
  return {
    invoiceId, number, totalPaise: subtotal + tax,
    status: input.status, alreadyExisted: false, quoteStatus: q.status,
  };
}
