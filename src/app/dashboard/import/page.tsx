import { redirect } from "next/navigation";
import { getOrgContext } from "@/lib/org";
import { createClient } from "@/lib/supabase/server";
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
  const supabase = await createClient();
  const { data: importJobs } = await supabase.from("import_jobs")
    .select("id, entity, inserted_count, skipped_count, created_at")
    .eq("org_id", org.orgId).order("created_at", { ascending: false })
    .limit(5).then((r) => r, () => ({ data: null }));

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
          Columns are auto-matched, then you confirm the mapping before importing. Skipped rows return as an error file.
        </p>
        <ImportForm />
      </Card>
      {(importJobs ?? []).length > 0 && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Recent imports — error files</h2>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {(importJobs ?? []).map((job) => (
              <li key={job.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <span className="capitalize text-slate-700">
                  {job.entity} · {job.inserted_count} imported · {job.skipped_count} skipped
                </span>
                {job.skipped_count > 0 && (
                  <a href={`/api/import-errors?id=${job.id}`}
                    className="font-semibold text-indigo-700 hover:underline">
                    ↓ Error file (CSV)
                  </a>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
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
