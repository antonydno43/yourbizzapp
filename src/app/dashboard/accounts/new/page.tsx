import { redirect } from "next/navigation";
import { getOrgContext } from "@/lib/org";
import { createAccount } from "../../actions";
import { PageHeader, Card, Field, inputCls } from "@/components/ui";

export default async function NewAccountPage() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader title="New account" />
      <Card className="p-6">
        <form action={createAccount} className="space-y-5">
          <Field label="Company name"><input name="name" required placeholder="Acme Corp" className={inputCls} /></Field>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Type">
              <select name="type" className={inputCls} defaultValue="prospect">
                <option value="prospect">Prospect</option>
                <option value="customer">Customer</option>
                <option value="partner">Partner</option>
                <option value="vendor">Vendor</option>
              </select>
            </Field>
            <Field label="Industry"><input name="industry" placeholder="SaaS" className={inputCls} /></Field>
            <Field label="Website"><input name="website" placeholder="https://acme.com" className={inputCls} /></Field>
            <Field label="Phone"><input name="phone" placeholder="9876543210" className={inputCls} /></Field>
            <Field label="City"><input name="billing_city" placeholder="Mumbai" className={inputCls} /></Field>
            <Field label="Country"><input name="billing_country" placeholder="India" className={inputCls} /></Field>
          </div>
          <button className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white hover:bg-indigo-700">Create account</button>
        </form>
      </Card>
    </div>
  );
}
