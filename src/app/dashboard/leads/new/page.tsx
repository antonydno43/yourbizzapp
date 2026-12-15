import { redirect } from "next/navigation";
import { getOrgContext } from "@/lib/org";
import { createLead } from "../../actions";
import { PageHeader, Card, Field, inputCls } from "@/components/ui";

export default async function NewLeadPage() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader title="New lead" sub="Scores are computed automatically from source, completeness and engagement." />
      <Card className="p-6">
        <form action={createLead} className="space-y-5">
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="First name">
              <input name="first_name" required placeholder="Aarav" className={inputCls} />
            </Field>
            <Field label="Last name">
              <input name="last_name" required placeholder="Sharma" className={inputCls} />
            </Field>
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Email">
              <input name="email" type="email" placeholder="aarav@company.com" className={inputCls} />
            </Field>
            <Field label="Phone">
              <input name="phone" placeholder="9876543210" className={inputCls} />
            </Field>
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Company">
              <input name="company" placeholder="Acme Corp" className={inputCls} />
            </Field>
            <Field label="Source">
              <select name="source" className={inputCls} defaultValue="website">
                <option value="website">Website</option>
                <option value="referral">Referral</option>
                <option value="social">Social</option>
                <option value="advertisement">Advertisement</option>
                <option value="event">Event</option>
                <option value="cold_call">Cold call</option>
                <option value="other">Other</option>
              </select>
            </Field>
          </div>
          <button className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-sm shadow-indigo-600/30 transition hover:bg-indigo-700">
            Create lead
          </button>
        </form>
      </Card>
    </div>
  );
}
