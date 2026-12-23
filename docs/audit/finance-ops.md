# Finance / Operations Audit — Books, Inventory, POS, Approvals (finance), Billing

Phase 0+1 audit, branch `feature-audit`. **Docs only; no code was changed.**
Scope: Books (GST invoicing), Inventory, POS, finance aspects of Approvals,
and YourBizz's own billing/subscriptions/plans.
Benchmarks: Zoho Books / QuickBooks Online, Zoho Inventory, Square /
Lightspeed / Zoho POS (restaurant + retail counter), and Zoho Billing /
Chargebee-class subscription billing for the plan engine.

## Method and status vocabulary

Every feature below was traced in code — route → server action / API route →
table/RPC → test — not taken from marketing copy or docs. Grep/read covered
`src/app/dashboard/{books,inventory,pos,approvals,billing}`,
`src/components/depth2/{books,inventory}-depth.tsx`,
`src/components/depth3/pos-depth.tsx`, the action files
(`suite-`, `growth-`, `batch-`, `batch2..5-`, `phase-`, `phase2-`,
`depth2-`, `depth3-actions.ts`), `src/lib/{plans,billing,billing-core}.ts`,
`src/lib/integration/quote-invoice.ts`, `src/app/api/{billing,export,webhooks/razorpay,cron/daily,v1/invoices}`,
and all 36 files in `supabase/migrations/`.

Each benchmark feature carries **exactly one** status:

- `IMPLEMENTED AND VERIFIED` — full UI→action→table path traced in code, and
  where a test exists it was run (see §9). "Verified" means code-verified,
  **not** live-verified: no production database was queried, and whether
  ram has applied each migration in Supabase is unconfirmed from the repo.
  Schema-gated features degrade with a "run migration X" hint until applied.
- `IMPLEMENTED BUT PARTIAL` — works, but materially below benchmark depth or
  with a correctness caveat named in the evidence column.
- `UI ONLY` — surface exists; the underlying record/effect does not, or is
  not what the label claims.
- `MISSING` — no code path found.
- `DUPLICATED` — two or more overlapping implementations of the same job.
- `BLOCKED BY INTEGRATION OR DATABASE` — code exists but a schema/constraint
  or wiring defect prevents it working as written.
- `REQUIRES EXTERNAL PROVIDER` — cannot be completed without a third-party
  service/credential not currently integrated.

## Executive verdict

The finance core is a **working SMB invoicing + stock + counter-billing
layer with unusually careful money-integrity code in the subscription
engine**, but it is **not yet an accounting system**: there is no chart of
accounts, no double-entry general ledger, no cost price/COGS, and the GST
layer stops at "one rate, split CGST/SGST" — no IGST/place-of-supply, no
HSN, no filing-grade GSTR-1/3B, no IRN e-invoicing, no e-way bill, TDS is a
percentage on vendor bills with no challan/return trail, and there are no
bank feeds (paste-CSV amount matching only). Three concrete defects should
be fixed before any depth work:

1. **`partially_paid` is not in the invoices status check constraint.**
   Core migration allows `('draft','sent','paid','overdue','cancelled')`
   (`20261215000000_yourbizz_core.sql:448-449`) and no later migration
   widens it (grep: zero hits for `partially` in `supabase/`), yet
   `recordInvoicePayment` writes `status:"partially_paid"`
   (`phase2-actions.ts:97ff`). A part-payment therefore records the
   `invoice_payments` row, then the invoice update fails the constraint
   and the user is told to fix status manually — exactly the half-applied
   state the code tries to avoid. (The Razorpay-link RPC
   `record_invoice_link_payment` in `20261223180000` avoids the value,
   keeping the old status on partials, so link partials work but manual
   partials do not.)
2. **Tally XML and E-invoice JSON exports are unreachable.** The Books page
   links `/api/export?entity=tally` and `?entity=einvoice`
   (`books/page.tsx:414-419`), and the handler branch exists
   (`api/export/route.ts:74ff`), but neither entity is in the `EXPORTS`
   map, so the earlier `if (!spec) return 400` (`route.ts:68`) fires first.
   Both buttons return `{"error":"unknown entity"}`.
3. **IGST is claimed but not implemented.** `tools/gst-calculator` says
   Books does "CGST/SGST or IGST split"; the invoice page always halves tax
   into CGST+SGST (`books/[id]/page.tsx:56-57,158-161`) regardless of
   `customer_state` (collected, never compared to the seller's state —
   the org has no state field in the invoice path), and the e-invoice JSON
   likewise hard-codes `CgstVal/SgstVal = tax/2`. Inter-state invoices are
   therefore tax-wrong on their face.

Billing/subscriptions is the strongest area (exact-price activation, atomic
RPC, idempotent webhooks, 15 passing tests); POS→stock→Books integration
exists and is idempotent but tax handling differs between the two POS flows
(0% quick sale vs flat 5% table order, ignoring per-product `gst_rate`).

---

## 1. Inventory of what exists (routes, actions, tables)

