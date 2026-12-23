import Link from "next/link";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { writeFailure } from "@/lib/write-check";
import { PageHeader, Card, inputCls } from "@/components/ui";
import { publishCustomModule } from "../../crm-actions";
import {
  createCustomRecordFromModule, decideCustomApprovalAction,
  deleteCustomRecordFromModule, requestSchemaApprovalAction,
  rollbackSchemaVersionAction, saveModulePermissionsAction,
  updateCustomRecord,
} from "../actions";
import { CustomAppEditor, CustomRecordForm } from "@/components/custom-app-editor";
import { fmtDate } from "@/lib/utils";
import { appAccess } from "@/lib/integration/permissions";
import { canModuleAccess } from "@/lib/custom-apps/plan";
import {
  listCustomApprovals, listSchemaVersions, logicalSlug,
  moduleAccessConfig, modulePermissions, moduleRecordScope,
  moduleStatus, scopeAllowsOwner, scopeOwnerIds, signedCustomFileUrl,
  stripHiddenFieldValues, visibleFieldsForRole, type ModuleRow,
} from "@/lib/custom-apps/service";
import {
  buildReport, customFileName, defaultReports,
} from "@/lib/custom-apps/phase7";
import {
  canOpenModule, computeWidgets, dashboardWidgets, detailScreenFields,
  environmentRecords, filterRecords, filterableFields, formScreenFields,
  isComputedField,
  isFieldVisible, listColumnFields, lookupLinks, moduleAppName, paginate,
  parseScreen, relatedRecords, resolveRecordValues, sanitizeEditorPayload,
  screenFieldType, screenHref, siblingModules, sortRecords,
  PAGE_SIZES, type ScreenConfig, type ScreenField, type ScreenRecord,
} from "@/lib/custom-apps/screens";

const FETCH_LIMIT = 300;

