import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canDelete } from "@/lib/org";
import { PageHeader, Card, Field, inputCls } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { createCustomRecord, deleteCustomRecord } from "../../crm-actions";
import type { ModuleField } from "@/lib/crm";
import { fmtDate } from "@/lib/utils";

export default async function ModuleRecordsPage({
  params, searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ done?: string; error?: string; q?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const { slug } = await params;
  const query = await searchParams;
  const supabase = await createClient();
  const { data: mod } = await supabase.from("custom_modules")
    .select("id, name, slug, icon, fields")
    .eq("org_id", org.orgId).eq("slug", slug).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!mod) redirect("/dashboard/modules");
  const fields = (Array.isArray(mod.fields) ? mod.fields : []) as ModuleField[];

  const [{ data: records }, { data: contacts }, { data: accounts }] = await Promise.all([
    supabase.from("custom_records")
      .select("id, title, values, created_at, contacts(first_name, last_name), accounts(name)")
      .eq("org_id", org.orgId).eq("module_id", mod.id)
      .order("created_at", { ascending: false }).limit(300)
      .then((r) => r, () => ({ data: null })),
    supabase.from("contacts").select("id, first_name, last_name")
      .eq("org_id", org.orgId).order("first_name").limit(200),
    supabase.from("accounts").select("id, name")
      .eq("org_id", org.orgId).order("name").limit(200),
  ]);
  const search = (query.q ?? "").toLowerCase();
  const list = (records ?? []).filter((r) =>
    !search || r.title.toLowerCase().includes(search) ||
    JSON.stringify(r.values).toLowerCase().includes(search));

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title={`${mod.icon} ${mod.name}`}
        sub={`${list.length} record(s) · custom module`}
        action={
          <Link href="/dashboard/modules"
            className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            ← All modules
          </Link>
        }
      />
      {query.done && <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">{query.done}</p>}
      {query.error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{query.error}</p>}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="h-fit p-5">
          <h2 className="font-semibold text-slate-900">+ New {mod.name.replace(/s$/, "")}</h2>
          <form action={createCustomRecord.bind(null, slug)} className="mt-4 space-y-3">
            <Field label="Title *">
              <input name="title" required placeholder="3BHK in Anna Nagar" className={inputCls} />
            </Field>
            {fields.map((field) => (
              <Field key={field.key} label={`${field.label}${field.required ? " *" : ""}`}>
                {field.type === "select" ? (
                  <select name={`f_${field.key}`} className={inputCls} defaultValue="">
                    <option value="">Select…</option>
                    {(field.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
                  </select>
                ) : field.type === "textarea" ? (
                  <textarea name={`f_${field.key}`} rows={3} className={inputCls} />
                ) : field.type === "checkbox" ? (
                  <input type="checkbox" name={`f_${field.key}`} className="h-5 w-5 rounded" />
                ) : (
                  <input name={`f_${field.key}`}
                    type={field.type === "number" ? "number" : field.type === "date" ? "date" : "text"}
                    className={inputCls} />
                )}
              </Field>
            ))}
            <Field label="Link contact (optional)">
              <select name="contact_id" className={inputCls} defaultValue="">
                <option value="">None</option>
                {(contacts ?? []).map((c) => (
                  <option key={c.id} value={c.id}>{c.first_name} {c.last_name}</option>
                ))}
              </select>
            </Field>
            <Field label="Link account (optional)">
              <select name="account_id" className={inputCls} defaultValue="">
                <option value="">None</option>
                {(accounts ?? []).map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
            </Field>
            <SubmitButton pendingText="Adding…"
              className="w-full rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Add record
            </SubmitButton>
          </form>
        </Card>

        <div className="space-y-4 lg:col-span-2">
          <form method="get" className="flex gap-2">
            <input name="q" defaultValue={query.q ?? ""} placeholder={`Search ${mod.name.toLowerCase()}…`}
              className={`${inputCls} flex-1`} />
            <button className="rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white">
              Search
            </button>
          </form>
          <Card className="divide-y divide-slate-100">
            {list.map((record) => {
              const values = (record.values ?? {}) as Record<string, string | boolean>;
              const contact = record.contacts as unknown as
                { first_name: string; last_name: string } | null;
              const account = record.accounts as unknown as { name: string } | null;
              return (
                <div key={record.id} className="px-5 py-4 transition hover:bg-indigo-50/40">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="font-semibold text-slate-900">{record.title}</p>
                    <span className="flex items-center gap-3 text-xs text-slate-400">
                      {fmtDate(record.created_at)}
                      {canDelete(org.role) && (
                        <form action={deleteCustomRecord.bind(null, slug)}>
                          <input type="hidden" name="record_id" value={record.id} />
                          <button className="font-semibold text-red-500 hover:underline">Delete</button>
                        </form>
                      )}
                    </span>
                  </div>
                  {(contact || account) && (
                    <p className="mt-0.5 text-xs text-slate-500">
                      {contact ? `👤 ${contact.first_name} ${contact.last_name}` : ""}
                      {account ? ` · 🏢 ${account.name}` : ""}
                    </p>
                  )}
                  {fields.length > 0 && (
                    <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                      {fields.filter((f) => values[f.key] !== undefined && values[f.key] !== "")
                        .map((f) => (
                          <div key={f.key} className="flex gap-2">
                            <dt className="shrink-0 font-medium text-slate-500">{f.label}:</dt>
                            <dd className="text-slate-800">
                              {values[f.key] === true ? "✓ Yes"
                                : values[f.key] === false ? "—"
                                : String(values[f.key])}
                            </dd>
                          </div>
                        ))}
                    </dl>
                  )}
                </div>
              );
            })}
            {list.length === 0 && (
              <p className="px-5 py-10 text-center text-sm text-slate-500">
                No records yet — add the first one on the left.
              </p>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