| Area | Route(s) | Main actions / APIs | Tables (migration) |
|---|---|---|---|
| Books | `/dashboard/books`, `/dashboard/books/[id]` (print/PDF, EN/HI/TA labels) | `createInvoice`, `markInvoicePaid`, `voidInvoice`, `createExpense`, `deleteExpense` (suite); `createInvoicePaymentLink`, `emailInvoice` (growth); `emailInvoiceWithPaymentLink` (batch); `createRecurringInvoice`, `toggleRecurringInvoice`, `createCreditNote` (phase); `recordInvoicePayment` (phase2); `addCashBookEntry`, `addCheque`, `setExpenseBudget`, `addRecurringExpense`, `reconcileBankCsv` (batch3); `addInstalment`, `updateInvoiceCollection` (batch4); `addJournalEntry`, `addFixedAsset`, `addLoan` (batch5); `createVendorBill`, `payVendorBill`, `deleteVendorBill` (depth2) | `invoices`, `invoice_items`, `expenses` (core); `recurring_invoices`, `credit_notes` (phases); `invoice_payments` (phases6_10); `cash_book`, `cheques`, `expense_budgets`, `recurring_expenses`, `instalments`, `journal_entries`, `fixed_assets`, `loans` (groups_1_10/200/500); `vendor_bills` (depth_batch2) |
| Inventory | `/dashboard/inventory`, `/dashboard/inventory/labels` | `createInventoryItem`, `adjustStock` (suite); `updateProduct` (actions); `createPurchaseOrder`, `receivePurchaseOrder` (phase); `createLowStockPO` (batch); `adjustStockWithReason`, `createSupplier`, `createSalesOrder`, `invoiceSalesOrder`, `emailSupplierPO` (batch2); `updateProductMeta`, `createBundle` (batch3); `addSerialUnit`, `updateOrderDelivery` (batch4); `createWarehouse`, `setWarehouseStock`, `receivePurchase`, `transferStock`, `autoReorder` (depth2) | `products` (core; +barcode, batch/expiry/bin, serial/warranty, category/gst_rate columns later); `purchase_orders` (phases); `suppliers`, `sales_orders`, `stock_adjustments` (batches_e_n); `serial_units`, `stock_transfers`, `bundle_items` (groups_200); `warehouses`, `warehouse_stock`, `purchase_receives` (depth_batch2); `price_tiers`, `price_history` (groups_1_10 — see §7) |
| POS | `/dashboard/pos` | `createPosSale` (batch5); `createPosTable`, `createPosOrder`, `addPosItem`, `sendKot`, `settlePosOrder` (depth3); mirrored private `posStockAndBooks` in both files | `pos_sales` (groups_500; +table/discount/tax/bill_number in depth_batch3); `pos_tables`, `pos_orders` (depth_batch3); `loyalty_points` (groups_500 — no UI/action uses it) |
| Approvals (finance) | `/dashboard/approvals` | `requestApproval`, `decideApproval` (phase2); `requestDiscountApproval` (batch3); `submitExpenseClaim`, `decideExpenseClaim` (batch3, People surface) | `approvals` (phases6_10: kind ∈ discount/expense/leave/other); `expense_claims` (groups_1_10) |
| Billing / plans | `/dashboard/billing` (+ `checkout.tsx`), `/api/billing/{order,subscribe,verify}`, `/api/webhooks/razorpay`, cron downgrade/dunning in `/api/cron/daily` | `cancelSubscription` (growth); `redeemTrialCoupon`, `recordAffiliatePayout` (batch2); `activatePlanWithClient` + classifiers (`lib/billing-core.ts`); `PLANS`, `effectivePlanId`, `annualPricePaise` (`lib/plans.ts`) | `organizations.plan/trial_ends_at`, `subscriptions` (+razorpay_plan_id, cancel_at_period_end, dunning_last_at), `payments` (+entitlement_applied_at), RPCs `activate_paid_plan`, `downgrade_expired_subscription`, `record_invoice_link_payment` (20261223180000); `trial_coupons`, `affiliate_payouts` |
| Exports / API | `/api/export?entity=…`, `/api/export-all`, `/api/v1/invoices` (read-only, API key) | — | reads `invoices`, `invoice_items`, `products`, etc. |

Plan catalogue (`lib/plans.ts`): Free ₹0 / Starter ₹499 / Growth ₹999 /
Scale ₹2,499 per workspace/month, "+ GST as applicable" stated in UI;
14-day Growth trial on Free (`effectivePlanId`); annual = 10× monthly
(one-time only). Limits: seats/records/forms/workflows per plan.

---

## 2. Books feature matrix (Zoho Books / QuickBooks benchmark)

