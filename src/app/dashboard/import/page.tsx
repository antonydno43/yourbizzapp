import { redirect } from "next/navigation";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card } from "@/components/ui";
import { ImportForm } from "./import-form";

const EXPORTS = [
  { entity: "leads", label: "Leads" },
  { entity: "contacts", label: "Contacts" },
  { entity: "accounts", label: "Accounts" },
  { entity: "products", label: "Products" },
  { entity: "invoices", label: "Invoices" },
];

export default async function ImportPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; done?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const params = await searchParams;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader
        title="Import & export"
        sub="Bring your data from Excel, Zoho or Tally in minutes — and take it out anytime. Your data is yours."
      />
      {params.error && (
        <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{params.error}</p>
      )}
      {params.done && (
        <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{params.done}</p>
      )}
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Import CSV</h2>
        <p className="mb-4 mt-1 text-sm text-slate-500">
          Columns are matched by header name, so most exports work as-is.
        </p>
        <ImportForm />
      </Card>
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Export CSV</h2>
        <p className="mt-1 text-sm text-slate-500">
          Download this workspace&apos;s data — no lock-in, ever.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          {EXPORTS.map((e) => (
            <a
              key={e.entity}
              href={`/api/export?entity=${e.entity}`}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              ↓ {e.label}
            </a>
          ))}
        </div>
      </Card>
    </div>
  );
}
