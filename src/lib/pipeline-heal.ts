import { createClient } from "@/lib/supabase/server";

const DEFAULT_STAGES = [
  { name: "Qualification", position: 0, probability_default: 10, forecast_category: "pipeline" },
  { name: "Discovery", position: 1, probability_default: 25, forecast_category: "pipeline" },
  { name: "Proposal", position: 2, probability_default: 50, forecast_category: "best_case" },
  { name: "Negotiation", position: 3, probability_default: 75, forecast_category: "most_likely" },
  { name: "Closed Won", position: 4, probability_default: 100, is_closed_won: true, forecast_category: "closed" },
  { name: "Closed Lost", position: 5, probability_default: 0, is_closed_lost: true, forecast_category: "closed" },
];

/**
 * Self-heal workspaces created before pipelines existed (or whose seed
 * failed): create the default Sales pipeline, adopt orphan stages/deals
 * into it, and seed stages when there are none. Best-effort: pre-migration
 * or read-only roles simply skip.
 */
export async function ensureDefaultPipeline(orgId: string): Promise<void> {
  try {
    const supabase = await createClient();
    const { data: pipelines, error } = await supabase.from("pipelines")
      .select("id").eq("org_id", orgId).limit(1);
    if (error || (pipelines ?? []).length > 0) return;
    const { data: pipeline } = await supabase.from("pipelines")
      .insert({ org_id: orgId, name: "Sales pipeline", is_default: true, position: 0, color: "emerald" })
      .select("id").single();
    if (!pipeline) return;
    const { data: orphanStages } = await supabase.from("deal_stages")
      .select("id").eq("org_id", orgId).is("pipeline_id", null);
    if ((orphanStages ?? []).length > 0) {
      await supabase.from("deal_stages").update({ pipeline_id: pipeline.id })
        .eq("org_id", orgId).is("pipeline_id", null);
    } else {
      const { count } = await supabase.from("deal_stages")
        .select("id", { count: "exact", head: true }).eq("org_id", orgId);
      if (!count) {
        await supabase.from("deal_stages").insert(
          DEFAULT_STAGES.map((s) => ({ org_id: orgId, pipeline_id: pipeline.id, ...s })))
          .then((r) => r, async () => {
            await supabase.from("deal_stages").insert(
              DEFAULT_STAGES.map(({ forecast_category: _f, ...s }) => ({ org_id: orgId, pipeline_id: pipeline.id, ...s })));
          });
      }
    }
    await supabase.from("deals").update({ pipeline_id: pipeline.id })
      .eq("org_id", orgId).is("pipeline_id", null)
      .then(() => undefined, () => undefined);
  } catch { /* healing is best-effort */ }
}
