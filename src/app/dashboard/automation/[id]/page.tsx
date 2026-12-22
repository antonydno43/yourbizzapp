import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, DoneErrorBanner } from "@/components/ui";
import { WorkflowBuilder, type WorkflowStep } from "@/components/workflow-builder";
import {
  cloneWorkflow, generateWebhookToken, saveWorkflowSteps,
  setWorkflowActive, testWorkflow,
} from "@/app/dashboard/depth3-actions";
import { deleteWorkflow } from "@/app/dashboard/actions";
import { SubmitButton } from "@/components/submit-button";
import { WORKFLOW_TRIGGERS } from "@/lib/integration/events-core";
import { RunList } from "../runs";
import { loadBuilderMembers } from "../members";

export default async function WorkflowDetailPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ done?: string; error?: string; token?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const { id } = await params;
  const query = await searchParams;
  const supabase = await createClient();
  const { data: workflow } = await supabase.from("workflows")
    .select("*").eq("id", id).eq("org_id", org.orgId).maybeSingle();
  if (!workflow) notFound();
  const [{ data: runs }, { data: delayed }, members] = await Promise.all([
    supabase.from("workflow_runs")
      .select("id, workflow_id, status, detail, created_at")
      .eq("workflow_id", id).order("created_at", { ascending: false }).limit(20),
    supabase.from("workflow_delayed_runs").select("id, run_at, status")
      .eq("workflow_id", id).eq("status", "pending").limit(10)
      .then((r) => r, () => ({ data: null })),
    loadBuilderMembers(org.orgId),
  ]);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title={workflow.name}
        sub={`When ${workflow.trigger_event} → conditions → actions · ${workflow.is_active ? "active" : "paused draft"}`}
        action={<Link href="/dashboard/automation"
          className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700">
          ← Automation</Link>} />
      <DoneErrorBanner done={query.done} error={query.error} />
      {query.token && (
        <div className="rounded-2xl bg-slate-900 px-5 py-4 text-sm text-white">
          <p className="font-bold">🪝 Webhook trigger ready — copy now, shown once:</p>
          <code className="mt-2 block break-all rounded-lg bg-white/10 px-3 py-2 text-xs">
            POST /api/hooks/workflow/{id}<br />
            x-yourbizz-token: {query.token}
          </code>
          <p className="mt-2 text-xs text-slate-300">
            Send JSON like {`{"email":"a@b.in","phone":"9198…","name":"Lead"}`} — steps run with that record.
          </p>
        </div>
      )}

      <Card className="p-5">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Badge tone={workflow.is_active ? "green" : "slate"}>
            {workflow.is_active ? "active" : "paused"}
          </Badge>
          <form action={setWorkflowActive.bind(null, id, !workflow.is_active)}>
            <SubmitButton pendingText="Working…"
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
              {workflow.is_active ? "Pause workflow" : "Resume workflow"}
            </SubmitButton>
          </form>
          <form action={cloneWorkflow.bind(null, id)}>
            <SubmitButton pendingText="Cloning…"
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
              Clone as paused draft
            </SubmitButton>
          </form>
          <form action={deleteWorkflow.bind(null, id)}>
            <SubmitButton pendingText="Deleting…"
              className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50">
              Delete
            </SubmitButton>
          </form>
          {(delayed ?? []).length > 0 && (
            <span className="text-sm font-semibold text-amber-700">
              ⏳ {(delayed ?? []).length} delayed run(s) pending
            </span>
          )}
        </div>

        <WorkflowBuilder
          mode="edit"
          events={[...WORKFLOW_TRIGGERS]}
          members={members}
          initial={{
            name: workflow.name,
            trigger: workflow.trigger_event,
            conditions: workflow.conditions ?? {},
            steps: (Array.isArray(workflow.actions) ? workflow.actions : []) as WorkflowStep[],
            isActive: workflow.is_active,
          }}
          saveAction={saveWorkflowSteps.bind(null, id)}
        />

        <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">
          <form action={testWorkflow.bind(null, id)}>
            <SubmitButton pendingText="Running test…"
              className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-emerald-700">
              ▶ Test run (real steps)
            </SubmitButton>
          </form>
          <form action={generateWebhookToken.bind(null, id)}>
            <SubmitButton pendingText="Generating…"
              className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-bold text-white">
              🪝 Generate webhook trigger
            </SubmitButton>
          </form>
          <p className="text-xs text-slate-400">
            Test run executes the saved steps for real against an empty contact
            (sends skip, tasks/tickets are created). Use Dry-run in the builder for a simulation.
          </p>
        </div>
      </Card>

      <Card className="overflow-hidden">
        <h2 className="px-5 pt-5 font-semibold text-slate-900">Run history</h2>
        <RunList runs={runs ?? []} />
      </Card>
    </div>
  );
}
