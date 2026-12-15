import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, Field, Stat, inputCls } from "@/components/ui";
import { inr } from "@/lib/utils";
import { adjustStock, createInventoryItem } from "../suite-actions";

export default async function InventoryPage() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const { data: products } = await supabase
    .from("products")
    .select("*")
    .eq("org_id", org.orgId)
    .order("name")
    .limit(200);
  const list = products ?? [];
  const lowStock = list.filter((p) => (p.stock_quantity ?? 0) <= (p.reorder_level ?? 5));
  const stockValue = list.reduce((s, p) => s + p.price_paise * (p.stock_quantity ?? 0), 0);
  const manager = canManage(org.role);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title="Inventory" sub="Products and stock levels, shared with Quotes and Books." />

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
    </div>
  );
}
