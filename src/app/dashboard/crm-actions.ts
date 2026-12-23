"use server";

/** CRM depth actions — pipelines, Blueprint-lite gating config,
 *  custom modules, playbooks, territories. Additive; schema-gated. */

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getOrgContext, canManage, canDelete } from "@/lib/org";
import { cleanText } from "@/lib/security";
import { writeFailure } from "@/lib/write-check";
import { REQUIRED_FIELD_OPTIONS } from "@/lib/crm";
import { appAccess } from "@/lib/integration/permissions";
import {
  canModuleAccess, DEFAULT_PERMISSIONS, diffSchema, publishDecision,
} from "@/lib/custom-apps/plan";
import {
  createCustomRecordChecked, loadModuleBySlug, modulePermissions,
  moduleStatus, parseManualModuleFields,
} from "@/lib/custom-apps/service";

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return org;
}

const MIGRATION_HINT =
  "Run migration 20261216170000_crm_depth.sql in Supabase first, then retry.";


const PIPELINE_TEMPLATES: Record<string, {
  name: string; probability_default: number; forecast_category: string;
  required_fields: string[]; playbook: string[];
  is_closed_won?: boolean; is_closed_lost?: boolean;
}[]> = {
  sales: [
    { name: "Qualification", probability_default: 10, forecast_category: "pipeline", required_fields: [], playbook: ["Confirm budget range", "Identify decision maker", "Agree next meeting date"] },
    { name: "Discovery", probability_default: 25, forecast_category: "pipeline", required_fields: ["next_step"], playbook: ["Pain points documented", "Current process mapped", "Success criteria agreed"] },
    { name: "Proposal", probability_default: 50, forecast_category: "best_case", required_fields: ["amount", "expected_close_date"], playbook: ["Proposal sent", "Pricing explained on call", "Objections listed"] },
    { name: "Negotiation", probability_default: 75, forecast_category: "most_likely", required_fields: ["decision_maker"], playbook: ["Terms agreed", "Legal/GST details collected", "Champion confirmed"] },
    { name: "Closed Won", probability_default: 100, forecast_category: "closed", required_fields: [], playbook: ["Invoice raised", "Onboarding booked"], is_closed_won: true },
    { name: "Closed Lost", probability_default: 0, forecast_category: "closed", required_fields: [], playbook: ["Lost reason recorded"], is_closed_lost: true },
  ],
  renewals: [
    { name: "Renewal due", probability_default: 40, forecast_category: "pipeline", required_fields: [], playbook: ["Usage reviewed", "Renewal quote ready"] },
    { name: "Quote sent", probability_default: 60, forecast_category: "best_case", required_fields: ["amount"], playbook: ["Quote explained", "Upsell checked"] },
    { name: "Negotiation", probability_default: 80, forecast_category: "commit", required_fields: ["expected_close_date"], playbook: ["Discount approved if any"] },
    { name: "Renewed", probability_default: 100, forecast_category: "closed", required_fields: [], playbook: ["Payment received"], is_closed_won: true },
    { name: "Churned", probability_default: 0, forecast_category: "closed", required_fields: [], playbook: ["Exit reason recorded"], is_closed_lost: true },
  ],
  partners: [
    { name: "Partner lead", probability_default: 15, forecast_category: "pipeline", required_fields: [], playbook: ["Partner confirmed interest"] },
    { name: "Joint discovery", probability_default: 35, forecast_category: "pipeline", required_fields: ["next_step"], playbook: ["Joint call done", "Commission agreed"] },
    { name: "Proposal", probability_default: 55, forecast_category: "best_case", required_fields: ["amount"], playbook: ["Co-branded proposal sent"] },
    { name: "Closed Won", probability_default: 100, forecast_category: "closed", required_fields: [], playbook: ["Partner payout scheduled"], is_closed_won: true },
    { name: "Closed Lost", probability_default: 0, forecast_category: "closed", required_fields: [], playbook: ["Lost reason recorded"], is_closed_lost: true },
  ],
};

