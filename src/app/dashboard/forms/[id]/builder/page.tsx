import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader } from "@/components/ui";
import { FormBuilder } from "@/components/form-builder";
import { saveFormBuilder } from "../../../batch5-actions";
import type { FormField } from "@/lib/form-fields";

export default async function FormBuilderPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ done?: string }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const { data: form } = await supabase.from("web_forms")
    .select("id, name, slug, fields, display_mode")
    .eq("id", id).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!form) redirect("/dashboard/forms");
  const fields = (Array.isArray(form.fields) ? form.fields : []) as FormField[];
  const appUrl = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "");

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <PageHeader
        title={`Build: ${form.name}`}
        sub="40 field types, conditional logic, calculations, signature, card mode. Drag to reorder."
        action={
          <div className="flex gap-2">
            <Link href={`/dashboard/forms/${form.id}/responses`}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              Responses
            </Link>
            <a href={`${appUrl}/f/${form.slug}`} target="_blank" rel="noreferrer"
              className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Open live form ↗
            </a>
          </div>
        }
      />
      {query.done && (
        <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">{query.done}</p>
      )}
      <FormBuilder
        formId={form.id}
        initialFields={fields}
        initialMode={form.display_mode ?? "classic"}
        saveAction={saveFormBuilder}
      />
    </div>
  );
}
