import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { BooksDepth } from "@/components/depth2/books-depth";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, Field, Stat, inputCls } from "@/components/ui";
import { inr, fmtDate, istToday } from "@/lib/utils";
import { createInvoice, createExpense, markInvoicePaid, voidInvoice, deleteExpense } from "../suite-actions";
import { createInvoicePaymentLink, emailInvoice } from "../growth-actions";
import { emailInvoiceWithPaymentLink } from "../batch-actions";
import { createRecurringInvoice, toggleRecurringInvoice, createCreditNote } from "../phase-actions";
import { SubmitButton } from "@/components/submit-button";
import Link from "next/link";
import { addCashBookEntry, addCheque, setExpenseBudget, addRecurringExpense, reconcileBankCsv } from "../batch3-actions";
import { addInstalment, updateInvoiceCollection } from "../batch4-actions";
import { addJournalEntry, addFixedAsset, addLoan } from "../batch5-actions";
import { JustCreatedBadge } from "@/components/urbis";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { filterByQuery, sortBy, countBy } from "@/lib/list-enhance";
import { profitAndLoss, trialBalance, GL_ACCOUNTS, cogsForLines } from "@/lib/finance-ops";

const STATUS_TONE: Record<string, "slate" | "green" | "amber" | "red" | "indigo"> = {
  draft: "slate", sent: "indigo", paid: "green", overdue: "red", cancelled: "slate", partially_paid: "amber",
};

