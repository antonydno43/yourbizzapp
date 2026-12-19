import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { PageHeader, Card, Field, inputCls } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { createCustomRecord, deleteCustomRecord } from "../../crm-actions";
import { fmtDate } from "@/lib/utils";
import { appAccess } from "@/lib/integration/permissions";
import {
  canModuleAccess, isLiveRecord, moduleAnalytics, recordMatchesQuery,
  type AppField,
} from "@/lib/custom-apps/plan";
import {
  logicalSlug, modulePermissions, moduleStatus, type ModuleRow,
} from "@/lib/custom-apps/service";

export default async function ModuleRecordsPage({
  params, searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ done?: string; error?: string; q?: string; test?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const { slug } = await params;
  const query = await searchParams;
  const testMode = query.test === "1" && canManage(org.role);
  const supabase = await createClient();
  const { data: modRow } = await supabase.from("custom_modules")
    .select("*").eq("org_id", org.orgId).eq("slug", slug).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!modRow) redirect("/dashboard/modules");
  const mod = modRow as ModuleRow;
  const status = moduleStatus(mod);
  const crmAccess = appAccess(org, "crm");
  const canView = canModuleAccess({
    permissions: modulePermissions(mod), role: org.role, action: "view", crmAccess,
  });
  if ((status !== "published" && !canManage(org.role)) || !canView)
    redirect("/dashboard/modules?error=" +
      encodeURIComponent("You do not have access to that module."));
  const canEdit = canModuleAccess({
    permissions: modulePermissions(mod), role: org.role, action: "edit", crmAccess,
  });
  const canDeleteRecords = canModuleAccess({
    permissions: modulePermissions(mod), role: org.role, action: "delete", crmAccess,
  });
  const fields = ((testMode && mod.draft_fields?.length
    ? mod.draft_fields : mod.fields) ?? []) as AppField[];
  const config = (mod.config ?? {}) as {
    dashboard?: { widgets?: { kind: string; field?: string; label: string }[] };
    appName?: string;
  };

  const [{ data: records }, { data: contacts }, { data: accounts }, { data: allModules }] =
    await Promise.all([
      supabase.from("custom_records")
        .select("*, contacts(first_name, last_name), accounts(name)")
        .eq("org_id", org.orgId).eq("module_id", mod.id)
        .order("created_at", { ascending: false }).limit(300)
        .then((r) => r, () => ({ data: null })),
      supabase.from("contacts").select("id, first_name, last_name")
        .eq("org_id", org.orgId).order("first_name").limit(200),
      supabase.from("accounts").select("id, name")
        .eq("org_id", org.orgId).order("name").limit(200),
      supabase.from("custom_modules").select("*").eq("org_id", org.orgId)
        .then((r) => r, () => ({ data: null })),
    ]);
  const allRecords = (records ?? []) as Record<string, unknown>[];
  const visible = allRecords.filter((r) =>
    testMode ? !isLiveRecord(r as never) : isLiveRecord(r as never));
  const list = visible.filter((r) => recordMatchesQuery(r as never, query.q ?? ""));
  const analytics = moduleAnalytics(fields, allRecords as never);

  // Lookup options: records of the target entity (same environment).
  const modulesByLogical = new Map(
    ((allModules ?? []) as ModuleRow[]).map((m) => [logicalSlug(m), m]));
  const lookupOptions = new Map<string, { id: string; title: string }[]>();
  const recordTitleById = new Map<string, string>();
  for (const f of fields.filter((x) => x.type === "lookup" && x.lookupEntity)) {
    const target = modulesByLogical.get(f.lookupEntity!);
    if (!target) { lookupOptions.set(f.key, []); continue; }
    const { data: targetRecords } = await supabase.from("custom_records")
      .select("id, title, environment, is_sample")
      .eq("org_id", org.orgId).eq("module_id", target.id)
      .order("created_at", { ascending: false }).limit(200)
      .then((r) => r, () => ({ data: null }));
    const opts = ((targetRecords ?? []) as Record<string, unknown>[])
      .filter((r) => testMode ? !isLiveRecord(r as never) : isLiveRecord(r as never))
      .map((r) => ({ id: String(r.id), title: String(r.title) }));
    lookupOptions.set(f.key, opts);
    for (const o of opts) recordTitleById.set(o.id, o.title);
  }

  const widgets = config.dashboard?.widgets ?? [
    { kind: "count", label: `Total ${mod.name}` },
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title={`${mod.icon} ${mod.name}`}
        sub={`${list.length} ${testMode ? "test" : "live"} record(s) · custom module${config.appName ? ` · ${config.appName}` : ""}${status !== "published" ? ` · ${status} (not live)` : ` · v${mod.version ?? 1}`}`}
        action={
          <span className="flex gap-2">
            {canManage(org.role) && (
              <Link href={testMode ? `/dashboard/modules/${slug}` : `/dashboard/modules/${slug}?test=1`}
                className={`rounded-xl px-4 py-2.5 text-sm font-semibold ${testMode ? "bg-amber-400 text-amber-950" : "border border-amber-300 bg-amber-50 text-amber-800"}`}>
                {testMode ? "Exit test mode" : "Test mode"}
              </Link>
            )}
            <Link href="/dashboard/modules"
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              ← All modules
            </Link>
          </span>
        }
      />
      {query.done && <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">{query.done}</p>}
      {query.error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{query.error}</p>}
      {testMode && (
        <p className="rounded-xl bg-amber-100 px-4 py-3 text-sm font-semibold text-amber-900">
          🧪 TEST MODE — sample/test records only. They are excluded from live
          lists, global search and analytics, and never fire workflows.
        </p>
      )}
      {status === "draft" && (
        <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
          This module is a <b>draft</b> — publish it from its Urbis AI build project (or the modules
          list) before adding live records. Test records are allowed here.
        </p>
      )}

      {!testMode && (
        <div className="grid gap-4 sm:grid-cols-3">
          {widgets.map((w) => (
            <Card key={w.label} className="p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">{w.label}</p>
              {w.kind === "count" && <p className="mt-1 text-2xl font-bold text-slate-900">{analytics.total}</p>}
              {w.kind === "sum" && w.field && (
                <p className="mt-1 text-2xl font-bold text-slate-900">
                  ₹{(analytics.sums[w.field] ?? 0).toLocaleString("en-IN")}
                </p>
              )}
              {w.kind === "group_by" && w.field && (
                <ul className="mt-1 space-y-0.5 text-sm text-slate-700">
                  {Object.entries(analytics.groupBy[w.field] ?? {}).map(([k, v]) => (
                    <li key={k} className="flex justify-between"><span>{k}</span><b>{v}</b></li>
                  ))}
                  {!Object.keys(analytics.groupBy[w.field] ?? {}).length && <li className="text-slate-400">No records yet</li>}
                </ul>
              )}
            </Card>
          ))}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        {(canEdit || testMode) && (
          <Card className="h-fit p-5">
            <h2 className="font-semibold text-slate-900">
              + New {mod.name.replace(/s$/, "")}{testMode ? " (test)" : ""}
            </h2>
            <form action={createCustomRecord.bind(null, slug)} className="mt-4 space-y-3">
              {testMode && <input type="hidden" name="environment" value="test" />}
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
                  ) : field.type === "lookup" ? (
                    <select name={`f_${field.key}`} className={inputCls} defaultValue="">
                      <option value="">None</option>
                      {(lookupOptions.get(field.key) ?? []).map((o) => (
                        <option key={o.id} value={o.id}>{o.title}</option>
                      ))}
                    </select>
                  ) : field.type === "textarea" ? (
                    <textarea name={`f_${field.key}`} rows={3} className={inputCls} />
                  ) : field.type === "checkbox" ? (
                    <input type="checkbox" name={`f_${field.key}`} className="h-5 w-5 rounded" />
                  ) : (
                    <input name={`f_${field.key}`}
                      type={field.type === "number" || field.type === "currency" ? "number"
                        : field.type === "date" ? "date"
                        : field.type === "email" ? "email"
                        : field.type === "phone" ? "tel" : "text"}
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
                Add {testMode ? "test " : ""}record
              </SubmitButton>
            </form>
          </Card>
        )}

        <div className="space-y-4 lg:col-span-2">
          <form method="get" className="flex gap-2">
            {testMode && <input type="hidden" name="test" value="1" />}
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
                <div key={String(record.id)} className="px-5 py-4 transition hover:bg-indigo-50/40">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="font-semibold text-slate-900">
                      {String(record.title)}
                      {Boolean(record.is_sample) && (
                        <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-800">SAMPLE · TEST</span>
                      )}
                    </p>
                    <span className="flex items-center gap-3 text-xs text-slate-400">
                      {fmtDate(String(record.created_at))}
                      {canDeleteRecords && (
                        <form action={deleteCustomRecord.bind(null, slug)}>
                          <input type="hidden" name="record_id" value={String(record.id)} />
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
                                : f.type === "lookup"
                                  ? recordTitleById.get(String(values[f.key])) ?? "Linked record"
                                  : f.type === "currency"
                                    ? `₹${Number(values[f.key]).toLocaleString("en-IN")}`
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
                {testMode
                  ? "No test records yet — seed samples from its Urbis AI build project or add one on the left."
                  : "No live records yet — add the first one on the left."}
              </p>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
