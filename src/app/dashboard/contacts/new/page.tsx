import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { createContact } from "../../actions";
import { PageHeader, Card, Field, inputCls } from "@/components/ui";

export default async function NewContactPage() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const { data: accounts } = await supabase
    .from("accounts")
    .select("id, name")
    .eq("org_id", org.orgId)
    .order("name");
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader title="New contact" />
      <Card className="p-6">
        <form action={createContact} className="space-y-5">
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="First name"><input name="first_name" required placeholder="Aarav" className={inputCls} /></Field>
            <Field label="Last name"><input name="last_name" required placeholder="Sharma" className={inputCls} /></Field>
            <Field label="Email"><input name="email" type="email" placeholder="aarav@company.com" className={inputCls} /></Field>
            <Field label="Phone"><input name="phone" placeholder="9876543210" className={inputCls} /></Field>
            <Field label="Job title"><input name="title" placeholder="Head of Sales" className={inputCls} /></Field>
            <Field label="Account">
              <select name="account_id" className={inputCls} defaultValue="">
                <option value="">No account</option>
                {(accounts ?? []).map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
            </Field>
          </div>
          <button className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white hover:bg-indigo-700">Create contact</button>
        </form>
      </Card>
    </div>
  );
}
