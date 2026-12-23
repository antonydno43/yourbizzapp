import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { PageHeader, Card, Field, inputCls, EmptyState } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { createCustomModule, deleteCustomModule, publishCustomModule } from "../crm-actions";
import { appAccess } from "@/lib/integration/permissions";
import { canModuleAccess } from "@/lib/custom-apps/plan";
import { groupApps, screenHref, type ScreenModule } from "@/lib/custom-apps/screens";
import {
  moduleAccessConfig, modulePermissions, moduleRecordScope, moduleStatus,
  scopeAllowsOwner, visibleFieldsForRole, type ModuleRow,
} from "@/lib/custom-apps/service";
import type { ModuleField } from "@/lib/crm";
import { JustCreatedBadge } from "@/components/urbis";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { filterByQuery, countBy } from "@/lib/list-enhance";

const TEMPLATES = [
  { icon: "🏠", name: "Properties", fields: "City|text\nPrice (₹)|number\nStatus|select|Available, Booked, Sold\nBHK|select|1, 2, 3, 4+\nVisit date|date" },
  { icon: "🛡", name: "Policies", fields: "Policy number|text\nPremium (₹)|number\nRenewal date|date\nPlan|select|Term, Health, Motor, Life" },
  { icon: "🎓", name: "Applications", fields: "Course|text\nStage|select|Enquiry, Applied, Interview, Enrolled\nFee (₹)|number\nStart date|date" },
  { icon: "🚗", name: "Vehicles", fields: "Model|text\nReg number|text\nService due|date\nStatus|select|In service, Ready, Delivered" },
];

