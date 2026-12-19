import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { canManage, getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, DoneErrorBanner } from "@/components/ui";
import {
  getOrCreateThread,
  getProject,
  listMessages,
  listVersions,
} from "@/lib/studio/projects";
import {
  classifyStudioError,
  STUDIO_MIGRATION_FILE,
  type ProjectStatus,
} from "@/lib/studio/types";
import {
  archiveStudioProject,
  deleteStudioProject,
  sendStudioMessage,
} from "../actions";
import {
  applyProposalAction, buildSiteAction, discardProposalAction,
  generatePlanAction, publishSiteAction, rollbackVersionAction,
} from "../build-actions";
import {
  applyFormProposalAction, discardFormProposalAction,
  generateFormDraftAction, publishStudioFormAction,
} from "../form-actions";
import { DynamicFormFields } from "@/components/dynamic-form-fields";
import {
  draftFieldsOf, draftSettingsOf, formIdFromArtifact, formStatusOf,
  hasUnpublishedChanges, loadForm,
} from "@/lib/forms/publish";
import { mappingSummary } from "@/lib/forms/schema";
import { validateFormSchema } from "@/lib/forms/validate";
import {
  applyAppProposalAction, buildCustomAppDraftAction,
  clearCustomAppSamplesAction, discardAppProposalAction,
  generateCustomAppPlanAction, publishCustomAppAction,
  rollbackCustomAppAction, seedCustomAppSamplesAction,
} from "../app-actions";
import {
  diffSchema, planFromProject, validateAppPlan,
} from "@/lib/custom-apps/plan";
import {
  loadModulesByIds, logicalSlug, moduleStatus,
} from "@/lib/custom-apps/service";

const STATUS_TONE: Record<ProjectStatus, "slate" | "green" | "amber" | "red" | "indigo" | "cyan"> = {
  idea: "slate",
  planning: "indigo",
  building: "cyan",
  needs_review: "amber",
  testing: "amber",
  published: "green",
  paused: "slate",
  failed: "red",
  archived: "slate",
};