export async function createPipeline(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can create pipelines.");
  const name = cleanText(formData.get("name"), 80);
  const template = String(formData.get("template") ?? "sales");
  if (!name) redirect("/dashboard/deals/pipelines?error=" + encodeURIComponent("Give the pipeline a name."));
  const supabase = await createClient();
  const { count } = await supabase.from("pipelines")
    .select("id", { count: "exact", head: true }).eq("org_id", org.orgId)
    .then((r) => r, () => ({ count: null }));
  const { data: pipeline, error } = await supabase.from("pipelines")
    .insert({ org_id: org.orgId, name, position: count ?? 0,
      color: cleanText(formData.get("color"), 20) || "indigo" })
    .select("id").single();
  if (error || !pipeline) {
    redirect("/dashboard/deals/pipelines?error=" +
      encodeURIComponent(error?.message?.includes("duplicate")
        ? "A pipeline with that name already exists." : MIGRATION_HINT));
  }
  const stages = PIPELINE_TEMPLATES[template] ?? PIPELINE_TEMPLATES.sales;
  const { error: stageError } = await supabase.from("deal_stages").insert(
    stages.map((s, i) => ({
      org_id: org.orgId, pipeline_id: pipeline.id, position: i,
      name: s.name, probability_default: s.probability_default,
      forecast_category: s.forecast_category,
      required_fields: s.required_fields, playbook: s.playbook,
      is_closed_won: !!s.is_closed_won, is_closed_lost: !!s.is_closed_lost,
    })));
  if (stageError) throw new Error(stageError.message);
  revalidatePath("/dashboard/deals");
  redirect("/dashboard/deals/pipelines?done=" +
    encodeURIComponent(`Pipeline “${name}” created with ${stages.length} stages.`));
}

export async function deletePipeline(formData: FormData) {
  const org = await ctx();
  if (!canDelete(org.role)) throw new Error("Only owners and admins can delete pipelines.");
  const id = cleanText(formData.get("pipeline_id"), 60);
  const supabase = await createClient();
  const { data: pipeline } = await supabase.from("pipelines")
    .select("is_default").eq("id", id).eq("org_id", org.orgId).maybeSingle();
  if (!pipeline)
    redirect("/dashboard/deals/pipelines?error=" +
      encodeURIComponent("Pipeline not found in this workspace — nothing was deleted."));
  if (pipeline.is_default) {
    redirect("/dashboard/deals/pipelines?error=" +
      encodeURIComponent("The default pipeline cannot be deleted."));
  }
  const { count } = await supabase.from("deals")
    .select("id", { count: "exact", head: true })
    .eq("org_id", org.orgId).eq("pipeline_id", id);
  if ((count ?? 0) > 0) {
    redirect("/dashboard/deals/pipelines?error=" +
      encodeURIComponent(`Move its ${count} deal(s) first — pipeline not deleted.`));
  }
  const result = await supabase.from("pipelines").delete().eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not delete the pipeline");
  if (failure)
    redirect("/dashboard/deals/pipelines?error=" + encodeURIComponent(`${failure} The pipeline was NOT deleted.`));
  revalidatePath("/dashboard/deals");
  redirect("/dashboard/deals/pipelines?done=" + encodeURIComponent("Pipeline deleted."));
}

export async function addStage(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const pipelineId = cleanText(formData.get("pipeline_id"), 60);
  const name = cleanText(formData.get("name"), 60);
  if (!name) redirect("/dashboard/deals/pipelines?error=" + encodeURIComponent("Stage needs a name."));
  const supabase = await createClient();
  const { count } = await supabase.from("deal_stages")
    .select("id", { count: "exact", head: true })
    .eq("org_id", org.orgId).eq("pipeline_id", pipelineId);
  const { error } = await supabase.from("deal_stages").insert({
    org_id: org.orgId, pipeline_id: pipelineId, name,
    position: count ?? 0,
    probability_default: Math.min(100, Math.max(0, Number(formData.get("probability")) || 10)),
    forecast_category: ["pipeline", "best_case", "most_likely", "commit", "omitted"]
      .includes(String(formData.get("forecast_category")))
      ? String(formData.get("forecast_category")) : "pipeline",
  });
  if (error) {
    redirect("/dashboard/deals/pipelines?error=" + encodeURIComponent(
      error.message.includes("duplicate") ? "That stage already exists in this pipeline." : error.message));
  }
  revalidatePath("/dashboard/deals");
  redirect("/dashboard/deals/pipelines?done=" + encodeURIComponent(`Stage “${name}” added.`));
}