| Benchmark feature | Status | Evidence |
|---|---|---|
| GST tax invoice create (customer, GSTIN validated, due date) | IMPLEMENTED BUT PARTIAL | `createInvoice` (suite-actions:62) — single line item only (one description + one amount), created directly as `sent` (no draft→approve→send lifecycle), number = count+1 with collision retry, no edit after create, no discount/shipping/round-off lines |
| Multi-line invoices, per-line GST rate/HSN/UQC | IMPLEMENTED BUT PARTIAL | `invoice_items` has qty (integer only), unit price, `gst_rate` column; but Books UI creates exactly 1 line at the header rate. Multi-line only via quote conversion / POS / Urbis / page-flows. No HSN/SAC field anywhere (grep: no `hsn` column; export entity `hsn` selects description/qty/price from `invoice_items` and also filters `.eq("org_id",…)` on a table with no `org_id`/`created_at` — that export errors) |
| CGST/SGST vs IGST by place of supply | IMPLEMENTED BUT PARTIAL | Always CGST+SGST halves (`books/[id]/page.tsx:56`); `customer_state` stored but never used for tax; no seller-state/place-of-supply logic; IGST absent despite marketing claim |
| Invoice PDF / print, branding, languages | IMPLEMENTED AND VERIFIED | `books/[id]/page.tsx` print stylesheet + `PrintButton`, org logo/brand colour/GSTIN, EN/HI/TA labels, payment-link QR (via external `api.qrserver.com` image — third-party call with the pay URL) |
| Email invoice + reminders | IMPLEMENTED AND VERIFIED | `emailInvoice` (growth:496) via Resend, business-name sender identity; cron reminders ≤3 days/overdue, max 1/week, not Sundays (`cron/daily:285ff`); disputed flag pauses via collections UI (cron does not check `disputed` — see register) |
| Online payment collection (payment link) | REQUIRES EXTERNAL PROVIDER | `createInvoicePaymentLink` (growth:449) Razorpay Payment Links for balance due; needs `RAZORPAY_KEY_ID/SECRET` (not configured per memory: health `razorpay:false`). Webhook `payment_link.paid` → atomic `record_invoice_link_payment` RPC, partials accumulate, replay-safe |
| Record manual payment, part-payments | BLOCKED BY INTEGRATION OR DATABASE | `recordInvoicePayment` (phase2:97) writes `partially_paid`, absent from status check constraint (defect 1). Full payment works; part-payment half-applies |
| Mark paid (one click) | IMPLEMENTED BUT PARTIAL | `markInvoicePaid` (suite:158) sets status/amount/paid_at + `invoice.paid` event, but writes **no `invoice_payments` row** — invoice detail "Paid ₹X of ₹Y" (summed from `invoice_payments`) then disagrees with list/Books totals |
| Void invoice | IMPLEMENTED AND VERIFIED | `voidInvoice` (suite:198): manager-gated, paid cannot void, conditional update, audit event. No void reason, no replacement-invoice link |
| Credit notes | IMPLEMENTED BUT PARTIAL | `createCreditNote` (phase:146) reduces `amount_paid_paise` (conflates credit with cash paid; P&L "collected" then overstates cash), no GST split on the note, no application to a *different* invoice, no refund payout, number count+1 without collision retry |
| Debit notes / proforma / delivery challan | UI ONLY | `doc_type` column + select in collections form (`updateInvoiceCollection`, batch4:105); invoice still renders as "Tax Invoice", totals/GST unchanged, challan has no transporter/vehicle print, proforma still counts in receivables/GSTR exports |
| Recurring invoices | IMPLEMENTED AND VERIFIED | `createRecurringInvoice`/`toggleRecurringInvoice` (phase:107/134); cron creates due invoices and advances `next_run` (`cron/daily:325ff`). No auto-charge/auto-send option, no end date/count, single line |
| Estimates/quotes → invoice | IMPLEMENTED BUT PARTIAL | `createInvoiceFromQuote` (`lib/integration/quote-invoice.ts`): idempotent per quote, copies items/discount, but hard-codes 18% GST, drops per-item rates, silently marks quote accepted on the legacy path, line-item insert errors swallowed (`.then(()=>undefined)`) |
| Sales orders → invoice | IMPLEMENTED BUT PARTIAL | `invoiceSalesOrder` (batch2:91): claim-first idempotent, but back-solves tax as 18/118 of total regardless of quote tax, creates invoice with **no line items**, no stock deduction/reservation |
| Customer statement / ageing / collections | IMPLEMENTED BUT PARTIAL | Ageing buckets + collections queue + promise-to-pay/disputed/late-fee fields on Books page; statement CSV export (`entity=statement`, matched by customer *name* string); late fee % stored but never charged; instalments recorded but not linked to payments/reminders |
| Expenses | IMPLEMENTED BUT PARTIAL | `createExpense` (suite:235): 9 fixed categories, payment mode; no vendor, GST/input-credit, receipt attachment on the expense itself, approval, or recurring-expense link in P&L timing. Delete is hard delete (manager-gated) |
| Vendor bills / payables (AP) | IMPLEMENTED BUT PARTIAL | `vendor_bills` + `BooksDepth`: amount incl. GST, input GST derived, TDS %, part-pay. No supplier link used (`supplier_id` column, UI free-text name), no PO/GRN 3-way match, no bill line items, not in P&L (expenses are — double-count or omission depending on user habit), delete hard |
| TDS on vendor payments | IMPLEMENTED BUT PARTIAL | `tds_percent` on `vendor_bills`, payable = amount − TDS% **of GST-inclusive amount** (depth2:58, books-depth:32); no section (194C/194J…), PAN, threshold, challan, deposit due tracking beyond a stat label, no 26Q/Form 16A, no TDS receivable on customer side (`invoices.tds_paise` column exists, unused in src) |
| GSTR-1 | IMPLEMENTED BUT PARTIAL | CSV of invoices (`api/export` `gstr1`): number/date/name/email/amounts/status only — no buyer GSTIN, place of supply, B2B/B2C split, HSN summary, credit/debit notes, amendments; includes cancelled/draft rows (no status filter). A CA working sheet, not a filing file |
| GSTR-3B | IMPLEMENTED BUT PARTIAL | Current-month summary card in `BooksDepth` (output − vendor-bill input). No period picker, no RCM, exports, exempt/nil, ITC reversal/2B matching, late fee/interest, or filing JSON |
| E-invoice (IRN/QR via IRP/GSP) | REQUIRES EXTERNAL PROVIDER | Only a JSON download — and it is unreachable (defect 2) and schema-incomplete (no seller/buyer GSTIN, address, items, HSN, place of supply; assumes B2B + CGST/SGST). No IRP/GSP integration, IRN/ack storage, cancellation window handling |
| E-way bill | MISSING | `vehicle_no`/`transporter` free-text fields only; no NIC portal/API, distance, validity, Part-A/B |
| Bank feeds (auto import) | REQUIRES EXTERNAL PROVIDER | No account-aggregator/bank API integration (grep: no provider). Manual paste-CSV only (next row) |
| Bank reconciliation (CSV) | IMPLEMENTED BUT PARTIAL | `reconcileBankCsv` (batch3:495): extracts **every number in every cell** into a set and marks **all** open invoices whose due/total matches any number as paid — same-amount invoices all flip, dates/UTR/narration ignored, no dedup across runs, no `invoice_payments` row, expenses/vendor bills not reconciled, no bank account entity/balance |
| Cash book / cheques (PDC) | IMPLEMENTED BUT PARTIAL | `cash_book` in/out + balance of last 20 rows only (page limit 20 — balance is wrong beyond 20 entries); `cheques` register with no status lifecycle (presented/cleared/bounced), no reminder cron |
| Chart of accounts / general ledger | MISSING | No COA table. `journal_entries` is a single free-text account with debit and/or credit on one row (`addJournalEntry`, batch5:231) — unbalanced entries accepted, not linked to invoices/expenses/bank, no posting rules |
| Trial balance / balance sheet / cash-flow | UI ONLY | Books page shows journal Dr/Cr sums with text claiming trial balance includes invoices/expenses (it does not compute that); `BooksDepth` "balance sheet snapshot" = (collected−spent)+receivables+ITC vs payables+TDS+GST — does not balance, no equity/assets register link, no period, no cash-flow statement |
| P&L | IMPLEMENTED BUT PARTIAL | Month/quarter/year: paid-invoice totals − expenses (cash basis, by `paid_at`/`spent_on`), capped at latest 50 invoices / 30 expenses loaded on the page — silently understates at volume; vendor bills, credit notes, COGS, depreciation excluded |
| Fixed assets & depreciation | IMPLEMENTED BUT PARTIAL | Register + %/yr shown as ≈annual amount; no depreciation posting to P&L/ledger, no WDV/SLM schedule, disposal |
| Loans / EMI tracking | IMPLEMENTED BUT PARTIAL | Register only; no amortisation, interest split, payment recording, due reminders |
| Budgets | IMPLEMENTED AND VERIFIED | `expense_budgets` per category/month vs actual expenses, over-budget flag (Books page). No approval/alert |
| Multi-currency | MISSING | `invoices.exchange_rate` column exists (groups_1_10), unused in src; all amounts INR paise; billing activation rejects non-INR |
| Customer/vendor masters with GSTIN, credit limits | IMPLEMENTED BUT PARTIAL | Invoices carry free-text customer name/email/GSTIN/state (no FK enforced in Books flow; `account_id/contact_id` only via quote path); suppliers table exists but vendor bills/POs use free-text names; `contacts.credit_limit_paise` column unused — no credit-limit enforcement or khata ledger per customer |
| Attachments on invoices | IMPLEMENTED AND VERIFIED | `RecordFiles` on invoice detail (`record_files`, storage bucket, upload allowlist in phase2) |
| Audit trail | IMPLEMENTED BUT PARTIAL | `audit_events` for invoice create/paid/void/payment-link, billing; expenses/vendor bills/stock/POS largely unaudited; no before/after values, no immutable ledger |
| Accountant access / CA sharing | MISSING | No accountant role or read-only external share; export CSV/Tally (broken) is the only CA path |
| Tally export | BLOCKED BY INTEGRATION OR DATABASE | Handler exists, unreachable due to missing `EXPORTS` entry (defect 2); even then voucher XML lacks ledger entries (party + amount + tax only, no sales/GST ledgers, no party GSTIN) |
| Public API for invoices | IMPLEMENTED BUT PARTIAL | `GET /api/v1/invoices` read-only list (API key); no create/payment endpoints, pagination/filtering minimal |

