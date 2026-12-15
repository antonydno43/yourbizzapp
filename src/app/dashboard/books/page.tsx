import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, Field, Stat, inputCls } from "@/components/ui";
import { inr, fmtDate } from "@/lib/utils";
import { createInvoice, createExpense, markInvoicePaid } from "../suite-actions";
import { createInvoicePaymentLink, emailInvoice } from "../growth-actions";
import { emailInvoiceWithPaymentLink } from "../batch-actions";
import { createRecurringInvoice, toggleRecurringInvoice, createCreditNote } from "../phase-actions";
import { SubmitButton } from "@/components/submit-button";
import Link from "next/link";

const STATUS_TONE: Record<string, "slate" | "green" | "amber" | "red" | "indigo"> = {
  draft: "slate", sent: "indigo", paid: "green", overdue: "red", cancelled: "slate",
};

export default async function BooksPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; done?: string }>;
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
  const exp = expenses ?? [];
  const paidTotal = inv.filter((i) => i.status === "paid").reduce((s, i) => s + i.total_paise, 0);
  const outstanding = inv.filter((i) => i.status === "sent" || i.status === "overdue")
    .reduce((s, i) => s + (i.total_paise - i.amount_paid_paise), 0);
  const expenseTotal = exp.reduce((s, e) => s + e.amount_paise, 0);
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title="Books" sub="GST invoices, payments and expenses for your workspace." />
      {params.error && <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{params.error}</p>}
      {params.done && <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{params.done}</p>}

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Stat label="Collected" value={inr(paidTotal)} icon="billing" tone="emerald" sub="Paid invoices" />
        <Stat label="Outstanding" value={inr(outstanding)} icon="clock" tone="amber" sub="Sent, awaiting payment" />
        <Stat label="Expenses" value={inr(expenseTotal)} icon="trend" tone="rose" sub={`${exp.length} recorded`} />
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">New invoice</h2>
          <form action={createInvoice} className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label="Customer name"><input name="customer_name" required placeholder="Acme Traders" className={inputCls} /></Field>
            <Field label="Customer email"><input name="customer_email" type="email" placeholder="billing@acme.com" className={inputCls} /></Field>
            <Field label="Description"><input name="description" placeholder="Consulting — December" className={inputCls} /></Field>
            <Field label="Amount before GST (₹)"><input name="amount_rupees" type="number" min={1} step="0.01" required placeholder="25000" className={inputCls} /></Field>
            <Field label="GST %"><input name="tax_percent" type="number" min={0} max={100} defaultValue={18} className={inputCls} /></Field>
            <Field label="Due date"><input name="due_date" type="date" className={inputCls} /></Field>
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
            <div className="sm:col-span-2">
              <button className="w-full rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 sm:w-auto">
                Add expense
              </button>
            </div>
          </form>
        </Card>
      </div>

      <Card className="overflow-hidden">
        <h2 className="border-b border-slate-100 px-5 py-4 font-semibold text-slate-900">Invoices</h2>
        {inv.length === 0 ? (
          <EmptyState icon="billing" title="No invoices yet" sub="Create your first GST invoice above. Totals include tax automatically." />
        ) : (
          <div className="divide-y divide-slate-100">
            {inv.map((i) => {
              const overdue = i.status === "sent" && i.due_date && i.due_date < today;
              return (
                <div key={i.id} className="flex flex-wrap items-center gap-3 px-5 py-4">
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
              <div key={e.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-900">{e.description}</p>
                  <p className="text-xs capitalize text-slate-500">{e.category} · {fmtDate(e.spent_on)}</p>
                </div>
                <span className="text-sm font-semibold text-slate-700">{inr(e.amount_paise)}</span>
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
                  <span><b>{r.customer_name}</b> · {inr(r.subtotal_paise)} · {r.frequency} · next {fmtDate(r.next_run)}</span>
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
    </div>
  );
}