import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";
import { createWorkflow, toggleWorkflow, deleteWorkflow } from "../actions";
import { WorkflowForm } from "./form";

const EVENTS = [
  "lead.created",
  "deal.created",
  "deal.stage_changed",
  "deal.won",
  "deal.lost",
  "case.created",
  "task.overdue",
];

export default async function AutomationPage() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const [{ data: workflows }, { data: runs }] = await Promise.all([
    supabase.from("workflows").select("*").eq("org_id", org.orgId).order("created_at", { ascending: false }),
    supabase
      .from("workflow_runs")
      .select("*, workflows(name)")
      .order("created_at", { ascending: false })
      .limit(30),
  ]);
  // Runs are scoped to this org's workflows only.
  const orgWorkflowIds = new Set((workflows ?? []).map((w) => w.id));
  const orgRuns = (runs ?? []).filter((r) => orgWorkflowIds.has(r.workflow_id));

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="Automation" sub="Trigger → action workflows. Every run is logged, successes and failures." />
      <WorkflowForm events={EVENTS} createAction={createWorkflow} />
      <h2 className="font-semibold text-slate-900">Your workflows ({(workflows ?? []).length})</h2>
      {(workflows ?? []).length === 0 ? (
        <Card><EmptyState icon="automation" title="No workflows yet" sub="Create your first automation above — e.g. welcome every new lead with a task." /></Card>
      ) : (
        <div className="space-y-3">
          {(workflows ?? []).map((w) => (
            <Card key={w.id} className="flex flex-wrap items-center justify-between gap-3 p-5">
              <div className="min-w-0">
                <p className="font-semibold text-slate-900">{w.name}</p>
                <p className="text-xs text-slate-500">
                  When <code className="rounded bg-slate-100 px-1.5 py-0.5">{w.trigger_event}</code>
                  {" "}→ {(w.actions as { type: string }[]).map((a) => a.type).join(", ") || "no actions"}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Badge tone={w.is_active ? "green" : "slate"}>{w.is_active ? "active" : "paused"}</Badge>
                <form action={toggleWorkflow.bind(null, w.id, !w.is_active)}>
                  <button className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                    {w.is_active ? "Pause" : "Resume"}
                  </button>
                </form>
                <form action={deleteWorkflow.bind(null, w.id)}>
                  <button className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50">Delete</button>
                </form>
              </div>
            </Card>
          ))}
        </div>
      )}
      <h2 className="font-semibold text-slate-900">Recent runs</h2>
      {orgRuns.length === 0 ? (
        <Card className="p-5"><p className="text-sm text-slate-500">No runs yet — they appear here once a workflow fires.</p></Card>
      ) : (
        <Card className="divide-y divide-slate-100">
          {orgRuns.map((r) => (
            <div key={r.id} className="flex items-center justify-between gap-4 px-5 py-3 text-sm">
              <span className="truncate text-slate-700">
                {(r.workflows as unknown as { name: string } | null)?.name ?? "Workflow"}
                <span className="text-slate-400"> · {JSON.stringify(r.detail)}</span>
              </span>
              <span className="shrink-0">
                <Badge tone={r.status === "done" ? "green" : r.status === "failed" ? "red" : "slate"}>{r.status}</Badge>
                <span className="ml-2 text-xs text-slate-400">{fmtDateTime(r.created_at)}</span>
              </span>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}
