import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { createDeal } from "../../actions";
import { PageHeader, Card, Field, inputCls } from "@/components/ui";

export default async function NewDealPage() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const [{ data: stages }, { data: accounts }, { data: contacts }] = await Promise.all([
    supabase.from("deal_stages").select("name").eq("org_id", org.orgId).order("position"),
    supabase.from("accounts").select("id, name").eq("org_id", org.orgId).order("name"),
    supabase.from("contacts").select("id, first_name, last_name").eq("org_id", org.orgId).order("first_name"),
  ]);
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader title="New deal" sub="Probability is set from the stage default automatically." />
      <Card className="p-6">
        <form action={createDeal} className="space-y-5">
          <Field label="Deal title"><input name="title" required placeholder="Acme Corp — Annual plan" className={inputCls} /></Field>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Account">
              <select name="account_id" className={inputCls} defaultValue="">
                <option value="">No account</option>
                {(accounts ?? []).map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Contact">
              <select name="contact_id" className={inputCls} defaultValue="">
                <option value="">No contact</option>
                {(contacts ?? []).map((c) => (
                  <option key={c.id} value={c.id}>{c.first_name} {c.last_name}</option>
                ))}
              </select>
            </Field>
            <Field label="Stage">
              <select name="stage" className={inputCls} defaultValue={(stages ?? [])[0]?.name ?? "Qualification"}>
                {(stages ?? []).map((s) => (
                  <option key={s.name} value={s.name}>{s.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Value (₹)">
              <input name="amount_rupees" type="number" min={0} placeholder="250000" className={inputCls} />
            </Field>
            <Field label="Expected close date">
              <input name="expected_close_date" type="date" className={inputCls} />
            </Field>
          </div>
          <button className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white hover:bg-indigo-700">Create deal</button>
        </form>
      </Card>
    </div>
  );
}
