import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { InventoryDepth } from "@/components/depth2/inventory-depth";
import { getOrgContext, canManage } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, Field, Stat, inputCls, DoneErrorBanner } from "@/components/ui";
import { fmtDate, fmtDateTime, inr } from "@/lib/utils";
import { adjustStock, createInventoryItem } from "../suite-actions";
import { updateProduct } from "../actions";
import { createPurchaseOrder, receivePurchaseOrder } from "../phase-actions";
import { SubmitButton } from "@/components/submit-button";
import { createLowStockPO } from "../batch-actions";
import { adjustStockWithReason, createSupplier, emailSupplierPO, invoiceSalesOrder } from "../batch2-actions";
import { updateProductMeta, createBundle } from "../batch3-actions";
import { addSerialUnit } from "../batch4-actions";
import { transferStock } from "../depth2-actions";
import { JustCreatedBadge } from "@/components/urbis";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { stockState, sortBy } from "@/lib/list-enhance";
import { EmbeddedOnPages } from "@/components/embedded-on-pages";
import { EMBED_SOURCES } from "@/lib/cross-app-embeds";
import { stockValuation } from "@/lib/finance-ops";

export default async function InventoryPage({ searchParams }: { searchParams: Promise<{ done?: string; q?: string; error?: string; highlight?: string; created?: string; updated?: string; stock?: string; sort?: string }> }) {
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
  const [{ data: suppliers }, { data: adjustments }, { data: salesOrders }] =
    await Promise.all([
      supabase.from("suppliers").select("*").eq("org_id", org.orgId).order("name")
        .then((r) => r, () => ({ data: null })),
      supabase.from("stock_adjustments")
        .select("id, delta, reason, created_at, products(name)")
        .eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(15)
        .then((r) => r, () => ({ data: null })),
      supabase.from("sales_orders").select("*").eq("org_id", org.orgId)
        .order("created_at", { ascending: false }).limit(15)
        .then((r) => r, () => ({ data: null })),
    ]);
  const [{ data: serialUnits }, { data: transfers }, { data: bundleItems }, { data: warehouses }] =
    await Promise.all([
      supabase.from("serial_units")
        .select("id, serial_no, warranty_until, status, products(name)")
        .eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(30)
        .then((r) => r, () => ({ data: null })),
      supabase.from("stock_transfers")
        .select("id, from_location, to_location, qty, created_at, products(name)")
        .eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(30)
        .then((r) => r, () => ({ data: null })),
      supabase.from("bundle_items")
        .select("id, qty, bundle:products!bundle_id(name), component:products!component_id(name)")
        .eq("org_id", org.orgId).limit(50)
        .then((r) => r, () => ({ data: null })),
      supabase.from("warehouses").select("id, name")
        .eq("org_id", org.orgId).order("name")
        .then((r) => r, () => ({ data: null })),
    ]);
  const allProducts = products ?? [];
  const q = (params.q ?? "").trim().toLowerCase();
  const searched = q
    ? allProducts.filter((p) =>
        p.name.toLowerCase().includes(q) ||
        (p.sku ?? "").toLowerCase().includes(q) ||
        ((p as { barcode?: string | null }).barcode ?? "").toLowerCase().includes(q))
    : allProducts;
  const list = sortBy(
    searched.filter((p) => !params.stock || stockState(p.stock_quantity, p.reorder_level) === params.stock),
    (p) => (params.sort === "qty" ? (p.stock_quantity ?? 0)
      : params.sort === "value" ? p.price_paise * (p.stock_quantity ?? 0) : p.name),
    "asc",
  );
  // Headline stats describe the whole catalogue, not the filtered view.
  const lowStock = allProducts.filter((p) => stockState(p.stock_quantity, p.reorder_level) !== "ok");
  const outOfStock = allProducts.filter((p) => stockState(p.stock_quantity, p.reorder_level) === "out");
  const stockValue = allProducts.reduce((s, p) => s + p.price_paise * (p.stock_quantity ?? 0), 0);
  const valuation = stockValuation(allProducts as Parameters<typeof stockValuation>[0]);
  const manager = canManage(org.role);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title="Inventory" sub="Products and stock levels, shared with Quotes and Books." />
      <DoneErrorBanner done={params.done} error={params.error} />
      <EmbeddedOnPages supabase={supabase} orgId={org.orgId} orgSlug={org.orgSlug}
        blockTypes={EMBED_SOURCES.inventory.blockTypes}
        note="Menu, order and product sections on these pages read these Inventory records live — edit a price or stock here and the page shows it. No copy lives on the page." />
      <InventoryDepth orgId={org.orgId} />
      <ListToolbar action="/dashboard/inventory" q={params.q} placeholder="Search name, SKU or barcode…"
        filters={[{ name: "stock", label: "Stock", value: params.stock, options: [
          { value: "out", label: `out of stock (${outOfStock.length})` },
          { value: "low", label: `low (${lowStock.length - outOfStock.length})` },
          { value: "ok", label: `in stock (${allProducts.length - lowStock.length})` },
        ] }]}
        sort={{ value: params.sort, options: [{ value: "", label: "name A–Z" }, { value: "qty", label: "quantity, low first" }, { value: "value", label: "stock value, low first" }] }}
        resultCount={list.length} totalCount={allProducts.length} noun="items" />
      <form action={createLowStockPO}>
        <SubmitButton pendingText="Creating…" className="rounded-xl bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-amber-700">
          Create purchase order for low-stock items
        </SubmitButton>
      </form>

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Stat label="Items" value={String(allProducts.length)} icon="products" tone="indigo" sub="In your catalogue" />
        <Stat label="Stock value (at cost)" value={inr(valuation.atCostPaise)} icon="billing" tone="emerald" sub={`Selling value ${inr(valuation.atSellingPaise)}${valuation.missingCostCount ? ` · ${valuation.missingCostCount} item(s) missing cost price` : ""}`} />
        <Stat label="Low / out of stock" value={String(lowStock.length)} icon="alert" tone="amber" sub={`${outOfStock.length} out of stock · at or below reorder level`} />
      </section>

      {manager && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Add item</h2>
          <form action={createInventoryItem} className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Name"><input name="name" required placeholder="Cotton T-shirt — M" maxLength={120} className={inputCls} /></Field>
            <Field label="SKU"><input name="sku" placeholder="TS-M-BLK" maxLength={60} className={inputCls} /></Field>
            <Field label="Selling price (₹)"><input name="price_rupees" type="number" min={0} step="0.01" placeholder="499" className={inputCls} /></Field>
            <Field label="Cost price (₹)"><input name="cost_rupees" type="number" min={0} step="0.01" placeholder="320" className={inputCls} /></Field>
            <Field label="GST % (POS/Books)"><input name="gst_percent" type="number" min={0} max={100} step="0.01" placeholder="18" className={inputCls} /></Field>
            <Field label="HSN code"><input name="hsn_code" maxLength={12} placeholder="6109" className={inputCls} /></Field>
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
        {allProducts.length === 0 ? (
          <EmptyState icon="products" title="No inventory yet" sub="Add items to track stock and get low-stock warnings before you run out." />
        ) : list.length === 0 ? (
          <NoResults noun="items" clearHref="/dashboard/inventory" />
        ) : (
          <div className="divide-y divide-slate-100">
            {list.map((p) => {
              const low = (p.stock_quantity ?? 0) <= (p.reorder_level ?? 5);
              return (
                <div key={p.id} data-urbis-highlight={p.id} className={`flex flex-wrap items-center gap-3 px-5 py-4 ${params.highlight === p.id ? "bg-[#eef6ee] ring-2 ring-inset ring-[#176b3a]" : ""}`}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-900">{p.name}</p>
                    <p className="truncate text-xs text-slate-500">
                      {p.sku ?? "No SKU"} · {inr(p.price_paise)} / {p.unit ?? "pcs"}
                      {(p as { cost_price_paise?: number }).cost_price_paise ? ` · cost ${inr((p as { cost_price_paise?: number }).cost_price_paise!)}` : " · no cost price"}
                      {(p as { gst_rate?: number | null }).gst_rate != null ? ` · GST ${(p as { gst_rate?: number }).gst_rate}%` : ""}
                      {` · reorder at ${p.reorder_level ?? 5}`}
                    </p>
                  </div>
                  {params.highlight === p.id && <JustCreatedBadge updated={params.updated === "1"} />}
                  <Badge tone={stockState(p.stock_quantity, p.reorder_level) === "ok" ? "green" : "red"}>
                    {p.stock_quantity ?? 0} {p.unit ?? "pcs"}
                    {stockState(p.stock_quantity, p.reorder_level) === "out" ? " · out of stock" : low ? " · low" : ""}
                  </Badge>
                  {manager && (
                    <details className="w-full sm:w-auto">
                      <summary className="cursor-pointer rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-center text-xs font-semibold text-slate-700 hover:bg-slate-50">Edit</summary>
                      <form action={updateProduct.bind(null, p.id)} className="mt-2 grid gap-2 sm:grid-cols-2">
                        <input name="name" required defaultValue={p.name} aria-label="Product name" className={inputCls} />
                        <input name="sku" defaultValue={p.sku ?? ""} placeholder="SKU" aria-label="SKU" className={inputCls} />
                        <input name="price_rupees" type="number" min={0} step="0.01" required defaultValue={p.price_paise / 100} aria-label="Price (₹)" className={inputCls} />
                        <input name="description" defaultValue={p.description ?? ""} placeholder="Description" aria-label="Description" className={inputCls} />
                        <input name="cost_rupees" type="number" min={0} step="0.01" defaultValue={((p as { cost_price_paise?: number }).cost_price_paise ?? 0) / 100} placeholder="Cost ₹" aria-label="Cost price (₹)" className={inputCls} />
                        <input name="gst_percent" type="number" min={0} max={100} step="0.01" defaultValue={(p as { gst_rate?: number | null }).gst_rate ?? ""} placeholder="GST %" aria-label="GST percent" className={inputCls} />
                        <input name="hsn_code" maxLength={12} defaultValue={(p as { hsn_code?: string | null }).hsn_code ?? ""} placeholder="HSN" aria-label="HSN code" className={inputCls} />
                        <button className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 sm:col-span-2">Save product</button>
                      </form>
                    </details>
                  )}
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

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Stock adjustment</h2>
          <form action={adjustStockWithReason} className="mt-4 grid gap-3 sm:grid-cols-3">
            <Field label="Item">
              <select name="product_id" className={inputCls}>
                {allProducts.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.stock_quantity})</option>)}
              </select>
            </Field>
            <Field label="Change (+/-)"><input name="delta" type="number" required placeholder="-2" className={inputCls} /></Field>
            <Field label="Reason">
              <select name="reason" className={inputCls} defaultValue="audit">
                <option value="damage">Damage</option>
                <option value="audit">Audit count</option>
                <option value="return">Customer return</option>
                <option value="correction">Correction</option>
              </select>
            </Field>
            <div className="sm:col-span-3">
              <SubmitButton pendingText="Adjusting…" className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">
                Adjust stock
              </SubmitButton>
            </div>
          </form>
          {(adjustments ?? []).length > 0 && (
            <ul className="mt-4 divide-y divide-slate-100 text-sm">
              {(adjustments ?? []).map((a) => (
                <li key={a.id} className="flex justify-between py-2">
                  <span className="text-slate-700">
                    {(a.products as unknown as { name: string } | null)?.name ?? "Item"} · {a.reason}
                  </span>
                  <b className={a.delta >= 0 ? "text-emerald-600" : "text-red-600"}>
                    {a.delta >= 0 ? "+" : ""}{a.delta}
                  </b>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Suppliers</h2>
          {(suppliers ?? []).length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">No suppliers yet — add your regular vendors.</p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-100 text-sm">
              {(suppliers ?? []).map((sup) => (
                <li key={sup.id} data-urbis-highlight={sup.id} className={`flex flex-wrap items-center justify-between gap-2 rounded-xl px-2 py-2 ${params.highlight === sup.id ? "bg-[#eef6ee] ring-2 ring-inset ring-[#176b3a]" : ""}`}>
                  <span className="flex items-center gap-2 font-medium text-slate-800">{sup.name}{params.highlight === sup.id && <JustCreatedBadge updated={params.updated === "1"} />}</span>
                  <span className="text-slate-500">{sup.email ?? sup.phone ?? ""}</span>
                </li>
              ))}
            </ul>
          )}
          {manager && (
            <form action={createSupplier} className="mt-4 grid gap-3 sm:grid-cols-2">
              <Field label="Supplier name"><input name="name" required className={inputCls} /></Field>
              <Field label="Email"><input name="email" type="email" className={inputCls} /></Field>
              <Field label="Phone"><input name="phone" className={inputCls} /></Field>
              <Field label="GSTIN"><input name="gstin" maxLength={15} className={inputCls} /></Field>
              <div className="sm:col-span-2">
                <SubmitButton pendingText="Adding…" className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                  Add supplier
                </SubmitButton>
              </div>
            </form>
          )}
        </Card>
      </div>

      {(salesOrders ?? []).length > 0 && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Sales orders</h2>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {(salesOrders ?? []).map((o) => (
              <li key={o.id} data-urbis-highlight={o.id} className={`flex flex-wrap items-center justify-between gap-3 rounded-xl px-2 py-2.5 ${params.highlight === o.id ? "bg-[#eef6ee] ring-2 ring-inset ring-[#176b3a]" : ""}`}>
                <span className="text-slate-700">
                  <b>{o.customer_name}</b> · {inr(o.total_paise)} ·{" "}
                  <Badge tone={o.status === "invoiced" ? "green" : "indigo"}>{o.status}</Badge>
                  {params.highlight === o.id && <JustCreatedBadge updated={params.updated === "1"} />}
                </span>
                {o.status !== "invoiced" && o.status !== "cancelled" && (
                  <form action={invoiceSalesOrder.bind(null, o.id)}>
                    <button className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">
                      Create invoice
                    </button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {(purchaseOrders ?? []).length > 0 && manager && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Email purchase order to supplier</h2>
          <form action={emailSupplierPO} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Purchase order">
              <select name="po_id" className={inputCls}>
                {(purchaseOrders ?? []).map((po) => (
                  <option key={po.id} value={po.id}>
                    {po.supplier_name} · {inr(po.total_paise)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Supplier email"><input name="supplier_email" type="email" required className={inputCls} /></Field>
            <div className="sm:col-span-2">
              <SubmitButton pendingText="Sending…" className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                Email PO
              </SubmitButton>
            </div>
          </form>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Batch, expiry &amp; location</h2>
          <p className="mt-1 text-xs text-slate-500">
            Leave a field blank to keep its existing value.
          </p>
          <form action={updateProductMeta} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Item">
              <select name="product_id" className={inputCls}>
                {allProducts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
            <Field label="Batch / lot no"><input name="batch_no" className={inputCls} /></Field>
            <Field label="Expiry date"><input name="expiry_date" type="date" className={inputCls} /></Field>
            <Field label="Bin / shelf"><input name="bin_location" placeholder="Aisle 2 · Shelf B" className={inputCls} /></Field>
            <Field label="Barcode"><input name="barcode" className={inputCls} /></Field>
            <div className="flex items-end">
              <SubmitButton pendingText="Saving…" className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">
                Save details
              </SubmitButton>
            </div>
          </form>
          {(() => {
            const soon = allProducts.filter((p) => {
              const exp = (p as { expiry_date?: string | null }).expiry_date;
              return exp && new Date(exp).getTime() < Date.now() + 30 * 86400000;
            });
            const dead = allProducts.filter((p) =>
              p.stock_quantity > 0 &&
              (Date.now() - new Date(p.created_at).getTime()) > 90 * 86400000);
            return (
              <div className="mt-4 space-y-1.5 text-sm">
                {soon.length > 0 && (
                  <p className="font-semibold text-red-600">
                    {soon.length} item(s) expiring within 30 days: {soon.map((p) => p.name).join(", ")}
                  </p>
                )}
                {dead.length > 0 && (
                  <p className="text-amber-700">
                    Dead stock check: {dead.length} item(s) in stock 90+ days — consider a clearance offer.
                  </p>
                )}
                <p className="text-slate-500">
                  Stock valuation at cost: <b>{inr(valuation.atCostPaise)}</b>
                  {" "}· at selling price: <b>{inr(valuation.atSellingPaise)}</b>
                  {" "}· potential margin {inr(valuation.potentialMarginPaise)}
                  {valuation.missingCostCount > 0
                    ? ` · ${valuation.missingCostCount} item(s) have no cost price, so cost valuation/COGS understates them`
                    : ""}
                </p>
              </div>
            );
          })()}
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Bundle / kit</h2>
          <form action={createBundle} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Bundle name"><input name="name" required placeholder="Festive combo pack" className={inputCls} /></Field>
            <Field label="Bundle price (₹)"><input name="price_rupees" type="number" min={1} required className={inputCls} /></Field>
            <Field label="Component item">
              <select name="component_id" className={inputCls}>
                {allProducts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
            <Field label="Component qty"><input name="qty" type="number" min={1} defaultValue={1} className={inputCls} /></Field>
            <div className="sm:col-span-2">
              <SubmitButton pendingText="Creating…" className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                Create bundle
              </SubmitButton>
            </div>
          </form>
          <h3 className="mt-5 font-semibold text-slate-900">
            Bundle components ({(bundleItems ?? []).length})
          </h3>
          {(bundleItems ?? []).length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">No bundles created yet.</p>
          ) : (
            <ul className="mt-2 divide-y divide-slate-100 text-sm">
              {(bundleItems ?? []).map((b) => (
                <li key={b.id} className="flex flex-wrap justify-between gap-2 py-2">
                  <b className="text-slate-800">
                    {(b.bundle as unknown as { name: string } | null)?.name ?? "Bundle"}
                  </b>
                  <span className="text-slate-500">
                    {(b.component as unknown as { name: string } | null)?.name ?? "Component"}
                    {" "}× {b.qty}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <h3 className="mt-5 font-semibold text-slate-900">Stock audit count sheet</h3>
          <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-sm text-slate-600">
            {allProducts.map((p) => (
              <li key={p.id} className="flex justify-between border-b border-dashed border-slate-200 py-1.5">
                <span>{p.name}{(p as { bin_location?: string | null }).bin_location ? ` · ${(p as { bin_location?: string }).bin_location}` : ""}</span>
                <span>system {p.stock_quantity} · counted ____</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-slate-400">
            Print this page for a physical count, then record variances via Stock adjustment above.
            Delivery challans: print any sales order from Quotes; GRN: receiving a PO updates stock with history.
          </p>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Serial numbers &amp; warranty</h2>
          <form action={addSerialUnit} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Item">
              <select name="product_id" className={inputCls}>
                {allProducts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
            <Field label="Serial no"><input name="serial_no" required className={inputCls} /></Field>
            <Field label="Warranty until"><input name="warranty_until" type="date" className={inputCls} /></Field>
            <div className="flex items-end">
              <SubmitButton pendingText="Saving…" className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">
                Add unit
              </SubmitButton>
            </div>
          </form>
          <h3 className="mt-5 font-semibold text-slate-900">
            Registered units ({(serialUnits ?? []).length})
          </h3>
          {(serialUnits ?? []).length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">No serial units registered yet.</p>
          ) : (
            <ul className="mt-2 divide-y divide-slate-100 text-sm">
              {(serialUnits ?? []).map((u) => (
                <li key={u.id} className="flex flex-wrap items-center gap-2 py-2">
                  <span className="min-w-0 flex-1">
                    <b className="font-mono text-slate-800">{u.serial_no}</b>
                    <span className="text-slate-500">
                      {" "}· {(u.products as unknown as { name: string } | null)?.name ?? "Item"}
                      {u.warranty_until ? ` · warranty to ${fmtDate(u.warranty_until)}` : ""}
                    </span>
                  </span>
                  <Badge tone={u.status === "in_stock" ? "green" : u.status === "sold" ? "indigo" : "red"}>
                    {u.status.replace("_", " ")}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
          <h3 className="mt-5 font-semibold text-slate-900">ABC analysis</h3>
          {(() => {
            const sorted = [...allProducts].sort(
              (a, b) => b.stock_quantity * b.price_paise - a.stock_quantity * a.price_paise);
            const total = sorted.reduce((sum, p) => sum + p.stock_quantity * p.price_paise, 0) || 1;
            let cumulative = 0;
            return (
              <ul className="mt-2 space-y-1 text-sm text-slate-600">
                {sorted.slice(0, 8).map((p) => {
                  cumulative += p.stock_quantity * p.price_paise;
                  const share = cumulative / total;
                  const cls = share <= 0.7 ? "A" : share <= 0.9 ? "B" : "C";
                  return (
                    <li key={p.id} className="flex justify-between">
                      <span>{p.name}</span>
                      <b className={cls === "A" ? "text-emerald-600" : cls === "B" ? "text-amber-600" : "text-slate-400"}>
                        Class {cls}
                      </b>
                    </li>
                  );
                })}
              </ul>
            );
          })()}
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Stock transfer</h2>
          <p className="mt-1 text-xs text-slate-500">
            Moves quantity between warehouses — the source goes down, the
            destination goes up, total stock stays the same.
          </p>
          {(warehouses ?? []).length < 2 ? (
            <p className="mt-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800">
              Add a second warehouse (Warehouses &amp; stock by location, above)
              and set stock there before transferring between locations.
            </p>
          ) : (
            <form action={transferStock} className="mt-4 grid gap-3 sm:grid-cols-2">
              <Field label="Item">
                <select name="product_id" className={inputCls}>
                  {allProducts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </Field>
              <Field label="Qty"><input name="qty" type="number" min={1} defaultValue={1} className={inputCls} /></Field>
              <Field label="From warehouse">
                <select name="from_warehouse_id" required className={inputCls} defaultValue="">
                  <option value="" disabled>Choose</option>
                  {(warehouses ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                </select>
              </Field>
              <Field label="To warehouse">
                <select name="to_warehouse_id" required className={inputCls} defaultValue="">
                  <option value="" disabled>Choose</option>
                  {(warehouses ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                </select>
              </Field>
              <div className="sm:col-span-2">
                <SubmitButton pendingText="Moving…" className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                  Move stock
                </SubmitButton>
              </div>
            </form>
          )}
          <h3 className="mt-5 font-semibold text-slate-900">
            Recent transfers ({(transfers ?? []).length})
          </h3>
          {(transfers ?? []).length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">No stock transfers yet.</p>
          ) : (
            <ul className="mt-2 divide-y divide-slate-100 text-sm">
              {(transfers ?? []).map((t) => (
                <li key={t.id} className="py-2">
                  <b className="text-slate-800">
                    {t.qty} × {(t.products as unknown as { name: string } | null)?.name ?? "Item"}
                  </b>
                  <span className="block text-xs text-slate-400">
                    {t.from_location ?? "—"} → {t.to_location ?? "—"} · {fmtDateTime(t.created_at)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-slate-400">
            Barcode labels: print this page — SKU/barcode shown per item above.
            Damaged stock: use Stock adjustment with reason “damaged”.
          </p>
        </Card>
      </div>
    </div>
  );
}