export default async function BooksPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; done?: string; highlight?: string; created?: string; updated?: string; q?: string; status?: string; sort?: string; from?: string; to?: string; gst_period?: string }>;
}) {
  const params = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const [{ data: invoices }, { data: expenses }, { data: recurring }, { data: creditNotes }] = await Promise.all([
    supabase.from("invoices").select("*").eq("org_id", org.orgId)
      .order("created_at", { ascending: false }).limit(50),
    supabase.from("expenses").select("*").eq("org_id", org.orgId)
      .order("spent_on", { ascending: false }).limit(30),
    supabase.from("recurring_invoices").select("*").eq("org_id", org.orgId)
      .order("next_run").limit(30),
    supabase.from("credit_notes").select("*").eq("org_id", org.orgId)
      .order("created_at", { ascending: false }).limit(20),
  ]);

  const inv = invoices ?? [];
  const invoiceState = (i: (typeof inv)[number]) =>
    ["sent", "partially_paid"].includes(i.status) && i.due_date && i.due_date < istToday()
      ? "overdue" : i.status;
  const statusCounts = countBy(inv, invoiceState);
  const filteredInvoices = sortBy(
    filterByQuery(inv, params.q ?? "", (i) => [i.number, i.customer_name, i.customer_email, invoiceState(i)])
      .filter((i) => !params.status || invoiceState(i) === params.status),
    (i) => (params.sort === "amount" ? i.total_paise : params.sort === "due" ? i.due_date : i.created_at),
    params.sort === "due" ? "asc" : "desc",
  );
  const exp = expenses ?? [];
  const paidTotal = inv.reduce((s, i) => s + (i.amount_paid_paise ?? 0), 0);
  const outstanding = inv.filter((i) => ["sent", "overdue", "partially_paid"].includes(i.status))
    .reduce((s, i) => s + (i.total_paise - i.amount_paid_paise), 0);
  const expenseTotal = exp.reduce((s, e) => s + e.amount_paise, 0);
  const today = istToday();
  const [{ data: cashBook }, { data: cheques }, { data: budgets }, { data: recurringExp }] =
    await Promise.all([
      supabase.from("cash_book").select("*").eq("org_id", org.orgId)
        .order("entry_date", { ascending: false }).limit(20)
        .then((r) => r, () => ({ data: null })),
      supabase.from("cheques").select("*").eq("org_id", org.orgId)
        .order("due_date").limit(20)
        .then((r) => r, () => ({ data: null })),
      supabase.from("expense_budgets").select("*").eq("org_id", org.orgId)
        .eq("month", today.slice(0, 7))
        .then((r) => r, () => ({ data: null })),
      supabase.from("recurring_expenses").select("*").eq("org_id", org.orgId)
        .eq("active", true).limit(20)
        .then((r) => r, () => ({ data: null })),
    ]);
  const [{ data: instalments }, { data: journal }, { data: fixedAssets }, { data: loans }] =
    await Promise.all([
      supabase.from("instalments")
        .select("id, amount_paise, due_date, paid, invoices(number, customer_name)")
        .eq("org_id", org.orgId).order("due_date").limit(30)
        .then((r) => r, () => ({ data: null })),
      supabase.from("journal_entries")
        .select("id, account, debit_paise, credit_paise, note, entry_date")
        .eq("org_id", org.orgId).order("entry_date", { ascending: false }).limit(30)
        .then((r) => r, () => ({ data: null })),
      supabase.from("fixed_assets")
        .select("id, name, cost_paise, depreciation_percent, purchased_on")
        .eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(30)
        .then((r) => r, () => ({ data: null })),
      supabase.from("loans")
        .select("id, lender, principal_paise, emi_paise, due_day")
        .eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(30)
        .then((r) => r, () => ({ data: null })),
    ]);

  // P&L + trial balance + cash balance use ALL rows (paginated, no
  // 50/30/20-row caps silently understating totals — audit §2).
  const booksOrgId = org.orgId;
  async function fetchAll<T>(table: string, columns: string): Promise<T[]> {
    const out: T[] = [];
    for (let offset = 0; offset < 50000; offset += 1000) {
      const { data, error } = await supabase.from(table).select(columns)
        .eq("org_id", booksOrgId).range(offset, offset + 999)
        .then((r) => r, () => ({ data: null, error: { message: "x" } }));
      if (error || !data || data.length === 0) break;
      out.push(...(data as T[]));
      if (data.length < 1000) break;
    }
    return out;
  }
  const [plInvoices, plExpenses, plCreditNotes, allJournal, allCash] = await Promise.all([
    fetchAll<{ id: string; status: string; issue_date: string; subtotal_paise: number; tax_paise: number; total_paise: number }>(
      "invoices", "id, status, issue_date, subtotal_paise, tax_paise, total_paise"),
    fetchAll<{ spent_on: string; amount_paise: number; category: string }>(
      "expenses", "spent_on, amount_paise, category"),
    fetchAll<{ amount_paise: number; created_at: string }>("credit_notes", "amount_paise, created_at"),
    fetchAll<{ account: string; debit_paise: number; credit_paise: number }>(
      "journal_entries", "account, debit_paise, credit_paise"),
    fetchAll<{ direction: string; amount_paise: number }>("cash_book", "direction, amount_paise"),
  ]);
  const tb = trialBalance(allJournal);
  const cashBalanceAll = allCash.reduce(
    (sum, e) => sum + (e.direction === "in" ? e.amount_paise : -e.amount_paise), 0);
  const plFrom = /^\d{4}-\d{2}-\d{2}$/.test(params.from ?? "") ? params.from!
    : `${istToday().slice(0, 7)}-01`;
  const plTo = /^\d{4}-\d{2}-\d{2}$/.test(params.to ?? "") ? params.to! : istToday();
  // COGS from invoice lines × product cost price (Phase 3-A). Lines
  // whose product has no cost price are counted, not silently zeroed.
  const plInvoiceIds = new Set(plInvoices
    .filter((i) => !["draft", "cancelled"].includes(i.status)
      && i.issue_date >= plFrom && i.issue_date <= plTo)
    .map((i) => i.id));
  const [plItems, plProducts] = await Promise.all([
    // invoice_items has no org_id; scope via the PL invoice id set.
    (async () => {
      const out: { invoice_id: string; product_id: string | null; description: string; qty: number }[] = [];
      const ids = [...plInvoiceIds];
      for (let i = 0; i < ids.length; i += 200) {
        const { data } = await supabase.from("invoice_items")
          .select("invoice_id, product_id, description, qty")
          .in("invoice_id", ids.slice(i, i + 200)).limit(10000)
          .then((r) => r, () => ({ data: null }));
        out.push(...((data ?? []) as typeof out));
      }
      return out;
    })(),
    fetchAll<{ id: string; name: string; price_paise: number; cost_price_paise?: number }>(
      "products", "id, name, price_paise, cost_price_paise"),
  ]);
  const cogs = cogsForLines(
    plItems.map((l) => ({ product_id: l.product_id, name: l.description, qty: l.qty })),
    plProducts);
  const pl = profitAndLoss({
    invoices: plInvoices, expenses: plExpenses, creditNotes: plCreditNotes,
    cogsPaise: cogs.cogsPaise, from: plFrom, to: plTo,
  });

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title="Books" sub="GST invoices, payments and expenses for your workspace." />
      <BooksDepth orgId={org.orgId} gstPeriod={params.gst_period} />
      {params.error && <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{params.error}</p>}
      {params.done && <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{params.done}</p>}

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Stat label="Collected" value={inr(paidTotal)} icon="billing" tone="emerald" sub="Paid invoices" />
        <Stat label="Outstanding" value={inr(outstanding)} icon="clock" tone="amber" sub="Sent, awaiting payment" />
        <Stat label="Expenses" value={inr(expenseTotal)} icon="trend" tone="rose" sub={`${exp.length} recorded`} />
      </section>

      {(() => {
        const now = new Date();
        const periods: [string, Date][] = [
          ["This month", new Date(now.getFullYear(), now.getMonth(), 1)],
          ["This quarter", new Date(now.getFullYear(), Math.floor(now.getMonth() / 3) * 3, 1)],
          ["This year", new Date(now.getFullYear(), 0, 1)],
        ];
        const buckets: [string, number, number][] = [
          ["0–30 days", 0, 30], ["31–60 days", 31, 60],
          ["61–90 days", 61, 90], ["90+ days", 91, 100000],
        ];
        return (
          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="p-5">
              <h2 className="font-semibold text-slate-900">Profit &amp; loss</h2>
              <p className="mt-1 text-xs text-slate-500">
                Accrual, ex-GST, all records in range ({pl.invoiceCount} invoices · {pl.expenseCount} expenses).
                COGS from invoice lines × cost price{cogs.missingCostLines > 0
                  ? ` (${cogs.missingCostLines} line(s) have no cost price set — COGS understated for them)` : ""}.
              </p>
              <form method="get" action="/dashboard/books" className="mt-3 flex flex-wrap items-end gap-2">
                <Field label="From"><input name="from" type="date" defaultValue={plFrom} className={inputCls} /></Field>
                <Field label="To"><input name="to" type="date" defaultValue={plTo} className={inputCls} /></Field>
                <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white">Show P&amp;L</button>
              </form>
              <ul className="mt-3 divide-y divide-slate-100 text-sm">
                <li className="flex justify-between py-2"><span className="text-slate-600">Revenue (ex-GST)</span><b>{inr(pl.revenuePaise)}</b></li>
                {pl.creditNotesPaise > 0 && (
                  <li className="flex justify-between py-2"><span className="text-slate-600">Credit notes</span><b>−{inr(pl.creditNotesPaise)}</b></li>
                )}
                {pl.cogsPaise > 0 && (
                  <li className="flex justify-between py-2"><span className="text-slate-600">Cost of goods sold</span><b>−{inr(pl.cogsPaise)}</b></li>
                )}
                <li className="flex justify-between py-2"><span className="text-slate-600">Expenses</span><b>−{inr(pl.expensesPaise)}</b></li>
                {pl.expensesByCategory.slice(0, 5).map((c) => (
                  <li key={c.category} className="flex justify-between py-1 pl-4 text-xs capitalize text-slate-500">
                    <span>{c.category}</span><span>{inr(c.amountPaise)}</span>
                  </li>
                ))}
                <li className="flex justify-between py-2.5">
                  <span className="font-semibold text-slate-800">Net profit {plFrom} → {plTo}</span>
                  <b className={pl.netProfitPaise >= 0 ? "text-emerald-600" : "text-red-600"}>
                    {pl.netProfitPaise >= 0 ? "+" : "−"}{inr(Math.abs(pl.netProfitPaise))}
                  </b>
                </li>
              </ul>
            </Card>
            <Card className="p-5">
              <h2 className="font-semibold text-slate-900">Receivables ageing</h2>
              <ul className="mt-3 divide-y divide-slate-100 text-sm">
                {buckets.map(([label, min, max]) => {
                  const amount = inv
                    .filter((i) => ["sent", "overdue", "partially_paid"].includes(i.status))
                    .filter((i) => {
                      const ref = i.due_date ?? i.created_at;
                      const days = Math.floor((Date.now() - new Date(ref).getTime()) / 86400000);
                      return days >= min && days <= max;
                    })
                    .reduce((sum, i) => sum + (i.total_paise - i.amount_paid_paise), 0);
                  return (
                    <li key={label} className="flex items-center justify-between py-2.5">
                      <span className="font-medium text-slate-700">{label} overdue</span>
                      <b className={amount > 0 && min >= 61 ? "text-red-600" : "text-slate-900"}>{inr(amount)}</b>
                    </li>
                  );
                })}
              </ul>
              <p className="mt-2 text-xs text-slate-400">Use the reminder button on each invoice below to chase payment.</p>
            </Card>
          </div>
        );
      })()}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">New invoice</h2>
          <form action={createInvoice} className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label="Customer name"><input name="customer_name" required placeholder="Acme Traders" className={inputCls} /></Field>
            <Field label="Customer email"><input name="customer_email" type="email" placeholder="billing@acme.com" className={inputCls} /></Field>
            <Field label="Description"><input name="description" placeholder="Consulting — December" className={inputCls} /></Field>
            <Field label="Amount before GST (₹)"><input name="amount_rupees" type="number" min={1} step="0.01" required placeholder="25000" className={inputCls} /></Field>
            <Field label="GST %">
              <select name="tax_percent" className={inputCls} defaultValue="18">
                {[0, 5, 12, 18, 28].map((r) => <option key={r} value={r}>{r}%</option>)}
              </select>
            </Field>
            <Field label="Due date"><input name="due_date" type="date" className={inputCls} /></Field>
            <Field label="Customer GSTIN (optional)"><input name="customer_gstin" maxLength={15} placeholder="33ABCDE1234F1Z5" className={inputCls} /></Field>
            <Field label="Customer state"><input name="customer_state" placeholder="Tamil Nadu" className={inputCls} /></Field>
            <div className="sm:col-span-2">
              <button className="w-full rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 sm:w-auto">
                Create invoice
              </button>
            </div>
          </form>
        </Card>

        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Record expense</h2>
          <form action={createExpense} className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label="Description"><input name="description" required placeholder="Office rent — December" className={inputCls} /></Field>
            <Field label="Category">
              <select name="category" className={inputCls} defaultValue="other">
                {["rent", "salary", "marketing", "software", "travel", "utilities", "inventory", "tax", "other"].map((c) => (
                  <option key={c} value={c}>{c[0].toUpperCase() + c.slice(1)}</option>
                ))}
              </select>
            </Field>
            <Field label="Amount (₹)"><input name="amount_rupees" type="number" min={1} step="0.01" required placeholder="15000" className={inputCls} /></Field>
            <Field label="Date"><input name="spent_on" type="date" defaultValue={today} className={inputCls} /></Field>
            <Field label="Paid via">
              <select name="payment_mode" className={inputCls} defaultValue="upi">
                <option value="upi">UPI</option>
                <option value="bank">Bank transfer</option>
                <option value="cash">Cash</option>
                <option value="card">Card</option>
              </select>
            </Field>
            <div className="sm:col-span-2">
              <button className="w-full rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 sm:w-auto">
                Add expense
              </button>
            </div>
          </form>
        </Card>
      </div>

      {inv.length > 0 && (
        <ListToolbar action="/dashboard/books" q={params.q} placeholder="Search invoices by number or customer…"
          filters={[{ name: "status", label: "Status", value: params.status, options: [...statusCounts].map(([s, n]) => ({ value: s, label: `${s.replace("_", " ")} (${n})` })) }]}
          sort={{ value: params.sort, options: [{ value: "", label: "newest first" }, { value: "amount", label: "amount, high first" }, { value: "due", label: "due soonest" }] }}
          resultCount={filteredInvoices.length} totalCount={inv.length} noun="invoices" />
      )}
      <Card className="overflow-hidden">
        <h2 className="border-b border-slate-100 px-5 py-4 font-semibold text-slate-900">Invoices</h2>
        {inv.length === 0 ? (
          <EmptyState icon="billing" title="No invoices yet" sub="Create your first GST invoice above. Totals include tax automatically." />
        ) : filteredInvoices.length === 0 ? (
          <NoResults noun="invoices" clearHref="/dashboard/books" />
        ) : (
          <div className="divide-y divide-slate-100">
            {filteredInvoices.map((i) => {
              const overdue = invoiceState(i) === "overdue";
              return (
                <div key={i.id} data-urbis-highlight={i.id} className={`flex flex-wrap items-center gap-3 px-5 py-4 ${params.highlight === i.id ? "bg-[#eef6ee] ring-2 ring-inset ring-[#176b3a]" : ""}`}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-900">
                      {i.number} · {i.customer_name}
                    </p>
                    <p className="text-xs text-slate-500">
                      Issued {fmtDate(i.issue_date)}
                      {i.due_date ? ` · Due ${fmtDate(i.due_date)}` : ""}
                      {` · GST ${i.tax_percent}% (${inr(i.tax_paise)})`}
                    </p>
                  </div>
                  {params.highlight === i.id && <JustCreatedBadge updated={params.updated === "1"} />}
                  <span className="text-sm font-bold text-slate-900">{inr(i.total_paise)}</span>
                  <Badge tone={overdue ? "red" : STATUS_TONE[i.status] ?? "slate"}>
                    {overdue ? "overdue" : i.status}
                  </Badge>
                  <div className="flex flex-wrap gap-1.5">
                    <Link href={`/dashboard/books/${i.id}`} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                      View / PDF
                    </Link>
                    {i.status !== "paid" && i.status !== "cancelled" && (
                      <>
                        {i.payment_link_url ? (
                          <a href={i.payment_link_url} target="_blank" rel="noreferrer" className="rounded-lg bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100">
                            Pay link ↗
                          </a>
                        ) : (
                          <form action={createInvoicePaymentLink.bind(null, i.id)}>
                            <button className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700">
                              Create pay link
                            </button>
                          </form>
                        )}
                        <form action={emailInvoiceWithPaymentLink.bind(null, i.id)}>
                          <button className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">
                            Email + pay link
                          </button>
                        </form>
                        <form action={emailInvoice.bind(null, i.id, "invoice")}>
                          <button className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                            Email invoice
                          </button>
                        </form>
                        <form action={emailInvoice.bind(null, i.id, "reminder")}>
                          <button className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100">
                            Remind
                          </button>
                        </form>
                        <form action={markInvoicePaid.bind(null, i.id)}>
                          <button className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">
                            Mark paid
                          </button>
                        </form>
                        <details>
                          <summary className="cursor-pointer rounded-lg border border-red-300 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100">Void</summary>
                          <form action={voidInvoice.bind(null, i.id)} className="mt-2">
                            <p className="text-sm text-slate-600">Void invoice {i.number}? It stays on record as cancelled and cannot be paid.</p>
                            <button className="mt-2 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700">Yes, void invoice</button>
                          </form>
                        </details>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {exp.length > 0 && (
        <Card className="overflow-hidden">
          <h2 className="border-b border-slate-100 px-5 py-4 font-semibold text-slate-900">Recent expenses</h2>
          <div className="divide-y divide-slate-100">
            {exp.map((e) => (
              <div key={e.id} data-urbis-highlight={e.id} className={`flex flex-wrap items-center gap-3 px-5 py-3 ${params.highlight === e.id ? "bg-[#eef6ee] ring-2 ring-inset ring-[#176b3a]" : ""}`}>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-900">{e.description}</p>
                  <p className="text-xs capitalize text-slate-500">{e.category} · {fmtDate(e.spent_on)}</p>
                </div>
                {params.highlight === e.id && <JustCreatedBadge updated={params.updated === "1"} />}
                <span className="text-sm font-semibold text-slate-700">{inr(e.amount_paise)}</span>
                <details>
                  <summary className="cursor-pointer rounded-lg border border-red-300 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100">Delete</summary>
                  <form action={deleteExpense.bind(null, e.id)} className="mt-2">
                    <p className="text-sm text-slate-600">Are you sure? This permanently deletes this expense.</p>
                    <button className="mt-2 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700">Yes, delete expense</button>
                  </form>
                </details>
              </div>
            ))}
          </div>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Recurring invoices</h2>
          <p className="mt-1 text-xs text-slate-500">Auto-created by the daily engine on schedule.</p>
          {(recurring ?? []).length > 0 && (
            <ul className="mt-3 space-y-2 text-sm">
              {(recurring ?? []).map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-4 py-2.5">
                  <span><b>{r.customer_name}</b> · {inr(r.subtotal_paise)} + GST {r.tax_percent ?? 18}% · {r.frequency} · next {fmtDate(r.next_run)}</span>
                  <form action={toggleRecurringInvoice.bind(null, r.id, r.active)}>
                    <button className="text-xs font-semibold text-indigo-700">{r.active ? "Pause" : "Resume"}</button>
                  </form>
                </li>
              ))}
            </ul>
          )}
          <form action={createRecurringInvoice} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Customer name"><input name="customer_name" required className={inputCls} /></Field>
            <Field label="Customer email"><input name="customer_email" type="email" className={inputCls} /></Field>
            <Field label="Description"><input name="description" placeholder="Monthly retainer" className={inputCls} /></Field>
            <Field label="Amount before GST (₹)"><input name="amount_rupees" type="number" min={1} step="0.01" required className={inputCls} /></Field>
            <Field label="GST %">
              <select name="gst_percent" className={inputCls} defaultValue="18">
                {[0, 5, 12, 18, 28].map((rate) => <option key={rate} value={rate}>{rate}%</option>)}
              </select>
            </Field>
            <Field label="Frequency">
              <select name="frequency" className={inputCls} defaultValue="monthly">
                <option value="monthly">Monthly</option>
                <option value="quarterly">Quarterly</option>
                <option value="yearly">Yearly</option>
              </select>
            </Field>
            <Field label="First invoice date"><input name="next_run" type="date" className={inputCls} /></Field>
            <div className="sm:col-span-2">
              <SubmitButton pendingText="Scheduling…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                Schedule recurring invoice
              </SubmitButton>
            </div>
          </form>
        </Card>

        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Credit notes & GST export</h2>
          {(creditNotes ?? []).length > 0 && (
            <ul className="mt-3 space-y-2 text-sm">
              {(creditNotes ?? []).map((c) => (
                <li key={c.id} className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-2.5">
                  <span><b>{c.number}</b>{c.reason ? ` · ${c.reason}` : ""}</span>
                  <span className="font-semibold">-{inr(c.amount_paise)}</span>
                </li>
              ))}
            </ul>
          )}
          <form action={createCreditNote} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Against invoice">
              <select name="invoice_id" className={inputCls} defaultValue="">
                <option value="">General credit</option>
                {inv.map((i) => (
                  <option key={i.id} value={i.id}>{i.number} · {i.customer_name}</option>
                ))}
              </select>
            </Field>
            <Field label="Credit amount (₹)"><input name="amount_rupees" type="number" min={1} step="0.01" required className={inputCls} /></Field>
            <Field label="Reason"><input name="reason" placeholder="Service not delivered" className={inputCls} /></Field>
            <div className="flex items-end">
              <SubmitButton pendingText="Issuing…" className="rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800">
                Issue credit note
              </SubmitButton>
            </div>
          </form>
          <a href="/api/export?entity=gstr1" className="mt-4 inline-block rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            ↓ Download GSTR-1 summary (CSV)
          </a>
          <span className="ml-2 inline-flex flex-wrap gap-2">
            <a href="/api/export?entity=tally" className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              ↓ Tally XML
            </a>
            <a href="/api/export?entity=einvoice" className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              ↓ E-invoice JSON
            </a>
          </span>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Cash book</h2>
          {(() => {
            const balance = cashBalanceAll;
            return <p className="mt-1 text-sm text-slate-500">Cash balance: <b>{inr(balance)}</b></p>;
          })()}
          <form action={addCashBookEntry} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Direction">
              <select name="direction" className={inputCls} defaultValue="in">
                <option value="in">Cash in</option><option value="out">Cash out</option>
              </select>
            </Field>
            <Field label="Amount (₹)"><input name="amount_rupees" type="number" min={1} step="0.01" required className={inputCls} /></Field>
            <Field label="Note"><input name="note" className={inputCls} /></Field>
            <Field label="Date"><input name="entry_date" type="date" defaultValue={today} className={inputCls} /></Field>
            <div className="sm:col-span-2">
              <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">Add entry</button>
            </div>
          </form>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {(cashBook ?? []).slice(0, 6).map((e) => (
              <li key={e.id} className="flex justify-between py-2">
                <span className="text-slate-600">{e.entry_date} · {e.note ?? e.direction}</span>
                <b className={e.direction === "in" ? "text-emerald-600" : "text-red-600"}>
                  {e.direction === "in" ? "+" : "−"}{inr(e.amount_paise)}
                </b>
              </li>
            ))}
          </ul>
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Cheques / PDC</h2>
          <form action={addCheque} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Party"><input name="party_name" required className={inputCls} /></Field>
            <Field label="Amount (₹)"><input name="amount_rupees" type="number" min={1} step="0.01" required className={inputCls} /></Field>
            <Field label="Due date"><input name="due_date" type="date" required className={inputCls} /></Field>
            <div className="flex items-end">
              <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">Track cheque</button>
            </div>
          </form>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {(cheques ?? []).map((c) => (
              <li key={c.id} className="flex justify-between py-2">
                <span className="text-slate-600">{c.party_name} · due {c.due_date}</span>
                <b>{inr(c.amount_paise)}</b>
              </li>
            ))}
          </ul>
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Expense budgets ({today.slice(0, 7)})</h2>
          <form action={setExpenseBudget} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Category">
              <select name="category" className={inputCls} defaultValue="marketing">
                {["rent", "salary", "marketing", "software", "travel", "utilities", "inventory", "tax", "other"].map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </Field>
            <Field label="Monthly budget (₹)"><input name="budget_rupees" type="number" min={1} required className={inputCls} /></Field>
            <div className="sm:col-span-2">
              <button className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Set budget</button>
            </div>
          </form>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {(budgets ?? []).map((b) => {
              const spent = exp
                .filter((e) => e.category === b.category && e.spent_on.startsWith(today.slice(0, 7)))
                .reduce((sum, e) => sum + e.amount_paise, 0);
              const over = spent > b.budget_paise;
              return (
                <li key={b.id} className="flex justify-between py-2">
                  <span className="capitalize text-slate-600">{b.category}</span>
                  <span className={over ? "font-bold text-red-600" : "text-slate-700"}>
                    {inr(spent)} / {inr(b.budget_paise)}{over ? " — over budget" : ""}
                  </span>
                </li>
              );
            })}
          </ul>
          <h3 className="mt-5 font-semibold text-slate-900">Recurring expenses</h3>
          <form action={addRecurringExpense} className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label="Description"><input name="description" required placeholder="Office rent" className={inputCls} /></Field>
            <Field label="Amount (₹)"><input name="amount_rupees" type="number" min={1} required className={inputCls} /></Field>
            <Field label="Day of month"><input name="day_of_month" type="number" min={1} max={28} defaultValue={1} className={inputCls} /></Field>
            <div className="flex items-end">
              <button className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">Add recurring</button>
            </div>
          </form>
          <ul className="mt-2 text-sm text-slate-600">
            {(recurringExp ?? []).map((r) => (
              <li key={r.id} className="py-1">{r.description} · {inr(r.amount_paise)} on day {r.day_of_month}</li>
            ))}
          </ul>
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Bank reconciliation</h2>
          <p className="mt-1 text-sm text-slate-500">
            Paste your bank statement CSV (Date, Narration/Reference, Credit). One line pays one invoice only when the amount equals its balance due; same-amount ambiguity is reported, never guessed.
          </p>
          <form action={reconcileBankCsv} className="mt-4 space-y-3">
            <textarea name="csv" rows={5} required placeholder="Date,Narration,Credit&#10;2026-12-15,UPI INV-1001 ACME,29500"
              className={inputCls} aria-label="Bank statement CSV" />
            <button className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">
              Match &amp; mark paid
            </button>
          </form>
          <div className="mt-5 border-t border-slate-100 pt-4">
            <h3 className="font-semibold text-slate-900">Year-end pack</h3>
            <div className="mt-2 flex flex-wrap gap-2">
              <a href="/api/export?entity=invoices" className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white">Invoices CSV</a>
              <a href="/api/export?entity=gstr1" className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700">GSTR-1 CSV</a>
              <a href="/api/export-all" className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700">Full export</a>
            </div>
          </div>
        </Card>
      </div>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Collections queue</h2>
        <p className="mt-1 text-sm text-slate-500">
          Oldest dues first. Script: greet → reference invoice → ask payment date →
          record promise-to-pay below. Disputed invoices pause reminders.
        </p>
        <ul className="mt-3 divide-y divide-slate-100 text-sm">
          {inv.filter((i) => ["sent", "overdue", "partially_paid"].includes(i.status))
            .sort((a, b) => a.issue_date.localeCompare(b.issue_date))
            .slice(0, 8)
            .map((i) => (
              <li key={i.id} className="flex flex-wrap justify-between gap-2 py-2.5">
                <span className="text-slate-700">
                  {i.number} · {i.customer_name} · issued {i.issue_date}
                  {(i as { promise_to_pay?: string | null }).promise_to_pay
                    ? ` · promised ${(i as { promise_to_pay?: string }).promise_to_pay}` : ""}
                  {(i as { disputed?: boolean }).disputed ? " · ⚠ disputed" : ""}
                </span>
                <b>{inr(i.total_paise - i.amount_paid_paise)}</b>
              </li>
            ))}
        </ul>
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <form action={updateInvoiceCollection} className="grid gap-3 sm:grid-cols-2">
            <Field label="Invoice">
              <select name="invoice_id" className={inputCls}>
                {inv.map((i) => <option key={i.id} value={i.id}>{i.number} · {i.customer_name}</option>)}
              </select>
            </Field>
            <Field label="Document type">
              <select name="doc_type" className={inputCls} defaultValue="invoice">
                <option value="invoice">Tax invoice</option>
                <option value="proforma">Proforma</option>
                <option value="challan">Delivery challan</option>
                <option value="debit_note">Debit note</option>
              </select>
            </Field>
            <Field label="Promise to pay"><input name="promise_to_pay" type="date" className={inputCls} /></Field>
            <Field label="Late fee % / month"><input name="late_fee_percent" type="number" min={0} step="0.5" className={inputCls} /></Field>
            <Field label="Vehicle no (e-way)"><input name="vehicle_no" className={inputCls} /></Field>
            <Field label="Transporter"><input name="transporter" className={inputCls} /></Field>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" name="disputed" className="h-4 w-4 rounded" /> Disputed (pause reminders)
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" name="reverse_charge" className="h-4 w-4 rounded" /> Reverse charge
            </label>
            <div className="sm:col-span-2">
              <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">Save collection details</button>
            </div>
          </form>
          <form action={addInstalment} className="grid gap-3 sm:grid-cols-2">
            <Field label="Invoice (instalment plan)">
              <select name="invoice_id" className={inputCls}>
                {inv.map((i) => <option key={i.id} value={i.id}>{i.number} · {i.customer_name}</option>)}
              </select>
            </Field>
            <Field label="Instalment amount (₹)"><input name="amount_rupees" type="number" min={1} required className={inputCls} /></Field>
            <Field label="Due date"><input name="due_date" type="date" required className={inputCls} /></Field>
            <div className="flex items-end">
              <button className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Add instalment</button>
            </div>
          </form>
        </div>
        <h3 className="mt-5 font-semibold text-slate-900">Instalment plans ({(instalments ?? []).length})</h3>
        {(instalments ?? []).length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">No instalments scheduled yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-slate-100 text-sm">
            {(instalments ?? []).map((inst) => {
              const invRef = inst.invoices as unknown as
                { number: string; customer_name: string } | null;
              const overdue = !inst.paid && inst.due_date < today;
              return (
                <li key={inst.id} className="flex flex-wrap items-center gap-2 py-2.5">
                  <span className="min-w-0 flex-1 text-slate-700">
                    {invRef ? `${invRef.number} · ${invRef.customer_name}` : "Invoice"}
                    {" "}· due {fmtDate(inst.due_date)}
                  </span>
                  <b className="text-slate-900">{inr(inst.amount_paise)}</b>
                  <Badge tone={inst.paid ? "green" : overdue ? "red" : "amber"}>
                    {inst.paid ? "paid" : overdue ? "overdue" : "due"}
                  </Badge>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Journal entries (GL-lite)</h2>
          <p className="mt-1 text-xs text-slate-500">Debits must equal credits — unbalanced journals are refused.</p>
          <form action={addJournalEntry} className="mt-4 grid gap-3">
            <Field label="Debit account">
              <input name="account" required placeholder="Rent expense" list="gl-accounts" className={inputCls} />
            </Field>
            <Field label="Debit (₹)"><input name="debit_rupees" type="number" min={0} step="0.01" required className={inputCls} /></Field>
            <Field label="Credit account">
              <input name="account_2" required placeholder="Bank" list="gl-accounts" className={inputCls} />
            </Field>
            <Field label="Credit (₹)"><input name="credit_rupees_2" type="number" min={0} step="0.01" required className={inputCls} /></Field>
            <datalist id="gl-accounts">
              {GL_ACCOUNTS.map((a) => <option key={a} value={a} />)}
            </datalist>
            <Field label="Note"><input name="note" className={inputCls} /></Field>
            <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">Post balanced journal</button>
          </form>
          <p className="mt-3 text-sm text-slate-600">
            Trial balance (all journals): Debits <b>{inr(tb.totalDebitPaise)}</b>
            {" "}· Credits <b>{inr(tb.totalCreditPaise)}</b>
            {" "}· {tb.balanced ? <b className="text-emerald-600">balanced ✓</b>
              : <b className="text-red-600">out of balance — legacy single-line entries</b>}
          </p>
          {tb.rows.length > 0 && (
            <ul className="mt-2 divide-y divide-slate-100 text-sm">
              {tb.rows.slice(0, 12).map((r) => (
                <li key={r.account} className="flex justify-between py-1.5">
                  <span className="text-slate-700">{r.account}</span>
                  <span className="text-slate-500">
                    Dr {inr(r.debitPaise)} · Cr {inr(r.creditPaise)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {(journal ?? []).length > 0 && (
            <ul className="mt-3 divide-y divide-slate-100 text-sm">
              {(journal ?? []).slice(0, 8).map((j) => (
                <li key={j.id} className="py-2">
                  <span className="flex flex-wrap justify-between gap-2">
                    <b className="text-slate-800">{j.account}</b>
                    <span className="text-slate-600">
                      {j.debit_paise > 0 ? `Dr ${inr(j.debit_paise)}` : ""}
                      {j.credit_paise > 0 ? ` Cr ${inr(j.credit_paise)}` : ""}
                    </span>
                  </span>
                  <span className="text-xs text-slate-400">
                    {fmtDate(j.entry_date)}{j.note ? ` · ${j.note}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Fixed assets</h2>
          <form action={addFixedAsset} className="mt-4 grid gap-3">
            <Field label="Asset"><input name="name" required placeholder="Delivery van" className={inputCls} /></Field>
            <Field label="Cost (₹)"><input name="cost_rupees" type="number" min={1} required className={inputCls} /></Field>
            <Field label="Depreciation % / year"><input name="depreciation_percent" type="number" min={0} step="0.5" defaultValue={10} className={inputCls} /></Field>
            <Field label="Purchased on"><input name="purchased_on" type="date" className={inputCls} /></Field>
            <button className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Add asset</button>
          </form>
          {(fixedAssets ?? []).length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">No fixed assets recorded yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-100 text-sm">
              {(fixedAssets ?? []).map((a) => (
                <li key={a.id} className="py-2.5">
                  <span className="flex flex-wrap justify-between gap-2">
                    <b className="text-slate-800">{a.name}</b>
                    <span className="font-semibold text-slate-900">{inr(a.cost_paise)}</span>
                  </span>
                  <span className="text-xs text-slate-400">
                    {a.depreciation_percent}%/yr depreciation
                    {" "}(≈{inr(Math.round(a.cost_paise * Number(a.depreciation_percent) / 100))}/yr)
                    {a.purchased_on ? ` · bought ${fmtDate(a.purchased_on)}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Loans &amp; EMIs</h2>
          <form action={addLoan} className="mt-4 grid gap-3">
            <Field label="Lender"><input name="lender" required placeholder="HDFC Bank" className={inputCls} /></Field>
            <Field label="Principal (₹)"><input name="principal_rupees" type="number" min={1} required className={inputCls} /></Field>
            <Field label="EMI (₹/month)"><input name="emi_rupees" type="number" min={1} required className={inputCls} /></Field>
            <Field label="Due day"><input name="due_day" type="number" min={1} max={28} defaultValue={5} className={inputCls} /></Field>
            <button className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">Track loan</button>
          </form>
          {(loans ?? []).length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">No loans tracked yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-100 text-sm">
              {(loans ?? []).map((l) => (
                <li key={l.id} className="py-2.5">
                  <span className="flex flex-wrap justify-between gap-2">
                    <b className="text-slate-800">{l.lender}</b>
                    <span className="font-semibold text-slate-900">{inr(l.principal_paise)}</span>
                  </span>
                  <span className="text-xs text-slate-400">
                    EMI {inr(l.emi_paise)}/month · due day {l.due_day}
                    {l.emi_paise > 0
                      ? ` · ≈${Math.ceil(l.principal_paise / l.emi_paise)} EMIs to clear principal`
                      : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}