export async function updateStageSettings(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const stageId = cleanText(formData.get("stage_id"), 60);
  const allowed = new Set(REQUIRED_FIELD_OPTIONS.map((o) => o.key as string));
  const required = formData.getAll("required_fields").map(String)
    .filter((k) => allowed.has(k));
  const playbook = cleanText(formData.get("playbook"), 2000)
    .split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 20);
  const supabase = await createClient();
  const result = await supabase.from("deal_stages").update({
    probability_default: Math.min(100, Math.max(0, Number(formData.get("probability")) || 0)),
    forecast_category: ["pipeline", "best_case", "most_likely", "commit", "closed", "omitted"]
      .includes(String(formData.get("forecast_category")))
      ? String(formData.get("forecast_category")) : "pipeline",
    required_fields: required,
    requires_note: formData.get("requires_note") === "on",
    playbook,
  }).eq("id", stageId).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not save stage rules");
  if (failure) throw new Error(`${failure} Nothing was saved.`);
  revalidatePath("/dashboard/deals");
  redirect("/dashboard/deals/pipelines?done=" + encodeURIComponent("Stage rules saved."));
}

export async function deleteStage(formData: FormData) {
  const org = await ctx();
  if (!canDelete(org.role)) throw new Error("No permission.");
  const stageId = cleanText(formData.get("stage_id"), 60);
  const supabase = await createClient();
  const { data: stage } = await supabase.from("deal_stages")
    .select("name, pipeline_id").eq("id", stageId).eq("org_id", org.orgId).maybeSingle();
  if (!stage)
    redirect("/dashboard/deals/pipelines?error=" +
      encodeURIComponent("Stage not found in this workspace — nothing was deleted."));
  const { count } = await supabase.from("deals")
    .select("id", { count: "exact", head: true })
    .eq("org_id", org.orgId).eq("stage", stage.name)
    .eq("pipeline_id", stage.pipeline_id);
  if ((count ?? 0) > 0) {
    redirect("/dashboard/deals/pipelines?error=" +
      encodeURIComponent(`“${stage.name}” still has ${count} deal(s) — move them first.`));
  }
  const result = await supabase.from("deal_stages").delete().eq("id", stageId).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not delete the stage");
  if (failure)
    redirect("/dashboard/deals/pipelines?error=" + encodeURIComponent(`${failure} The stage was NOT deleted.`));
  revalidatePath("/dashboard/deals");
  redirect("/dashboard/deals/pipelines?done=" + encodeURIComponent("Stage deleted."));
}

/* ---------------- Custom modules ---------------- */

export async function createCustomModule(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can create modules.");
  const name = cleanText(formData.get("name"), 60);
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50);
  if (!name || !slug) redirect("/dashboard/modules?error=" + encodeURIComponent("Give the module a name."));
  // Shared manual-field parser (same field types/validation as
  // Urbis/Pages-built modules) — parse errors are shown, never
  // silently dropped into a half-built module.
  const parsed = parseManualModuleFields(cleanText(formData.get("fields"), 4000));
  if (parsed.errors.length)
    redirect("/dashboard/modules?error=" + encodeURIComponent(
      `Module NOT created: ${parsed.errors.join(" ")}`));
  const fields = parsed.fields;
  const supabase = await createClient();
  const { error } = await supabase.from("custom_modules").insert({
    org_id: org.orgId, name, slug,
    icon: cleanText(formData.get("icon"), 8) || "🧩", fields,
  });
  if (error) {
    redirect("/dashboard/modules?error=" + encodeURIComponent(
      error.message.includes("duplicate") ? "A module with that name already exists." : MIGRATION_HINT));
  }
  revalidatePath("/dashboard/modules");
  redirect(`/dashboard/modules/${slug}?done=` +
    encodeURIComponent(`Module “${name}” created — add your first record.`));
}

export async function deleteCustomModule(formData: FormData) {
  const org = await ctx();
  if (!canDelete(org.role)) throw new Error("No permission.");
  const id = cleanText(formData.get("module_id"), 60);
  const supabase = await createClient();
  const result = await supabase.from("custom_modules").delete()
    .eq("id", id).eq("org_id", org.orgId).select("id");
  if (result.error || !result.data?.length)
    redirect("/dashboard/modules?error=" + encodeURIComponent(
      `Module was NOT deleted${result.error ? `: ${result.error.message}` : " (not found, or your role cannot delete it)"}.`));
  revalidatePath("/dashboard/modules");
  redirect("/dashboard/modules?done=" + encodeURIComponent("Module deleted."));
}

