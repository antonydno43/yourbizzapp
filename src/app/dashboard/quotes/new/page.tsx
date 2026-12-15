import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader } from "@/components/ui";
import { QuoteForm } from "./form";

export default async function NewQuotePage() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const [{ data: deals }, { data: accounts }, { data: contacts }, { data: products }] = await Promise.all([
    supabase.from("deals").select("id, title").eq("org_id", org.orgId).order("title"),
    supabase.from("accounts").select("id, name").eq("org_id", org.orgId).order("name"),
    supabase.from("contacts").select("id, first_name, last_name").eq("org_id", org.orgId).order("first_name"),
    supabase.from("products").select("id, name, price_paise").eq("org_id", org.orgId).eq("active", true).order("name"),
  ]);
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title="New quote" sub="Pick products or add custom lines — totals compute live." />
      <QuoteForm
        deals={deals ?? []}
        accounts={accounts ?? []}
        contacts={contacts ?? []}
        products={products ?? []}
      />
    </div>
  );
}
