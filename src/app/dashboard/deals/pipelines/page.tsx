import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { PageHeader, Card, Field, inputCls, Badge } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { pipelineColor } from "@/lib/crm";
import {
  createPipeline, deletePipeline, addStage, updateStageSettings, deleteStage,
  createTerritory, deleteTerritory,
} from "../../crm-actions";
import {
  REQUIRED_FIELD_OPTIONS, FORECAST_CATEGORIES, forecastMeta,
  type PipelineRow, type StageRow,
} from "@/lib/crm";

export default async function PipelinesPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; error?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const query = await searchParams;
  const supabase = await createClient();
  const manager = canManage(org.role);

  const [{ data: pipelines }, { data: stages }, { data: territories }, { data: members }] =
    await Promise.all([
      supabase.from("pipelines").select("id, name, color, is_default, position")
        .eq("org_id", org.orgId).order("position")
        .then((r) => r, () => ({ data: null })),
      supabase.from("deal_stages")
        .select("id, name, position, probability_default, is_closed_won, is_closed_lost, pipeline_id, required_fields, requires_note, forecast_category, playbook")
        .eq("org_id", org.orgId).order("position")
        .then((r) => r, () => ({ data: null })),
      supabase.from("territories").select("id, name, region, owner_id")
        .eq("org_id", org.orgId).order("name")
        .then((r) => r, () => ({ data: null })),
      supabase.from("organization_members")
        .select("profile_id, profiles(full_name, email)")
        .eq("org_id", org.orgId)
        .then((r) => r, () => ({ data: null })),
    ]);
  const pipelineList = (pipelines ?? []) as PipelineRow[];
  const stageList = (stages ?? []) as StageRow[];
  const needsMigration = pipelines === null;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="Pipelines & sales rules"
        sub="Multiple pipelines, Blueprint-style required fields, forecast categories and playbooks — like Zoho CRM + HubSpot."
        action={
          <Link href="/dashboard/deals"
            className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            ← Deals board
          </Link>
        }
      />
      {query.done && <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">{query.done}</p>}
      {query.error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{query.error}</p>}
      {needsMigration && (
        <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
          Run migration <b>20261216170000_crm_depth.sql</b> in Supabase to switch on pipelines,
          stage rules, custom modules and territories.
        </p>
      )}

      {manager && (
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">+ New pipeline</h2>
          <p className="mt-1 text-sm text-slate-500">
            Separate processes for new business, renewals or partners — each with its own stages,
            required fields and playbooks.
          </p>
          <form action={createPipeline} className="mt-4 grid gap-3 sm:grid-cols-4">
            <Field label="Pipeline name">
              <input name="name" required placeholder="Renewals" className={inputCls} />
            </Field>
            <Field label="Stage template">
              <select name="template" className={inputCls} defaultValue="sales">
                <option value="sales">Sales (6 stages)</option>
                <option value="renewals">Renewals (5 stages)</option>
                <option value="partners">Partners (5 stages)</option>
              </select>
            </Field>
            <Field label="Colour">
              <select name="color" className={inputCls} defaultValue="indigo">
                {["indigo", "emerald", "cyan", "violet", "amber", "rose"].map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </Field>
            <div className="flex items-end">
              <SubmitButton pendingText="Creating…"
                className="w-full rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                Create pipeline
              </SubmitButton>
            </div>
          </form>
        </Card>
      )}

      {pipelineList.map((pipeline) => {
        const own = stageList.filter((s) => s.pipeline_id === pipeline.id);
        return (
          <Card key={pipeline.id} className="overflow-hidden">
            <div className={`flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-gradient-to-r ${pipelineColor(pipeline.color).header} px-5 py-4`}>
              <h2 className="font-bold text-slate-900">
                <span className={`mr-2 inline-block h-3 w-3 rounded-full ${pipelineColor(pipeline.color).dot}`} />
                {pipeline.name}
                {pipeline.is_default && <Badge tone="indigo">default</Badge>}
                <span className="ml-2 text-sm font-normal text-slate-500">{own.length} stages</span>
              </h2>
              <div className="flex gap-2">
                <Link href={`/dashboard/deals?pipeline=${pipeline.id}`}
                  className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700">
                  Open board
                </Link>
                {manager && !pipeline.is_default && (
                  <form action={deletePipeline}>
                    <input type="hidden" name="pipeline_id" value={pipeline.id} />
                    <button className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50">
                      Delete
                    </button>
                  </form>
                )}
              </div>
            </div>

            <div className="divide-y divide-slate-100">
              {own.map((stage) => {
                const meta = forecastMeta(stage.forecast_category);
                return (
                  <details key={stage.id} className="group px-5 py-4">
                    <summary className="flex cursor-pointer flex-wrap items-center gap-2 text-sm">
                      <span className="font-bold text-slate-900">{stage.name}</span>
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">
                        {stage.probability_default}%
                      </span>
                      <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${meta.tone}`}>
                        {meta.label}
                      </span>
                      {((stage.required_fields?.length ?? 0) > 0 || stage.requires_note) && (
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-bold text-amber-700">
                          🔒 requires {[...(stage.required_fields ?? []),
                            ...(stage.requires_note ? ["note"] : [])].join(", ")}
                        </span>
                      )}
                      {(stage.playbook?.length ?? 0) > 0 && (
                        <span className="rounded-full bg-violet-50 px-2 py-0.5 text-xs font-bold text-violet-700">
                          📋 {stage.playbook!.length}-step playbook
                        </span>
                      )}
                      <span className="ml-auto text-xs font-semibold text-indigo-600 group-open:hidden">
                        Edit rules ▾
                      </span>
                    </summary>
                    {manager ? (
                      <form action={updateStageSettings} className="mt-4 grid gap-4 lg:grid-cols-3">
                        <input type="hidden" name="stage_id" value={stage.id} />
                        <div className="space-y-3">
                          <Field label="Win probability %">
                            <input name="probability" type="number" min={0} max={100}
                              defaultValue={stage.probability_default ?? 10} className={inputCls} />
                          </Field>
                          <Field label="Forecast category">
                            <select name="forecast_category" className={inputCls}
                              defaultValue={stage.forecast_category ?? "pipeline"}>
                              {FORECAST_CATEGORIES.map((c) => (
                                <option key={c.key} value={c.key}>{c.label}</option>
                              ))}
                            </select>
                          </Field>
                          <label className="flex items-center gap-2 text-sm text-slate-700">
                            <input type="checkbox" name="requires_note"
                              defaultChecked={!!stage.requires_note} className="h-4 w-4 rounded" />
                            Require a note before entering
                          </label>
                        </div>
                        <div>
                          <p className="text-sm font-medium text-slate-700">
                            Required fields to enter this stage 🔒
                          </p>
                          <div className="mt-2 space-y-1.5">
                            {REQUIRED_FIELD_OPTIONS.map((option) => (
                              <label key={option.key} className="flex items-center gap-2 text-sm text-slate-600">
                                <input type="checkbox" name="required_fields" value={option.key}
                                  defaultChecked={(stage.required_fields ?? []).includes(option.key)}
                                  className="h-4 w-4 rounded" />
                                {option.label}
                              </label>
                            ))}
                          </div>
                        </div>
                        <div className="space-y-3">
                          <Field label="Playbook checklist (one step per line)">
                            <textarea name="playbook" rows={5} className={inputCls}
                              defaultValue={(stage.playbook ?? []).join("\n")}
                              placeholder={"Confirm budget\nIdentify decision maker"} />
                          </Field>
                          <div className="flex gap-2">
                            <SubmitButton pendingText="Saving…"
                              className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                              Save stage rules
                            </SubmitButton>
                          </div>
                        </div>
                      </form>
                    ) : (
                      <p className="mt-3 text-sm text-slate-500">
                        Ask an owner, admin or manager to change stage rules.
                      </p>
                    )}
                    {manager && (
                      <form action={deleteStage} className="mt-3">
                        <input type="hidden" name="stage_id" value={stage.id} />
                        <button className="text-xs font-semibold text-red-600 hover:underline">
                          Delete this stage
                        </button>
                      </form>
                    )}
                  </details>
                );
              })}
              {own.length === 0 && (
                <p className="px-5 py-6 text-sm text-slate-500">No stages in this pipeline yet.</p>
              )}
            </div>

            {manager && (
              <form action={addStage}
                className="flex flex-wrap items-end gap-3 border-t border-slate-100 bg-slate-50 px-5 py-4">
                <input type="hidden" name="pipeline_id" value={pipeline.id} />
                <Field label="New stage">
                  <input name="name" required placeholder="Legal review" className={inputCls} />
                </Field>
                <Field label="Probability %">
                  <input name="probability" type="number" min={0} max={100} defaultValue={60} className={`${inputCls} w-28`} />
                </Field>
                <Field label="Forecast">
                  <select name="forecast_category" className={inputCls} defaultValue="best_case">
                    {FORECAST_CATEGORIES.filter((c) => c.key !== "closed").map((c) => (
                      <option key={c.key} value={c.key}>{c.label}</option>
                    ))}
                  </select>
                </Field>
                <SubmitButton pendingText="Adding…"
                  className="rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800">
                  Add stage
                </SubmitButton>
              </form>
            )}
          </Card>
        );
      })}

      {/* Territories */}
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">📍 Territories</h2>
        <p className="mt-1 text-sm text-slate-500">
          Name your sales territories and owners. Tag leads, accounts and deals with the territory
          name (mass-update on Leads) to report by region.
        </p>
        {(territories ?? []).length > 0 && (
          <ul className="mt-4 flex flex-wrap gap-2">
            {(territories ?? []).map((t) => (
              <li key={t.id} className="flex items-center gap-2 rounded-full bg-cyan-50 py-1.5 pl-4 pr-2 text-sm font-semibold text-cyan-900">
                {t.name}{t.region ? <span className="font-normal text-cyan-600">· {t.region}</span> : ""}
                {manager && (
                  <form action={deleteTerritory}>
                    <input type="hidden" name="territory_id" value={t.id} />
                    <button aria-label={`Delete ${t.name}`}
                      className="rounded-full bg-white px-1.5 text-xs font-bold text-red-500 hover:bg-red-50">✕</button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
        {manager && (
          <form action={createTerritory} className="mt-4 grid gap-3 sm:grid-cols-4">
            <Field label="Territory name">
              <input name="name" required placeholder="Tamil Nadu" className={inputCls} />
            </Field>
            <Field label="Region / cities">
              <input name="region" placeholder="Chennai, Coimbatore, Madurai" className={inputCls} />
            </Field>
            <Field label="Owner">
              <select name="owner_id" className={inputCls} defaultValue="">
                <option value="">Unassigned</option>
                {(members ?? []).map((m) => {
                  const profile = m.profiles as unknown as
                    { full_name?: string; email?: string } | null;
                  return (
                    <option key={m.profile_id} value={m.profile_id}>
                      {profile?.full_name ?? profile?.email ?? m.profile_id}
                    </option>
                  );
                })}
              </select>
            </Field>
            <div className="flex items-end">
              <SubmitButton pendingText="Adding…"
                className="w-full rounded-xl bg-cyan-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-cyan-700">
                Add territory
              </SubmitButton>
            </div>
          </form>
        )}
      </Card>
    </div>
  );
}
