import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { canManage, getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, DoneErrorBanner } from "@/components/ui";
import { listProjects } from "@/lib/studio/projects";
import { providerState } from "@/lib/studio/provider";
import {
  classifyStudioError,
  PROJECT_TYPES,
  STUDIO_MIGRATION_FILE,
  type ProjectStatus,
} from "@/lib/studio/types";
import { createStudioProject } from "./actions";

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

export default async function StudioPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; error?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const sp = await searchParams;
  const supabase = await createClient();
  let result = await listProjects(supabase, org.orgId);
  // Post-migration schema-cache lag: retry once before alarming (Pages pattern).
  if (!result.ok && classifyStudioError(result.error) === "migration_missing") {
    await new Promise((r) => setTimeout(r, 1200));
    result = await listProjects(supabase, org.orgId);
  }
  const projects = result.ok ? result.data : [];
  const error = result.ok ? null : result.error;
  const missing = error && classifyStudioError(error) === "migration_missing";
  const provider = providerState();
  const editable = canManage(org.role);

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHeader
        title="Studio"
        sub="Project-based building with Urbis — every website, form or app keeps its brief, chat history and versions in one place, so you can continue days later."
      />
      <DoneErrorBanner done={sp.done} error={sp.error} />
      {missing && (
        <Card>
          <p className="text-sm text-amber-800">
            Studio tables not found yet. If you just applied migration{" "}
            <b>{STUDIO_MIGRATION_FILE}</b>, wait ~30 seconds and refresh
            (Supabase schema cache). If you have not applied it, paste it in
            the Supabase SQL editor once. Everything else keeps working.
          </p>
        </Card>
      )}
      {error && !missing && (
        <Card>
          <p className="text-sm text-red-800">
            Studio could not load: {error.message}
            {error.code ? ` (${error.code})` : ""}. This is not a missing
            migration — send this message to support/your admin.
          </p>
        </Card>
      )}

      <Card>
        <h3 className="font-semibold text-slate-900">AI provider</h3>
        <p className="mt-1 text-sm text-slate-600">
          Active: <b>{provider.active === "local" ? provider.local.label : provider.external.label}</b>
          {" · "}
          {provider.active === "local" ? provider.local.costNote : provider.external.costNote}
        </p>
        {!provider.external.configured && (
          <p className="mt-1 text-xs text-slate-500">{provider.external.setupHint}</p>
        )}
      </Card>

      {editable ? (
        <Card>
          <form action={createStudioProject} className="space-y-3">
            <label className="block text-sm font-medium text-slate-800" htmlFor="studio-brief">
              Start a project — describe what you want to build
            </label>
            <textarea
              id="studio-brief"
              name="brief"
              rows={3}
              required
              placeholder="e.g. Website for my salon with services, prices and online booking"
              className="w-full rounded-xl border border-slate-200 px-4 py-2.5 text-sm"
            />
            <div className="flex flex-wrap items-center gap-2">
              <select
                name="type"
                defaultValue=""
                className="rounded-xl border border-slate-200 px-3 py-2.5 text-sm"
                aria-label="Project type"
              >
                <option value="">Auto-detect type</option>
                {PROJECT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t.replace("_", " ")}
                  </option>
                ))}
              </select>
              <button className="rounded-xl bg-emerald-900 px-5 py-2.5 text-sm font-semibold text-yellow-200">
                + Create project
              </button>
              <span className="text-xs text-slate-500">
                Saves the brief + chat history now; plan/build runs in the next phase.
              </span>
            </div>
          </form>
        </Card>
      ) : (
        <Card>
          <p className="text-sm text-slate-600">
            You can view Studio projects in this workspace. Creating or editing
            projects needs an owner, admin or manager role.
          </p>
        </Card>
      )}

      {!projects.length && !error ? (
        <EmptyState
          icon="✦"
          title="No Studio projects yet"
          sub="Describe a website, form or app above — its brief and conversation will be saved here so you can continue any time."
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {projects.map((p) => (
            <Card key={p.id}>
              <div className="flex items-start justify-between gap-2">
                <h3 className="font-semibold text-slate-900">{p.name}</h3>
                <Badge tone={STATUS_TONE[p.status]}>{p.status.replace("_", " ")}</Badge>
              </div>
              <p className="mt-1 line-clamp-2 text-sm text-slate-500">{p.goal ?? "No goal recorded."}</p>
              <p className="mt-2 text-xs text-slate-400">
                {p.type.replace("_", " ")} · updated{" "}
                {new Date(p.updated_at).toLocaleDateString("en-IN", {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                })}
                {p.page_id ? " · linked page" : ""}
              </p>
              <div className="mt-4">
                <Link
                  href={`/dashboard/studio/${p.id}`}
                  className="rounded-lg bg-emerald-900 px-3 py-1.5 text-sm font-semibold text-yellow-200"
                >
                  Open project
                </Link>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
