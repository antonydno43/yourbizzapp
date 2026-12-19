import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { AutomationDepth } from "@/components/depth3/automation-depth";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, DoneErrorBanner } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";
import { createWorkflow, toggleWorkflow, deleteWorkflow } from "../actions";
import { WorkflowForm } from "./form";
import { installAutomationPreset } from "../growth-actions";
import { SubmitButton } from "@/components/submit-button";

const EVENTS = [
  "lead.created",
  "deal.created",
  "deal.stage_changed",
  "deal.won",
  "deal.lost",
  "case.created",
  "task.overdue",
  "custom_record.created",
  "custom_record.updated",
  "pos.order_settled",
  "inventory.low_stock",
  "invoice.payment_recorded",
  "invoice.paid",
  "case.assigned",
  "case.status_changed",
  "campaign.sent",
];

const PRESETS = [
  { key: "welcome_lead", title: "Welcome new leads", sub: "Email + follow-up task the moment a lead arrives" },
  { key: "deal_won_thanks", title: "Deal won → invoice task", sub: "Never forget to invoice a won deal" },
  { key: "lead_nurture", title: "Nurture cold leads", sub: "Brochure task 3 days after a lead arrives" },
  { key: "ticket_ack", title: "Desk: acknowledge tickets", sub: "High-priority response task on every new ticket" },
  { key: "invoice_paid_thanks", title: "Books: thank on payment", sub: "Thank-you + referral task when an invoice is paid" },
];

export default async function AutomationPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; error?: string }>;
}) {
  const params = await searchParams;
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
      <DoneErrorBanner done={params.done} error={params.error} />
      <AutomationDepth orgId={org.orgId} />
      <div className="grid gap-4 sm:grid-cols-3">
        {PRESETS.map((preset) => (
          <Card key={preset.key} className="p-5">
            <h3 className="font-bold text-slate-900">{preset.title}</h3>
            <p className="mt-1 text-sm text-slate-500">{preset.sub}</p>
            <form action={installAutomationPreset} className="mt-3">
              <input type="hidden" name="preset" value={preset.key} />
              <SubmitButton pendingText="Installing…" className="rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700">
                Install in one click
              </SubmitButton>
            </form>
          </Card>
        ))}
      </div>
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