export default async function ModulesPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; error?: string; highlight?: string; created?: string; updated?: string; q?: string; status?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const query = await searchParams;
  const supabase = await createClient();
  const manager = canManage(org.role);
  const { data: modules } = await supabase.from("custom_modules")
    .select("*")
    .eq("org_id", org.orgId).order("created_at")
    .then((r) => r, () => ({ data: null }));
  // Draft/archived modules are manager-only; published ones respect
  // per-entity view permissions (Phase 5).
  const list = ((modules ?? []) as ModuleRow[]).filter((m) =>
    moduleStatus(m) === "published"
      ? canModuleAccess({ permissions: modulePermissions(m), role: org.role,
          action: "view", crmAccess: appAccess(org, "crm") })
      : manager);
  const counts = new Map<string, number>();
  let fetchedRecords = 0;
  if (list.length > 0) {
    const { data: records } = await supabase.from("custom_records")
      .select("module_id, environment, is_sample, owner_id")
      .eq("org_id", org.orgId).limit(5000)
      .then((r) => r, () => ({ data: null }));
    fetchedRecords = records?.length ?? 0;
    const byId = new Map(list.map((m) => [m.id, m]));
    for (const r of (records ?? []) as { module_id: string; environment?: string; is_sample?: boolean; owner_id?: string | null }[]) {
      const owner = byId.get(r.module_id);
      if (!owner) continue; // restricted/draft module: no count leak
      if (r.environment !== "test" && !r.is_sample &&
          scopeAllowsOwner({ userId: org.userId, role: org.role },
            moduleRecordScope(owner), r.owner_id))
        counts.set(r.module_id, (counts.get(r.module_id) ?? 0) + 1);
    }
  }

  const statusCounts = countBy(list, (m) => moduleStatus(m));
  const filteredList = filterByQuery(list, query.q ?? "", (m) => [m.name, m.slug])
    .filter((m) => !query.status || moduleStatus(m) === query.status);
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="🧩 Custom modules"
        sub="Your custom apps and record types — each app is linked screens (home → list → detail → form), like Power Apps over your own data."
        action={
          <Link href="/dashboard/deals"
            className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            ← CRM
          </Link>
        }
      />
      {query.done && <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">{query.done}</p>}
      {query.error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{query.error}</p>}
      {modules === null && (
        <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
          Run migration <b>20261216170000_crm_depth.sql</b> in Supabase to switch on custom modules.
        </p>
      )}

      {fetchedRecords >= 5000 && (
        <p className="rounded-xl bg-slate-100 px-4 py-3 text-sm text-slate-600">
          Record counts below cover the first 5,000 records fetched — open a
          module for its own dashboard counts.
        </p>
      )}

      {list.length > 0 && (
        <ListToolbar action="/dashboard/modules" q={query.q} placeholder="Search custom modules and apps…"
          filters={[{ name: "status", label: "Status", value: query.status, options: [...statusCounts].map(([s, n]) => ({ value: s, label: `${s} (${n})` })) }]}
          resultCount={filteredList.length} totalCount={list.length} noun="modules" />
      )}
      {list.length === 0 ? (
        <Card>
          <EmptyState icon="apps" title="No custom modules yet"
            sub="Create one below — it gets its own list, fields and records, linked to contacts and accounts. Or ask Urbis AI to build a whole custom app." />
        </Card>
      ) : filteredList.length === 0 ? (
        <NoResults noun="modules" clearHref="/dashboard/modules" />
      ) : (() => {
        // Power Apps-style home: generated apps group their entity
        // tiles under the app name; standalone modules stay separate.
        // groupApps already applied role visibility to `list`.
        const { apps, standalone } = groupApps(filteredList, {
          role: org.role, crmAccess: appAccess(org, "crm"),
        });
        const tile = (mod: ScreenModule) => {
          const row = mod as unknown as ModuleRow;
          const fields = visibleFieldsForRole(
            (Array.isArray(mod.fields) ? mod.fields : []) as never,
            org.role, moduleAccessConfig(row)) as unknown as ModuleField[];
          const canEditModule = canModuleAccess({
            permissions: modulePermissions(row), role: org.role,
            action: "edit", crmAccess: appAccess(org, "crm") });
          return (
            <Card key={mod.id} className={`group relative overflow-hidden p-5 transition hover:-translate-y-0.5 hover:shadow-lg ${query.highlight === mod.id ? "bg-[#eef6ee] ring-2 ring-inset ring-[#176b3a]" : ""}`}>
              <div aria-hidden className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-indigo-500 via-violet-500 to-cyan-400" />
              <Link href={screenHref(mod.slug, { kind: "dashboard" })} data-urbis-highlight={mod.id} className="block">
                <span className="text-3xl">{mod.icon}</span>
                <h3 className="mt-2 flex flex-wrap items-center gap-2 text-lg font-bold text-slate-900 group-hover:text-indigo-700">
                  {mod.name}
                  {query.highlight === mod.id && <JustCreatedBadge updated={query.updated === "1"} />}
                </h3>
                <p className="mt-1 text-sm text-slate-500">
                  {counts.get(mod.id) ?? 0} live records · {fields.length} fields
                  {moduleStatus(mod) !== "published" && (
                    <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-800">
                      {moduleStatus(mod)} — not live
                    </span>
                  )}
                </p>
                <p className="mt-2 truncate text-xs text-slate-400">
                  {fields.map((f) => f.label).join(" · ") || "Title only"}
                </p>
                <p className="mt-3 text-sm font-semibold text-indigo-700">
                  Open dashboard →
                </p>
              </Link>
              <nav aria-label={`${mod.name} screens`}
                className="mt-3 flex flex-wrap gap-1.5 border-t border-slate-100 pt-3">
                {([
                  ["dashboard", "📊 Dashboard"], ["list", "☰ List"],
                  ...(canEditModule ? [["new", "+ New"] as const] : []),
                  ...(manager ? [["design", "🎨 Design"] as const] : []),
                ] as const).map(([kind, label]) => (
                  <Link key={kind}
                    href={screenHref(mod.slug, { kind } as never)}
                    className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-semibold text-slate-700 hover:border-indigo-300 hover:text-indigo-700">
                    {label}
                  </Link>
                ))}
                {manager && (
                  <Link href={screenHref(mod.slug, { kind: "list" }, { testMode: true })}
                    className="rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800">
                    🧪 Test
                  </Link>
                )}
              </nav>
              {manager && moduleStatus(mod) === "draft" && (
                <form action={publishCustomModule} className="mt-3">
                  <input type="hidden" name="module_id" value={mod.id} />
                  <button className="rounded-lg bg-yellow-300 px-3 py-1.5 text-xs font-bold text-emerald-950">
                    Publish module
                  </button>
                </form>
              )}
              {manager && (
                <form action={deleteCustomModule} className="mt-3">
                  <input type="hidden" name="module_id" value={mod.id} />
                  <button className="text-xs font-semibold text-red-500 hover:underline">
                    Delete module
                  </button>
                </form>
              )}
            </Card>
          );
        };
        return (
          <div className="space-y-8">
            {apps.map((app) => (
              <section key={app.key} aria-label={`${app.name} app`}>
                <div className="mb-3 flex flex-wrap items-baseline gap-x-3">
                  <h2 className="text-xl font-bold text-slate-900">📱 {app.name}</h2>
                  <p className="text-sm text-slate-500">
                    App home · {app.modules.length} linked entit
                    {app.modules.length === 1 ? "y" : "ies"} ·{" "}
                    {app.modules.reduce((n, m) => n + (counts.get(m.id) ?? 0), 0)} live records
                    {" "}· {app.modules.map((m) =>
                      `${m.icon} ${m.name} ${counts.get(m.id) ?? 0}`).join(" · ")}
                  </p>
                </div>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {app.modules.map(tile)}
                </div>
              </section>
            ))}
            {standalone.length > 0 && (
              <section aria-label="Standalone modules">
                {apps.length > 0 && (
                  <h2 className="mb-3 text-xl font-bold text-slate-900">🧩 Standalone modules</h2>)}
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {standalone.map(tile)}
                </div>
              </section>
            )}
          </div>
        );
      })()}

      {manager && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">+ Create a module</h2>
          <div className="mt-3 flex flex-wrap gap-2">
            {TEMPLATES.map((t) => (
              <span key={t.name} className="rounded-full bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-600">
                {t.icon} {t.name} idea
              </span>
            ))}
          </div>
          <form action={createCustomModule} className="mt-4 grid gap-4 lg:grid-cols-3">
            <div className="space-y-3">
              <Field label="Module name">
                <input name="name" required placeholder="Properties" className={inputCls} />
              </Field>
              <Field label="Icon (emoji)">
                <input name="icon" placeholder="🏠" maxLength={8} className={inputCls} />
              </Field>
              <SubmitButton pendingText="Creating…"
                className="w-full rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                Create module
              </SubmitButton>
            </div>
            <div className="lg:col-span-2">
              <Field label="Fields — one per line: Label | type | options">
                <textarea name="fields" rows={7} className={`${inputCls} font-mono text-sm`}
                  placeholder={"City|text\nPrice (₹)|number\nStatus|select|Available, Booked, Sold\nVisit date|date\nNotes|textarea"} />
              </Field>
              <p className="mt-2 text-xs text-slate-400">
                Types: text, number, date, select (comma options), checkbox, textarea.
                End a label with * to make it required, e.g. <code>Policy number*|text</code>.
              </p>
            </div>
          </form>
        </Card>
      )}
    </div>
  );
}
