import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Btn, EmptyState, Field, inputCls } from "@/components/ui";
import { inr } from "@/lib/utils";
import { createProduct } from "../actions";

export default async function ProductsPage() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const { data: products } = await supabase
    .from("products")
    .select("*")
    .eq("org_id", org.orgId)
    .order("name");

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title="Products" sub="Your price book — used in quotes." />
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">New product</h2>
        <form action={createProduct} className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="Name"><input name="name" required placeholder="Pro Plan — Annual" className={inputCls} /></Field>
          <Field label="SKU"><input name="sku" placeholder="PRO-ANNUAL" className={inputCls} /></Field>
          <Field label="Price (₹)"><input name="price_rupees" type="number" min={0} placeholder="49999" className={inputCls} /></Field>
          <Field label="Description"><input name="description" placeholder="What does it include?" className={inputCls} /></Field>
          <div className="sm:col-span-2">
            <button className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Add product</button>
          </div>
        </form>
      </Card>
      {(products ?? []).length === 0 ? (
        <Card><EmptyState icon="products" title="No products yet" sub="Add products to build quotes in one click." /></Card>
      ) : (
        <Card className="divide-y divide-slate-100">
          {(products ?? []).map((p) => (
            <div key={p.id} className="flex items-center justify-between gap-4 px-5 py-4">
              <div>
                <p className="text-sm font-medium text-slate-900">{p.name}</p>
                <p className="text-xs text-slate-500">{p.sku ?? "No SKU"} · {p.description ?? ""}</p>
              </div>
              <span className="text-sm font-bold text-slate-900">{inr(p.price_paise)}</span>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}
