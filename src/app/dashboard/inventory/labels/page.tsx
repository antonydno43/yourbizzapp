import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader } from "@/components/ui";
import { inr } from "@/lib/utils";

/** Printable barcode/SKU labels (CSS bars from SKU). */
export default async function LabelsPage() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const { data: products } = await supabase.from("products")
    .select("id, name, sku, price_paise").eq("org_id", org.orgId)
    .eq("active", true).order("name").limit(200);
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title="Barcode labels" sub="Print this page (Ctrl/Cmd+P) and stick labels on shelves."
        action={<Link href="/dashboard/inventory"
          className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700">
          ← Inventory</Link>} />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {(products ?? []).map((p) => {
          const code = p.sku || p.id.slice(0, 8).toUpperCase();
          const bars = [...code].flatMap((ch) => {
            const n = ch.charCodeAt(0);
            return [n % 3 + 1, n % 2 + 1, n % 4 + 1];
          });
          return (
            <div key={p.id} className="rounded-xl border border-dashed border-slate-300 bg-white p-4 text-center">
              <p className="truncate text-sm font-bold text-slate-900">{p.name}</p>
              <div aria-hidden className="mx-auto mt-2 flex h-10 items-stretch justify-center gap-[2px]">
                {bars.map((w, i) => (
                  <span key={i} className="bg-slate-900" style={{ width: `${w}px` }} />
                ))}
              </div>
              <p className="mt-1 font-mono text-xs tracking-widest text-slate-600">{code}</p>
              <p className="text-sm font-extrabold text-indigo-700">{inr(p.price_paise)}</p>
            </div>
          );
        })}
      </div>
      {(products ?? []).length === 0 && (
        <p className="text-sm text-slate-400">Add products first — labels appear here.</p>
      )}
    </div>
  );
}
