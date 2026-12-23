"use server";

/**
 * Phase 2 CRM depth actions: duplicate merge (leads/contacts/
 * accounts, history repointed), bulk deals/accounts, field-level
 * permission settings, lead-scoring settings + score recalculation.
 * Every write is org-scoped, role-gated and row-count checked —
 * zero rows is an error banner, never a false success.
 */

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getOrgContext, canManage, canDelete } from "@/lib/org";
import { cleanText } from "@/lib/security";
import { writeFailure } from "@/lib/write-check";
import { logAudit } from "@/lib/audit";
import {
  CRM_FIELD_CATALOG,
  FIELD_RULE_ROLES,
  isCatalogField,
  lockedFields,
  normalizeScoringWeights,
  type CrmEntity,
} from "@/lib/crm-depth";
import { mergeCrmRecords, isMergeEntity } from "@/lib/crm-merge";
import {
  isOrgMember,
  loadFieldAccess,
  loadScoringWeights,
  refreshLeadScore,
} from "@/lib/crm-permissions";

async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return org;
}

function back(path: string, kind: "done" | "error", message: string): never {
  redirect(`${path}?${kind}=${encodeURIComponent(message)}`);
}

async function auditSafe(input: Parameters<typeof logAudit>[1]) {
  try {
    const svc = await createServiceClient();
    await logAudit(svc, input);
  } catch {
    /* audit is best-effort; the mutation itself already succeeded */
  }
}

/* ---------------- duplicate merge ---------------- */

export async function mergeDuplicates(formData: FormData) {
  const org = await ctx();
  const entity = cleanText(formData.get("entity"), 20);
  if (!isMergeEntity(entity)) {
    back("/dashboard/leads", "error", "Unknown record type. Nothing was merged.");
  }
  const listPath = `/dashboard/${entity}`;
  if (!canDelete(org.role)) {
    back(listPath, "error", "Your role cannot merge records. Nothing was merged.");
  }
  const survivorId = cleanText(formData.get("survivor_id"), 60);
  const duplicateIds = formData
    .getAll("duplicate_ids")
    .map((v) => cleanText(v, 60))
    .filter(Boolean);
  const supabase = await createClient();
  const { summary, error } = await mergeCrmRecords(
    supabase, org.orgId, entity, survivorId, duplicateIds
  );
  if (error || !summary) back(listPath, "error", error ?? "Merge failed. Nothing was merged.");
  await auditSafe({
    orgId: org.orgId,
    actorId: org.userId,
    action: `${entity.slice(0, -1)}.merged`,
    targetType: entity.slice(0, -1),
    targetId: survivorId,
    detail: {
      merged: summary!.merged,
      repointed: summary!.repointed,
      filled: summary!.filledFields,
      skipped: summary!.skipped,
    },
  });
  revalidatePath(listPath);
  revalidatePath(`${listPath}/${survivorId}`);
  back(
    listPath,
    "done",
    `Merged ${summary!.merged} duplicate${summary!.merged === 1 ? "" : "s"} — ` +
      `${summary!.repointed} linked record${summary!.repointed === 1 ? "" : "s"} moved to the kept record` +
      (summary!.filledFields.length
        ? `, filled ${summary!.filledFields.join(", ")} from the duplicates`
        : "") +
      (summary!.skipped.length
        ? `. Skipped not-yet-migrated tables: ${[...new Set(summary!.skipped)].join(", ")}`
        : "") +
      "."
  );
}

/* ---------------- bulk deals / accounts ---------------- */