/**
 * Power Apps-style screens for one custom module / app entity:
 *   dashboard ?screen=dashboard   count/group/sum widgets + recent
 *   list      /dashboard/modules/<slug>   search, filters, sort, pages
 *   detail    ?record=<id>        config detailFields, lookup links,
 *                                 related records
 *   form      ?new=1 / ?edit=<id> config form.fields, visibility rules,
 *                                 computed read-only calculated live
 *   design    ?screen=design      visual schema editor (managers):
 *                                 saves the DRAFT, publish is the
 *                                 existing explicit gate
 * Sibling entities of the same app are a tab bar on every screen;
 * test mode (?test=1, managers) previews draft schema + test records
 * and is carried through every link.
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
  const manager = canManage(org.role);
  const testMode = query.test === "1" && manager;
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
  if ((status !== "published" && !manager) || !canView)
    redirect("/dashboard/modules?error=" +
      encodeURIComponent("You do not have access to that module."));
  if (screen.kind === "design" && !manager)
    redirect(`${screenHref(slug, { kind: "list" })}?error=` +
      encodeURIComponent("Only owners, admins and managers can design this app."));
  const canEdit = canModuleAccess({
    permissions: modulePermissions(mod), role: org.role, action: "edit", crmAccess,
  });
  const canDeleteRecords = canModuleAccess({
    permissions: modulePermissions(mod), role: org.role, action: "delete", crmAccess,
  });
  const fields = ((testMode && mod.draft_fields?.length
    ? mod.draft_fields : mod.fields) ?? []) as ScreenField[];
  const config = (testMode
    ? { ...(mod.config ?? {}), ...(mod.draft_config ?? {}) }
    : (mod.config ?? {})) as ScreenConfig;
  // Field-level role visibility (permissions layer): hidden fields
  // never render on list/detail/form for this role.
  const displayFields = visibleFieldsForRole(
    fields as never, org.role, moduleAccessConfig(mod, testMode),
  ) as unknown as ScreenField[];
  const appName = moduleAppName(mod);
  const hasDraft = !!mod.draft_fields?.length;

  const [{ data: records }, { data: contacts }, { data: accounts }, { data: allModules }] =
    await Promise.all([
      supabase.from("custom_records")
        .select("*, contacts(first_name, last_name), accounts(name)")
        .eq("org_id", org.orgId).eq("module_id", mod.id)
        .eq("environment", testMode ? "test" : "live")
        .order("created_at", { ascending: false }).limit(FETCH_LIMIT)
        .then((r) => r, () => ({ data: null }))
        .then(async (r) => r.data ? r : supabase.from("custom_records")
          // Pre-migration: no environment column; env filter below.
          .select("*, contacts(first_name, last_name), accounts(name)")
          .eq("org_id", org.orgId).eq("module_id", mod.id)
          .order("created_at", { ascending: false }).limit(FETCH_LIMIT)
          .then((x) => x, () => ({ data: null }))),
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
  const recordScope = moduleRecordScope(mod, testMode);
  const actorScope = { userId: org.userId, role: org.role };
  // Record-owner scope applies to EVERY screen (list/detail/
  // dashboard/edit), not just the checked write paths.
  const visible = environmentRecords(
    allRecords as unknown as ScreenRecord[], testMode,
  ).filter((r) => scopeAllowsOwner(
    actorScope, recordScope,
    (r as unknown as Record<string, unknown>).owner_id as string | null));
  const filters: Record<string, string> = {};
  for (const f of filterableFields(displayFields))
    if (query[`f_${f.key}`]) filters[f.key] = query[`f_${f.key}`]!;
  const filtered = filterRecords(visible, displayFields, { q: query.q, filters });
  const sortKey = query.sort && (query.sort === "title" || query.sort === "created_at" ||
    displayFields.some((f) => f.key === query.sort)) ? query.sort : "created_at";
  const sortDir = query.dir === "asc" ? "asc" as const : "desc" as const;
  const sorted = sortRecords(filtered, fields, sortKey, sortDir);
  const page = paginate(sorted, query.page, query.per);
  const listColumns = listColumnFields(displayFields, config).slice(0, 6);
  const widgets = computeWidgets(
    dashboardWidgets(displayFields, config, mod.name), fields, visible);

  // Lookup options + titles: records of the target entity (same env).
  const modulesByLogical = new Map(modules.map((m) => [logicalSlug(m), m]));
  const lookupOptions: Record<string, { id: string; title: string }[]> = {};
  const recordTitleById = new Map<string, string>();
  for (const f of displayFields.filter((x) =>
      ["lookup", "many-to-many"].includes(screenFieldType(x)) && x.lookupEntity)) {
    const target = modulesByLogical.get(f.lookupEntity!);
    // Titles of a module this role cannot open (or records outside
    // its scope) never leak through lookup options/detail labels.
    if (!target || !canOpenModule(target, actor)) {
      lookupOptions[f.key] = []; continue;
    }
    const { data: targetRecords } = await supabase.from("custom_records")
      .select("id, title, environment, is_sample, owner_id")
      .eq("org_id", org.orgId).eq("module_id", target.id)
      .order("created_at", { ascending: false }).limit(200)
      .then((r) => r, () => ({ data: null }));
    const targetScope = moduleRecordScope(target, testMode);
    const opts = environmentRecords(
      (targetRecords ?? []) as unknown as ScreenRecord[], testMode)
      .filter((r) => scopeAllowsOwner(actorScope, targetScope, r.owner_id))
      .map((r) => ({ id: String(r.id), title: String(r.title) }));
    lookupOptions[f.key] = opts;
    for (const o of opts) recordTitleById.set(o.id, o.title);
  }

  const currentId = screen.kind === "detail" || screen.kind === "edit"
    ? screen.recordId : null;
  const current = currentId
    ? visible.find((r) => String(r.id) === currentId) ?? null : null;
  if (currentId && !current)
    redirect(`${screenHref(slug, { kind: "list" }, { testMode })}${testMode ? "&" : "?"}error=` +
      encodeURIComponent("That record is not in this list (it may be a test record — toggle test mode)."));
  const currentRow = current as unknown as Record<string, unknown> | null;
  const recordApprovals = screen.kind === "detail" && current
    ? await listCustomApprovals(supabase, org.orgId, mod.id, String(current.id))
    : [];
  const schemaApprovals = screen.kind === "design" && manager
    ? (await listCustomApprovals(supabase, org.orgId, mod.id))
        .filter((a) => a.kind === "schema")
    : [];
  const schemaVersions = screen.kind === "design" && manager
    ? await listSchemaVersions(supabase, org.orgId, mod.id) : [];
  const reportSpecs = (config as { reports?: never[] }).reports?.length
    ? (config as { reports: Parameters<typeof buildReport>[0][] }).reports
    : defaultReports(mod.name, displayFields as never);
  const reports = screen.kind === "dashboard"
    ? reportSpecs.map((spec) => buildReport(spec, visible as never)) : [];
  const signedFiles = new Map<string, string>();
  if (screen.kind === "detail" && currentRow) {
    const vals = (currentRow.values ?? {}) as Record<string, unknown>;
    for (const f of displayFields)
      if (screenFieldType(f) === "file" && typeof vals[f.key] === "string") {
        const url = await signedCustomFileUrl(
          supabase, org.orgId, String(vals[f.key]));
        if (url) signedFiles.set(f.key, url);
      }
  }

  let related: ReturnType<typeof relatedRecords> = [];
  if (screen.kind === "detail" && current) {
    const pointing = modules.filter((m) => m.id !== mod.id &&
      (((testMode && m.draft_fields?.length ? m.draft_fields : m.fields) ?? []) as ScreenField[])
        .some((f) => screenFieldType(f) === "lookup" && f.lookupEntity === logicalSlug(mod)));
    const byModule = new Map<string, ScreenRecord[]>();
    await Promise.all(pointing.map(async (m) => {
      const { data } = await supabase.from("custom_records")
        .select("id, module_id, title, values, environment, is_sample, created_at, owner_id")
        .eq("org_id", org.orgId).eq("module_id", m.id)
        .order("created_at", { ascending: false }).limit(FETCH_LIMIT)
        .then((r) => r, () => ({ data: null }));
      byModule.set(m.id, (data ?? []) as unknown as ScreenRecord[]);
    }));
    related = relatedRecords(current, mod, modules, byModule, actor, {
      testMode, userId: org.userId,
      scopeOwnerIdsByModule: new Map(modules.map((m) => [m.id,
        scopeOwnerIds(actorScope, moduleRecordScope(m, testMode))])),
      visibleFieldKeysByModule: new Map(modules.map((m) => [m.id,
        visibleFieldsForRole(
          ((testMode && m.draft_fields?.length ? m.draft_fields : m.fields) ?? []) as never,
          org.role, moduleAccessConfig(m, testMode),
        ).map((f) => f.key)])),
    });
  }

  const href = (s: Parameters<typeof screenHref>[1]) =>
    screenHref(slug, s, { testMode });
  const valueText = (f: ScreenField, v: unknown): string =>
    v === true ? "✓ Yes" : v === false ? "—"
    : screenFieldType(f) === "file" ? `📎 ${customFileName(String(v))}`
    : screenFieldType(f) === "many-to-many" && Array.isArray(v)
      ? v.map((id) => recordTitleById.get(String(id)) ?? "Linked record").join(", ")
    : Array.isArray(v) ? v.map(String).join(", ")
    : screenFieldType(f) === "lookup"
      ? recordTitleById.get(String(v)) ?? "Linked record"
    : screenFieldType(f) === "currency"
      ? `₹${Number(v).toLocaleString("en-IN")}`
    : screenFieldType(f) === "computed" && Number.isFinite(Number(v))
      ? Number(v).toLocaleString("en-IN")
    : screenFieldType(f) === "datetime"
      ? String(v).replace("T", " ").slice(0, 16)
    : String(v);

  /* Visual-editor save: writes the DRAFT only. There is no existing
   * schema-draft action in modules/actions.ts (record + permissions
   * only), so this inline action fills that gap in-page; publishing
   * still goes through the existing publishCustomModule gate, which
   * promotes draft_fields/draft_config to live. */
  async function saveModuleDraft(formData: FormData) {
    "use server";
    const org2 = await getOrgContext();
    if (!org2) redirect("/onboarding");
    const back = (key: string, msg: string) =>
      `/dashboard/modules/${slug}?screen=design&${key}=${encodeURIComponent(msg)}`;
    if (!canManage(org2!.role))
      redirect(back("error", "Only owners, admins and managers can design this app."));
    let raw: unknown = null;
    try { raw = JSON.parse(String(formData.get("payload") ?? "")); } catch { /* below */ }
    const checked = sanitizeEditorPayload(raw);
    if (!checked.ok) redirect(back("error", checked.errors.join(" ")));
    const supabase2 = await createClient();
    const { data: row } = await supabase2.from("custom_modules").select("*")
      .eq("org_id", org2!.orgId).eq("slug", slug).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    if (!row) redirect("/dashboard/modules");
    const existing = row as ModuleRow;
    if (moduleStatus(existing) === "archived")
      redirect(back("error", "This module is archived — restore it before designing."));
    const base = (existing.draft_config && Object.keys(existing.draft_config).length
      ? existing.draft_config : existing.config ?? {}) as ScreenConfig;
    const p = checked.ok ? checked.payload : null;
    const singular = existing.name.replace(/s$/, "");
    const draftConfig: ScreenConfig = {
      ...base,
      views: {
        ...(base.views ?? {}),
        listColumns: p!.views.listColumns,
        detailFields: p!.views.detailFields,
        searchable: (base.views?.searchable ?? [])
          .filter((k) => p!.fields.some((f) => f.key === k)),
      },
      form: p!.form,
      dashboard: p!.dashboard,
      screens: [
        { kind: "list", title: existing.name, fields: p!.views.listColumns },
        { kind: "detail", title: singular, fields: p!.views.detailFields },
        { kind: "form", title: `New ${singular}`, fields: p!.form.fields, mode: "new" },
        { kind: "form", title: `Edit ${singular}`, fields: p!.form.fields, mode: "edit" },
        { kind: "dashboard", title: `${existing.name} dashboard`, fields: [], widgets: p!.dashboard.widgets },
      ],
    };
    const saved = await supabase2.from("custom_modules")
      .update({ draft_fields: p!.fields, draft_config: draftConfig })
      .eq("org_id", org2!.orgId).eq("id", existing.id).select("id");
    const saveFailure = writeFailure(saved, "Could not save the draft");
    if (saveFailure)
      redirect(back("error",
        saved.error && /draft_|config|schema cache|column/i.test(saved.error.message)
          ? "Draft columns not found yet. Apply migration 20261219170000_custom_apps.sql in Supabase, wait ~30 seconds, then save again."
          : `${saveFailure} The draft was NOT saved.`));
    revalidatePath(`/dashboard/modules/${slug}`);
    revalidatePath("/dashboard/modules");
    redirect(back("done",
      "Draft saved — live schema unchanged. Preview it in test mode, then Publish."));
  }

  const tabs: { kind: "dashboard" | "list" | "new" | "design"; label: string }[] = [
    { kind: "dashboard", label: "📊 Dashboard" },
    { kind: "list", label: `☰ ${mod.name}` },
    ...(canEdit || testMode ? [{ kind: "new" as const, label: "+ New" }] : []),
    ...(manager ? [{ kind: "design" as const, label: "🎨 Design" }] : []),
  ];
  const activeTab = screen.kind === "detail" || screen.kind === "edit"
    ? "list" : screen.kind;
  const listParams = (over: Record<string, string>) => {
    const q = new URLSearchParams();
    if (testMode) q.set("test", "1");
    if (query.q) q.set("q", query.q);
    for (const [k, v] of Object.entries(filters)) q.set(`f_${k}`, v);
    q.set("sort", sortKey); q.set("dir", sortDir); q.set("per", String(page.per));
    for (const [k, v] of Object.entries(over)) q.set(k, v);
    return `/dashboard/modules/${slug}?${q.toString()}`;
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title={`${mod.icon} ${mod.name}`}
        sub={`${appName ? `${appName} · ` : ""}${visible.length} ${testMode ? "test" : "live"} record(s)${status !== "published" ? ` · ${status} (not live)` : ` · v${mod.version ?? 1}`}${hasDraft && status === "published" ? " · unpublished draft" : ""}`}
        action={
          <span className="flex flex-wrap gap-2">
            {(canEdit || testMode) && screen.kind !== "new" && (
              <Link href={href({ kind: "new" })}
                className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                + New {mod.name.replace(/s$/, "")}
              </Link>
            )}
            {manager && (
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
        <nav aria-label={appName ? `${appName} apps` : "Sibling apps"}
          className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold uppercase tracking-wide text-slate-400">
            {appName ?? "App"}
          </span>
          {siblings.map((m) => (
            <Link key={m.id} href={screenHref(m.slug, { kind: "dashboard" }, { testMode })}
              aria-current={m.id === mod.id ? "page" : undefined}
              className={`rounded-full px-4 py-2 text-sm font-semibold ${m.id === mod.id
                ? "bg-indigo-600 text-white"
                : "border border-slate-200 bg-white text-slate-700 hover:border-indigo-300"}`}>
              {m.icon} {m.name}
            </Link>
          ))}
        </nav>
      )}
      <nav aria-label={`${mod.name} screens`}
        className="flex flex-wrap gap-1 border-b border-slate-200">
        {tabs.map((t) => (
          <Link key={t.kind} href={href({ kind: t.kind })}
            aria-current={activeTab === t.kind ? "page" : undefined}
            className={`-mb-px rounded-t-xl px-4 py-2.5 text-sm font-semibold ${activeTab === t.kind
              ? "border border-b-white border-slate-200 bg-white text-indigo-700"
              : "text-slate-500 hover:bg-slate-50 hover:text-slate-800"}`}>
            {t.label}
          </Link>
        ))}
      </nav>
      {query.done && <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">{query.done}</p>}
      {query.error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{query.error}</p>}
      {testMode && (
        <p className="rounded-xl bg-amber-100 px-4 py-3 text-sm font-semibold text-amber-900">
          🧪 TEST MODE — preview screens with the draft schema and sample/test
          records only. They are excluded from live lists, global search and
          analytics, and never fire workflows.
        </p>
      )}
      {status === "draft" && screen.kind !== "design" && (
        <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
          This module is a <b>draft</b> — publish it from the Design tab (or its
          Urbis AI build project) before adding live records. Test records are allowed here.
        </p>
      )}
      {allRecords.length >= FETCH_LIMIT && screen.kind !== "design" && (
        <p className="rounded-xl bg-slate-100 px-4 py-3 text-sm text-slate-600">
          Showing screens over the {FETCH_LIMIT} most recent records fetched —
          older records exist beyond this window and are not in these counts,
          search or pages yet.
        </p>
      )}

      {screen.kind === "design" ? (
        <div className="space-y-6">
        <CustomAppEditor
          moduleName={mod.name}
          initialFields={(hasDraft ? mod.draft_fields : mod.fields ?? []) as ScreenField[]}
          initialConfig={(mod.draft_config && Object.keys(mod.draft_config).length
            ? mod.draft_config : mod.config ?? {}) as ScreenConfig}
          liveFields={(mod.fields ?? []) as ScreenField[]}
          lookupEntities={modules.map((m) => ({
            slug: logicalSlug(m), name: m.name,
          }))}
          saveAction={saveModuleDraft}
          publishAction={publishCustomModule}
          moduleId={mod.id}
          hasUnpublishedDraft={hasDraft}
          note="Design saves a draft — the live app keeps the published schema until you Publish below. Preview the draft any time with Test mode."
        />
        {manager && (() => {
          const access = moduleAccessConfig(mod, true);
          const defaults: Record<string, string[]> = {
            view: ["owner", "admin", "manager", "rep", "viewer"],
            edit: ["owner", "admin", "manager", "rep"],
            delete: ["owner", "admin", "manager"],
          };
          const roles = ["owner", "admin", "manager", "rep", "viewer"];
          const permFields = ((mod.draft_fields?.length ? mod.draft_fields : mod.fields) ?? []) as
            { key: string; label: string; visibleRoles?: string[] }[];
          return (
            <Card className="p-5">
              <h2 className="font-semibold text-slate-900">Permissions</h2>
              <p className="mt-1 text-sm text-slate-500">
                Who can view, edit and delete {mod.name} records, which roles see each
                field, and whether people see all records or only their own. Saving
                writes the draft — publish the module to make permissions live.
                Owners and admins always keep full access.
              </p>
              <form action={saveModulePermissionsAction.bind(null, slug)} className="mt-4 grid gap-5">
                <input type="hidden" name="permissions_editor" value="1" />
                <input type="hidden" name="field_visibility_editor" value="1" />
                {(["view", "edit", "delete"] as const).map((action) => (
                  <fieldset key={action} className="rounded-2xl border border-slate-200 p-4">
                    <legend className="px-1 text-xs font-bold uppercase tracking-widest text-slate-400">
                      Can {action} records
                    </legend>
                    <div className="flex flex-wrap gap-4">
                      {roles.map((role) => (
                        <label key={role} className="flex items-center gap-2 text-sm capitalize text-slate-700">
                          <input type="checkbox" name={`${action}_roles`} value={role}
                            defaultChecked={(access.permissions?.[action] ?? defaults[action]).includes(role)}
                            className="h-4 w-4 rounded" /> {role}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                ))}
                <label className="grid max-w-sm gap-1 text-sm font-medium text-slate-700">
                  Record scope
                  <select name="record_scope" defaultValue={access.recordScope ?? "org"} className={inputCls}>
                    <option value="org">Everyone sees all records</option>
                    <option value="own">People see only their own records</option>
                    <option value="team">Team records</option>
                  </select>
                </label>
                {permFields.length > 0 && (
                  <fieldset className="rounded-2xl border border-slate-200 p-4">
                    <legend className="px-1 text-xs font-bold uppercase tracking-widest text-slate-400">
                      Field visibility (roles that can see each field)
                    </legend>
                    <div className="grid gap-3">
                      {permFields.map((f) => {
                        const visible = access.fieldVisibility && f.key in access.fieldVisibility
                          ? access.fieldVisibility[f.key]
                          : f.visibleRoles?.length ? f.visibleRoles : roles;
                        return (
                          <div key={f.key} className="flex flex-wrap items-center gap-x-4 gap-y-1">
                            <input type="hidden" name="field_keys" value={f.key} />
                            <span className="min-w-36 text-sm font-medium text-slate-800">{f.label}</span>
                            {roles.map((role) => (
                              <label key={role} className="flex items-center gap-1.5 text-sm capitalize text-slate-600">
                                <input type="checkbox" name={`field_visible__${f.key}`} value={role}
                                  defaultChecked={visible.includes(role)} className="h-4 w-4 rounded" /> {role}
                              </label>
                            ))}
                          </div>
                        );
                      })}
                    </div>
                    <p className="mt-2 text-xs text-slate-400">Untick every role to make a field owner/admin-only.</p>
                  </fieldset>
                )}
                <label className="flex items-center gap-2 text-sm font-medium text-amber-800">
                  <input type="checkbox" name="approve_widening" className="h-4 w-4 rounded" />
                  I approve widening access (required only when this save gives a role more access than it has now)
                </label>
                <div>
                  <button className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                    Save permissions to draft
                  </button>
                </div>
              </form>
            </Card>
          );
        })()}
        {manager && (
          <Card className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold text-slate-900">
                Schema versions &amp; approval
              </h2>
              <form action={requestSchemaApprovalAction.bind(null, slug)}>
                <button className="rounded-lg border border-indigo-300 bg-white px-3 py-1.5 text-xs font-bold text-indigo-700 hover:bg-indigo-50">
                  Request schema approval
                </button>
              </form>
            </div>
            <p className="mt-1 text-sm text-slate-500">
              Every publish snapshots the schema. Rolling back restores a
              version into the draft — publishing still goes through the
              explicit publish gate, and destructive changes still need
              the approval tick.
            </p>
            {schemaVersions.length ? (
              <ul className="mt-3 divide-y divide-slate-100">
                {schemaVersions.map((v) => (
                  <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                    <span>
                      <b>v{v.version}</b>{" "}
                      <span className="text-slate-400">
                        {fmtDate(v.created_at)} · {v.schema_hash.slice(0, 8)}
                        {v.note ? ` · ${v.note}` : ""}
                      </span>
                    </span>
                    <form action={rollbackSchemaVersionAction.bind(null, slug)}>
                      <input type="hidden" name="version_id" value={v.id} />
                      <button className="font-semibold text-indigo-700 hover:underline">
                        Restore to draft
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-sm text-slate-400">
                No snapshots yet — they appear after the next publish
                (Phase 7 migration must be applied).
              </p>
            )}
            {schemaApprovals.length > 0 && (
              <ul className="mt-4 space-y-2">
                {schemaApprovals.map((a) => (
                  <li key={a.id} className="rounded-xl bg-slate-50 p-3 text-sm ring-1 ring-slate-200">
                    <span className="font-medium text-slate-800">{a.title}</span>{" "}
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-800">
                      {a.status}
                    </span>
                    {a.detail && (
                      <pre className="mt-1 whitespace-pre-wrap text-xs text-slate-500">{a.detail}</pre>
                    )}
                    {a.status === "pending" && (
                      <form action={decideCustomApprovalAction.bind(null, slug)}
                        className="mt-2 flex gap-2">
                        <input type="hidden" name="approval_id" value={a.id} />
                        <button name="decision" value="approved"
                          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white">
                          Approve schema
                        </button>
                        <button name="decision" value="rejected"
                          className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white">
                          Reject
                        </button>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        )}
        </div>
      ) : screen.kind === "dashboard" ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold text-slate-900">
              {mod.name} dashboard{testMode ? " (test records)" : ""}
            </h2>
            {manager && (
              <Link href={`${href({ kind: "design" })}#widgets`}
                className="text-sm font-semibold text-indigo-700 hover:underline">
                🎨 Edit widgets
              </Link>
            )}
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {widgets.map((w) => (
              <Card key={w.kind + w.label} className="p-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">{w.label}</p>
                {w.kind === "group_by" ? (
                  <ul className="mt-2 space-y-1.5 text-sm text-slate-700">
                    {(w.groups ?? []).map((g) => (
                      <li key={g.key}>
                        <span className="flex justify-between gap-2">
                          <span className="truncate">{g.key}</span><b>{g.count}</b>
                        </span>
                        <span aria-hidden className="mt-0.5 block h-1.5 rounded-full bg-slate-100">
                          <span className="block h-full rounded-full bg-indigo-500"
                            style={{ width: `${w.value ? Math.round((g.count / w.value) * 100) : 0}%` }} />
                        </span>
                      </li>
                    ))}
                    {!w.groups?.length && <li className="text-slate-400">No records yet</li>}
                  </ul>
                ) : (
                  <p className="mt-1 text-3xl font-bold text-slate-900">
                    {w.kind === "sum" &&
                      fields.find((f) => f.key === w.field &&
                        screenFieldType(f) === "currency") ? "₹" : ""}
                    {w.value.toLocaleString("en-IN")}
                  </p>
                )}
              </Card>
            ))}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {reports.map((report) => (
              <Card key={report.spec.id} className="p-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                  {report.spec.title}
                </p>
                {report.spec.chart === "number" || !report.series.length ? (
                  <p className="mt-1 text-3xl font-bold text-slate-900">
                    {report.value.toLocaleString("en-IN")}
                  </p>
                ) : (
                  <ul className="mt-2 space-y-1.5 text-sm text-slate-700">
                    {report.series.slice(0, 12).map((point) => (
                      <li key={point.key}>
                        <span className="flex justify-between gap-2">
                          <span className="truncate">{point.key}</span>
                          <b>{point.value.toLocaleString("en-IN")}
                            {report.spec.chart === "pie"
                              ? ` (${Math.round(point.share * 100)}%)` : ""}</b>
                        </span>
                        <span aria-hidden className="mt-0.5 block h-2 rounded-full bg-slate-100">
                          <span className="block h-full rounded-full bg-emerald-500"
                            style={{ width: `${Math.max(2, Math.round(point.share * 100))}%` }} />
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-2 text-xs text-slate-400">
                  {report.total} live record(s) · {report.spec.kind.replace("_", " ")}
                  {testMode ? " · test records excluded from reports" : ""}
                </p>
              </Card>
            ))}
          </div>
          <Card className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold text-slate-900">Recent {mod.name}</h3>
              <Link href={href({ kind: "list" })}
                className="text-sm font-semibold text-indigo-700 hover:underline">
                Open list →
              </Link>
            </div>
            <ul className="mt-2 divide-y divide-slate-100">
              {visible.slice(0, 5).map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-3 py-2.5">
                  <Link href={href({ kind: "detail", recordId: r.id })}
                    className="font-medium text-indigo-700 hover:underline">
                    {r.title}
                    {r.is_sample && (
                      <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-800">SAMPLE · TEST</span>
                    )}
                  </Link>
                  <span className="text-xs text-slate-400">
                    {r.created_at ? fmtDate(r.created_at) : ""}
                  </span>
                </li>
              ))}
              {visible.length === 0 && (
                <li className="py-6 text-center text-sm text-slate-500">
                  No {testMode ? "test" : "live"} records yet
                  {(canEdit || testMode) ? " — add the first with + New." : "."}
                </li>
              )}
            </ul>
          </Card>
        </div>
      ) : screen.kind === "detail" && current && currentRow ? (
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
                  <details>
                    <summary className="cursor-pointer font-semibold text-red-500 hover:underline">Delete</summary>
                    <form action={deleteCustomRecordFromModule.bind(null, slug)} className="mt-2">
                      <input type="hidden" name="record_id" value={String(currentRow.id)} />
                      {testMode && <input type="hidden" name="environment" value="test" />}
                      <p className="text-sm text-slate-600">Are you sure? This permanently deletes “{String(currentRow.title)}”.</p>
                      <button className="mt-2 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700">Yes, delete record</button>
                    </form>
                  </details>
                )}
              </span>
            </div>
            {(() => {
              const contact = currentRow.contacts as unknown as
                { first_name: string; last_name: string } | null;
              const account = currentRow.accounts as unknown as { name: string } | null;
              const values = resolveRecordValues(
                fields, currentRow.values as Record<string, unknown>);
              const links = new Map(lookupLinks(current, fields, modules, actor, {
                  testMode, visibleFieldKeys: displayFields.map((f) => f.key),
                }).map((l) => [l.field.key, l]));
              const shown = detailScreenFields(displayFields, config)
                .filter((f) => isFieldVisible(f, values, { role: org.role }) &&
                  values[f.key] !== undefined && values[f.key] !== "" &&
                  !(Array.isArray(values[f.key]) && !(values[f.key] as unknown[]).length));
              return (
                <>
                  {(contact || account) && (
                    <p className="mt-1 text-sm text-slate-500">
                      {contact ? `👤 ${contact.first_name} ${contact.last_name}` : ""}
                      {account ? ` · 🏢 ${account.name}` : ""}
                    </p>
                  )}
                  {shown.length ? (
                    <dl className="mt-4 grid gap-x-8 gap-y-3 sm:grid-cols-2">
                      {shown.map((f) => {
                        const link = links.get(f.key);
                        return (
                          <div key={f.key}>
                            <dt className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                              {f.label}{isComputedField(f) ? " · calculated" : ""}
                            </dt>
                            <dd className="mt-0.5 text-slate-800">
                              {screenFieldType(f) === "file" && signedFiles.get(f.key) ? (
                                <a href={signedFiles.get(f.key)} target="_blank"
                                  rel="noreferrer"
                                  className="font-semibold text-indigo-700 hover:underline">
                                  {valueText(f, values[f.key])} — open file ↗
                                </a>
                              ) : link?.href ? (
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
                  ) : (
                    <p className="mt-4 text-sm text-slate-500">
                      No field values on this record yet.
                    </p>
                  )}
                </>
              );
            })()}
          </Card>
          {recordApprovals.length > 0 && (
            <Card className="p-5">
              <h3 className="font-semibold text-slate-900">Approvals</h3>
              <ul className="mt-3 space-y-3">
                {recordApprovals.map((a) => (
                  <li key={a.id} className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
                    <p className="text-sm font-medium text-slate-800">
                      {a.title}{" "}
                      <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${a.status === "approved" ? "bg-emerald-100 text-emerald-800" : a.status === "rejected" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-800"}`}>
                        {a.status}
                      </span>
                    </p>
                    {a.decision_note && (
                      <p className="mt-1 text-sm text-slate-500">{a.decision_note}</p>
                    )}
                    {a.status === "pending" && (
                      <form action={decideCustomApprovalAction.bind(null, slug)}
                        className="mt-2 flex flex-wrap items-center gap-2">
                        <input type="hidden" name="approval_id" value={a.id} />
                        <input type="hidden" name="record_id" value={String(currentRow.id)} />
                        <input name="decision_note" placeholder="Decision note (optional)"
                          className={`${inputCls} w-auto flex-1`} />
                        <button name="decision" value="approved"
                          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700">
                          Approve
                        </button>
                        <button name="decision" value="rejected"
                          className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700">
                          Reject
                        </button>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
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
            {(canEdit || testMode) ? (() => {
              const formFields = formScreenFields(displayFields, config);
              // Computed fields stay out of the stored form config
              // (read-only); show them calculated live at the end.
              const withComputed = [...formFields,
                ...displayFields.filter((f) => isComputedField(f) &&
                  !formFields.some((x) => x.key === f.key))];
              return (
                <CustomRecordForm
                  fields={withComputed}
                  action={screen.kind === "edit"
                    ? updateCustomRecord.bind(null, slug)
                    : createCustomRecordFromModule.bind(null, slug)}
                  submitLabel={screen.kind === "edit" ? "Save changes"
                    : `Add ${testMode ? "test " : ""}record`}
                  cancelHref={screen.kind === "edit" && currentRow
                    ? href({ kind: "detail", recordId: String(currentRow.id) })
                    : href({ kind: "list" })}
                  initialTitle={currentRow ? String(currentRow.title) : ""}
                  initialValues={stripHiddenFieldValues(
                    fields as never,
                    (currentRow?.values ?? {}) as Record<string, unknown>,
                    org.role, moduleAccessConfig(mod, testMode))}
                  recordId={currentRow ? String(currentRow.id) : undefined}
                  testMode={testMode}
                  lookupOptions={lookupOptions}
                  contacts={(contacts ?? []).map((c) => ({
                    id: c.id, label: `${c.first_name} ${c.last_name}`,
                  }))}
                  accounts={(accounts ?? []).map((a) => ({ id: a.id, label: a.name }))}
                  initialContactId={String(currentRow?.contact_id ?? "")}
                  initialAccountId={String(currentRow?.account_id ?? "")}
                  userRole={org.role}
                />
              );
            })() : (
              <p className="mt-3 text-sm text-slate-500">
                Your role can view these records but not add or edit them.
              </p>
            )}
          </Card>
        </div>
      ) : (
        <>
          <form method="get" className="flex flex-wrap gap-2">
            {testMode && <input type="hidden" name="test" value="1" />}
            <input name="q" defaultValue={query.q ?? ""} placeholder={`Search ${mod.name.toLowerCase()}…`}
              className={`${inputCls} min-w-52 flex-1`} />
            {filterableFields(displayFields).map((f) => (
              <select key={f.key} name={`f_${f.key}`} aria-label={`Filter by ${f.label}`}
                defaultValue={filters[f.key] ?? ""} className={`${inputCls} w-auto`}>
                <option value="">{f.label}: all</option>
                {(f.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            ))}
            <select name="sort" aria-label="Sort by" defaultValue={sortKey}
              className={`${inputCls} w-auto`}>
              <option value="created_at">Sort: created</option>
              <option value="title">Sort: title</option>
              {displayFields.map((f) => (
                <option key={f.key} value={f.key}>Sort: {f.label}</option>
              ))}
            </select>
            <select name="dir" aria-label="Sort direction" defaultValue={sortDir}
              className={`${inputCls} w-auto`}>
              <option value="desc">Newest / Z→A</option>
              <option value="asc">Oldest / A→Z</option>
            </select>
            <select name="per" aria-label="Records per page" defaultValue={String(page.per)}
              className={`${inputCls} w-auto`}>
              {PAGE_SIZES.map((n) => <option key={n} value={n}>{n} / page</option>)}
            </select>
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
          <p className="text-sm text-slate-500" aria-live="polite">
            {page.total === 0 ? "No records"
              : `Showing ${page.from}–${page.to} of ${page.total}`} {testMode ? "test" : "live"} record(s)
            {(query.q || Object.keys(filters).length > 0) ? " matching your search/filters" : ""}
            {page.pages > 1 ? ` · page ${page.page} of ${page.pages}` : ""}.
          </p>
          <Card className="divide-y divide-slate-100">
            {page.rows.map((record) => {
              const row = record as unknown as Record<string, unknown>;
              const values = resolveRecordValues(
                fields, row.values as Record<string, unknown>);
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
                        <details>
                          <summary className="cursor-pointer font-semibold text-red-500 hover:underline">Delete</summary>
                          <form action={deleteCustomRecordFromModule.bind(null, slug)} className="mt-2">
                            <input type="hidden" name="record_id" value={String(row.id)} />
                            {testMode && <input type="hidden" name="environment" value="test" />}
                            <p className="text-sm text-slate-600">Are you sure? This permanently deletes “{String(row.title)}”.</p>
                            <button className="mt-2 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700">Yes, delete record</button>
                          </form>
                        </details>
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
                      {listColumns.filter((f) =>
                        values[f.key] !== undefined && values[f.key] !== "" &&
                        !(Array.isArray(values[f.key]) &&
                          !(values[f.key] as unknown[]).length))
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
            {page.total === 0 && (
              <p className="px-5 py-10 text-center text-sm text-slate-500">
                {visible.length > 0
                  ? "No records match your search/filters — clear them to see everything."
                  : testMode
                    ? "No test records yet — seed samples from its Urbis AI build project or add one with + New."
                    : "No live records yet — add the first one with + New."}
              </p>
            )}
          </Card>
          {page.pages > 1 && (
            <nav aria-label="List pages" className="flex flex-wrap items-center gap-2">
              {page.page > 1 && (
                <Link href={listParams({ page: String(page.page - 1) })}
                  className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700">
                  ← Previous
                </Link>
              )}
              {Array.from({ length: page.pages }, (_, i) => i + 1)
                .filter((n) => n === 1 || n === page.pages ||
                  Math.abs(n - page.page) <= 2)
                .map((n, i, arr) => (
                  <span key={n} className="flex items-center gap-2">
                    {i > 0 && arr[i - 1] < n - 1 && <span className="text-slate-400">…</span>}
                    <Link href={listParams({ page: String(n) })}
                      aria-current={n === page.page ? "page" : undefined}
                      className={`rounded-xl px-3.5 py-2 text-sm font-semibold ${n === page.page
                        ? "bg-indigo-600 text-white"
                        : "border border-slate-300 bg-white text-slate-700 hover:border-indigo-300"}`}>
                      {n}
                    </Link>
                  </span>
                ))}
              {page.page < page.pages && (
                <Link href={listParams({ page: String(page.page + 1) })}
                  className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700">
                  Next →
                </Link>
              )}
            </nav>
          )}
        </>
      )}
    </div>
  );
}