export async function createCustomRecord(slug: string, formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const mod = await loadModuleBySlug(supabase, org.orgId, slug);
  if (!mod) redirect("/dashboard/modules");
  const environment = formData.get("environment") === "test" ? "test" : "live";
  const fields = (environment === "test" && mod!.draft_fields?.length
    ? mod!.draft_fields : mod!.fields) ?? [];
  const values: Record<string, string | boolean> = {};
  for (const f of fields) {
    if (f.type === "checkbox") { values[f.key] = formData.get(`f_${f.key}`) === "on"; continue; }
    const v = cleanText(formData.get(`f_${f.key}`), 1000);
    if (v) values[f.key] = v;
  }
  const svc = await createServiceClient().catch(() => null);
  const created = await createCustomRecordChecked(supabase, svc, {
    orgId: org.orgId, userId: org.userId, role: org.role,
    crmAccess: appAccess(org, "crm"),
  }, mod!, {
    title: cleanText(formData.get("title"), 200), values, environment,
    contactId: cleanText(formData.get("contact_id"), 60) || null,
    accountId: cleanText(formData.get("account_id"), 60) || null,
  });
  if (!created.ok)
    redirect(`/dashboard/modules/${slug}${environment === "test" ? "?test=1&" : "?"}error=` +
      encodeURIComponent(created.error));
  revalidatePath(`/dashboard/modules/${slug}`);
  redirect(`/dashboard/modules/${slug}${environment === "test" ? "?test=1&" : "?"}done=` +
    encodeURIComponent(environment === "test" ? "Test record added (not live)." : "Record added."));
}

export async function deleteCustomRecord(slug: string, formData: FormData) {
  const org = await ctx();
  const supabase = await createClient();
  const mod = await loadModuleBySlug(supabase, org.orgId, slug);
  if (!mod) redirect("/dashboard/modules");
  if (!canModuleAccess({
    permissions: modulePermissions(mod!), role: org.role, action: "delete",
    crmAccess: appAccess(org, "crm"),
  })) throw new Error("Your role cannot delete these records.");
  const id = cleanText(formData.get("record_id"), 60);
  const result = await supabase.from("custom_records").delete()
    .eq("id", id).eq("org_id", org.orgId).eq("module_id", mod!.id).select("id");
  if (result.error || !result.data?.length)
    redirect(`/dashboard/modules/${slug}?error=` + encodeURIComponent(
      `Record was NOT deleted${result.error ? `: ${result.error.message}` : " (not found, or your role cannot delete it)"}.`));
  revalidatePath(`/dashboard/modules/${slug}`);
  redirect(`/dashboard/modules/${slug}?done=` + encodeURIComponent("Record deleted."));
}

/** Publish a single draft module (e.g. Urbis-created) — explicit, manager-only. */
export async function publishCustomModule(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("Only owners, admins and managers can publish modules.");
  const id = cleanText(formData.get("module_id"), 60);
  const supabase = await createClient();
  const { data: mod } = await supabase.from("custom_modules").select("*")
    .eq("org_id", org.orgId).eq("id", id).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!mod) redirect("/dashboard/modules?error=" + encodeURIComponent("Module not found."));
  const row = mod as {
    slug: string; name?: string; icon?: string; status?: string;
    fields?: unknown; config?: unknown;
    draft_fields?: unknown; draft_config?: unknown; version?: number;
  };
  // Destructive-approval gate, same diff/publishDecision as the
  // Studio custom-app publish: republishing a live module whose
  // draft removes/retypes fields or widens visibility needs the
  // explicit approve_destructive tick — the editor's client-side
  // checkbox alone was bypassable by posting this action directly.
  if (row.status === "published" && row.draft_fields) {
    const liveConfig = (row.config ?? {}) as Record<string, unknown>;
    const draftConfig = (row.draft_config ?? {}) as Record<string, unknown>;
    const slug = String(liveConfig.logicalSlug ?? draftConfig.logicalSlug ?? row.slug);
    const changes = diffSchema(
      [{ slug, fields: (row.fields ?? []) as never, config: liveConfig as never }],
      [{
        name: row.name ?? row.slug, slug, icon: row.icon ?? "",
        fields: row.draft_fields as never,
        // A draft config without permissions would publish with the
        // defaults in force — diff against exactly that, so dropping
        // stored restrictions counts as widening. (diffSchema also
        // requires permissions to exist.)
        config: (Object.keys(draftConfig).length
          ? { ...draftConfig, permissions: {
              ...DEFAULT_PERMISSIONS,
              ...((draftConfig.permissions ?? {}) as object),
            } }
          : liveConfig) as never,
      }]);
    const decision = publishDecision(
      changes, formData.get("approve_destructive") === "on");
    if (!decision.ok)
      redirect(`/dashboard/modules/${row.slug}?screen=design&error=` +
        encodeURIComponent(decision.reason!));
  }
  let publishQuery = supabase.from("custom_modules").update({
    status: "published",
    ...(row.draft_fields ? { fields: row.draft_fields } : {}),
    ...(row.draft_config && Object.keys(row.draft_config as object).length
      ? { config: row.draft_config } : {}),
    draft_fields: null, draft_config: {},
    version: (row.version ?? 1) + (row.status === "published" ? 1 : 0),
    published_at: new Date().toISOString(),
  }).eq("org_id", org.orgId).eq("id", id).select("id");
  // Optimistic guard: if the module changed since we read it (another
  // publish/design save), zero rows match instead of clobbering it.
  if (typeof row.version === "number")
    publishQuery = publishQuery.eq("version", row.version);
  const published = await publishQuery;
  const publishFailure = writeFailure(published, "Could not publish the module");
  if (publishFailure)
    redirect("/dashboard/modules?error=" + encodeURIComponent(
      published.error
        ? "Apply migration 20261219170000_custom_apps.sql in Supabase first, then publish."
        : `${publishFailure} It was NOT published — reload and try again.`));
  revalidatePath("/dashboard/modules");
  redirect(`/dashboard/modules/${row.slug}?done=` + encodeURIComponent("Module published — live now."));
}

