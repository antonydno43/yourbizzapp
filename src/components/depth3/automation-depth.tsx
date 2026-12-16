import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { Card, Badge } from "@/components/ui";

/** Automation depth strip: open the multi-step builder per workflow. */
export async function AutomationDepth({ orgId }: { orgId: string }) {
  const supabase = await createClient();
  const [{ data: workflows }, { data: runs }] = await Promise.all([
    supabase.from("workflows").select("id, name, trigger_event, actions, is_active")
      .eq("org_id", orgId).order("created_at", { ascending: false }).limit(30),
    supabase.from("workflow_runs").select("workflow_id, status").limit(2000),
  ]);
  const runStats = new Map<string, { total: number; failed: number }>();
  for (const run of runs ?? []) {
    const row = runStats.get(run.workflow_id) ?? { total: 0, failed: 0 };
    row.total++;
    if (run.status === "failed") row.failed++;
    runStats.set(run.workflow_id, row);
  }
  return (
    <Card className="overflow-hidden">
      <div className="bg-gradient-to-r from-indigo-700 via-violet-600 to-fuchsia-600 px-5 py-4 text-white">
        <h2 className="font-bold">⚡ Multi-step flow builder</h2>
        <p className="text-sm text-white/85">
          Trigger → filter → actions with delays, webhook triggers and test runs — like Zoho Flow / Zapier.
        </p>
      </div>
      {(workflows ?? []).length === 0 ? (
        <p className="px-5 py-6 text-sm text-slate-400">Create a workflow below, then open its builder here.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {(workflows ?? []).map((wf) => {
            const stats = runStats.get(wf.id);
            return (
              <li key={wf.id}>
                <Link href={`/dashboard/automation/${wf.id}`}
                  className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 transition hover:bg-indigo-50/50">
                  <span>
                    <span className="text-sm font-semibold text-slate-900">{wf.name}</span>
                    <span className="ml-2 text-xs text-slate-400">
                      {wf.trigger_event} · {Array.isArray(wf.actions) ? wf.actions.length : 0} step(s)
                      {stats ? ` · ${stats.total} runs${stats.failed ? ` · ${stats.failed} failed` : ""}` : ""}
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    <Badge tone={wf.is_active ? "green" : "slate"}>
                      {wf.is_active ? "active" : "paused"}
                    </Badge>
                    <span className="text-xs font-bold text-indigo-600">Open builder →</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
