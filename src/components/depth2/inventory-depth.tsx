import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { Card, Badge, Field, inputCls } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import {
  createWarehouse, setWarehouseStock, receivePurchase, autoReorder,
} from "@/app/dashboard/depth2-actions";
import { warehouseDivergences } from "@/lib/finance-ops";

/** Inventory depth: warehouses + stock by location, purchase receives,
 *  auto-reorder draft PO, barcode labels. */
export async function InventoryDepth({ orgId }: { orgId: string }) {
  const supabase = await createClient();
  const [
    { data: warehouses }, { data: stock }, { data: products },
    { data: receives }, { data: pos }, { data: salesOrders },
  ] = await Promise.all([
    supabase.from("warehouses").select("*").eq("org_id", orgId).order("name")
      .then((r) => r, () => ({ data: null })),
    supabase.from("warehouse_stock").select("warehouse_id, product_id, quantity")
      .eq("org_id", orgId).limit(1000).then((r) => r, () => ({ data: null })),
    supabase.from("products").select("id, name, sku, price_paise, stock_quantity, reorder_level")
      .eq("org_id", orgId).eq("active", true).order("name").limit(300),
    supabase.from("purchase_receives").select("*").eq("org_id", orgId)
      .order("created_at", { ascending: false }).limit(10)
      .then((r) => r, () => ({ data: null })),
    supabase.from("purchase_orders").select("id, supplier_name, status")
      .eq("org_id", orgId).neq("status", "received").limit(50)
      .then((r) => r, () => ({ data: null })),
    supabase.from("sales_orders").select("id, customer_name, status, total_paise")
      .eq("org_id", orgId).limit(20).then((r) => r, () => ({ data: null })),
  ]);
  const low = (products ?? []).filter((p) => p.stock_quantity <= p.reorder_level);
  const warehouseName = new Map((warehouses ?? []).map((w) => [w.id, w.name]));
  const productName = new Map((products ?? []).map((p) => [p.id, p.name]));
  const divergences = warehouseDivergences(products ?? [], stock ?? []);

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-3xl bg-gradient-to-br from-amber-500 to-orange-600 p-5 text-white shadow-lg">
          <p className="text-[11px] font-bold uppercase tracking-widest text-white/80">Warehouses</p>
          <p className="mt-1 text-2xl font-extrabold">{(warehouses ?? []).length}</p>
          <p className="text-xs text-white/85">{(warehouses ?? []).map((w) => w.name).join(" · ") || "run the migration to seed"}</p>
        </div>
        <div className="rounded-3xl bg-gradient-to-br from-rose-500 to-red-600 p-5 text-white shadow-lg">
          <p className="text-[11px] font-bold uppercase tracking-widest text-white/80">Below reorder level</p>
          <p className="mt-1 text-2xl font-extrabold">{low.length} items</p>
          <form action={autoReorder} className="mt-2">
            <button className="rounded-lg bg-white/20 px-3 py-1.5 text-xs font-bold ring-1 ring-white/40 hover:bg-white/30">
              ⚡ Auto-create reorder PO
            </button>
          </form>
        </div>
        <div className="rounded-3xl bg-gradient-to-br from-indigo-600 to-violet-600 p-5 text-white shadow-lg">
          <p className="text-[11px] font-bold uppercase tracking-widest text-white/80">Barcode labels</p>
          <p className="mt-1 text-sm text-white/90">Printable SKU labels for every item.</p>
          <Link href="/dashboard/inventory/labels"
            className="mt-2 inline-block rounded-lg bg-white/20 px-3 py-1.5 text-xs font-bold ring-1 ring-white/40 hover:bg-white/30">
            🏷 Print labels
          </Link>
        </div>
      </div>

      {divergences.length > 0 && (
        <Card className="border-amber-300 bg-amber-50 p-5">
          <h2 className="font-semibold text-amber-900">⚠ Stock total vs warehouse mismatch</h2>
          <p className="mt-1 text-sm text-amber-800">
            For items kept in warehouses, the warehouse sum is the truth.
            These totals disagree — set the warehouse quantity again (or
            receive/transfer) and the product total is corrected to the
            warehouse sum automatically:
          </p>
          <ul className="mt-2 space-y-1 text-sm text-amber-900">
            {divergences.slice(0, 10).map((d) => (
              <li key={d.productId}>
                <b>{d.name}</b>: product total {d.productTotal} vs warehouses {d.warehouseTotal}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">🏭 Warehouses & stock by location</h2>
          <form action={createWarehouse} className="mt-3 flex gap-2">
            <input name="name" required placeholder="Godown 2" className={inputCls} />
            <input name="city" placeholder="City" className={inputCls} />
            <SubmitButton pendingText="Adding…"
              className="shrink-0 rounded-xl bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-amber-700">
              Add
            </SubmitButton>
          </form>
          <form action={setWarehouseStock} className="mt-4 grid gap-3 sm:grid-cols-4">
            <Field label="Warehouse">
              <select name="warehouse_id" required className={inputCls} defaultValue="">
                <option value="" disabled>Choose</option>
                {(warehouses ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
            </Field>
            <Field label="Product">
              <select name="product_id" required className={inputCls} defaultValue="">
                <option value="" disabled>Choose</option>
                {(products ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
            <Field label="Quantity there">
              <input name="quantity" type="number" min="0" required className={inputCls} />
            </Field>
            <div className="flex items-end">
              <SubmitButton pendingText="Saving…"
                className="w-full rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white">
                Set stock
              </SubmitButton>
            </div>
          </form>
          {(stock ?? []).length > 0 && (
            <ul className="mt-4 space-y-1.5 text-sm">
              {(stock ?? []).slice(0, 15).map((row, i) => (
                <li key={i} className="flex justify-between rounded-lg bg-amber-50 px-3 py-2">
                  <span>{productName.get(row.product_id) ?? "Item"} <span className="text-slate-400">@ {warehouseName.get(row.warehouse_id) ?? "—"}</span></span>
                  <b>{row.quantity}</b>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">📦 Purchase receives</h2>
          <p className="mt-1 text-sm text-slate-500">
            Goods actually received — stock goes up, PO marked received.
          </p>
          <form action={receivePurchase} className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label="Product">
              <select name="product_id" className={inputCls} defaultValue="">
                <option value="">(type name below)</option>
                {(products ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
            <Field label="Quantity">
              <input name="quantity" type="number" min="1" required className={inputCls} />
            </Field>
            <Field label="Item name (if not in catalogue)">
              <input name="product_name" placeholder="e.g. Cotton yarn 40s"
                maxLength={120} className={inputCls} />
            </Field>
            <p className="text-xs text-slate-400 sm:self-end sm:pb-2.5">
              Picking a catalogue item updates its stock; a typed name only
              records the receipt.
            </p>
            <Field label="Against PO">
              <select name="purchase_order_id" className={inputCls} defaultValue="">
                <option value="">No PO</option>
                {(pos ?? []).map((po) => (
                  <option key={po.id} value={po.id}>{po.supplier_name} ({po.status})</option>
                ))}
              </select>
            </Field>
            <Field label="Unit cost (₹, for valuation/COGS)">
              <input name="unit_cost_rupees" type="number" min="0" step="0.01" placeholder="weighted-average cost" className={inputCls} />
            </Field>
            <Field label="Into warehouse">
              <select name="warehouse_id" className={inputCls} defaultValue="">
                <option value="">Main stock</option>
                {(warehouses ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
            </Field>
            <div className="sm:col-span-2">
              <SubmitButton pendingText="Receiving…"
                className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">
                Receive goods
              </SubmitButton>
            </div>
          </form>
          {(receives ?? []).length > 0 && (
            <ul className="mt-4 space-y-1.5 text-sm">
              {(receives ?? []).map((r) => (
                <li key={r.id} className="flex justify-between rounded-lg bg-emerald-50 px-3 py-2">
                  <span>{r.quantity} × {r.product_name}</span>
                  <span className="text-xs text-slate-500">{r.received_on}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {(salesOrders ?? []).length > 0 && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">🧺 Picklist — open sales orders</h2>
          <ul className="mt-3 grid gap-2 sm:grid-cols-2">
            {(salesOrders ?? []).filter((o) => o.status !== "delivered").slice(0, 10).map((o) => (
              <li key={o.id} className="flex items-center justify-between rounded-xl bg-indigo-50 px-4 py-2.5 text-sm">
                <span className="font-semibold">{o.customer_name}</span>
                <Badge tone="indigo">{o.status}</Badge>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
