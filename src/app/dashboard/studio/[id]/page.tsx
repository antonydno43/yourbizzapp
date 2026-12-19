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
          {project.page_id ? (
            <Link
              href={`/dashboard/pages/${project.page_id}`}
              className="rounded-lg bg-emerald-900 px-3 py-1.5 font-semibold text-yellow-200"
            >
              Open linked page editor
            </Link>
          ) : (
            <span className="text-slate-500">
              No page linked yet — when the build step creates one, it will open in the existing Pages editor.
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

      {editable && (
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
                    <form action={rollbackVersionAction} className="mt-1">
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
