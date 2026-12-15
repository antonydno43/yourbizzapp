import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, Field, Stat, inputCls } from "@/components/ui";
import { inr } from "@/lib/utils";
import { adjustStock, createInventoryItem } from "../suite-actions";
import { createPurchaseOrder, receivePurchaseOrder } from "../phase-actions";
import { SubmitButton } from "@/components/submit-button";
import { createLowStockPO } from "../batch-actions";

export default async function InventoryPage({ searchParams }: { searchParams: Promise<{ done?: string }> }) {
  const params = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const { data: products } = await supabase
    .from("products")
    .select("*")
    .eq("org_id", org.orgId)
    .order("name")
    .limit(200);
  const { data: purchaseOrders } = await supabase
    .from("purchase_orders").select("*").eq("org_id", org.orgId)
    .order("created_at", { ascending: false }).limit(20);
  const list = products ?? [];
  const lowStock = list.filter((p) => (p.stock_quantity ?? 0) <= (p.reorder_level ?? 5));
  const stockValue = list.reduce((s, p) => s + p.price_paise * (p.stock_quantity ?? 0), 0);
  const manager = canManage(org.role);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title="Inventory" sub="Products and stock levels, shared with Quotes and Books." />
      {params.done && <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">{params.done}</p>}
      <form action={createLowStockPO}>
        <SubmitButton pendingText="Creating…" className="rounded-xl bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-amber-700">
          Create purchase order for low-stock items
        </SubmitButton>
      </form>

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Stat label="Items" value={String(list.length)} icon="products" tone="indigo" sub="In your catalogue" />
        <Stat label="Stock value" value={inr(stockValue)} icon="billing" tone="emerald" sub="At selling price" />
        <Stat label="Low stock" value={String(lowStock.length)} icon="alert" tone="amber" sub="At or below reorder level" />
      </section>

      {manager && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Add item</h2>
          <form action={createInventoryItem} className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Name"><input name="name" required placeholder="Cotton T-shirt — M" maxLength={120} className={inputCls} /></Field>
            <Field label="SKU"><input name="sku" placeholder="TS-M-BLK" maxLength={60} className={inputCls} /></Field>
            <Field label="Selling price (₹)"><input name="price_rupees" type="number" min={0} step="0.01" placeholder="499" className={inputCls} /></Field>
            <Field label="Opening stock"><input name="stock_quantity" type="number" min={0} defaultValue={0} className={inputCls} /></Field>
            <Field label="Reorder level"><input name="reorder_level" type="number" min={0} defaultValue={5} className={inputCls} /></Field>
            <Field label="Unit"><input name="unit" defaultValue="pcs" maxLength={20} className={inputCls} /></Field>
            <div className="sm:col-span-2 lg:col-span-3">
              <button className="w-full rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 sm:w-auto">
                Add item
              </button>
            </div>
          </form>
        </Card>
      )}

      <Card className="overflow-hidden">
        <h2 className="border-b border-slate-100 px-5 py-4 font-semibold text-slate-900">Stock</h2>
        {list.length === 0 ? (
          <EmptyState icon="products" title="No inventory yet" sub="Add items to track stock and get low-stock warnings before you run out." />
        ) : (
          <div className="divide-y divide-slate-100">
            {list.map((p) => {
              const low = (p.stock_quantity ?? 0) <= (p.reorder_level ?? 5);
              return (
                <div key={p.id} className="flex flex-wrap items-center gap-3 px-5 py-4">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-900">{p.name}</p>
                    <p className="truncate text-xs text-slate-500">
                      {p.sku ?? "No SKU"} · {inr(p.price_paise)} / {p.unit ?? "pcs"}
                      {` · reorder at ${p.reorder_level ?? 5}`}
                    </p>
                  </div>
                  <Badge tone={low ? "red" : "green"}>
                    {p.stock_quantity ?? 0} {p.unit ?? "pcs"}{low ? " · low" : ""}
                  </Badge>
                  {manager && (
                    <form action={adjustStock.bind(null, p.id)} className="flex items-center gap-2">
                      <input
                        name="delta"
                        type="number"
                        required
                        placeholder="+10 / -2"
                        aria-label={`Adjust stock for ${p.name}`}
                        className="w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm outline-none focus:border-indigo-500"
                      />
                      <button className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                        Adjust
                      </button>
                    </form>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Purchase orders</h2>
        <p className="mt-1 text-xs text-slate-500">Order from suppliers; receiving adds stock automatically.</p>
        {(purchaseOrders ?? []).length > 0 && (
          <ul className="mt-3 space-y-2 text-sm">
            {(purchaseOrders ?? []).map((po) => (
              <li key={po.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-4 py-2.5">
                <span>
                  <b>{po.supplier_name}</b> · {inr(po.total_paise)} ·{" "}
                  {((po.items ?? []) as { name: string; qty: number }[]).map((i) => `${i.name} × ${i.qty}`).join(", ")}
                </span>
                <span className="flex items-center gap-2">
                  <Badge tone={po.status === "received" ? "green" : "amber"}>{po.status}</Badge>
                  {po.status === "ordered" && manager && (
                    <form action={receivePurchaseOrder.bind(null, po.id)}>
                      <button className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">
                        Receive stock
                      </button>
                    </form>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
        {manager && (
          <form action={createPurchaseOrder} className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Field label="Supplier"><input name="supplier_name" required className={inputCls} /></Field>
            <Field label="Item"><input name="item_name" required className={inputCls} /></Field>
            <Field label="Qty"><input name="qty" type="number" min={1} defaultValue={10} className={inputCls} /></Field>
            <Field label="Unit price (₹)"><input name="unit_price_rupees" type="number" min={0} step="0.01" className={inputCls} /></Field>
            <div className="flex items-end">
              <SubmitButton pendingText="Ordering…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                Create PO
              </SubmitButton>
            </div>
          </form>
        )}
      </Card>
    </div>
  );
}