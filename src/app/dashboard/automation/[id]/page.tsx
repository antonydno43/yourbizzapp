import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge } from "@/components/ui";
import { WorkflowBuilder, type WorkflowStep } from "@/components/workflow-builder";
import { testWorkflow, generateWebhookToken } from "@/app/dashboard/depth3-actions";
import { fmtDateTime } from "@/lib/utils";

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
  const [{ data: runs }, { data: delayed }] = await Promise.all([
    supabase.from("workflow_runs").select("*").eq("workflow_id", id)
      .order("created_at", { ascending: false }).limit(15),
    supabase.from("workflow_delayed_runs").select("id, run_at, status")
      .eq("workflow_id", id).eq("status", "pending").limit(10)
      .then((r) => r, () => ({ data: null })),
  ]);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title={workflow.name}
        sub={`Trigger: ${workflow.trigger_event} · multi-step builder with filters & delays`}
        action={<Link href="/dashboard/automation"
          className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700">
          ← Automation</Link>} />
      {query.done && <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">{query.done}</p>}
      {query.error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{query.error}</p>}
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
        <WorkflowBuilder
          workflowId={id}
          initialSteps={(Array.isArray(workflow.actions) ? workflow.actions : []) as WorkflowStep[]}
          condition={(workflow.conditions ?? {}) as { field?: string; equals?: string }}
        />
        <div className="mt-5 flex flex-wrap gap-3 border-t border-slate-100 pt-4">
          <form action={testWorkflow.bind(null, id)}>
            <button className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-emerald-700">
              ▶ Test run
            </button>
          </form>
          <form action={generateWebhookToken.bind(null, id)}>
            <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-bold text-white">
              🪝 Generate webhook trigger
            </button>
          </form>
          {(delayed ?? []).length > 0 && (
            <span className="self-center text-sm font-semibold text-amber-700">
              ⏳ {(delayed ?? []).length} delayed run(s) pending
            </span>
          )}
        </div>
      </Card>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Run history</h2>
        {(runs ?? []).length === 0 ? (
          <p className="mt-2 text-sm text-slate-400">No runs yet — test it above.</p>
        ) : (
          <ul className="mt-3 space-y-2 text-sm">
            {(runs ?? []).map((run) => (
              <li key={run.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-4 py-2.5">
                <span className="text-slate-600">
                  {fmtDateTime(run.created_at)} ·{" "}
                  {JSON.stringify(run.detail ?? {}).slice(0, 140)}
                </span>
                <Badge tone={run.status === "done" ? "green" : run.status === "failed" ? "red" : "amber"}>
                  {run.status}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