## 3. Inventory feature matrix (Zoho Inventory benchmark)

| Benchmark feature | Status | Evidence |
|---|---|---|
| Item master (SKU, unit, price, reorder level) | IMPLEMENTED BUT PARTIAL | `products` + `createInventoryItem`/`updateProduct`; **no cost/purchase price**, no tax rate in create/edit UI (`gst_rate` column added for page-flows, not settable in Inventory), no item type (goods/service), no dimensions/weight, name not unique (POS/PO matching by name breaks on duplicates — code detects and refuses) |
| Stock levels + low-stock alerts | IMPLEMENTED AND VERIFIED | `stock_quantity`, `reorder_level`, stock-state filter, `inventory.low_stock` event on crossing (suite `adjustStock`, POS deduction) for Automation |
| Stock adjustment with reason + history | DUPLICATED | Two paths on same page: inline `adjustStock` (suite:582, no history row) and `adjustStockWithReason` (batch2:23, writes `stock_adjustments`). Same job, different audit quality |
| Warehouses / multi-location stock | IMPLEMENTED BUT PARTIAL | `warehouses`, `warehouse_stock`, `setWarehouseStock` (depth2:112) resets product total = Σ warehouses; but POS/PO-receive/adjust update `products.stock_quantity` directly (receive also bumps warehouse row → double-count on next set), so total and Σ locations diverge in normal use. No location on sales/POS deduction |
| Stock transfers | IMPLEMENTED AND VERIFIED | `transferStock` (depth2:215): source check, conditional writes, rollback on destination failure, `stock_transfers` log. No in-transit state/approval |
| Purchase orders | IMPLEMENTED BUT PARTIAL | `createPurchaseOrder` (phase:229): **one line item**, free-text supplier (not FK), no tax, expected date not in UI, no PO PDF/number series, statuses ordered/received/cancelled only |
| Goods receipt (GRN) / partial receives | IMPLEMENTED BUT PARTIAL | `receivePurchaseOrder` (phase:251) all-or-nothing claim-first; `receivePurchase` (depth2:146) records `purchase_receives` + optional stock/warehouse bump and marks PO received even for partial qty; no ordered-vs-received variance, no bill matching |
| Suppliers | IMPLEMENTED BUT PARTIAL | `suppliers` CRUD-lite (name/email/phone/GSTIN, no GSTIN format validation, no edit/delete, no payables view); not linked from PO/vendor-bill creation |
| Reorder / auto-PO | DUPLICATED | `createLowStockPO` (batch:104, qty = max(10, 2×reorder)) and `autoReorder` (depth2:301, qty = max(10, 2×reorder − stock)) — two buttons, different maths, both price PO at **selling price**, supplier placeholder text, no per-item supplier/MOQ/lead time |
| Sales orders, pick/pack/ship | IMPLEMENTED BUT PARTIAL | `sales_orders` from quote (batch2:72), picklist card, delivery fields (`updateOrderDelivery`); no line items on the order, no stock reservation/allocation/deduction on fulfilment, no packages/shipment/carrier integration |
| Barcode labels / scanning | UI ONLY | `/inventory/labels` draws CSS bars from SKU characters — not a scannable symbology (no Code128/EAN encoding, ignores `products.barcode`); no scanner/camera input anywhere in Inventory/POS |
| Batch / lot tracking | IMPLEMENTED BUT PARTIAL | Single `batch_no` + `expiry_date` + `bin_location` fields on the product (`updateProductMeta`, batch3:223): one batch per item, no lot quantities, FEFO, or batch on sale/receipt; expiry-soon warning is computed in page |
| Serial numbers / warranty | IMPLEMENTED BUT PARTIAL | `serial_units` register (batch4:145) with status display; serials never assigned on POS/invoice sale, no status transitions in UI, no warranty claim flow |
| Bundles / composite items | IMPLEMENTED BUT PARTIAL | `createBundle` + `bundle_items` (batch3:244); bundle is a product with 0 stock — selling it deducts bundle stock, **not components**; component insert errors swallowed; only one component per create |
| Variants (size/colour) | MISSING | No variant model; "Cotton T-shirt — M" as separate items is the workaround (placeholder text) |
| Valuation / COGS (FIFO, weighted avg, landed cost) | MISSING | No cost field; "stock value" = selling price × qty (inventory page), ABC analysis likewise on selling value. No COGS posting to Books on any sale path |
| Stock ledger / movement history | IMPLEMENTED BUT PARTIAL | Only manual adjustments logged (`stock_adjustments`); POS deductions, PO receives, transfers (separate log), sales-order fulfilment leave no unified movement ledger — stock cannot be reconstructed/audited |
| Price lists / tiers | UI ONLY | `createPriceTier` (batch3:75) inserts into `price_tiers`; nothing reads it — quotes/POS/invoices never apply tier pricing. `price_history` table likewise unused |
| Inventory reports (ageing, dead stock, turnover) | IMPLEMENTED BUT PARTIAL | In-page dead-stock heuristic (in stock + created >90d — ignores sales), ABC by value, audit count sheet (print + manual variance entry). No turnover, ageing by receipt, or export beyond products CSV |
| Returns (sales/purchase) | MISSING | Adjustment reason "return" exists; no RMA, credit-note-to-stock, or supplier return flow |
| Manufacturing / assemblies / BOM | MISSING | Verticals register has work-order kinds as generic records; no BOM consumption (bundle is closest, see above) |

