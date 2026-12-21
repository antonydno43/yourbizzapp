import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { PageHeader, Card, Field, inputCls } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { createCustomRecord, deleteCustomRecord } from "../../crm-actions";
import { updateCustomRecord } from "../actions";
import { fmtDate } from "@/lib/utils";
import { appAccess } from "@/lib/integration/permissions";
import {
  canModuleAccess, moduleAnalytics,
  type AppField,
} from "@/lib/custom-apps/plan";
import {
  logicalSlug, modulePermissions, moduleStatus, type ModuleRow,
} from "@/lib/custom-apps/service";
import {
  environmentRecords, filterRecords, filterableFields, lookupLinks,
  moduleAppName, parseScreen, relatedRecords, screenHref, siblingModules,
  type ScreenRecord,
} from "@/lib/custom-apps/screens";

/**
 * Power Apps-style screens for one custom module / app entity:
 *   list   /dashboard/modules/<slug>            search + select filters
 *   detail ?record=<id>                         fields, lookup links,
 *                                               related records
 *   form   ?new=1  /  ?edit=<id>                create / edit
 * Sibling entities of the same app are a tab bar on every screen;
 * test mode (?test=1, managers) is the preview environment and is
 * carried through every link. Role visibility: canModuleAccess.
 */
export default async function ModuleRecordsPage({
  params, searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const { slug } = await params;
  const query = await searchParams;
  const testMode = query.test === "1" && canManage(org.role);
  const screen = parseScreen(query);
  const supabase = await createClient();
  const { data: modRow } = await supabase.from("custom_modules")
    .select("*").eq("org_id", org.orgId).eq("slug", slug).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!modRow) redirect("/dashboard/modules");
  const mod = modRow as ModuleRow;
  const status = moduleStatus(mod);
  const crmAccess = appAccess(org, "crm");
  const actor = { role: org.role, crmAccess };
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
    views?: { listColumns?: string[]; detailFields?: string[] };
  };
  const appName = moduleAppName(mod);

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
  const modules = (allModules ?? []) as ModuleRow[];
  const siblings = siblingModules(modules, mod, actor);
  const allRecords = (records ?? []) as Record<string, unknown>[];
  const visible = environmentRecords(allRecords as unknown as ScreenRecord[], testMode);
  const filters: Record<string, string> = {};
  for (const f of filterableFields(fields))
    if (query[`f_${f.key}`]) filters[f.key] = query[`f_${f.key}`]!;
  const list = filterRecords(visible, fields, { q: query.q, filters });
  const analytics = moduleAnalytics(fields, allRecords as never);
  const listColumns = (config.views?.listColumns?.length
    ? fields.filter((f) => config.views!.listColumns!.includes(f.key))
    : fields).slice(0, 4);

  // Lookup options + titles: records of the target entity (same env).
  const modulesByLogical = new Map(modules.map((m) => [logicalSlug(m), m]));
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
    const opts = environmentRecords(
      (targetRecords ?? []) as unknown as ScreenRecord[], testMode)
      .map((r) => ({ id: String(r.id), title: String(r.title) }));
    lookupOptions.set(f.key, opts);
    for (const o of opts) recordTitleById.set(o.id, o.title);
  }

  // Current record for detail/edit screens (environment-checked: a
  // live id in test mode, or vice versa, is simply not found here).
  const currentId = screen.kind === "detail" || screen.kind === "edit"
    ? screen.recordId : null;
  const current = currentId
    ? visible.find((r) => String(r.id) === currentId) ?? null : null;
  if (currentId && !current)
    redirect(`${screenHref(slug, { kind: "list" }, { testMode })}${testMode ? "&" : "?"}error=` +
      encodeURIComponent("That record is not in this list (it may be a test record — toggle test mode)."));
  const currentRow = current as unknown as Record<string, unknown> | null;

  // Related records (reverse lookups) for the detail screen.
  let related: ReturnType<typeof relatedRecords> = [];
  if (screen.kind === "detail" && current) {
    const pointing = modules.filter((m) => m.id !== mod.id &&
      (((testMode && m.draft_fields?.length ? m.draft_fields : m.fields) ?? []) as AppField[])
        .some((f) => f.type === "lookup" && f.lookupEntity === logicalSlug(mod)));
    const byModule = new Map<string, ScreenRecord[]>();
    await Promise.all(pointing.map(async (m) => {
      const { data } = await supabase.from("custom_records")
        .select("id, module_id, title, values, environment, is_sample, created_at")
        .eq("org_id", org.orgId).eq("module_id", m.id)
        .order("created_at", { ascending: false }).limit(300)
        .then((r) => r, () => ({ data: null }));
      byModule.set(m.id, (data ?? []) as unknown as ScreenRecord[]);
    }));
    related = relatedRecords(current, mod, modules, byModule, actor, { testMode });
  }

  const widgets = config.dashboard?.widgets ?? [
    { kind: "count", label: `Total ${mod.name}` },
  ];
  const href = (s: Parameters<typeof screenHref>[1]) =>
    screenHref(slug, s, { testMode });
  const valueText = (f: AppField, v: unknown): string =>
    v === true ? "✓ Yes" : v === false ? "—"
    : f.type === "lookup" ? recordTitleById.get(String(v)) ?? "Linked record"
    : f.type === "currency" ? `₹${Number(v).toLocaleString("en-IN")}`
    : String(v);

  const recordForm = (editing: Record<string, unknown> | null) => {
    const values = (editing?.values ?? {}) as Record<string, string | boolean>;
    return (
      <form action={editing ? updateCustomRecord.bind(null, slug)
        : createCustomRecord.bind(null, slug)} className="mt-4 space-y-3">
        {testMode && <input type="hidden" name="environment" value="test" />}
        {editing && <input type="hidden" name="record_id" value={String(editing.id)} />}
        <Field label="Title *">
          <input name="title" required placeholder="3BHK in Anna Nagar" className={inputCls}
            defaultValue={editing ? String(editing.title) : ""} />
        </Field>
        {fields.map((field) => (
          <Field key={field.key} label={`${field.label}${field.required ? " *" : ""}`}>
            {field.type === "select" ? (
              <select name={`f_${field.key}`} className={inputCls}
                defaultValue={String(values[field.key] ?? "")}>
                <option value="">Select…</option>
                {(field.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            ) : field.type === "lookup" ? (
              <select name={`f_${field.key}`} className={inputCls}
                defaultValue={String(values[field.key] ?? "")}>
                <option value="">None</option>
                {(lookupOptions.get(field.key) ?? []).map((o) => (
                  <option key={o.id} value={o.id}>{o.title}</option>
                ))}
              </select>
            ) : field.type === "textarea" ? (
              <textarea name={`f_${field.key}`} rows={3} className={inputCls}
                defaultValue={String(values[field.key] ?? "")} />
            ) : field.type === "checkbox" ? (
              <input type="checkbox" name={`f_${field.key}`}
                defaultChecked={values[field.key] === true}
                className="h-5 w-5 rounded" />
            ) : (
              <input name={`f_${field.key}`}
                type={field.type === "number" || field.type === "currency" ? "number"
                  : field.type === "date" ? "date"
                  : field.type === "email" ? "email"
                  : field.type === "phone" ? "tel" : "text"}
                defaultValue={String(values[field.key] ?? "")}
                className={inputCls} />
            )}
          </Field>
        ))}
        <Field label="Link contact (optional)">
          <select name="contact_id" className={inputCls}
            defaultValue={String(editing?.contact_id ?? "")}>
            <option value="">None</option>
            {(contacts ?? []).map((c) => (
              <option key={c.id} value={c.id}>{c.first_name} {c.last_name}</option>
            ))}
          </select>
        </Field>
        <Field label="Link account (optional)">
          <select name="account_id" className={inputCls}
            defaultValue={String(editing?.account_id ?? "")}>
            <option value="">None</option>
            {(accounts ?? []).map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
        </Field>
        <div className="flex gap-2">
          <SubmitButton pendingText="Saving…"
            className="flex-1 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
            {editing ? "Save changes" : `Add ${testMode ? "test " : ""}record`}
          </SubmitButton>
          <Link href={editing ? href({ kind: "detail", recordId: String(editing.id) })
            : href({ kind: "list" })}
            className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700">
            Cancel
          </Link>
        </div>
      </form>
    );
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title={`${mod.icon} ${mod.name}`}
        sub={`${appName ? `${appName} · ` : ""}${visible.length} ${testMode ? "test" : "live"} record(s)${status !== "published" ? ` · ${status} (not live)` : ` · v${mod.version ?? 1}`}`}
        action={
          <span className="flex flex-wrap gap-2">
            {(canEdit || testMode) && screen.kind === "list" && (
              <Link href={href({ kind: "new" })}
                className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                + New {mod.name.replace(/s$/, "")}
              </Link>
            )}
            {canManage(org.role) && (
              <Link href={testMode ? screenHref(slug, screen)
                : screenHref(slug, screen, { testMode: true })}
                className={`rounded-xl px-4 py-2.5 text-sm font-semibold ${testMode ? "bg-amber-400 text-amber-950" : "border border-amber-300 bg-amber-50 text-amber-800"}`}>
                {testMode ? "Exit test mode" : "Test mode"}
              </Link>
            )}
            <Link href="/dashboard/modules"
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              ← {appName ? "App home" : "All modules"}
            </Link>
          </span>
        }
      />
      {siblings.length > 1 && (
        <nav aria-label={appName ? `${appName} screens` : "App screens"}
          className="flex flex-wrap gap-2">
          {siblings.map((m) => (
            <Link key={m.id} href={screenHref(m.slug, { kind: "list" }, { testMode })}
              aria-current={m.id === mod.id ? "page" : undefined}
              className={`rounded-full px-4 py-2 text-sm font-semibold ${m.id === mod.id
                ? "bg-indigo-600 text-white"
                : "border border-slate-200 bg-white text-slate-700 hover:border-indigo-300"}`}>
              {m.icon} {m.name}
            </Link>
          ))}
        </nav>
      )}
      {query.done && <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">{query.done}</p>}
      {query.error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{query.error}</p>}
      {testMode && (
        <p className="rounded-xl bg-amber-100 px-4 py-3 text-sm font-semibold text-amber-900">
          🧪 TEST MODE — preview screens with sample/test records only. They are
          excluded from live lists, global search and analytics, and never fire workflows.
        </p>
      )}
      {status === "draft" && (
        <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
          This module is a <b>draft</b> — publish it from its Urbis AI build project (or the modules
          list) before adding live records. Test records are allowed here.
        </p>
      )}

      {screen.kind === "detail" && current && currentRow ? (
        <div className="space-y-4">
          <Link href={href({ kind: "list" })}
            className="text-sm font-semibold text-indigo-700 hover:underline">
            ← Back to {mod.name}
          </Link>
          <Card className="p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <h2 className="text-xl font-bold text-slate-900">
                {String(currentRow.title)}
                {Boolean(currentRow.is_sample) && (
                  <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-800">SAMPLE · TEST</span>
                )}
              </h2>
              <span className="flex items-center gap-3 text-xs text-slate-400">
                {fmtDate(String(currentRow.created_at))}
                {(canEdit || testMode) && (
                  <Link href={href({ kind: "edit", recordId: String(currentRow.id) })}
                    className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700">
                    ✏️ Edit
                  </Link>
                )}
                {canDeleteRecords && (
                  <form action={deleteCustomRecord.bind(null, slug)}>
                    <input type="hidden" name="record_id" value={String(currentRow.id)} />
                    <button className="font-semibold text-red-500 hover:underline">Delete</button>
                  </form>
                )}
              </span>
            </div>
            {(() => {
              const contact = currentRow.contacts as unknown as
                { first_name: string; last_name: string } | null;
              const account = currentRow.accounts as unknown as { name: string } | null;
              const values = (currentRow.values ?? {}) as Record<string, string | boolean>;
              const links = new Map(lookupLinks(current, fields, modules, actor, { testMode })
                .map((l) => [l.field.key, l]));
              return (
                <>
                  {(contact || account) && (
                    <p className="mt-1 text-sm text-slate-500">
                      {contact ? `👤 ${contact.first_name} ${contact.last_name}` : ""}
                      {account ? ` · 🏢 ${account.name}` : ""}
                    </p>
                  )}
                  <dl className="mt-4 grid gap-x-8 gap-y-3 sm:grid-cols-2">
                    {fields.filter((f) => values[f.key] !== undefined && values[f.key] !== "")
                      .map((f) => {
                        const link = links.get(f.key);
                        return (
                          <div key={f.key}>
                            <dt className="text-xs font-semibold uppercase tracking-wide text-slate-400">{f.label}</dt>
                            <dd className="mt-0.5 text-slate-800">
                              {link?.href ? (
                                <Link href={link.href}
                                  className="font-semibold text-indigo-700 hover:underline">
                                  {valueText(f, values[f.key])} →
                                </Link>
                              ) : valueText(f, values[f.key])}
                            </dd>
                          </div>
                        );
                      })}
                  </dl>
                </>
              );
            })()}
          </Card>
          {related.map((group) => (
            <Card key={group.module.id + group.field.key} className="p-5">
              <h3 className="font-semibold text-slate-900">
                {group.module.icon} {group.module.name}
                <span className="ml-2 text-sm font-normal text-slate-400">
                  {group.records.length} linked record(s)
                </span>
              </h3>
              <ul className="mt-3 divide-y divide-slate-100">
                {group.records.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-3 py-2.5">
                    <Link href={screenHref(group.module.slug,
                      { kind: "detail", recordId: r.id }, { testMode })}
                      className="font-medium text-indigo-700 hover:underline">
                      {r.title}
                    </Link>
                    <span className="text-xs text-slate-400">
                      {r.created_at ? fmtDate(r.created_at) : ""}
                    </span>
                  </li>
                ))}
              </ul>
              <Link href={screenHref(group.module.slug, { kind: "list" }, { testMode })}
                className="mt-2 inline-block text-sm font-semibold text-indigo-700 hover:underline">
                Open {group.module.name} →
              </Link>
            </Card>
          ))}
        </div>
      ) : screen.kind === "new" || screen.kind === "edit" ? (
        <div className="mx-auto max-w-2xl space-y-4">
          <Link href={screen.kind === "edit" && currentRow
            ? href({ kind: "detail", recordId: String(currentRow.id) })
            : href({ kind: "list" })}
            className="text-sm font-semibold text-indigo-700 hover:underline">
            ← Back
          </Link>
          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">
              {screen.kind === "edit"
                ? `✏️ Edit ${mod.name.replace(/s$/, "")}`
                : `+ New ${mod.name.replace(/s$/, "")}${testMode ? " (test)" : ""}`}
            </h2>
            {(canEdit || testMode)
              ? recordForm(screen.kind === "edit" ? currentRow : null)
              : <p className="mt-3 text-sm text-slate-500">Your role can view these records but not add or edit them.</p>}
          </Card>
        </div>
      ) : (
        <>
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

          <form method="get" className="flex flex-wrap gap-2">
            {testMode && <input type="hidden" name="test" value="1" />}
            <input name="q" defaultValue={query.q ?? ""} placeholder={`Search ${mod.name.toLowerCase()}…`}
              className={`${inputCls} min-w-52 flex-1`} />
            {filterableFields(fields).map((f) => (
              <select key={f.key} name={`f_${f.key}`} aria-label={`Filter by ${f.label}`}
                defaultValue={filters[f.key] ?? ""} className={`${inputCls} w-auto`}>
                <option value="">{f.label}: all</option>
                {(f.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            ))}
            <button className="rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white">
              Search
            </button>
            {(query.q || Object.keys(filters).length > 0) && (
              <Link href={href({ kind: "list" })}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700">
                Clear
              </Link>
            )}
          </form>
          <p className="text-sm text-slate-500">
            Showing {list.length} of {visible.length} {testMode ? "test" : "live"} record(s)
            {(query.q || Object.keys(filters).length > 0) ? " matching your search/filters" : ""}.
          </p>
          <Card className="divide-y divide-slate-100">
            {list.map((record) => {
              const row = record as unknown as Record<string, unknown>;
              const values = (row.values ?? {}) as Record<string, string | boolean>;
              const contact = row.contacts as unknown as
                { first_name: string; last_name: string } | null;
              const account = row.accounts as unknown as { name: string } | null;
              return (
                <div key={String(row.id)} className="px-5 py-4 transition hover:bg-indigo-50/40">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <Link href={href({ kind: "detail", recordId: String(row.id) })}
                      className="font-semibold text-slate-900 hover:text-indigo-700 hover:underline">
                      {String(row.title)}
                      {Boolean(row.is_sample) && (
                        <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-800">SAMPLE · TEST</span>
                      )}
                    </Link>
                    <span className="flex items-center gap-3 text-xs text-slate-400">
                      {fmtDate(String(row.created_at))}
                      {(canEdit || testMode) && (
                        <Link href={href({ kind: "edit", recordId: String(row.id) })}
                          className="font-semibold text-indigo-600 hover:underline">Edit</Link>
                      )}
                      {canDeleteRecords && (
                        <form action={deleteCustomRecord.bind(null, slug)}>
                          <input type="hidden" name="record_id" value={String(row.id)} />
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
                  {listColumns.length > 0 && (
                    <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                      {listColumns.filter((f) => values[f.key] !== undefined && values[f.key] !== "")
                        .map((f) => (
                          <div key={f.key} className="flex gap-2">
                            <dt className="shrink-0 font-medium text-slate-500">{f.label}:</dt>
                            <dd className="text-slate-800">{valueText(f, values[f.key])}</dd>
                          </div>
                        ))}
                    </dl>
                  )}
                </div>
              );
            })}
            {list.length === 0 && (
              <p className="px-5 py-10 text-center text-sm text-slate-500">
                {visible.length > 0
                  ? "No records match your search/filters — clear them to see everything."
                  : testMode
                    ? "No test records yet — seed samples from its Urbis AI build project or add one with + New."
                    : "No live records yet — add the first one with + New."}
              </p>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