async function bulkCrm(
  entity: "deals" | "accounts",
  formData: FormData
): Promise<never> {
  const org = await ctx();
  const listPath = `/dashboard/${entity}`;
  const noun = entity;
  const action = cleanText(formData.get("bulk_action"), 30);
  const ids = [
    ...new Set(formData.getAll(`${entity.slice(0, -1)}_ids`).map(String).filter(Boolean)),
  ].slice(0, 200);
  if (ids.length === 0) back(listPath, "error", `Select at least one of the ${noun} first. Nothing was changed.`);
  if (org.role === "viewer") {
    back(listPath, "error", `Viewers cannot change ${noun}. Nothing was changed.`);
  }
  const supabase = await createClient();
  const locked = lockedFields(await loadFieldAccess(supabase, org.orgId, entity, org.role));

  let payload: Record<string, unknown> | null = null;
  if (action === "assign_to" || action === "assign_me") {
    const assignee =
      action === "assign_me" ? org.userId : cleanText(formData.get("assignee_id"), 60);
    if (!(await isOrgMember(supabase, org.orgId, assignee))) {
      back(listPath, "error", "That teammate is not in this workspace. Nothing was changed.");
    }
    payload = { owner_id: assignee };
  } else if (entity === "deals" && action === "set_forecast") {
    const value = cleanText(formData.get("bulk_value"), 30);
    if (!["commit", "best_case", "pipeline", "omitted"].includes(value)) {
      back(listPath, "error", "Pick a forecast category first. Nothing was changed.");
    }
    if (locked.has("forecast_category")) {
      back(listPath, "error", "Forecast category is locked for your role. Nothing was changed.");
    }
    payload = { forecast_category: value };
  } else if (entity === "accounts" && action === "set_type") {
    const value = cleanText(formData.get("bulk_value"), 30);
    if (!["customer", "prospect", "partner", "vendor"].includes(value)) {
      back(listPath, "error", "Pick an account type first. Nothing was changed.");
    }
    if (locked.has("type")) {
      back(listPath, "error", "Account type is locked for your role. Nothing was changed.");
    }
    payload = { type: value };
  } else if (action !== "delete") {
    back(listPath, "error", "Unknown bulk action. Nothing was changed.");
  }

  let result: { error: { message: string } | null; data?: unknown[] | null };
  if (action === "delete") {
    if (!canDelete(org.role)) {
      back(listPath, "error", `Your role cannot delete ${noun}. Nothing was deleted.`);
    }
    result = await supabase.from(entity).delete()
      .eq("org_id", org.orgId).in("id", ids).select("id");
  } else {
    result = await supabase.from(entity).update(payload!)
      .eq("org_id", org.orgId).in("id", ids).select("id");
  }
  const failure = writeFailure(result, "Bulk action failed", {
    expected: ids.length,
    noun,
  });
  if (failure) back(listPath, "error", `${failure} The ${noun} were NOT all changed.`);
  await auditSafe({
    orgId: org.orgId,
    actorId: org.userId,
    action: `${entity.slice(0, -1)}.bulk_${action}`,
    targetType: entity.slice(0, -1),
    detail: { count: ids.length },
  });
  revalidatePath(listPath);
  back(listPath, "done", `${ids.length} ${noun} ${action === "delete" ? "deleted" : "updated"}.`);
}

export async function bulkDealAction(formData: FormData) {
  return bulkCrm("deals", formData);
}

export async function bulkAccountAction(formData: FormData) {
  return bulkCrm("accounts", formData);
}

/* ---------------- field-level permissions (settings) ---------------- */