## 4. POS feature matrix (Square / Lightspeed / Zoho POS benchmark)

| Benchmark feature | Status | Evidence |
|---|---|---|
| Counter billing (quick sale) | IMPLEMENTED BUT PARTIAL | `createPosSale` (batch5:171): **one item**, free-text name/price, qty; no catalogue picker in the form (optional `product_id` never supplied by UI → stock matched by exact name), **0% GST** always |
| Table orders / floor plan | IMPLEMENTED AND VERIFIED | `pos_tables`, `createPosOrder` (depth3:614) reuses occupied table's open order, counter orders, table freed on settle |
| KOT (kitchen order ticket) | IMPLEMENTED BUT PARTIAL | `sendKot` (depth3:688) flips status + KOT number; no kitchen display, print, item-level status, or re-fire/modifier handling |
| Menu/catalogue items on bill | IMPLEMENTED AND VERIFIED | `addPosItem` (depth3:650) from `products` with price snapshot + `product_id` retained for stock deduction; no modifiers, combos, variants, or per-item GST (flat 5% on subtotal−discount, depth3:688ff/`settlePosOrder`) |
| Discounts | IMPLEMENTED BUT PARTIAL | ₹ discount at settle, clamped to subtotal (depth3:834); no %/coupon, no manager approval/PIN, discount not stored on Books invoice (note text only; invoice subtotal is post-discount) |
| Split bill | UI ONLY | `split_count` divides total in the success message only — one payment mode, one `pos_sales` row, no per-payer tender |
| Payment modes (cash/UPI/card/khata) | IMPLEMENTED BUT PARTIAL | Mode is a label; no UPI QR/dynamic amount, no card terminal/Razorpay POS integration, no change calculation, no tendered amount. Khata = Books invoice `sent` due +7d; no customer khata ledger or collection flow in POS |
| Receipt printing / e-receipt | MISSING | No receipt view/print (thermal or A4), no SMS/WhatsApp/email receipt; settled bill visible only in list + Books invoice |
| Returns / refunds / void bill | MISSING | No return, refund, or void action for `pos_sales`/`pos_orders`; correction path is manual stock adjust + Books void (invoice may be `paid`, which cannot void) |
| Day-end Z report / shift / cash drawer | IMPLEMENTED BUT PARTIAL | Today totals by mode + GST in `PosDepth` (IST day start); counts khata in day total; no X/Z close, shift/cashier, opening float, cash reconciliation, or historical date picker (list capped 50) |
| Offline mode | MISSING | Server actions only; no local queue/service-worker billing (web-app-only ruling noted, but counter billing stops without connectivity) |
| Loyalty / gift cards | UI ONLY | `loyalty_points` table + verticals "gift_card/loyalty" kinds; no earn/redeem in POS |
| Multi-outlet / registers | MISSING | Warehouses exist in Inventory but POS has no outlet/register dimension; tables are workspace-global |
| POS → stock deduction | IMPLEMENTED AND VERIFIED | `posStockAndBooks` (mirrored depth3/batch5): aggregates lines, optimistic-concurrency update, refuses ambiguous name matches, low-stock event, honest notes on partial failure; `tests/pos-schedule.test.ts` asserts these behaviours (source-level) |
| POS → Books invoice | IMPLEMENTED AND VERIFIED | Idempotent via `notes = pos_source:<src>:<id>` marker + deterministic `POS-…` number; paid unless khata; line items with `product_id`. Caveats: quick sale posts 0% GST, table order 5% flat; invoice has no customer GSTIN (B2B POS sale cannot be a proper tax invoice) |

