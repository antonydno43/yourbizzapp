import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { PosDepth } from "@/components/depth3/pos-depth";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, Field, inputCls } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { createPosSale } from "../batch5-actions";
import { inr } from "@/lib/utils";

export default async function PosPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; error?: string; order?: string }>;
}) {
  const params = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const today = new Date().toISOString().slice(0, 10);
  const { data: sales } = await supabase.from("pos_sales")
    .select("*").eq("org_id", org.orgId)
    .order("created_at", { ascending: false }).limit(50)
    .then((r) => r, () => ({ data: null }));
  const todays = (sales ?? []).filter((s) => s.created_at.startsWith(today));
  const dayTotal = todays.reduce((sum, s) => sum + s.total_paise, 0);
  const byMode = new Map<string, number>();
  for (const s of todays) byMode.set(s.payment_mode, (byMode.get(s.payment_mode) ?? 0) + s.total_paise);
  const khata = (sales ?? []).filter((s) => s.payment_mode === "khata")
    .reduce((sum, s) => sum + s.total_paise, 0);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="POS billing"
        sub="Fast counter billing for retail — cash, UPI, card or khata (credit). Day-end tally below." />
      <PosDepth orgId={org.orgId} selectedOrderId={params.order} />
      {params.done && (
        <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">{params.done}</p>
      )}
      <div className="grid gap-4 sm:grid-cols-3">
        <Card className="p-5">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Today&apos;s sales</p>
          <p className="mt-2 text-2xl font-extrabold text-slate-900">{inr(dayTotal)}</p>
          <p className="text-xs text-slate-500">{todays.length} bill(s)</p>
        </Card>
        <Card className="p-5">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">By payment mode</p>
          <p className="mt-2 text-sm text-slate-600">
            {[...byMode.entries()].map(([m, v]) => `${m}: ${inr(v)}`).join(" · ") || "No sales yet"}
          </p>
        </Card>
        <Card className="p-5">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Khata outstanding</p>
          <p className="mt-2 text-2xl font-extrabold text-amber-600">{inr(khata)}</p>
        </Card>
      </div>
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">New bill</h2>
        <form action={createPosSale} className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field label="Item"><input name="item_name" required placeholder="Rice 5kg" className={inputCls} /></Field>
          <Field label="Qty"><input name="qty" type="number" min={1} defaultValue={1} className={inputCls} /></Field>
          <Field label="Price each (₹)"><input name="price_rupees" type="number" min={1} step="0.01" required className={inputCls} /></Field>
          <Field label="Payment">
            <select name="payment_mode" className={inputCls} defaultValue="upi">
              <option value="cash">Cash</option><option value="upi">UPI</option>
              <option value="card">Card</option><option value="khata">Khata (credit)</option>
            </select>
          </Field>
          <Field label="Customer (optional)"><input name="customer_name" className={inputCls} /></Field>
          <div className="flex items-end">
            <SubmitButton pendingText="Billing…"
              className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">
              Bill it
            </SubmitButton>
          </div>
        </form>
      </Card>
      <Card className="divide-y divide-slate-100">
        {(sales ?? []).map((s) => (
          <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 text-sm">
            <span className="text-slate-700">
              {s.customer_name ?? "Walk-in"} ·{" "}
              {(s.items_json as { name: string; qty: number }[]).map((i) => `${i.name} ×${i.qty}`).join(", ")}
            </span>
            <span className="flex items-center gap-2">
              <Badge tone={s.payment_mode === "khata" ? "amber" : "green"}>{s.payment_mode}</Badge>
              <b>{inr(s.total_paise)}</b>
            </span>
          </div>
        ))}
        {(sales ?? []).length === 0 && (
          <p className="px-5 py-8 text-center text-sm text-slate-500">
            No POS sales yet — apply the latest migration, then bill your first item.
          </p>
        )}
      </Card>
    </div>
  );
}
