import { createClient } from "@/lib/supabase/server";
import { Card, Badge, Field, inputCls } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { inr } from "@/lib/utils";
import { createVendorBill, payVendorBill, deleteVendorBill } from "@/app/dashboard/depth2-actions";

/** Books depth: vendor bills/payables with TDS, balance-sheet snapshot,
 *  GSTR-3B-style summary (output − input GST). */
export async function BooksDepth({ orgId }: { orgId: string }) {
  const supabase = await createClient();
  const [{ data: bills }, { data: invoices }, { data: expenses }] = await Promise.all([
    supabase.from("vendor_bills").select("*").eq("org_id", orgId)
      .order("due_date", { ascending: true }).limit(100)
      .then((r) => r, () => ({ data: null })),
    supabase.from("invoices")
      .select("total_paise, tax_paise, amount_paid_paise, status, issue_date")
      .eq("org_id", orgId).limit(2000),
    supabase.from("expenses").select("amount_paise, spent_on")
      .eq("org_id", orgId).limit(2000),
  ]);
  const month = new Date().toISOString().slice(0, 7);
  const monthInvoices = (invoices ?? []).filter((i) =>
    i.issue_date?.startsWith(month) && i.status !== "cancelled");
  const outputGst = monthInvoices.reduce((s, i) => s + i.tax_paise, 0);
  const inputGst = (bills ?? []).filter((b) => b.bill_date?.startsWith(month))
    .reduce((s, b) => s + b.tax_paise, 0);
  const receivables = (invoices ?? []).filter((i) => ["sent", "overdue", "partially_paid"].includes(i.status))
    .reduce((s, i) => s + Math.max(0, i.total_paise - i.amount_paid_paise), 0);
  const collected = (invoices ?? []).reduce((s, i) => s + i.amount_paid_paise, 0);
  const spent = (expenses ?? []).reduce((s, e) => s + e.amount_paise, 0);
  const payableOf = (b: NonNullable<typeof bills>[number]) =>
    b.amount_paise - Math.round(b.amount_paise * Number(b.tds_percent) / 100);
  const payables = (bills ?? []).reduce((s, b) =>
    s + Math.max(0, payableOf(b) - b.amount_paid_paise), 0);
  const tdsDeducted = (bills ?? []).reduce((s, b) =>
    s + Math.round(b.amount_paise * Number(b.tds_percent) / 100), 0);
  const today = new Date().toISOString().slice(0, 10);

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: "Payables due", value: inr(payables), sub: `${(bills ?? []).length} vendor bills`, tone: "from-rose-500 to-orange-500" },
          { label: "TDS deducted", value: inr(tdsDeducted), sub: "deposit by 7th of next month", tone: "from-violet-600 to-indigo-600" },
          { label: `GST net payable (${month})`, value: inr(Math.max(0, outputGst - inputGst)), sub: `output ${inr(outputGst)} − input ${inr(inputGst)}`, tone: "from-emerald-500 to-teal-600" },
          { label: "Cash position", value: inr(collected - spent), sub: `collected ${inr(collected)} · spent ${inr(spent)}`, tone: "from-sky-500 to-indigo-600" },
        ].map((stat) => (
          <div key={stat.label} className={`rounded-3xl bg-gradient-to-br ${stat.tone} p-5 text-white shadow-lg`}>
            <p className="text-[11px] font-bold uppercase tracking-widest text-white/80">{stat.label}</p>
            <p className="mt-1 text-2xl font-extrabold">{stat.value}</p>
            <p className="text-xs text-white/85">{stat.sub}</p>
          </div>
        ))}
      </div>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">🧾 Vendor bills & payables</h2>
        <p className="mt-1 text-sm text-slate-500">
          Record supplier bills with GST input credit and TDS; pay in part or full.
          Receivables outstanding: <b>{inr(receivables)}</b>.
        </p>
        <form action={createVendorBill} className="mt-4 grid gap-3 sm:grid-cols-4">
          <Field label="Vendor"><input name="vendor_name" required placeholder="ABC Traders" className={inputCls} /></Field>
          <Field label="Bill no."><input name="bill_number" placeholder="B-1042" className={inputCls} /></Field>
          <Field label="Amount incl. GST (₹)"><input name="amount_rupees" type="number" min="1" step="0.01" required className={inputCls} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="GST %"><input name="tax_percent" type="number" min="0" max="28" defaultValue="18" className={inputCls} /></Field>
            <Field label="TDS %"><input name="tds_percent" type="number" min="0" max="30" step="0.1" defaultValue="0" className={inputCls} /></Field>
          </div>
          <Field label="Bill date"><input name="bill_date" type="date" defaultValue={today} className={inputCls} /></Field>
          <Field label="Due date"><input name="due_date" type="date" className={inputCls} /></Field>
          <Field label="Category"><input name="category" placeholder="inventory / rent / services" className={inputCls} /></Field>
          <div className="flex items-end">
            <SubmitButton pendingText="Recording…"
              className="w-full rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-rose-700">
              Record bill
            </SubmitButton>
          </div>
        </form>
        {(bills ?? []).length > 0 && (
          <ul className="mt-4 divide-y divide-slate-100">
            {(bills ?? []).map((b) => {
              const payable = payableOf(b);
              const due = Math.max(0, payable - b.amount_paid_paise);
              const overdue = due > 0 && b.due_date && b.due_date < today;
              return (
                <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                  <div>
                    <p className="font-semibold text-slate-900">
                      {b.vendor_name}
                      {b.bill_number && <span className="font-normal text-slate-400"> · {b.bill_number}</span>}
                    </p>
                    <p className="text-xs text-slate-500">
                      {inr(b.amount_paise)} incl. GST {inr(b.tax_paise)}
                      {Number(b.tds_percent) > 0 && ` · TDS ${b.tds_percent}%`}
                      {b.due_date && ` · due ${b.due_date}`}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge tone={due === 0 ? "green" : overdue ? "red" : "amber"}>
                      {due === 0 ? "paid" : `${inr(due)} due${overdue ? " · overdue" : ""}`}
                    </Badge>
                    {due > 0 && (
                      <form action={payVendorBill} className="flex gap-1.5">
                        <input type="hidden" name="bill_id" value={b.id} />
                        <input name="pay_rupees" type="number" min="1" step="0.01"
                          placeholder="₹ (blank = full)"
                          className="w-32 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs" />
                        <button className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">
                          Pay
                        </button>
                      </form>
                    )}
                    <form action={deleteVendorBill}>
                      <input type="hidden" name="bill_id" value={b.id} />
                      <button className="text-xs font-semibold text-red-500">Delete</button>
                    </form>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">⚖️ Balance sheet snapshot</h2>
        <div className="mt-3 grid gap-4 text-sm sm:grid-cols-2">
          <div className="rounded-2xl bg-emerald-50 p-4">
            <p className="font-bold text-emerald-900">Assets</p>
            <ul className="mt-2 space-y-1 text-emerald-800">
              <li className="flex justify-between"><span>Cash collected − spent</span><b>{inr(collected - spent)}</b></li>
              <li className="flex justify-between"><span>Receivables</span><b>{inr(receivables)}</b></li>
              <li className="flex justify-between"><span>GST input credit (month)</span><b>{inr(inputGst)}</b></li>
              <li className="flex justify-between border-t border-emerald-200 pt-1"><span>Total</span><b>{inr(collected - spent + receivables + inputGst)}</b></li>
            </ul>
          </div>
          <div className="rounded-2xl bg-rose-50 p-4">
            <p className="font-bold text-rose-900">Liabilities</p>
            <ul className="mt-2 space-y-1 text-rose-800">
              <li className="flex justify-between"><span>Vendor payables</span><b>{inr(payables)}</b></li>
              <li className="flex justify-between"><span>TDS to deposit</span><b>{inr(tdsDeducted)}</b></li>
              <li className="flex justify-between"><span>GST net payable</span><b>{inr(Math.max(0, outputGst - inputGst))}</b></li>
              <li className="flex justify-between border-t border-rose-200 pt-1"><span>Total</span><b>{inr(payables + tdsDeducted + Math.max(0, outputGst - inputGst))}</b></li>
            </ul>
          </div>
        </div>
        <p className="mt-3 text-xs text-slate-400">
          GSTR-3B style summary for {month}: outward supplies {inr(monthInvoices.reduce((s, i) => s + i.total_paise - i.tax_paise, 0))} taxable ·
          output tax {inr(outputGst)} · ITC {inr(inputGst)} · net {inr(Math.max(0, outputGst - inputGst))}.
          File on the GST portal; this is your working summary.
        </p>
      </Card>
    </>
  );
}