## 5. Approvals — finance aspects (Zoho Books/Expense approval benchmark)

| Benchmark feature | Status | Evidence |
|---|---|---|
| Generic approval queue (discount/expense/leave/other) | IMPLEMENTED AND VERIFIED | `requestApproval`/`decideApproval` (phase2:267/286), manager-gated decision, claim-first conditional update (no double-decide), age badges, search/filter |
| Approved expense posts to Books | IMPLEMENTED AND VERIFIED | `decideApproval` inserts `expenses` row (category `other`, title as description, requester as owner); failure reverts approval to pending |
| Discount approval gate | IMPLEMENTED BUT PARTIAL | `requestDiscountApproval` (batch3:45): >10% needs approval, applied/cleared on decision via `quote_id=…;discount_percent=…` encoded in `detail` text (fragile parsing, no FK); ≤10% applies immediately; threshold hard-coded, no role/amount tiers; POS discount and invoice discount (none) not gated |
| Expense claims approval | DUPLICATED | `expense_claims` + `decideExpenseClaim` (batch3:325/339) is a second queue on People; approved/paid claims do **not** post to Books, unlike Approvals-kind expense — same job, divergent outcome |
| Leave approval | DUPLICATED | Approvals kind `leave` is a free-text request with no side effect; real leave lives in People (`decideLeaveRequest`, suite:491) |
| Approval policies (thresholds, multi-level, delegation, SLA/escalation) | MISSING | Single-step, any manager; no amount-based routing, sequential/parallel approvers, delegate, reminder/escalation cron, or policy config |
| Segregation of duties | IMPLEMENTED BUT PARTIAL | Decision requires `canManage`, but requester is not excluded — a manager can approve their own expense/discount (`decideApproval` never compares `requested_by` to decider) |
| Finance documents gated (PO, vendor bill, invoice void, stock write-off, credit note) | MISSING | None route through Approvals; void/stock-adjust are role-gated only, PO/vendor-bill/credit-note creation is ungated beyond login (vendor bill create has no role check at all, depth2:31) |
| Automation approval gate | IMPLEMENTED BUT PARTIAL | Parked workflow runs resume/cancel on decision (`resumeWorkflowApproval`); requires service client — without `SUPABASE_SECRET_KEY` the UI honestly reports resume pending, but deciding again does not re-trigger it |
| Notifications to approver/requester | IMPLEMENTED BUT PARTIAL | No email/push on request or decision found in `requestApproval`/`decideApproval`; discovery is via Approvals page badge only |

## 6. Billing / subscriptions / plans (Zoho Billing benchmark)

