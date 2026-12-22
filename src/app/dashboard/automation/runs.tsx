import { Badge } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";
import { resubmitWorkflowRun } from "@/app/dashboard/depth3-actions";
import { SubmitButton } from "@/components/submit-button";

export interface RunRow {
  id: string;
  workflow_id: string;
  status: string;
  detail: unknown;
  created_at: string;
  workflowName?: string;
}

/** Per-step lines from a run's detail jsonb, whatever shape it took. */
export function runStepLines(detail: unknown): string[] {
  if (!detail || typeof detail !== "object") return [];
  const d = detail as Record<string, unknown>;
  const lines: string[] = [];
  if (d.test) lines.push("Test run (empty contact — sends skip).");
  if (d.resubmit_of) lines.push("Resubmission of an earlier run.");
  if (typeof d.reason === "string") lines.push(d.reason);
  if (typeof d.event === "string") lines.push(`Event: ${d.event}`);
  if (Array.isArray(d.results))
    d.results.forEach((r, i) => lines.push(`Step ${i + 1}: ${String(r)}`));
  if (!lines.length && Object.keys(d).length)
    lines.push(JSON.stringify(d).slice(0, 300));
  return lines;
}

export function RunList({ runs, showWorkflow = false }: { runs: RunRow[]; showWorkflow?: boolean }) {
  if (!runs.length)
    return <p className="px-5 py-5 text-sm text-slate-500">No runs yet — they appear here once a workflow fires or is tested.</p>;
  return (
    <ul className="divide-y divide-slate-100">
      {runs.map((run) => {
        const lines = runStepLines(run.detail);
        return (
          <li key={run.id} className="px-5 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-slate-700">
                {showWorkflow && run.workflowName && (
                  <span className="font-semibold text-slate-900">{run.workflowName} · </span>
                )}
                {fmtDateTime(run.created_at)}
              </p>
              <span className="flex items-center gap-2">
                <Badge tone={run.status === "done" ? "green" : run.status === "failed" ? "red"
                  : run.status === "processing" ? "amber" : "slate"}>
                  {run.status}
                </Badge>
                {run.status === "failed" && (
                  <form action={resubmitWorkflowRun.bind(null, run.id)}>
                    <SubmitButton pendingText="Re-running…"
                      className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-bold text-indigo-700 hover:border-indigo-400">
                      ↻ Resubmit
                    </SubmitButton>
                  </form>
                )}
              </span>
            </div>
            {lines.length > 0 && (
              <details className="mt-1.5">
                <summary className="cursor-pointer text-xs font-semibold text-indigo-600">
                  Step detail ({lines.length})
                </summary>
                <ul className="mt-1.5 space-y-0.5 rounded-xl bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
                  {lines.map((line, i) => <li key={i}>{line}</li>)}
                </ul>
              </details>
            )}
            {run.status === "failed" && (
              <p className="mt-1 text-[11px] text-slate-400">
                Resubmit re-runs all current steps against the original record — steps that
                already succeeded may duplicate (tasks/messages).
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