/* ---------------- Playbook + deal CRM fields + territories -------- */

export async function togglePlaybookItem(
  dealId: string, stage: string, item: string, done: boolean,
) {
  const org = await ctx();
  const supabase = await createClient();
  const { data: deal } = await supabase.from("deals")
    .select("playbook_done").eq("id", dealId).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!deal) throw new Error("Deal not found in this workspace. Nothing was changed.");
  const all = ((deal.playbook_done ?? {}) as Record<string, Record<string, boolean>>);
  all[stage] = { ...(all[stage] ?? {}), [item]: done };
  const result = await supabase.from("deals").update({ playbook_done: all })
    .eq("id", dealId).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not update the playbook");
  if (failure) throw new Error(`${failure} Nothing was changed.`);
  revalidatePath(`/dashboard/deals/${dealId}`);
}

export async function updateDealCrmFields(dealId: string, formData: FormData) {
  const org = await ctx();
  if (org.role === "viewer")
    redirect(`/dashboard/deals/${dealId}?error=` + encodeURIComponent("Viewers cannot change deals. Nothing was changed."));
  const supabase = await createClient();
  const result = await supabase.from("deals").update({
    next_step: cleanText(formData.get("next_step"), 300) || null,
    decision_maker: cleanText(formData.get("decision_maker"), 120) || null,
    competitors: cleanText(formData.get("competitors"), 300) || null,
    territory: cleanText(formData.get("territory"), 80) || null,
  }).eq("id", dealId).eq("org_id", org.orgId).select("id");
  if (result.error || !result.data?.length)
    redirect(`/dashboard/deals/${dealId}?error=` + encodeURIComponent(
      result.error ? MIGRATION_HINT : "Deal details were NOT saved (record not found, or your role cannot change it)."));
  revalidatePath(`/dashboard/deals/${dealId}`);
  redirect(`/dashboard/deals/${dealId}?done=` + encodeURIComponent("Deal details saved."));
}

export async function createTerritory(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) throw new Error("No permission.");
  const name = cleanText(formData.get("name"), 80);
  if (!name) redirect("/dashboard/deals/pipelines?error=" + encodeURIComponent("Territory needs a name."));
  const supabase = await createClient();
  const { error } = await supabase.from("territories").insert({
    org_id: org.orgId, name,
    region: cleanText(formData.get("region"), 120) || null,
    owner_id: cleanText(formData.get("owner_id"), 60) || null,
  });
  if (error) {
    redirect("/dashboard/deals/pipelines?error=" + encodeURIComponent(
      error.message.includes("duplicate") ? "Territory already exists." : MIGRATION_HINT));
  }
  revalidatePath("/dashboard/deals/pipelines");
  redirect("/dashboard/deals/pipelines?done=" + encodeURIComponent(`Territory “${name}” created.`));
}

export async function deleteTerritory(formData: FormData) {
  const org = await ctx();
  if (!canDelete(org.role)) throw new Error("No permission.");
  const id = cleanText(formData.get("territory_id"), 60);
  const supabase = await createClient();
  const result = await supabase.from("territories").delete().eq("id", id).eq("org_id", org.orgId).select("id");
  const failure = writeFailure(result, "Could not delete the territory");
  if (failure)
    redirect("/dashboard/deals/pipelines?error=" + encodeURIComponent(`${failure} The territory was NOT deleted.`));
  revalidatePath("/dashboard/deals/pipelines");
  redirect("/dashboard/deals/pipelines?done=" + encodeURIComponent("Territory deleted."));
}