| Benchmark feature | Status | Evidence |
|---|---|---|
| Plan catalogue, single source of truth | IMPLEMENTED AND VERIFIED | `lib/plans.ts` PLANS; landing/billing/checkout/limits read it; exact-price activation rejects any other amount (`billing-core:activationTerms`) |
| One-time checkout (monthly/annual) | REQUIRES EXTERNAL PROVIDER | `/api/billing/order` + `verify` (HMAC signature + server-side order/payment fetch + `validateOrderPayment` cross-checks); Razorpay keys not configured in production per memory (`razorpay:false`), so money-live is pending ram's env vars — code path complete |
| Recurring subscription (auto-renew) | REQUIRES EXTERNAL PROVIDER | `/api/billing/subscribe` creates Razorpay plan+subscription, stores **only** plan-id cache pre-payment; entitlement written by webhook `subscription.activated/charged` via atomic RPC. Monthly only; annual recurring not offered |
| Webhook integrity / idempotency | IMPLEMENTED AND VERIFIED | `api/webhooks/razorpay`: signature-checked (route head), classifiers in `billing-core`, `activate_paid_plan` RPC (ledger+subscription+org+audit in one txn, replay/supersede/expired rules), checked sequential fallback pre-migration; `tests/qa-billing.test.ts` 15 tests pass (§9) |
| Cancel subscription | IMPLEMENTED AND VERIFIED | `cancelSubscription` (growth:850): owner/admin, Razorpay-first cancel-at-cycle-end, local state matched to exact subscription id, honest failure messages |
| Plan change / upgrade-downgrade / proration | IMPLEMENTED BUT PARTIAL | Upgrade = buy new plan (early same-plan renewal extends period); active recurring subscription must be cancelled before subscribing to another (subscribe route guard); downgrade is "via support" (billing page:144); no proration, no scheduled change, no seat-based billing |
| Trial (14-day Growth) + reminders + coupons | IMPLEMENTED AND VERIFIED | `effectivePlanId`, trial-ending cron nudges (cron:480ff), `redeemTrialCoupon` extends trial; downgrade RPC clamps trial so it cannot resurrect |
| Dunning / failed-payment recovery | IMPLEMENTED BUT PARTIAL | `subscription.halted` → `past_due` + weekly email nudge (cron:432ff); no retry schedule control, card-update link, grace-period feature lock, or involuntary-churn flow beyond period-end downgrade |
| Expiry downgrade | IMPLEMENTED AND VERIFIED | Cron + `downgrade_expired_subscription` RPC under row locks (renewal mid-cron cannot be overwritten) |
| Refunds | IMPLEMENTED BUT PARTIAL | Webhook marks full refund on ledger + audit; entitlement **not** auto-revoked (manual call, by design); no in-app refund initiation, partial refunds ignored |
| GST on subscription + tax invoice to customer | MISSING | UI says "+ GST as applicable" but charge = exact plan price with no GST component, no buyer GSTIN capture, no subscription tax invoice generated into Books or emailed — a compliance gap once money-live |
| Usage limits enforcement | IMPLEMENTED BUT PARTIAL | Seats (invite, actions:1345), records (import, growth:158), forms (suite:524) enforced against effective plan; **workflows limit not enforced** (no check found); per-app plan gating (Books from Starter, Inventory from Growth per plan features) **not enforced** — Free workspaces can open Books/Inventory/POS; record limit checked on import, not on manual create paths generally |
| Payment history / ledger | IMPLEMENTED AND VERIFIED | `payments` ledger (unique Razorpay payment id), history on billing page; no downloadable invoice/receipt per payment |
| Coupons / discounts on paid plans | MISSING | Trial-extension coupons only; exact-price rule means a discounted checkout cannot activate (by design until coupon-aware pricing exists) |
| Affiliate/referral payouts | IMPLEMENTED BUT PARTIAL | Manual ledger (`recordAffiliatePayout`) on billing page; no referral attribution-to-payment link or payout execution |

## 7. Duplicates register

| # | Duplicate | Locations | Risk |
|---|---|---|---|
| D1 | Stock adjustment ×2 (with/without history) | `adjustStock` suite:582 vs `adjustStockWithReason` batch2:23, both on Inventory page | Audit history depends on which form was used |
| D2 | Low-stock PO ×2 with different qty maths | `createLowStockPO` batch:104 vs `autoReorder` depth2:301 | Same click intent, different order quantities |
| D3 | `posStockAndBooks` mirrored verbatim | depth3-actions vs batch5-actions (comment acknowledges "use server" constraint) | Fix in one, drift in the other |
| D4 | Two POS billing flows, different tax | Quick sale 0% GST (batch5) vs table order flat 5% (depth3) | Same item taxed differently by path; GST summary mixes both |
| D5 | Four ways to mark an invoice paid | `markInvoicePaid`, `recordInvoicePayment`, `reconcileBankCsv`, payment-link webhook — only two write `invoice_payments` | Paid balances disagree between Books list, invoice detail, collections |
| D6 | Expense capture ×4 | `expenses`, `vendor_bills`, `expense_claims`, approvals-expense (+ recurring_expenses) | P&L counts only `expenses`; AP counts only vendor bills; double-count/omission |
| D7 | Approval queues ×3 | `approvals`, `expense_claims`, People leave requests | Decisions in one queue invisible in others |
| D8 | Quote→invoice ×2 routes | `createInvoiceFromQuote` (18% added) vs sales-order invoice (18/118 back-solved, no lines) | Same quote can yield different tax/invoice shape by path |
| D9 | Email invoice ×2 | `emailInvoice` (growth) vs `emailInvoiceWithPaymentLink` (batch, creates link then emails) | Overlapping buttons; second creates Razorpay link even if email then fails |
| D10 | Stock truth ×2 | `products.stock_quantity` vs Σ `warehouse_stock` | Divergence via POS/adjust/receive paths (see §3) |
| D11 | GSTR-1 download linked twice on Books page | `books/page.tsx:410` and `:537` | Cosmetic; signals accretion |
| D12 | Write-only tables | `price_tiers`, `price_history`, `loyalty_points`, `invoices.tds_paise/exchange_rate`, `contacts.credit_limit_paise` | Features appear in schema/claims, do nothing |

## 8. Integration points (verified paths)

- **Quote → Invoice → Payment:** quote (CRM) → `convertQuoteToInvoice`
  (suite:651) → shared `createInvoiceFromQuote` (idempotent, `quote_id` FK,
  discount applied, 18% GST) → Books invoice `sent` → payment link
  (Razorpay) / manual payment / mark-paid / bank-CSV → `invoice.paid`
  domain event (outbox, idempotency key `invoice-paid:<id>`) → Automation.
  Breaks: part-payment constraint (defect 1); mark-paid/reconcile skip the
  payments ledger; quote tax rate and customer GSTIN/state not carried.
- **Sales order → Invoice:** quote → `createSalesOrder` → `invoiceSalesOrder`
  (no lines, back-solved tax, no stock movement). Parallel to above (D8).
- **POS → Stock → Books:** settle/quick-sale → `posStockAndBooks` deducts
  `products.stock_quantity` (optimistic, name-or-id match, low-stock event)
  → posts Books invoice + items (idempotent marker) → revalidates
  POS/Books/Inventory. Breaks: warehouse_stock not deducted; bundle
  components not deducted; serials not assigned; tax rate path-dependent.
