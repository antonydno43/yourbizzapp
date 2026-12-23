import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { ensureDefaultPipeline } from "@/lib/pipeline-heal";
import { Btn, Card, EmptyState, DoneErrorBanner } from "@/components/ui";
import { DealsBoard } from "./board";
import { forecastPipeline } from "@/lib/ai-engine";
import { inrShort } from "@/lib/utils";
import { FORECAST_CATEGORIES, forecastMeta, pipelineColor, type PipelineRow, type StageRow } from "@/lib/crm";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { filterByQuery, dueState } from "@/lib/list-enhance";
import { SavedViewsBar } from "@/components/saved-views-bar";
import { SubmitButton } from "@/components/submit-button";
import { hiddenFields, visibleColumns } from "@/lib/crm-depth";
import { loadFieldAccess, loadMembers } from "@/lib/crm-permissions";
import { bulkDealAction } from "../crm-depth-actions";

export default async function DealsPage({
  searchParams,
}: {
  searchParams: Promise<{ pipeline?: string; done?: string; error?: string; q?: string; closing?: string; view?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const query = await searchParams;
  await ensureDefaultPipeline(org.orgId);
  const supabase = await createClient();

  const { data: pipelines } = await supabase.from("pipelines")
    .select("id, name, color, is_default, position")
    .eq("org_id", org.orgId).order("position")
    .then((r) => r, () => ({ data: null }));
  const pipelineList = (pipelines ?? []) as PipelineRow[];
  const activePipeline =
    pipelineList.find((p) => p.id === query.pipeline) ??
    pipelineList.find((p) => p.is_default) ?? pipelineList[0] ?? null;

  let stageQuery = supabase.from("deal_stages")
    .select("id, name, position, probability_default, is_closed_won, is_closed_lost, pipeline_id, required_fields, requires_note, forecast_category, playbook")
    .eq("org_id", org.orgId).order("position");
  if (activePipeline) stageQuery = stageQuery.eq("pipeline_id", activePipeline.id);
  const { data: stagesRaw } = await stageQuery.then((r) => r, () => ({ data: null }));
  const stages = (stagesRaw ?? (await supabase.from("deal_stages")
    .select("name, is_closed_won, is_closed_lost")
    .eq("org_id", org.orgId).order("position")).data ?? []) as StageRow[];

  // Field-level permissions: hidden deal columns never leave the DB.
  const hidden = hiddenFields(await loadFieldAccess(supabase, org.orgId, "deals", org.role));
  const dealColumns = visibleColumns(
    ["id", "title", "amount_paise", "probability", "stage", "expected_close_date",
     "updated_at", "pipeline_id", "next_step", "territory", "forecast_category"],
    hidden
  ).join(", ") + ", accounts(name), contacts(first_name, last_name)";
  let dealQuery = supabase.from("deals")
    .select(dealColumns)
    .eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(500);
  if (activePipeline) dealQuery = dealQuery.or(`pipeline_id.eq.${activePipeline.id},pipeline_id.is.null`);
  const { data: dealsRaw } = await dealQuery.then((r) => r, () => ({ data: null }));
  const fallbackColumns = visibleColumns(
    ["id", "title", "amount_paise", "probability", "stage", "expected_close_date", "updated_at"],
    hidden
  ).join(", ") + ", accounts(name), contacts(first_name, last_name)";
  const deals = ((dealsRaw ?? (await supabase.from("deals")
    .select(fallbackColumns)
    .eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(500)).data ?? []) as unknown as
    Record<string, unknown>[]).map((d) => ({
      amount_paise: 0, probability: 0, stage: "", expected_close_date: null,
      ...d,
    })) as unknown as Parameters<typeof DealsBoard>[0]["deals"];

  const wonStage = stages.find((s) => s.is_closed_won)?.name;
  const lostStage = stages.find((s) => s.is_closed_lost)?.name;
  const openDeals = deals.filter((d) => d.stage !== wonStage && d.stage !== lostStage);
  const forecast = forecastPipeline(openDeals);
  const stageForecast = new Map(stages.map((s) => [s.name, s.forecast_category ?? "pipeline"]));
  const rollup = FORECAST_CATEGORIES
    .filter((c) => c.key !== "closed")
    .map((c) => {
      const inCat = openDeals.filter(
        (d) => (d.forecast_category ?? stageForecast.get(d.stage) ?? "pipeline") === c.key);
      return { ...c, count: inCat.length,
        total: inCat.reduce((sum, d) => sum + d.amount_paise, 0) };
    });
  const maxRollup = Math.max(1, ...rollup.map((r) => r.total));
  const { count: totalDealCount } = await supabase.from("deals")
    .select("id", { count: "exact", head: true }).eq("org_id", org.orgId)
    .then((r) => r, () => ({ count: null }));
  const otherPipelineDeals = Math.max(0, (totalDealCount ?? deals.length) - deals.length);
  const wonTotal = deals.filter((d) => d.stage === wonStage)
    .reduce((sum, d) => sum + d.amount_paise, 0);
  const members = await loadMembers(supabase, org.orgId);
  const listView = query.view === "list";
  const filteredDeals = filterByQuery(deals, query.q ?? "", (d) => [
    d.title, d.stage,
    (d.accounts as unknown as { name: string } | null)?.name,
    (d.contacts as unknown as { first_name: string; last_name: string } | null)
      ? `${(d.contacts as unknown as { first_name: string }).first_name} ${(d.contacts as unknown as { last_name: string }).last_name}`
      : null,
  ]).filter((d) => !query.closing || (d.stage !== wonStage && d.stage !== lostStage
    && dueState(d.expected_close_date) === query.closing));

  return (
    <div className="mx-auto max-w-[1400px] space-y-5">
      <DoneErrorBanner done={query.done} error={query.error} />
      <div className={`relative overflow-hidden rounded-3xl bg-gradient-to-br ${pipelineColor(activePipeline?.color).hero} p-6 text-white shadow-lg shadow-indigo-600/20 sm:p-8`}>
        <div aria-hidden className="pointer-events-none absolute -right-16 -top-16 h-64 w-64 rounded-full bg-white/10 blur-2xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-24 right-40 h-56 w-56 rounded-full bg-cyan-300/20 blur-2xl" />
        <div className="relative flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-indigo-200">
              CRM · {activePipeline?.name ?? "Sales pipeline"}
            </p>
            <h1 className="mt-1 text-3xl font-extrabold tracking-tight">Deals</h1>
            <p className="mt-1 text-sm text-indigo-100">
              {deals.length} deals · drag cards to move stages — required fields are enforced per stage.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/dashboard/modules"
              className="rounded-xl bg-white/15 px-4 py-2.5 text-sm font-semibold text-white ring-1 ring-white/30 backdrop-blur transition hover:bg-white/25">
              🧩 Custom modules
            </Link>
            <Link href="/dashboard/deals/pipelines"
              className="rounded-xl bg-white/15 px-4 py-2.5 text-sm font-semibold text-white ring-1 ring-white/30 backdrop-blur transition hover:bg-white/25">
              ⚙ Pipelines &amp; rules
            </Link>
            <Btn href={activePipeline ? `/dashboard/deals/new?pipeline=${activePipeline.id}` : "/dashboard/deals/new"}>+ New deal</Btn>
          </div>
        </div>
        <div className="relative mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { label: "Open pipeline", value: hidden.has("amount_paise") ? "Hidden" : inrShort(forecast.total), sub: `${openDeals.length} open deals` },
            { label: "Weighted forecast", value: hidden.has("amount_paise") ? "Hidden" : inrShort(forecast.weighted), sub: "probability-adjusted" },
            { label: "Commit", value: hidden.has("amount_paise") ? "Hidden" : inrShort(rollup.find((r) => r.key === "commit")?.total ?? 0), sub: "rep-committed to close" },
            { label: "Closed won", value: hidden.has("amount_paise") ? "Hidden" : inrShort(wonTotal), sub: "in this pipeline" },
          ].map((stat) => (
            <div key={stat.label} className="rounded-2xl bg-white/10 p-4 ring-1 ring-white/20 backdrop-blur">
              <p className="text-[11px] font-bold uppercase tracking-widest text-indigo-200">{stat.label}</p>
              <p className="mt-1 text-2xl font-extrabold">{stat.value}</p>
              <p className="text-xs text-indigo-100">{stat.sub}</p>
            </div>
          ))}
        </div>
      </div>

      {pipelineList.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {pipelineList.map((p) => (
            <Link key={p.id} href={`/dashboard/deals?pipeline=${p.id}`}
              className={`rounded-full px-4 py-2 text-sm font-semibold transition ${
                activePipeline?.id === p.id
                  ? "bg-indigo-600 text-white shadow-md shadow-indigo-600/25"
                  : "border border-slate-300 bg-white text-slate-700 hover:border-indigo-300 hover:text-indigo-700"}`}>
              <span className={`mr-2 inline-block h-2.5 w-2.5 rounded-full ${pipelineColor(p.color).dot}`} />
              {p.name}{p.is_default ? " · default" : ""}
            </Link>
          ))}
          <Link href="/dashboard/deals/pipelines"
            className="rounded-full border border-dashed border-slate-300 px-4 py-2 text-sm font-semibold text-slate-500 transition hover:border-indigo-400 hover:text-indigo-700">
            + New pipeline
          </Link>
        </div>
      )}

      {otherPipelineDeals > 0 && (
        <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {otherPipelineDeals} deal{otherPipelineDeals === 1 ? "" : "s"} in your other pipeline{pipelineList.length > 2 ? "s" : ""} — switch pipeline above to see {otherPipelineDeals === 1 ? "it" : "them"}.
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SavedViewsBar orgId={org.orgId} userId={org.userId} entity="deals"
          currentQuery={[activePipeline && `pipeline=${activePipeline.id}`, query.q && `q=${encodeURIComponent(query.q)}`, query.closing && `closing=${encodeURIComponent(query.closing)}`, listView && "view=list"].filter(Boolean).join("&")} />
        <span className="flex gap-1 rounded-full border border-slate-300 bg-white p-1 text-xs font-semibold">
          <Link href={`/dashboard/deals${activePipeline ? `?pipeline=${activePipeline.id}` : ""}`}
            className={`rounded-full px-3 py-1 ${listView ? "text-slate-600" : "bg-indigo-600 text-white"}`}>Board</Link>
          <Link href={`/dashboard/deals?view=list${activePipeline ? `&pipeline=${activePipeline.id}` : ""}`}
            className={`rounded-full px-3 py-1 ${listView ? "bg-indigo-600 text-white" : "text-slate-600"}`}>List</Link>
        </span>
      </div>
      <Card className="p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-semibold text-slate-900">Forecast by category</h2>
          <p className="text-xs text-slate-400">Pipeline → Best case → Most likely → Commit, like HubSpot</p>
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {rollup.map((r) => (
            <div key={r.key}>
              <div className="flex items-center justify-between text-sm">
                <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${r.tone}`}>{r.label}</span>
                <span className="text-xs text-slate-400">{r.count} deals</span>
              </div>
              <p className="mt-1.5 text-lg font-extrabold text-slate-900">{hidden.has("amount_paise") ? "Hidden" : inrShort(r.total)}</p>
              <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100">
                <div className={`h-full rounded-full bg-gradient-to-r ${r.bar} transition-all`}
                  style={{ width: `${Math.round((r.total / maxRollup) * 100)}%` }} />
              </div>
            </div>
          ))}
        </div>
      </Card>

      {deals.length > 0 && (
        <ListToolbar action="/dashboard/deals" q={query.q} placeholder="Search deals by title, account or contact…"
          preserve={{ pipeline: activePipeline?.id }}
          filters={[{ name: "closing", label: "Closing", value: query.closing, options: [
            { value: "overdue", label: "past expected close, still open" },
            { value: "today", label: "closing today" },
            { value: "soon", label: "closing in next 3 days" },
          ] }]}
          resultCount={filteredDeals.length} totalCount={deals.length} noun="deals on the board (stats above cover the whole pipeline)" />
      )}
      {stages.length === 0 ? (
        <Card>
          <EmptyState
            icon="deals"
            title="No pipeline stages yet"
            sub="Create a pipeline with stages, required-field rules and playbooks."
            action={<Btn href="/dashboard/deals/pipelines">Set up pipelines</Btn>}
          />
        </Card>
      ) : deals.length > 0 && filteredDeals.length === 0 ? (
        <NoResults noun="deals" clearHref={activePipeline ? `/dashboard/deals?pipeline=${activePipeline.id}` : "/dashboard/deals"} />
      ) : listView ? (
        <form action={bulkDealAction}>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold uppercase tracking-widest text-slate-400">Bulk</span>
            <select name="bulk_action" className="rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium" defaultValue="assign_me">
              <option value="assign_me">Assign to me</option>
              <option value="assign_to">Assign to teammate…</option>
              <option value="set_forecast">Set forecast category…</option>
              <option value="delete">Delete selected</option>
            </select>
            <select name="bulk_value" aria-label="Forecast category" className="rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium">
              <option value="commit">Commit</option>
              <option value="best_case">Best case</option>
              <option value="pipeline">Pipeline</option>
              <option value="omitted">Omitted</option>
            </select>
            <select name="assignee_id" aria-label="Assign to teammate" className="rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium">
              {members.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
            <SubmitButton pendingText="Applying…" className="rounded-full bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800">
              Apply to selected
            </SubmitButton>
          </div>
          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                    <th className="px-4 py-3"><span className="sr-only">Select</span></th>
                    <th className="px-4 py-3">Deal</th>
                    <th className="px-4 py-3">Account</th>
                    <th className="px-4 py-3">Stage</th>
                    <th className="px-4 py-3">Amount</th>
                    <th className="px-4 py-3">Expected close</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredDeals.map((d) => (
                    <tr key={d.id} className="border-b border-slate-100 last:border-0 hover:bg-indigo-50/40">
                      <td className="px-4 py-3">
                        <input type="checkbox" name="deal_ids" value={d.id} aria-label={`Select ${d.title}`} className="h-4 w-4 rounded" />
                      </td>
                      <td className="px-4 py-3">
                        <Link href={`/dashboard/deals/${d.id}`} className="font-medium text-slate-900 hover:text-indigo-700">{d.title}</Link>
                      </td>
                      <td className="px-4 py-3 text-slate-600">{(d.accounts as unknown as { name: string } | null)?.name ?? "—"}</td>
                      <td className="px-4 py-3 text-slate-600">{hidden.has("stage") ? "Hidden" : d.stage}</td>
                      <td className="px-4 py-3 font-semibold text-slate-900">{hidden.has("amount_paise") ? "Hidden" : inrShort(d.amount_paise)}</td>
                      <td className="px-4 py-3 text-slate-500">{hidden.has("expected_close_date") ? "Hidden" : (d.expected_close_date ?? "—")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </form>
      ) : (
        <DealsBoard stages={stages} deals={filteredDeals} />
      )}
      <p className="text-xs text-slate-400">
        🔒 = stage has required fields (Blueprint rule). Forecast category follows the stage:{" "}
        {stages.filter((s) => !s.is_closed_won && !s.is_closed_lost)
          .map((s) => `${s.name} → ${forecastMeta(s.forecast_category).label}`).join(" · ")}
      </p>
    </div>
  );
}