export async function saveFieldPermissions(formData: FormData) {
  const org = await ctx();
  if (!["owner", "admin"].includes(org.role)) {
    back("/dashboard/settings", "error",
      "Only the owner or an admin can set field permissions. Nothing was changed.");
  }
  const supabase = await createClient();
  const rows: {
    org_id: string; entity: string; field: string; role: string; access: string;
  }[] = [];
  for (const entity of Object.keys(CRM_FIELD_CATALOG) as CrmEntity[]) {
    for (const role of FIELD_RULE_ROLES) {
      for (const def of CRM_FIELD_CATALOG[entity]) {
        const access = cleanText(
          formData.get(`fp_${entity}_${role}_${def.key}`), 10
        );
        if (!["edit", "readonly", "hidden"].includes(access)) continue;
        if (!isCatalogField(entity, def.key)) continue;
        // Only non-defaults are stored: viewer defaults to readonly.
        const isDefault = role === "viewer" ? access === "readonly" : access === "edit";
        if (!isDefault) {
          rows.push({ org_id: org.orgId, entity, field: def.key, role, access });
        }
      }
    }
  }
  const cleared = await supabase.from("crm_field_permissions").delete()
    .eq("org_id", org.orgId).select("id");
  if (cleared.error) {
    back("/dashboard/settings", "error",
      `Field permissions need migration 20261223230000_crm_depth_phase2.sql first (${cleared.error.message}). Nothing was changed.`);
  }
  if (rows.length > 0) {
    const { error } = await supabase.from("crm_field_permissions").insert(rows);
    if (error) {
      back("/dashboard/settings", "error",
        `Could not save field permissions: ${error.message} The previous rules were cleared — please save again.`);
    }
  }
  await auditSafe({
    orgId: org.orgId, actorId: org.userId,
    action: "crm.field_permissions_updated", targetType: "organization",
    targetId: org.orgId, detail: { rules: rows.length },
  });
  revalidatePath("/dashboard/settings");
  back("/dashboard/settings", "done",
    rows.length
      ? `Field permissions saved (${rows.length} rule${rows.length === 1 ? "" : "s"}). Hidden fields are removed from that role's queries and locked in edits.`
      : "Field permissions cleared — every role sees every field again.");
}

/* ---------------- lead scoring settings + recalculation ---------------- */

export async function saveScoringSettings(formData: FormData) {
  const org = await ctx();
  if (!canManage(org.role)) {
    back("/dashboard/settings", "error",
      "Only owners, admins and managers can change lead scoring. Nothing was changed.");
  }
  const num = (name: string) => Number(formData.get(name));
  const weights = normalizeScoringWeights({
    sourcePoints: {
      referral: num("score_referral"),
      event: num("score_event"),
      website: num("score_website"),
      social: num("score_social"),
      advertisement: num("score_advertisement"),
      cold_call: num("score_cold_call"),
      other: num("score_other"),
    },
    qualifiedPoints: num("score_qualified"),
    contactedPoints: num("score_contacted"),
    hotThreshold: num("score_hot"),
    warmThreshold: num("score_warm"),
  });
  const supabase = await createClient();
  const { data: saved, error } = await supabase.from("lead_scoring_settings").upsert(
    { org_id: org.orgId, weights, updated_at: new Date().toISOString() },
    { onConflict: "org_id" }
  ).select("org_id");
  if (error || !saved?.length) {
    back("/dashboard/settings", "error",
      `Lead scoring settings need migration 20261223230000_crm_depth_phase2.sql first (${error?.message ?? "no row was saved"}). Nothing was changed.`);
  }
  await auditSafe({
    orgId: org.orgId, actorId: org.userId,
    action: "crm.scoring_settings_updated", targetType: "organization",
    targetId: org.orgId, detail: { weights },
  });
  revalidatePath("/dashboard/settings");
  back("/dashboard/settings", "done",
    "Lead scoring saved. Use “Recalculate lead scores” on the Leads page to apply it to existing leads.");
}

/** Recompute stored scores from real engagement for up to 500 leads
 *  (decay + activity finally move the stored number — audit R6). */
export async function recalculateLeadScores() {
  const org = await ctx();
  if (!canManage(org.role)) {
    back("/dashboard/leads", "error",
      "Only owners, admins and managers can recalculate scores. Nothing was changed.");
  }
  const supabase = await createClient();
  const weights = await loadScoringWeights(supabase, org.orgId);
  const { data: leads, error } = await supabase
    .from("leads")
    .select("id, source, status, email, phone, company, created_at, score, rating")
    .eq("org_id", org.orgId)
    .neq("status", "converted")
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) back("/dashboard/leads", "error", `Could not load leads: ${error.message} Nothing was changed.`);
  let changed = 0;
  for (const lead of leads ?? []) {
    const before = lead.score;
    const result = await refreshLeadScore(supabase, org.orgId, lead, weights);
    if (result.score !== before) changed++;
  }
  revalidatePath("/dashboard/leads");
  back("/dashboard/leads", "done",
    `Recalculated ${(leads ?? []).length} lead scores from real activity — ${changed} changed.`);
}