- **PO → Stock:** `receivePurchaseOrder` adds/creates products by name;
  `receivePurchase` adds stock + warehouse row + receive record. Neither
  creates a vendor bill (AP) — purchase cost never reaches Books.
- **Approvals → Books/Quotes/Automation:** approved expense → `expenses`;
  discount decision → `quotes.discount_percent`; decision resumes parked
  workflow runs. Expense claims do not integrate (D7).
- **Billing → Entitlement:** Razorpay checkout/webhook → `activate_paid_plan`
  RPC → `subscriptions` + `organizations.plan` + `payments` + audit →
  `getOrgContext` effective plan (trial-aware) → limit checks. Cron handles
  dunning, trial reminders, expiry downgrade.
- **Invoice payment link → Books:** Razorpay `payment_link.paid` →
  `classifyPaymentLinkPaid` → `record_invoice_link_payment` RPC (partial
  accumulation, cancelled-invoice ledgering) → `invoice.paid` event.
- **Inventory → Pages/Forms:** products embedded live on Pages
  (`EmbeddedOnPages`, cross-app embeds); page-flow orders create invoices
  with product `gst_rate` — the only path using per-product GST.
- **Exports:** CSV entities (invoices/gstr1/statement/products…) work via
  `EXPORTS` map; tally/einvoice broken (defect 2); `hsn` entity broken
  (org_id/created_at on `invoice_items`).

## 9. Tests

- `tests/qa-billing.test.ts` (15 tests) + `tests/pos-schedule.test.ts`
  (7 tests): **run during this audit — 22/22 pass.** Billing tests are
  genuine unit tests of `billing-core` (exact-price, classifiers, RPC
  params, fallback recovery/replay/renewal) with a fake DB. POS tests are
  largely source-text assertions (regex over action files), not behavioural
  tests against a database.
- No behavioural tests found for: invoice creation/tax split, part-payment,
  credit notes, vendor bills/TDS, GSTR exports, stock adjustment/transfer/
  warehouse maths, PO receive, approvals side effects, bank reconciliation,
  plan-limit enforcement. `integration-matrix`/`qa-app-audit` reference
  finance surfaces at wiring level only.
- Nothing in the test suite would have caught defects 1–3 (constraint,
  unreachable export, IGST) — they are schema/route/marketing mismatches,
  not unit-logic errors.

## 10. Missing / partial register (priority for Indian SMBs)

**P0 — correctness/compliance, fix before selling finance depth:**
1. Widen invoices status constraint to include `partially_paid` (additive
   migration) — unblocks manual part-payments (defect 1).
2. Fix `/api/export` tally/einvoice reachability; complete or withdraw the
   e-invoice JSON claim (defect 2).
3. IGST vs CGST/SGST by place of supply: seller state on org, compare with
   customer state/GSTIN prefix, store tax split on invoice; fix GST
   calculator claim (defect 3).
4. One payments ledger: every paid path writes `invoice_payments`;
   credit notes stop inflating `amount_paid_paise` as cash.
5. Bank-CSV reconciliation safety: match on amount+date/reference, one
   invoice per statement line, preview/confirm before marking paid.

**P1 — depth Indian SMBs/CA will ask for first:**
6. HSN/SAC + UQC on items/invoice lines; multi-line invoice editor with
   per-line rate, discount, shipping, round-off; invoice edit/draft flow.
7. Filing-grade GSTR-1 (B2B/B2C/credit notes/HSN summary, period filter,
   exclude cancelled) and GSTR-3B with period picker; GSTR-2B ITC matching
   is provider/portal-dependent.
8. TDS completeness: section, PAN, base excluding GST, challan/deposit
   tracking, quarterly summary for 26Q; TDS receivable on receipts.
9. Cost price + COGS + stock valuation (weighted average is enough);
   unified stock-movement ledger; warehouse_stock as single truth or
   derived total.
10. POS: per-item GST from product, receipt print/WhatsApp, returns/void,
    khata ledger + collection, split tender, UPI QR with amount.
11. Subscription GST: charge/collect GST, capture buyer GSTIN, issue tax
    invoice per payment; enforce workflows limit and per-app plan gating
    (or remove from plan feature lists).
12. Approval policies: no self-approval, amount thresholds, PO/vendor-bill/
    credit-note gating, notifications; merge expense-claims into Approvals.

**P2 — benchmark parity:**
13. Chart of accounts + double-entry posting (invoices, bills, payments,
    expenses, journals) → real trial balance/P&L/balance sheet/cash-flow;
    accountant read-only access.
14. E-invoice IRN + e-way bill via GSP (external provider, per-GSTIN
    credentials); bank feeds via account aggregator (external provider).
15. Inventory: variants, lot-level batch/expiry with FEFO, serial assignment
    on sale, bundle component deduction, price lists actually applied,
    scannable barcodes + scanner input, returns/RMA, landed cost.
16. Billing: proration/plan change without cancel-first, annual recurring,
    paid-plan coupons, dunning card-update flow, in-app refunds.
17. Multi-currency invoicing; customer/vendor masters as FKs everywhere
    (kill free-text name matching in POS/PO/vendor bills).

## 11. Honest limits of this audit

Code-traced only: no live workspace, database, Razorpay, Resend, or Vercel
state was exercised, and migration application status in production is
unconfirmed — `BLOCKED BY INTEGRATION OR DATABASE` verdicts are against the
repo's migration set as written. Benchmark feature lists are the auditors'
summary of Zoho Books/Inventory, QuickBooks, Square/Lightspeed/Zoho POS
capability areas, not exhaustive vendor checklists. People/payroll finance
(PF/ESI/PT/TDS on payslips), Campaigns, Desk, and Pages commerce were out
of scope except where they touch the paths above.
