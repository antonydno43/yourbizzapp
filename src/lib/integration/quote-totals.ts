/**
 * Quote money math — the ONE place a quote total is computed.
 *
 * P0 (MASTER_AUDIT §2.9): the acceptance-link total used to be typed
 * by hand into quotes.total_paise, independent of quote_items, so the
 * customer could accept a different amount from the quote record, and
 * a sales order copied that (usually 0) column. Every surface now
 * derives the total from line items + discount + GST through here:
 * acceptance link, public accept page, sales order, and the single
 * quote→invoice service (quote-invoice.ts).
 *
 * Pure module (no imports) so node:test can pin the math directly.
 */

/** GST rate applied to quotes (matches the invoice conversion rate). */
export const QUOTE_TAX_PERCENT = 18;

export interface QuoteLineItem {
  qty: number;
  unit_price_paise: number;
}

export interface QuoteTotals {
  /** Sum of qty × unit price, before discount. */
  grossSubtotalPaise: number;
  discountPercent: number;
  /** After discount, before GST — the invoice subtotal. */
  subtotalPaise: number;
  taxPercent: number;
  taxPaise: number;
  /** subtotal + GST — what the customer accepts/pays. */
  totalPaise: number;
}

export function computeQuoteTotals(
  items: readonly QuoteLineItem[] | null | undefined,
  discountPercent?: number | null,
  taxPercent: number = QUOTE_TAX_PERCENT
): QuoteTotals {
  const grossSubtotalPaise = (items ?? []).reduce((sum, i) => {
    const qty = Number(i.qty) || 0;
    const price = Number(i.unit_price_paise) || 0;
    return sum + Math.round(qty * price);
  }, 0);
  const discount = Math.min(
    90,
    Math.max(0, Number(discountPercent ?? 0) || 0)
  );
  const subtotalPaise = Math.round(grossSubtotalPaise * (1 - discount / 100));
  const taxPaise = Math.round((subtotalPaise * taxPercent) / 100);
  return {
    grossSubtotalPaise,
    discountPercent: discount,
    subtotalPaise,
    taxPercent,
    taxPaise,
    totalPaise: subtotalPaise + taxPaise,
  };
}
