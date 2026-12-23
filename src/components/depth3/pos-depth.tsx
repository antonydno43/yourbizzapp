import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { Card, Badge, Field, inputCls } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { inr, istDayStartIso } from "@/lib/utils";
import {
  createPosTable, createPosOrder, addPosItem, sendKot, settlePosOrder,
} from "@/app/dashboard/depth3-actions";

/** POS depth: floor tables, KOT orders, split bills, day-end Z report. */
export async function PosDepth({
  orgId, selectedOrderId,
}: {
  orgId: string; selectedOrderId?: string;
}) {
  const supabase = await createClient();
  const today = istDayStartIso(); // IST midnight, not UTC
  const [{ data: tables }, { data: orders }, { data: products }, { data: todaySales }] =
    await Promise.all([
      supabase.from("pos_tables").select("*").eq("org_id", orgId).order("name")
        .then((r) => r, () => ({ data: null })),
      supabase.from("pos_orders").select("*").eq("org_id", orgId)
        .in("status", ["open", "kot_sent", "billed"])
        .order("created_at", { ascending: false }).limit(30)
        .then((r) => r, () => ({ data: null })),
      supabase.from("products").select("id, name, price_paise, gst_rate")
        .eq("org_id", orgId).eq("active", true).order("name").limit(200)
        .then((r) => r, () => ({ data: null })),
      supabase.from("pos_sales").select("total_paise, tax_paise, discount_paise, payment_mode")
        .eq("org_id", orgId).gte("created_at", today).limit(1000)
        .then((r) => r, () => ({ data: null })),
    ]);
  const selected = (orders ?? []).find((o) => o.id === selectedOrderId) ?? (orders ?? [])[0];
  const byMode = new Map<string, number>();
  for (const sale of todaySales ?? []) {
    byMode.set(sale.payment_mode, (byMode.get(sale.payment_mode) ?? 0) + sale.total_paise);
  }
  const dayTotal = (todaySales ?? []).reduce((s, x) => s + x.total_paise, 0);
  const dayTax = (todaySales ?? []).reduce((s, x) => s + (x.tax_paise ?? 0), 0);

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-3xl bg-gradient-to-br from-orange-500 to-rose-600 p-5 text-white shadow-lg">
          <p className="text-[11px] font-bold uppercase tracking-widest text-white/80">Day-end (Z) — today</p>
          <p className="mt-1 text-2xl font-extrabold">{inr(dayTotal)}</p>
          <p className="text-xs text-white/85">
            {(todaySales ?? []).length} bills · GST {inr(dayTax)}
          </p>
        </div>
        <div className="rounded-3xl bg-gradient-to-br from-indigo-600 to-violet-600 p-5 text-white shadow-lg">
          <p className="text-[11px] font-bold uppercase tracking-widest text-white/80">By payment mode</p>
          <p className="mt-1 text-sm font-semibold leading-relaxed">
            {[...byMode.entries()].map(([mode, total]) =>
              `${mode.toUpperCase()} ${inr(total)}`).join(" · ") || "No sales yet today"}
          </p>
        </div>
        <div className="rounded-3xl bg-gradient-to-br from-emerald-500 to-teal-600 p-5 text-white shadow-lg">
          <p className="text-[11px] font-bold uppercase tracking-widest text-white/80">Open orders</p>
          <p className="mt-1 text-2xl font-extrabold">{(orders ?? []).length}</p>
          <p className="text-xs text-white/85">
            {(tables ?? []).filter((t) => t.status === "occupied").length} tables occupied
          </p>
        </div>
      </div>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">🍽 Floor tables</h2>
        <div className="mt-3 grid grid-cols-3 gap-2.5 sm:grid-cols-4 lg:grid-cols-6">
          {(tables ?? []).map((table) => (
            <form key={table.id} action={createPosOrder}>
              <input type="hidden" name="table_id" value={table.id} />
              <button className={`w-full rounded-2xl px-3 py-4 text-center ring-1 transition hover:scale-[1.03] ${
                table.status === "occupied"
                  ? "bg-rose-50 ring-rose-300"
                  : "bg-emerald-50 ring-emerald-200"}`}>
                <span className="block text-xl">{table.status === "occupied" ? "🔴" : "🟢"}</span>
                <span className="block text-sm font-bold text-slate-900">{table.name}</span>
                <span className="block text-xs text-slate-500">
                  {table.seats} seats · {table.status === "occupied" ? "occupied — tap to open order" : table.status}
                </span>
              </button>
            </form>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap gap-3">
          <form action={createPosOrder}>
            <button className="rounded-xl bg-orange-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-orange-700">
              🧾 New counter order
            </button>
          </form>
          <form action={createPosTable} className="flex gap-2">
            <input name="name" required placeholder="Table 7" className={inputCls} />
            <input name="seats" type="number" min="1" max="50" defaultValue="4"
              className="w-20 rounded-xl border border-slate-300 px-3 py-2.5 text-sm" />
            <button className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700">
              Add table
            </button>
          </form>
        </div>
      </Card>

      {(orders ?? []).length > 0 && (
        <div className="flex flex-wrap gap-2">
          {(orders ?? []).map((order) => (
            <Link key={order.id} href={`/dashboard/pos?order=${order.id}`}
              className={`rounded-full px-4 py-2 text-sm font-semibold transition ${
                selected?.id === order.id
                  ? "bg-orange-600 text-white shadow-md shadow-orange-600/25"
                  : "border border-slate-300 bg-white text-slate-700 hover:border-orange-300"}`}>
              {order.table_name} · {inr(order.total_paise)}
              {order.kot_number ? ` · ${order.kot_number}` : ""}
            </Link>
          ))}
        </div>
      )}

      {selected && (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-gradient-to-r from-orange-600 to-rose-600 px-5 py-4 text-white">
            <h2 className="font-bold">
              {selected.table_name}
              {selected.customer_name ? ` · ${selected.customer_name}` : ""}
            </h2>
            <Badge tone="amber">{selected.status.replace("_", " ")}</Badge>
          </div>
          <div className="grid gap-6 p-5 lg:grid-cols-2">
            <div>
              <form action={addPosItem} className="grid gap-3 sm:grid-cols-3">
                <input type="hidden" name="order_id" value={selected.id} />
                <div className="sm:col-span-2">
                  <Field label="Menu item">
                    <select name="product_id" required className={inputCls} defaultValue="">
                      <option value="" disabled>Choose item</option>
                      {(products ?? []).map((p) => (
                        <option key={p.id} value={p.id}>{p.name} — {inr(p.price_paise)}{p.gst_rate != null ? ` + GST ${p.gst_rate}%` : " + GST 5%"}</option>
                      ))}
                    </select>
                  </Field>
                </div>
                <Field label="Qty">
                  <input name="qty" type="number" min="1" defaultValue="1" className={inputCls} />
                </Field>
                <div className="sm:col-span-3">
                  <SubmitButton pendingText="Adding…"
                    className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white">
                    Add to order
                  </SubmitButton>
                </div>
              </form>
              <form action={sendKot} className="mt-4">
                <input type="hidden" name="order_id" value={selected.id} />
                <button className="w-full rounded-2xl bg-amber-500 px-4 py-3 font-bold text-white shadow-lg shadow-amber-500/25 hover:bg-amber-600">
                  👨‍🍳 Send KOT to kitchen
                </button>
              </form>
            </div>
            <div className="rounded-2xl bg-slate-50 p-4">
              <p className="text-xs font-bold uppercase tracking-widest text-slate-400">Bill</p>
              <ul className="mt-2 space-y-1.5 text-sm">
                {(Array.isArray(selected.items) ? selected.items : []).map(
                  (item: { name: string; qty: number; price_paise: number }, i: number) => (
                    <li key={i} className="flex justify-between">
                      <span>{item.qty} × {item.name}</span>
                      <b>{inr(item.qty * item.price_paise)}</b>
                    </li>
                  ))}
                {(Array.isArray(selected.items) ? selected.items : []).length === 0 && (
                  <li className="text-slate-400">No items yet.</li>
                )}
              </ul>
              <div className="mt-3 space-y-1 border-t border-slate-200 pt-2 text-sm">
                <p className="flex justify-between"><span>Subtotal</span><b>{inr(selected.subtotal_paise)}</b></p>
                <p className="flex justify-between text-slate-500"><span>GST (per-item rate)</span><span>{inr(selected.tax_paise)}</span></p>
                <p className="flex justify-between text-lg font-extrabold">
                  <span>Total</span><span>{inr(selected.total_paise)}</span>
                </p>
              </div>
              <form action={settlePosOrder} className="mt-4 grid gap-2 sm:grid-cols-3">
                <input type="hidden" name="order_id" value={selected.id} />
                <select name="payment_mode" className={inputCls} defaultValue="upi">
                  <option value="upi">UPI</option>
                  <option value="cash">Cash</option>
                  <option value="card">Card</option>
                  <option value="khata">Khata (udhaar)</option>
                </select>
                <input name="discount_rupees" type="number" min="0" step="0.01"
                  placeholder="Discount ₹" className={inputCls} />
                <input name="split_count" type="number" min="1" max="20" defaultValue="1"
                  title="Split between" className={inputCls} />
                <button className="rounded-xl bg-emerald-600 px-4 py-3 font-bold text-white hover:bg-emerald-700 sm:col-span-3">
                  💰 Settle bill
                </button>
              </form>
            </div>
          </div>
        </Card>
      )}
    </>
  );
}
