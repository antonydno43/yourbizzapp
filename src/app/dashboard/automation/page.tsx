import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { AutomationOutboxPanel } from "@/components/depth3/automation-depth";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, DoneErrorBanner } from "@/components/ui";
import { deleteWorkflow } from "../actions";
import {
  cloneWorkflow, createWorkflowFromBuilder, installWorkflowRecipe, setWorkflowActive,
} from "../depth3-actions";
import { WorkflowBuilder } from "@/components/workflow-builder";
import { SubmitButton } from "@/components/submit-button";
import { RECIPES } from "./recipes";
import { RunList, type RunRow } from "./runs";
import { loadBuilderMembers } from "./members";
import { actionDef, type WorkflowStep } from "./flow";
// Only triggers with a real producer (see events-core): offering
// task.overdue / invoice.overdue here created workflows that could
// never fire.
import { WORKFLOW_TRIGGERS } from "@/lib/integration/events-core";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { filterByQuery, distinctValues } from "@/lib/list-enhance";

const EVENTS = [...WORKFLOW_TRIGGERS];

export default async function AutomationPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; error?: string; q?: string; state?: string; trigger?: string }>;
}) {
  const params = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const [{ data: workflows }, members] = await Promise.all([
    supabase.from("workflows").select("*").eq("org_id", org.orgId)
      .order("created_at", { ascending: false }),
    loadBuilderMembers(org.orgId),
  ]);
  const workflowList = workflows ?? [];
  const triggerOptions = distinctValues(workflowList, (w) => w.trigger_event);
  const activeCount = workflowList.filter((w) => w.is_active).length;
  const filteredWorkflows = filterByQuery(workflowList, params.q ?? "", (w) => [w.name, w.trigger_event])
    .filter((w) => (!params.state || (params.state === "active" ? w.is_active : !w.is_active))
      && (!params.trigger || w.trigger_event === params.trigger));
  const nameById = new Map(workflowList.map((w) => [w.id, w.name]));
  // Run history scoped to this org's workflows at the query level —
  // never fetch-then-filter (which leaked the limit across orgs).
  const { data: runs } = workflowList.length
    ? await supabase.from("workflow_runs")
        .select("id, workflow_id, status, detail, created_at")
        .in("workflow_id", workflowList.map((w) => w.id))
        .order("created_at", { ascending: false }).limit(30)
    : { data: [] as RunRow[] };
  const orgRuns: RunRow[] = (runs ?? []).map((r) => ({
    ...r, workflowName: nameById.get(r.workflow_id) ?? "Workflow",
  }));

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="Automation"
        sub="Trigger → conditions → actions. Recipes install as paused drafts; every run is logged, successes and failures." />
      <DoneErrorBanner done={params.done} error={params.error} />

      <AutomationOutboxPanel orgId={org.orgId} />

      {/* Recipes */}
      <section>
        <h2 className="font-semibold text-slate-900">Recipes</h2>
        <p className="mt-0.5 text-sm text-slate-500">
          One click installs a <strong>paused draft</strong> for review — nothing fires until you
          fill the blanks, dry-run it, and enable it.
        </p>
        <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {RECIPES.map((recipe) => (
            <Card key={recipe.key} className="flex flex-col p-5">
              <h3 className="font-bold text-slate-900">{recipe.title}</h3>
              <p className="mt-1 flex-1 text-sm text-slate-500">{recipe.sub}</p>
              <p className="mt-2 text-xs text-slate-400">
                When <code className="rounded bg-slate-100 px-1.5 py-0.5">{recipe.trigger}</code>
                {" "}· {recipe.steps.length} steps · installs paused
              </p>
              <form action={installWorkflowRecipe} className="mt-3">
                <input type="hidden" name="recipe" value={recipe.key} />
                <SubmitButton pendingText="Installing draft…"
                  className="rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700">
                  Install as paused draft
                </SubmitButton>
              </form>
            </Card>
          ))}
        </div>
      </section>

      {/* Create — same builder as the detail page */}
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">New workflow</h2>
        <p className="mt-0.5 text-sm text-slate-500">
          Build it, check it, dry-run it — save as a paused draft or enable straight away.
        </p>
        <div className="mt-4">
          <WorkflowBuilder mode="create" events={EVENTS} members={members}
            saveAction={createWorkflowFromBuilder} />
        </div>
      </Card>

      {/* The one workflow list */}
      <section>
        <h2 className="font-semibold text-slate-900">Your workflows ({workflowList.length})</h2>
        {workflowList.length > 0 && (
          <div className="mt-3">
            <ListToolbar action="/dashboard/automation" q={params.q} placeholder="Search workflows by name or trigger…"
              filters={[
                { name: "state", label: "State", value: params.state, options: [
                  { value: "active", label: `active (${activeCount})` },
                  { value: "paused", label: `paused (${workflowList.length - activeCount})` },
                ] },
                { name: "trigger", label: "Trigger", value: params.trigger, options: triggerOptions.map((t) => ({ value: t, label: t })) },
              ]}
              resultCount={filteredWorkflows.length} totalCount={workflowList.length} noun="workflows" />
          </div>
        )}
        {workflowList.length === 0 ? (
          <Card className="mt-3"><EmptyState icon="automation" title="No workflows yet"
            sub="Install a recipe above or build your first automation — e.g. welcome every new lead." /></Card>
        ) : filteredWorkflows.length === 0 ? (
          <div className="mt-3"><NoResults noun="workflows" clearHref="/dashboard/automation" /></div>
        ) : (
          <div className="mt-3 space-y-3">
            {filteredWorkflows.map((w) => {
              const steps = (Array.isArray(w.actions) ? w.actions : []) as WorkflowStep[];
              return (
                <Card key={w.id} className="flex flex-wrap items-center justify-between gap-3 p-5">
                  <div className="min-w-0">
                    <Link href={`/dashboard/automation/${w.id}`}
                      className="font-semibold text-slate-900 hover:text-indigo-700">
                      {w.name}
                    </Link>
                    <p className="mt-0.5 text-xs text-slate-500">
                      When <code className="rounded bg-slate-100 px-1.5 py-0.5">{w.trigger_event}</code>
                      {" "}→ {steps.map((a) => actionDef(a.type)?.label ?? a.type).join(" → ") || "no actions"}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <Badge tone={w.is_active ? "green" : "slate"}>{w.is_active ? "active" : "paused"}</Badge>
                    <Link href={`/dashboard/automation/${w.id}`}
                      className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700">
                      Open builder
                    </Link>
                    <form action={setWorkflowActive.bind(null, w.id, !w.is_active)}>
                      <SubmitButton pendingText="Working…"
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                        {w.is_active ? "Pause" : "Resume"}
                      </SubmitButton>
                    </form>
                    <form action={cloneWorkflow.bind(null, w.id)}>
                      <SubmitButton pendingText="Cloning…"
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                        Clone
                      </SubmitButton>
                    </form>
                    <form action={deleteWorkflow.bind(null, w.id)}>
                      <SubmitButton pendingText="Deleting…"
                        className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50">
                        Delete
                      </SubmitButton>
                    </form>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      {/* Run history */}
      <section>
        <h2 className="font-semibold text-slate-900">Recent runs</h2>
        <Card className="mt-3 overflow-hidden">
          <RunList runs={orgRuns} showWorkflow />
        </Card>
      </section>
    </div>
  );
}