export default async function StudioProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ done?: string; error?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const { id } = await params;
  const sp = await searchParams;
  const supabase = await createClient();
  const actor = { orgId: org.orgId, userId: org.userId, role: org.role };
  const editable = canManage(org.role);

  const projectResult = await getProject(supabase, org.orgId, id);
  if (!projectResult.ok) {
    const missing =
      classifyStudioError(projectResult.error) === "migration_missing";
    return (
      <div className="mx-auto max-w-5xl space-y-6">
        <PageHeader title="Studio project" sub="Persistent build project" />
        <Card>
          <p className={`text-sm ${missing ? "text-amber-800" : "text-red-800"}`}>
            {missing
              ? `Studio tables not found yet. Apply migration ${STUDIO_MIGRATION_FILE} in Supabase, wait ~30 seconds, then refresh.`
              : `Project could not load: ${projectResult.error.message}`}
          </p>
          <Link href="/dashboard/studio" className="mt-3 inline-block text-sm font-medium text-emerald-800 underline">
            ← All Studio projects
          </Link>
        </Card>
      </div>
    );
  }
  const project = projectResult.data;
  if (!project) {
    return (
      <div className="mx-auto max-w-5xl space-y-6">
        <PageHeader title="Studio project" sub="Persistent build project" />
        <Card>
          <p className="text-sm text-slate-600">
            This project does not exist in this workspace (it may belong to
            another workspace, or was deleted).
          </p>
          <Link href="/dashboard/studio" className="mt-3 inline-block text-sm font-medium text-emerald-800 underline">
            ← All Studio projects
          </Link>
        </Card>
      </div>
    );
  }

  const threadResult = await getOrCreateThread(supabase, actor, project.id);
  const messagesResult = threadResult.ok
    ? await listMessages(supabase, org.orgId, threadResult.data.id)
    : null;
  const messages = messagesResult?.ok ? messagesResult : null;
  const versionsResult = await listVersions(supabase, org.orgId, project.id);
  const versions = versionsResult.ok ? versionsResult.data : [];
  const planState =
    typeof project.plan?.state === "string" ? project.plan.state : null;
  const linkedFormId = formIdFromArtifact(project.artifact_ref);
  const linkedFormResult = linkedFormId
    ? await loadForm(supabase, org.orgId, linkedFormId)
    : null;
  const linkedForm = linkedFormResult?.ok ? linkedFormResult.data : null;
  const isFormProject = project.type === "form" || linkedFormId != null;
  const formDraftFields = linkedForm ? draftFieldsOf(linkedForm) : [];
  const formDraftSettings = linkedForm ? draftSettingsOf(linkedForm) : null;
  const formIssues = linkedForm
    ? validateFormSchema(formDraftFields, formDraftSettings ?? undefined)
    : [];
  const appPlan = planFromProject(project.plan);
  const isCustomAppProject =
    project.type === "custom_app" || project.artifact_ref?.kind === "custom_app" || appPlan != null;
  const appModuleIds = (project.artifact_ref?.module_ids ?? {}) as Record<string, string>;
  const appModules = isCustomAppProject
    ? await loadModulesByIds(supabase, org.orgId, Object.values(appModuleIds))
    : [];
  const appChanges = appPlan
    ? diffSchema(
        appModules.filter((m) => moduleStatus(m) === "published").map((m) => ({
          slug: logicalSlug(m), fields: m.fields ?? [],
          config: (m.config ?? {}) as never,
        })),
        appPlan.entities
      )
    : [];
  const destructiveChanges = appChanges.filter((c) => c.kind === "destructive");

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div>
        <Link href="/dashboard/studio" className="text-sm font-medium text-emerald-800 underline">
          ← All Studio projects
        </Link>
      </div>
      <PageHeader title={project.name} sub={project.goal ?? "No goal recorded."} />
      <DoneErrorBanner done={sp.done} error={sp.error} />

      <Card>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge tone={STATUS_TONE[project.status]}>{project.status.replace("_", " ")}</Badge>
          <Badge tone="slate">{project.type.replace("_", " ")}</Badge>
          {planState === "placeholder" && <Badge tone="amber">plan not generated yet</Badge>}
          <span className="text-xs text-slate-400">
            Created {new Date(project.created_at).toLocaleString("en-IN")} · updated{" "}
            {new Date(project.updated_at).toLocaleString("en-IN")}
          </span>
        </div>
        {project.summary && (
          <div className="mt-3">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
              Project summary (rolling)
            </h4>
            <p className="mt-1 whitespace-pre-line text-sm text-slate-600">{project.summary}</p>
          </div>
        )}
        <div className="mt-4 flex flex-wrap gap-2 text-sm">
          {linkedForm ? (
            <Link
              href={`/dashboard/forms/${linkedForm.id}/builder`}
              className="rounded-lg bg-emerald-900 px-3 py-1.5 font-semibold text-yellow-200"
            >
              Open linked form builder
            </Link>
          ) : project.page_id ? (
            <Link
              href={`/dashboard/pages/${project.page_id}`}
              className="rounded-lg bg-emerald-900 px-3 py-1.5 font-semibold text-yellow-200"
            >
              Open linked page editor
            </Link>
          ) : (
            <span className="text-slate-500">
              {isFormProject
                ? "No form linked yet — generate the draft below and it will open in the existing Forms builder."
                : "No page linked yet — when the build step creates one, it will open in the existing Pages editor."}
            </span>
          )}
          {editable && project.status !== "archived" && (
            <form action={archiveStudioProject}>
              <input type="hidden" name="project_id" value={project.id} />
              <button className="rounded-lg border px-3 py-1.5 font-medium">Archive</button>
            </form>
          )}
          {editable && (
            <form action={deleteStudioProject}>
              <input type="hidden" name="project_id" value={project.id} />
              <button className="rounded-lg border border-red-200 px-3 py-1.5 font-medium text-red-700">
                Delete project
              </button>
            </form>
          )}
        </div>
      </Card>

      {editable && isFormProject && (
        <Card>
          <h3 className="font-semibold text-slate-900">Form draft → Review → Publish</h3>
          {linkedForm ? (
            <div className="mt-3 space-y-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <strong>{linkedForm.name}</strong>
                <Badge tone={formStatusOf(linkedForm) === "published" ? "green" : "amber"}>
                  {formStatusOf(linkedForm) === "published"
                    ? (linkedForm.is_active ? "live" : "published · paused")
                    : formStatusOf(linkedForm)}
                </Badge>
                {hasUnpublishedChanges(linkedForm) && <Badge tone="amber">unpublished draft changes</Badge>}
                <span className="text-slate-500">/f/{linkedForm.slug}</span>
              </div>
              {formIssues.filter((i) => i.severity === "error").map((i) => (
                <p key={i.code + i.message} className="rounded-lg bg-red-50 px-3 py-2 text-red-800">✕ {i.message}</p>
              ))}
              {formDraftSettings && (
                <ul className="list-disc space-y-0.5 pl-5 text-slate-600">
                  {mappingSummary(formDraftFields, formDraftSettings.crmMapping).map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              )}
              <div className="mx-auto max-w-2xl rounded-3xl border border-slate-200 bg-white p-5">
                <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-400">
                  Draft preview — not public until published
                </p>
                <DynamicFormFields
                  fields={formDraftFields}
                  mode={formDraftSettings?.displayMode ?? linkedForm.display_mode ?? "classic"}
                  preview
                  submitLabel={linkedForm.submit_label}
                />
              </div>
            </div>
          ) : (
            <p className="mt-2 text-sm text-slate-500">
              No form draft yet. Generate one from your brief — fields,
              conditional branches, endings and the CRM mapping are drafted
              for your review. Nothing goes public until you Publish.
              {linkedFormResult && !linkedFormResult.ok ? ` (${linkedFormResult.error})` : ""}
            </p>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <form action={generateFormDraftAction}>
              <input type="hidden" name="project_id" value={project.id} />
              <button className="rounded-lg border px-3 py-1.5 text-sm font-medium">
                {linkedForm ? "Regenerate draft from brief" : "Generate form draft"}
              </button>
            </form>
            {linkedForm && (
              <>
                <Link href={`/dashboard/forms/${linkedForm.id}/builder`}
                  className="rounded-lg border px-3 py-1.5 text-sm font-medium">
                  Edit in Forms builder
                </Link>
                <Link href={`/dashboard/forms/${linkedForm.id}/responses`}
                  className="rounded-lg border px-3 py-1.5 text-sm font-medium">
                  Responses & analytics
                </Link>
                <form action={publishStudioFormAction}>
                  <input type="hidden" name="project_id" value={project.id} />
                  <button className="rounded-lg bg-yellow-300 px-3 py-1.5 text-sm font-semibold text-emerald-950">
                    Approve &amp; publish form
                  </button>
                </form>
              </>
            )}
          </div>
        </Card>
      )}

      {editable && isCustomAppProject && (
        <Card>
          <h3 className="font-semibold text-slate-900">
            Custom app: Plan → Draft → Test → Publish
          </h3>
          {appPlan ? (
            <div className="mt-3 space-y-3 text-sm">
              <p className="text-slate-600">
                <strong>{appPlan.appName}</strong> — {appPlan.purpose}
              </p>
              {validateAppPlan(appPlan).filter((i) => i.severity === "error").map((i) => (
                <p key={i.message} className="rounded-lg bg-red-50 px-3 py-2 text-red-800">✕ {i.message}</p>
              ))}
              <ul className="space-y-2">
                {appPlan.entities.map((e) => {
                  const mod = appModules.find((m) => logicalSlug(m) === e.slug);
                  return (
                    <li key={e.slug} className="rounded-lg bg-[#faf6ec] px-3 py-2 ring-1 ring-[#e7dfd0]">
                      <span className="font-semibold">{e.icon} {e.name}</span>{" "}
                      {mod ? (
                        <Badge tone={moduleStatus(mod) === "published" ? "green" : "amber"}>
                          {moduleStatus(mod)}{moduleStatus(mod) === "published" ? ` v${mod.version ?? 1}` : ""}
                        </Badge>
                      ) : (
                        <Badge tone="slate">planned only</Badge>
                      )}{" "}
                      {mod && (
                        <Link href={`/dashboard/modules/${mod.slug}`} className="text-xs font-medium text-emerald-800 underline">
                          open module
                        </Link>
                      )}{" "}
                      {mod && (
                        <Link href={`/dashboard/modules/${mod.slug}?test=1`} className="text-xs font-medium text-amber-800 underline">
                          test mode preview
                        </Link>
                      )}
                      <span className="block text-xs text-slate-500">
                        Fields: {e.fields.map((f) => `${f.label} (${f.type}${f.required ? ", required" : ""}${f.lookupEntity ? ` → ${f.lookupEntity}` : ""})`).join(" · ")}
                      </span>
                      <span className="block text-xs text-slate-500">
                        List: {e.config.views.listColumns.join(", ")} · Dashboard: {e.config.dashboard.widgets.map((w) => w.label).join(", ")}
                        {" "}· View: {e.config.permissions.view.join("/")} · Edit: {e.config.permissions.edit.join("/")} · Delete: {e.config.permissions.delete.join("/")}
                        {" "}· Workflow: {e.config.workflows.map((w) => `${w.trigger} → ${w.action} (installed inactive)`).join(", ")}
                      </span>
                    </li>
                  );
                })}
              </ul>
              <ul className="list-disc space-y-0.5 pl-5 text-slate-600">
                {appPlan.assumptions.map((a) => <li key={a}>{a}</li>)}
                {appPlan.questions.map((q) => <li key={q}>❓ {q}</li>)}
              </ul>
              {appChanges.length > 0 && (
                <div className="rounded-lg bg-slate-50 px-3 py-2 ring-1 ring-slate-200">
                  <p className="font-medium text-slate-700">Changes vs live schema</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5 text-slate-600">
                    {appChanges.map((c) => (
                      <li key={c.detail} className={c.kind === "destructive" ? "text-red-700" : ""}>
                        {c.kind === "destructive" ? "⚠ destructive: " : ""}{c.detail}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ) : (
            <p className="mt-2 text-sm text-slate-500">
              No plan yet. Generate the plan from your brief — entities,
              fields, relationships, views, dashboard, permissions and
              workflows — and review it before anything is created.
              Nothing goes live until you Publish.
            </p>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <form action={generateCustomAppPlanAction}>
              <input type="hidden" name="project_id" value={project.id} />
              <button className="rounded-lg border px-3 py-1.5 text-sm font-medium">
                {appPlan ? "Regenerate plan from brief" : "Generate app plan"}
              </button>
            </form>
            {appPlan && (
              <>
                <form action={buildCustomAppDraftAction}>
                  <input type="hidden" name="project_id" value={project.id} />
                  <button className="rounded-lg bg-emerald-900 px-3 py-1.5 text-sm font-semibold text-yellow-200">
                    Approve plan &amp; build draft
                  </button>
                </form>
                <form action={seedCustomAppSamplesAction}>
                  <input type="hidden" name="project_id" value={project.id} />
                  <button className="rounded-lg border px-3 py-1.5 text-sm font-medium">
                    Seed sample records (test only)
                  </button>
                </form>
                <form action={clearCustomAppSamplesAction}>
                  <input type="hidden" name="project_id" value={project.id} />
                  <button className="rounded-lg border px-3 py-1.5 text-sm font-medium">
                    Clear samples
                  </button>
                </form>
                <form action={publishCustomAppAction} className="flex flex-wrap items-center gap-2">
                  <input type="hidden" name="project_id" value={project.id} />
                  {destructiveChanges.length > 0 && (
                    <label className="flex items-center gap-1.5 text-sm font-medium text-red-700">
                      <input type="checkbox" name="approve_destructive" className="h-4 w-4" />
                      I approve these {destructiveChanges.length} destructive change(s)
                    </label>
                  )}
                  <button className="rounded-lg bg-yellow-300 px-3 py-1.5 text-sm font-semibold text-emerald-950">
                    Publish custom app
                  </button>
                </form>
              </>
            )}
          </div>
        </Card>
      )}

      {editable && !isFormProject && !isCustomAppProject && (
        <Card>
          <h3 className="font-semibold text-slate-900">Plan → Build → Publish</h3>
          {(() => {
            const sitePlan = (project.plan?.sitePlan ?? null) as {
              businessName?: string; theme?: string; assumptions?: string[];
              pages?: { slug: string; title: string; purpose: string; sections: { type: string; heading: string }[] }[];
            } | null;
            return sitePlan?.pages?.length ? (
              <div className="mt-3 space-y-2 text-sm">
                <p className="text-slate-600">
                  Sitemap for <strong>{sitePlan.businessName}</strong> · theme {sitePlan.theme}
                  {sitePlan.assumptions?.length ? ` · assumptions: ${sitePlan.assumptions.join("; ")}` : ""}
                </p>
                <ul className="space-y-1">
                  {sitePlan.pages.map((pg) => (
                    <li key={pg.slug} className="rounded-lg bg-[#faf6ec] px-3 py-2 ring-1 ring-[#e7dfd0]">
                      <strong>{pg.title}</strong> <span className="text-slate-400">/{pg.slug}</span>
                      <span className="block text-xs text-slate-500">
                        {pg.sections.map((s) => s.heading || s.type).join(" → ")}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="mt-2 text-sm text-slate-500">
                No plan yet. Generate the sitemap/theme plan from your brief and review it before building.
              </p>
            );
          })()}
          <div className="mt-4 flex flex-wrap gap-2">
            <form action={generatePlanAction}>
              <input type="hidden" name="project_id" value={project.id} />
              <button className="rounded-lg border px-3 py-1.5 text-sm font-medium">Generate plan</button>
            </form>
            <form action={buildSiteAction}>
              <input type="hidden" name="project_id" value={project.id} />
              <button className="rounded-lg bg-emerald-900 px-3 py-1.5 text-sm font-semibold text-yellow-200">
                Approve &amp; build draft
              </button>
            </form>
            <form action={publishSiteAction}>
              <input type="hidden" name="project_id" value={project.id} />
              <button className="rounded-lg bg-yellow-300 px-3 py-1.5 text-sm font-semibold text-emerald-950">
                Validate &amp; publish
              </button>
            </form>
          </div>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_280px]">
        <Card>
          <h3 className="font-semibold text-slate-900">Build chat</h3>
          <p className="mt-1 text-xs text-slate-500">
            Saved with this project — refresh, sign out, or come back next week
            and the conversation is still here. Say “continue”, “change the
            header” or “add a form” and it applies to this project.
          </p>
          <div className="mt-4 space-y-3">
            {messages?.data.length ? (
              messages.data.map((m) => (
                <div
                  key={m.id}
                  className={`max-w-[92%] rounded-2xl px-4 py-3 text-sm ${
                    m.role === "user"
                      ? "ml-auto bg-emerald-900 text-yellow-50"
                      : m.role === "system_event"
                        ? "bg-slate-100 text-slate-500"
                        : "bg-[#faf6ec] text-slate-800 ring-1 ring-[#e7dfd0]"
                  }`}
                >
                  <p className={`text-[11px] font-semibold uppercase tracking-wide ${m.role === "user" ? "text-yellow-200/80" : "text-slate-400"}`}>
                    {m.role === "user" ? "You" : m.role === "assistant" ? "Urbis" : m.role.replace("_", " ")}
                    {" · "}
                    {new Date(m.created_at).toLocaleString("en-IN", {
                      day: "numeric",
                      month: "short",
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </p>
                  <p className="mt-1 whitespace-pre-line">{m.content}</p>
                  {editable && m.payload?.kind === "form_edit_proposal" && m.payload.state === "pending" && (
                    <span className="mt-2 flex gap-2">
                      <form action={applyFormProposalAction}>
                        <input type="hidden" name="project_id" value={project.id} />
                        <input type="hidden" name="message_id" value={m.id} />
                        <button className="rounded-lg bg-emerald-900 px-3 py-1 text-xs font-semibold text-yellow-200">Apply to form draft</button>
                      </form>
                      <form action={discardFormProposalAction}>
                        <input type="hidden" name="project_id" value={project.id} />
                        <input type="hidden" name="message_id" value={m.id} />
                        <button className="rounded-lg border px-3 py-1 text-xs font-medium">Discard</button>
                      </form>
                    </span>
                  )}
                  {editable && m.payload?.kind === "custom_app_edit_proposal" && m.payload.state === "pending" && (
                    <span className="mt-2 flex gap-2">
                      <form action={applyAppProposalAction}>
                        <input type="hidden" name="project_id" value={project.id} />
                        <input type="hidden" name="message_id" value={m.id} />
                        <button className="rounded-lg bg-emerald-900 px-3 py-1 text-xs font-semibold text-yellow-200">Apply to app draft</button>
                      </form>
                      <form action={discardAppProposalAction}>
                        <input type="hidden" name="project_id" value={project.id} />
                        <input type="hidden" name="message_id" value={m.id} />
                        <button className="rounded-lg border px-3 py-1 text-xs font-medium">Discard</button>
                      </form>
                    </span>
                  )}
                  {editable && m.payload?.kind === "edit_proposal" && m.payload.state === "pending" && (
                    <span className="mt-2 flex gap-2">
                      <form action={applyProposalAction}>
                        <input type="hidden" name="project_id" value={project.id} />
                        <input type="hidden" name="message_id" value={m.id} />
                        <button className="rounded-lg bg-emerald-900 px-3 py-1 text-xs font-semibold text-yellow-200">Apply to draft</button>
                      </form>
                      <form action={discardProposalAction}>
                        <input type="hidden" name="project_id" value={project.id} />
                        <input type="hidden" name="message_id" value={m.id} />
                        <button className="rounded-lg border px-3 py-1 text-xs font-medium">Discard</button>
                      </form>
                    </span>
                  )}
                </div>
              ))
            ) : (
              <p className="text-sm text-slate-500">
                {threadResult.ok
                  ? "No messages yet — send the first follow-up below."
                  : `Chat could not load: ${threadResult.error.message}`}
              </p>
            )}
          </div>
          {editable ? (
            <form action={sendStudioMessage} className="mt-4 flex flex-wrap gap-2">
              <input type="hidden" name="project_id" value={project.id} />
              <input
                name="content"
                required
                placeholder="Continue… / Change the header… / Add a form…"
                className="min-w-0 flex-1 rounded-xl border border-slate-200 px-4 py-2.5 text-sm"
                aria-label="Follow-up message"
              />
              <button className="rounded-xl bg-emerald-900 px-5 py-2.5 text-sm font-semibold text-yellow-200">
                Send
              </button>
            </form>
          ) : (
            <p className="mt-4 text-sm text-slate-500">
              Read-only for your role — owners, admins and managers can send follow-ups.
            </p>
          )}
        </Card>

        <Card>
          <h3 className="font-semibold text-slate-900">Version timeline</h3>
          {versions.length ? (
            <ol className="mt-3 space-y-3">
              {versions.map((v) => (
                <li key={v.id} className="border-l-2 border-[#e7dfd0] pl-3 text-sm">
                  <p className="font-medium text-slate-800">
                    v{v.version_number}
                    {project.active_version_id === v.id && (
                      <Badge tone="cyan">active</Badge>
                    )}{" "}
                    {project.published_version_id === v.id && (
                      <Badge tone="green">published</Badge>
                    )}
                  </p>
                  <p className="text-slate-500">{v.change_summary ?? v.prompt ?? "Snapshot"}</p>
                  <p className="text-xs text-slate-400">
                    {new Date(v.created_at).toLocaleString("en-IN")}
                  </p>
                  {editable && (
                    <form
                      action={isCustomAppProject ? rollbackCustomAppAction : rollbackVersionAction}
                      className="mt-1"
                    >
                      <input type="hidden" name="project_id" value={project.id} />
                      <input type="hidden" name="version_id" value={v.id} />
                      <button className="text-xs font-medium text-emerald-800 underline">
                        Restore draft from this version
                      </button>
                    </form>
                  )}
                </li>
              ))}
            </ol>
          ) : (
            <p className="mt-2 text-sm text-slate-500">
              No versions yet. Each accepted build change will appear here as
              an immutable snapshot you can review and restore.
            </p>
          )}
        </Card>
      </div>
    </div>
  );
}
